import fs = require('fs');
import path = require('path');
import { encodeSessionKey, canonicalSessionId, validSessionId } from './session-key';
import { getHarness, listHarnesses } from './harnesses';
import { privacySnapshot, sessionRootsFor } from './private-sessions';
import { record as isRecord } from './helper-values';
import type { HarnessDescriptor, HarnessId, NativeSessionId, SessionId } from './contracts';
import type { DiscoveryCandidate, DiscoveryOptions, DiscoveryResult, LiveSourceObservation, SessionSource } from './session-source';
import { readSessionTailEntry } from './session-files';
import { AGY_BRAIN_PROFILE_ID, readAgySubagentDescriptors } from './agy-brain';
import { errorMessage } from './http-boundary';

interface SessionHeader { id: string | null; cwd: string | null; parentSession: string | null; }
type Candidate = DiscoveryCandidate;
interface CandidateHint {
  file: string; id: string; dirName: string; depth: number;
  identitySource: 'basename' | 'header'; parentSession?: string; profileId?: string;
}
interface HarnessDiscoveryOptions extends DiscoveryOptions {
  roots?: Partial<Record<HarnessId, string>>;
  privateRoots?: Partial<Record<HarnessId, string>>;
}
interface FindOptions extends DiscoveryOptions { allowPartial?: boolean; }

const DEFAULT_MAX_DEPTH = 4;
const DEFAULT_MAX_FILES = 20000;
const DEFAULT_MAX_ENTRIES = 100000;
// Names one walk may read, sessions or not. The walk blocks the event loop, and
// a million junk names add about 0.3 s to it.
const MAX_NAMES_READ = 1000000;
// One live session's own subagent subtree: small (dozens of agents) and read
// per request. Depth matches the corpus walk so both reach the same files.
const DEFAULT_SUBSESSION_FILES = 200;
// RLM subagents recurse one `session-artifacts/<id>/sub-*` level per generation,
// so this depth is generous; the shared file/entry budgets are the real bound.
const DEFAULT_ARTIFACTS_DEPTH = 16;

const HEADER_BYTES = 16 * 1024;
const HEADER_CACHE_MAX = DEFAULT_MAX_FILES;
// A snapshot records the high-water mark of headers observed by the end of its walk.
let headerRevision = 0;
const headerCache = new Map<string, { stat: fs.Stats; header: SessionHeader | null; revision: number }>();
const warnedInvalidCandidates = new Set<string>();

function positiveInt(value: unknown, fallback: number) {
  const n = Number.parseInt(String(value), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function cacheHeader(filePath: string, stat: fs.Stats, header: SessionHeader | null, profileId = 'pi-v3') {
  if (headerCache.size >= HEADER_CACHE_MAX) headerCache.delete(headerCache.keys().next().value!);
  headerCache.set(`${profileId}\0${filePath}`, { stat, header, revision: ++headerRevision });
}

function readSessionHeader(filePath: string, profileId = 'pi-v3'): SessionHeader | null {
  let fd: number | undefined;
  let stat: fs.Stats | undefined;
  try {
    stat = fs.statSync(filePath);
    const cached = headerCache.get(`${profileId}\0${filePath}`);
    if (cached && cached.stat.mtimeMs === stat.mtimeMs && cached.stat.size === stat.size &&
        cached.stat.ctimeMs === stat.ctimeMs && cached.stat.dev === stat.dev && cached.stat.ino === stat.ino) return cached.header;
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(HEADER_BYTES);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const bytes = buf.subarray(0, n);
    const newline = bytes.indexOf(10, 0);
    if (newline < 0 && n === buf.length) {
      cacheHeader(filePath, stat, null, profileId);
      return null;
    }
    let header: Record<string, unknown> | null = null;
    // Decode only through the header, not the following 16KB of transcript.
    for (let start = 0; start < n;) {
      const newlineAt = bytes.indexOf(10, start);
      const end = newlineAt < 0 ? n : newlineAt;
      const line = bytes.toString('utf8', start, end);
      start = end + 1;
      let entry: unknown; try { entry = JSON.parse(line); } catch { continue; }
      if (isRecord(entry) && entry.type === 'session') { header = entry; break; }
      if (profileId !== 'omp-v1') break;
    }
    if (!header || header.type !== 'session') {
      cacheHeader(filePath, stat, null, profileId);
      return null;
    }
    const value = {
      id: typeof header.id === 'string' ? header.id : null,
      cwd: typeof header.cwd === 'string' ? header.cwd : null,
      parentSession: typeof header.parentSession === 'string' && header.parentSession
        ? header.parentSession : null,
    };
    cacheHeader(filePath, stat, value, profileId);
    return value;
  } catch {
    if (stat) cacheHeader(filePath, stat, null, profileId);
    return null;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
  }
}

/** A fan-out shares parent headers only within this synchronous discovery. */
function scopedHeaders(): typeof readSessionHeader {
  const headers = new Map<string, SessionHeader | null>();
  return (file, profileId = 'pi-v3') => {
    const key = `${profileId}\0${file}`;
    if (headers.has(key)) return headers.get(key)!;
    const header = readSessionHeader(file, profileId);
    headers.set(key, header);
    return header;
  };
}

function safeHeaderSessionId(value: unknown): NativeSessionId | null {
  return validSessionId(value) ? value : null;
}

/**
 * Whether the id came from the transcript's own header: a generic `session.jsonl`, an OMP subagent beside its parent,
 * a Prime artifact. File names, Prime's roster and agy's brain paths also give ids, and those owe the header nothing:
 * Pi and OMP put a new header id in a file reopened by name before its first answer.
 */
function identifiedByHeader(source: SessionSource & Partial<Pick<DiscoveryCandidate, 'identitySource'>>): boolean {
  if (source.profileId === AGY_BRAIN_PROFILE_ID) return false;
  if (source.identitySource) return source.identitySource === 'header';
  return getHarness(source.harnessId)?.layout === 'nested'
    && (path.basename(source.file, '.jsonl') === 'session' || source.parentSession !== null);
}

/**
 * Whether a transcript found by its header id now names another session. A header not written yet, or unreadable,
 * names none.
 */
function transcriptNamesAnotherSession(source: SessionSource): boolean {
  if (!identifiedByHeader(source)) return false;
  const id = safeHeaderSessionId(readSessionHeader(source.file, source.profileId)?.id);
  return id !== null && id !== source.nativeSessionId;
}

function decorateCandidate(candidate: CandidateHint, descriptor: HarnessDescriptor, options: DiscoveryOptions = {}): Candidate {
  if (!validSessionId(candidate.id)) throw new TypeError('Invalid session identity');
  const sessionKey = encodeSessionKey(descriptor.id, candidate.id);
  return {
    file: candidate.file,
    dirName: candidate.dirName,
    depth: candidate.depth,
    identitySource: candidate.identitySource,
    nativeSessionId: candidate.id,
    harnessId: descriptor.id,
    profileId: candidate.profileId || options.profileId || descriptor.profileId,
    profileVersion: options.profileVersion ?? descriptor.profileVersion,
    sessionKey,
    routeId: canonicalSessionId(sessionKey),
    parentSession: candidate.parentSession ?? null,
    ...(options.private || options.mayBePrivate!(candidate.file) ? { private: true } : {}),
  };
}

function candidateForFile(file: string, workspaceDirName: string, depth: number, descriptor: HarnessDescriptor, readHeader = readSessionHeader): CandidateHint | null {
  const basename = path.basename(file, '.jsonl');
  if (descriptor.layout === 'flat') {
    if (descriptor.auxiliaryJsonlSuffixes?.some(suffix => file.endsWith(suffix))) return null;
    return { file, id: basename, dirName: workspaceDirName, depth, identitySource: 'basename' };
  }
  // Pi keeps one named JSONL directly under the workspace dir. Launcher dirs
  // hold other NDJSON artifacts; only their session.jsonl is a candidate.
  if (basename !== 'session') {
    if (depth === 0) {
      return { file, id: basename, dirName: workspaceDirName, depth, identitySource: 'basename' };
    }
    // OMP subagents: `<parent>.jsonl` -> `<parent>/<agent>.jsonl`, recursively.
    // Descriptor-gated so Pi launcher artifacts stay excluded.
    if (!descriptor.nestedSubsessions) return null;
    const parentSession = `${path.dirname(file)}.jsonl`;
    if (!readHeader(parentSession, descriptor.profileId)) return null;
    const header = readHeader(file, descriptor.profileId);
    const id = safeHeaderSessionId(header?.id);
    return id
      ? { file, id, dirName: workspaceDirName, depth, identitySource: 'header', parentSession }
      : null;
  }
  const header = readHeader(file, descriptor.profileId);
  const id = safeHeaderSessionId(header?.id);
  return id ? { file, id, dirName: workspaceDirName, depth, identitySource: 'header' } : null;
}

/**
 * Prime RLM artifact JSONL; the child header carries `parentSession`, with
 * `parentFallback` for headerless paths. Non-session JSONLs drop out.
 */
function artifactCandidateForFile(file: string, dirName: string, depth: number, descriptor: HarnessDescriptor, parentFallback: string | null, readHeader = readSessionHeader): CandidateHint | null {
  const header = readHeader(file, descriptor.profileId);
  const id = safeHeaderSessionId(header?.id);
  if (!id) return null;
  const parentSession = header?.parentSession || parentFallback || undefined;
  return { file, id, dirName, depth, identitySource: 'header', ...(parentSession ? { parentSession } : {}) };
}

/** Fallback parent for a file one `sub-*` generation below the walk root;
 * deeper nesting relies on the child header's parentSession. */
function artifactParentFallback(walkRoot: string, dirPath: string, rootParent: (topId: string | null) => string | null): string | null {
  const segments = path.relative(walkRoot, dirPath).split(path.sep);
  if (!segments[segments.length - 1]?.startsWith('sub-')) return null;
  if (segments.length === 1) return rootParent(null);
  if (segments.length === 2) return rootParent(segments[0]);
  return null;
}

/**
 * Basename identity for normal files; generic/nested session files use
 * validated header ids. Nested layouts are bounded.
 */
function discoverSessionCandidates(rootDir: string, options: DiscoveryOptions = {}): DiscoveryResult {
  const descriptor = options.descriptor || getHarness(options.harnessId || 'pi');
  if (!descriptor) throw new TypeError('Unknown harness descriptor');
  options = { ...options, mayBePrivate: options.mayBePrivate ?? privacySnapshot(listHarnesses()) };
  const maxDepth = positiveInt(options.maxDepth ?? process.env.PI_DISH_SESSION_DISCOVERY_DEPTH, DEFAULT_MAX_DEPTH);
  const maxFiles = positiveInt(options.maxFiles ?? process.env.PI_DISH_SESSION_DISCOVERY_MAX_FILES, DEFAULT_MAX_FILES);
  const maxEntries = positiveInt(options.maxEntries ?? process.env.PI_DISH_SESSION_DISCOVERY_MAX_ENTRIES, DEFAULT_MAX_ENTRIES);
  // A raised entry limit never reads fewer names than it allows entries.
  const maxNames = Math.max(MAX_NAMES_READ, maxEntries);
  const excludeIds = options.excludeIds instanceof Set ? options.excludeIds : new Set(options.excludeIds || []);
  const candidates: Candidate[] = [];
  const byId = new Map<string, Candidate>();
  const ambiguousHeaderIds = new Set<string>();
  let truncated = false;
  let skipped = 0;
  let filesSeen = 0;
  let entriesSeen = 0;
  let namesRead = 0;
  const readHeader = scopedHeaders();

  const add = (hint: CandidateHint | null) => {
    if (!hint) return;
    if (!validSessionId(hint.id)) {
      skipped += 1;
      const warningKey = `${descriptor.id}\0${hint.file}`;
      if (!warnedInvalidCandidates.has(warningKey)) {
        if (warnedInvalidCandidates.size >= HEADER_CACHE_MAX) {
          warnedInvalidCandidates.delete(warnedInvalidCandidates.keys().next().value!);
        }
        warnedInvalidCandidates.add(warningKey);
        console.warn(`session discovery: skipping invalid ${descriptor.id} identity ${JSON.stringify(hint.id)} from ${JSON.stringify(hint.file)}`);
      }
      return;
    }
    const candidate = decorateCandidate(hint, descriptor, options);
    if (excludeIds.has(candidate.nativeSessionId) || ambiguousHeaderIds.has(candidate.nativeSessionId)) return;
    const previous = byId.get(candidate.nativeSessionId);
    if (previous) {
      // Two generic files claiming one native header id are unsafe to route:
      // omit the identity rather than let read/mutation routes pick a copy.
      if (candidate.identitySource === 'header' && previous.identitySource === 'header') {
        const index = candidates.indexOf(previous);
        if (index >= 0) candidates.splice(index, 1);
        byId.delete(candidate.nativeSessionId);
        ambiguousHeaderIds.add(candidate.nativeSessionId);
        return;
      }
      // A traditional basename identity wins over a colliding generic hint.
      if (candidate.identitySource !== previous.identitySource) {
        if (candidate.identitySource === 'basename') {
          const index = candidates.indexOf(previous);
          if (index >= 0) candidates[index] = candidate;
          byId.set(candidate.nativeSessionId, candidate);
        }
        return;
      }
      // Deterministic tie-break for duplicate basenames: shallowest, then path order.
      if (candidate.depth < previous.depth ||
          (candidate.depth === previous.depth && candidate.file.localeCompare(previous.file) < 0)) {
        const index = candidates.indexOf(previous);
        if (index >= 0) candidates[index] = candidate;
        byId.set(candidate.nativeSessionId, candidate);
      }
      return;
    }
    byId.set(candidate.nativeSessionId, candidate);
    candidates.push(candidate);
  };

  // Only what can lead to a session spends maxEntries: a directory the walk
  // opens, or a JSONL file it considers. Tool output beside them does not.
  const takeEntry = (): boolean => {
    if (entriesSeen >= maxEntries) { truncated = true; return false; }
    entriesSeen += 1;
    return true;
  };
  const takeFile = (): boolean => {
    if (filesSeen >= maxFiles) { truncated = true; return false; }
    if (!takeEntry()) return false;
    filesSeen += 1;
    return true;
  };

  // Stream entries instead of materializing an unbounded directory before
  // applying the limits; truncation is reported on the result.
  const eachEntry = (dirPath: string, visit: (entry: fs.Dirent) => void) => {
    let dir: fs.Dir;
    try { dir = fs.opendirSync(dirPath); } catch { return; }
    try {
      let entry;
      while (!truncated && (entry = dir.readSync())) {
        if (namesRead >= maxNames) { truncated = true; break; }
        namesRead += 1;
        visit(entry);
      }
    } finally {
      try { dir.closeSync(); } catch {}
    }
  };

  const walk = (dirPath: string, workspaceDirName: string, depth: number): void => {
    if (truncated) return;
    eachEntry(dirPath, (entry) => {
      if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        if (takeFile()) add(candidateForFile(path.join(dirPath, entry.name), workspaceDirName, depth, descriptor, readHeader));
      } else if (entry.isDirectory() && !entry.isSymbolicLink() && depth < maxDepth && takeEntry()) {
        walk(path.join(dirPath, entry.name), workspaceDirName, depth + 1);
      }
    });
  };

  if (options.singleWorkspace) {
    walk(rootDir, path.basename(rootDir), 0);
  } else if (descriptor.layout === 'flat') {
    eachEntry(rootDir, (entry) => {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) return;
      // Auxiliary JSONL (agy's raw ACP sidecar) is never a session route.
      if (descriptor.auxiliaryJsonlSuffixes?.some(suffix => entry.name.endsWith(suffix))) return;
      if (takeFile()) add(candidateForFile(path.join(rootDir, entry.name), path.basename(rootDir), 0, descriptor, readHeader));
    });
  } else eachEntry(rootDir, (workspace) => {
    if (!workspace.isDirectory() || workspace.isSymbolicLink() || !takeEntry()) return;
    walk(path.join(rootDir, workspace.name), workspace.name, 0);
  });

  // Prime-style RLM subagents live outside the sessions root, sharing the
  // corpus file/entry budgets but with their own depth budget.
  if (descriptor.subagentArtifacts) {
    const artifactsRoot = path.join(path.dirname(rootDir), 'session-artifacts');
    const dirName = path.basename(rootDir);
    const walkArtifacts = (dirPath: string, depth: number): void => {
      if (truncated || depth > DEFAULT_ARTIFACTS_DEPTH) return;
      eachEntry(dirPath, (entry) => {
        if (entry.isFile() && entry.name.endsWith('.jsonl')) {
          if (!takeFile()) return;
          add(artifactCandidateForFile(path.join(dirPath, entry.name), dirName, depth, descriptor,
            artifactParentFallback(artifactsRoot, dirPath, (topId) => {
              if (topId === null) return null;
              const parentFile = path.join(rootDir, `${topId}.jsonl`);
              return readHeader(parentFile, descriptor.profileId) ? parentFile : null;
            }), readHeader));
        } else if (entry.isDirectory() && !entry.isSymbolicLink() && depth < DEFAULT_ARTIFACTS_DEPTH && takeEntry()) {
          walkArtifacts(path.join(dirPath, entry.name), depth + 1);
        }
      });
    };
    walkArtifacts(artifactsRoot, 1);
  }

  // Antigravity subagents & swarm workers live in agy's brain dir and link
  // back to their parent mirror or parent subagent transcript.
  if (descriptor.brainSubagents) {
    const dirName = path.basename(rootDir);
    const visited = new Set<string>();
    const walkBrain = (parentId: string, parentFile: string, depth: number): void => {
      if (truncated || depth > DEFAULT_ARTIFACTS_DEPTH || visited.has(parentId)) return;
      visited.add(parentId);
      for (const sub of readAgySubagentDescriptors(parentId)) {
        if (truncated) return;
        try {
          const stat = fs.lstatSync(sub.transcriptFile);
          if (!stat.isFile() || stat.isSymbolicLink()) continue;
        } catch { continue; }
        if (filesSeen >= maxFiles) { truncated = true; return; }
        filesSeen += 1;
        add({
          file: sub.transcriptFile,
          id: sub.conversationId,
          dirName,
          depth,
          identitySource: 'header',
          parentSession: parentFile,
          profileId: AGY_BRAIN_PROFILE_ID,
        });
        walkBrain(sub.conversationId, sub.transcriptFile, depth + 1);
      }
    };
    for (const root of [...candidates]) walkBrain(root.nativeSessionId, root.file, 1);
  }

  candidates.sort((a, b) => a.file.localeCompare(b.file));
  return { candidates, truncated, skipped };
}

/**
 * The ordinary root precedes the private root, so on a native-id collision
 * the ordinary store keeps the route (first wins).
 */
function discoverHarnessSessions(descriptors: readonly HarnessDescriptor[] = listHarnesses(), options: HarnessDiscoveryOptions = {}): DiscoveryResult {
  const byKey = new Map<string, Candidate>();
  options = { ...options, mayBePrivate: options.mayBePrivate ?? privacySnapshot(listHarnesses()) };
  let truncated = false;
  let skipped = 0;
  for (const descriptor of descriptors) {
    for (const sessionRoot of sessionRootsFor(descriptor, options)) {
      const result = discoverSessionCandidates(sessionRoot.root, {
        ...options, descriptor, singleWorkspace: sessionRoot.singleWorkspace, private: sessionRoot.private,
      });
      for (const candidate of result.candidates) {
        if (!byKey.has(candidate.sessionKey)) byKey.set(candidate.sessionKey, candidate);
      }
      truncated ||= result.truncated;
      skipped += result.skipped;
    }
  }
  const candidates = [...byKey.values()];
  candidates.sort((a, b) => a.sessionKey.localeCompare(b.sessionKey));
  return { candidates, truncated, skipped };
}

function findSessionCandidate(rootDir: string, sessionId: string, options: FindOptions = {}): { candidate: Candidate | null; truncated: boolean; skipped: number } {
  const { candidates, truncated, skipped } = discoverSessionCandidates(rootDir, options);
  const exact = candidates.find((candidate) => candidate.nativeSessionId === sessionId);
  if (exact) return { candidate: exact, truncated, skipped };
  if (options.allowPartial === false) return { candidate: null, truncated, skipped };
  const partial = candidates.filter((candidate) => candidate.nativeSessionId.includes(sessionId));
  return { candidate: partial.length ? partial[0] : null, truncated, skipped };
}

/** Two files claiming one header id are both omitted; neither is safe to route. */
function subsessionCollector(descriptor: HarnessDescriptor, options: DiscoveryOptions) {
  const byId = new Map<string, Candidate>();
  options = { ...options, mayBePrivate: options.mayBePrivate ?? privacySnapshot(listHarnesses()) };
  const ambiguous = new Set<string>();
  return {
    add(hint: CandidateHint) {
      if (byId.has(hint.id)) { byId.delete(hint.id); ambiguous.add(hint.id); }
      if (!ambiguous.has(hint.id)) byId.set(hint.id, decorateCandidate(hint, descriptor, options));
    },
    values: () => [...byId.values()].sort((a, b) => a.file.localeCompare(b.file)),
  };
}

/**
 * Bounded to one parent's artifact subtree; corpus-wide collisions are the
 * full walk's business, so a row it later refuses simply 404s on click.
 */
function discoverSubsessionCandidates(parentFile: string, options: DiscoveryOptions = {}): Candidate[] {
  const descriptor = options.descriptor || getHarness(options.harnessId || 'pi');
  if (!descriptor) throw new TypeError('Unknown harness descriptor');
  if (!parentFile.endsWith('.jsonl')) return [];
  if (descriptor.subagentArtifacts) return discoverArtifactSubsessions(parentFile, descriptor, options);
  if (descriptor.brainSubagents) return discoverBrainSubsessions(parentFile, descriptor, options);
  if (!descriptor.nestedSubsessions) return [];
  const maxDepth = positiveInt(options.maxDepth, DEFAULT_MAX_DEPTH);
  const maxFiles = positiveInt(options.maxFiles, DEFAULT_SUBSESSION_FILES);
  const workspaceDirName = path.basename(path.dirname(parentFile));
  const candidates = subsessionCollector(descriptor, options);
  let files = 0;
  const readHeader = scopedHeaders();
  const walk = (dirPath: string, depth: number): void => {
    if (depth > maxDepth || files >= maxFiles) return;
    // A symlinked agent dir would enumerate files outside the harness root,
    // which route lookup cannot confirm.
    try { if (!fs.lstatSync(dirPath).isDirectory()) return; } catch { return; }
    let entries;
    try { entries = fs.readdirSync(dirPath, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (files >= maxFiles) return;
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      files += 1;
      const file = path.join(dirPath, entry.name);
      const candidate = candidateForFile(file, workspaceDirName, depth, descriptor, readHeader);
      if (candidate) candidates.add(candidate);
      walk(file.slice(0, -6), depth + 1); // its own subagents, one level down
    }
  };
  walk(parentFile.slice(0, -6), 1);
  return candidates.values();
}

/**
 * Prime RLM children live under `session-artifacts/<parentId>/sub-*`, with
 * another `session-artifacts/<childId>` segment per generation.
 */
function discoverArtifactSubsessions(parentFile: string, descriptor: HarnessDescriptor, options: DiscoveryOptions): Candidate[] {
  const maxFiles = positiveInt(options.maxFiles, DEFAULT_SUBSESSION_FILES);
  const parentId = path.basename(parentFile, '.jsonl');
  const artifactsDir = path.join(path.dirname(path.dirname(parentFile)), 'session-artifacts', parentId);
  const dirName = path.basename(path.dirname(parentFile));
  const candidates = subsessionCollector(descriptor, options);
  let files = 0;
  const walk = (dirPath: string, depth: number): void => {
    if (depth > DEFAULT_ARTIFACTS_DEPTH || files >= maxFiles) return;
    try { if (!fs.lstatSync(dirPath).isDirectory()) return; } catch { return; }
    let entries;
    try { entries = fs.readdirSync(dirPath, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (files >= maxFiles) return;
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        if (!entry.isSymbolicLink()) walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      files += 1;
      const candidate = artifactCandidateForFile(full, dirName, depth, descriptor,
        artifactParentFallback(artifactsDir, dirPath, (topId) => topId === null ? parentFile : null));
      if (candidate) candidates.add(candidate);
    }
  };
  walk(artifactsDir, 1);
  return candidates.values();
}

/**
 * Antigravity subagents and swarm workers for one live parent mirror.
 */
function discoverBrainSubsessions(parentFile: string, descriptor: HarnessDescriptor, options: DiscoveryOptions): Candidate[] {
  const maxFiles = positiveInt(options.maxFiles, DEFAULT_SUBSESSION_FILES);
  const rootId = path.basename(parentFile, '.jsonl');
  if (!validSessionId(rootId)) return [];
  const dirName = path.basename(path.dirname(parentFile));
  const candidates = subsessionCollector(descriptor, options);
  const visited = new Set<string>();
  let files = 0;
  const walk = (parentId: string, parentPath: string, depth: number): void => {
    if (depth > DEFAULT_ARTIFACTS_DEPTH || files >= maxFiles || visited.has(parentId)) return;
    visited.add(parentId);
    for (const sub of readAgySubagentDescriptors(parentId)) {
      if (files >= maxFiles) return;
      try {
        const stat = fs.lstatSync(sub.transcriptFile);
        if (!stat.isFile() || stat.isSymbolicLink()) continue;
      } catch { continue; }
      files += 1;
      candidates.add({
        file: sub.transcriptFile,
        id: sub.conversationId,
        dirName,
        depth,
        identitySource: 'header',
        parentSession: parentPath,
        profileId: AGY_BRAIN_PROFILE_ID,
      });
      walk(sub.conversationId, sub.transcriptFile, depth + 1);
    }
  };
  walk(rootId, parentFile, 1);
  return candidates.values();
}

/** OMP's per-session edit log; its stem is reserved and never names a subagent. */
const OMP_CHANGE_LOG_FILE = 'changes.jsonl';
/** Record types OMP writes to `changes.jsonl`; transcripts open with a session header or title framing. */
const OMP_CHANGE_LOG_TYPES = new Set(['change', 'call', 'commit']);

/**
 * Positive, uncached proof that a `changes.jsonl` is OMP's edit log: an empty
 * regular file, or one whose complete first line (any length) is a change-log
 * record. Anything else returns false and takes the transcript proof; read
 * errors throw.
 */
function isOmpChangeLog(file: string): boolean {
  const lstat = fs.lstatSync(file);
  if (!lstat.isFile() || lstat.isSymbolicLink()) return false;
  // O_NONBLOCK: a FIFO swapped in after lstat must not block the event loop.
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return false;
    if (stat.size === 0) return true;
    const chunk = Buffer.allocUnsafe(64 * 1024);
    const line: Buffer[] = [];
    for (let n; (n = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0;) {
      const newline = chunk.subarray(0, n).indexOf(10);
      line.push(Buffer.from(chunk.subarray(0, newline < 0 ? n : newline)));
      if (newline < 0) continue;
      let record: unknown;
      try { record = JSON.parse(Buffer.concat(line).toString('utf8')); } catch { return false; }
      return isRecord(record) && typeof record.type === 'string' && OMP_CHANGE_LOG_TYPES.has(record.type);
    }
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Lifecycle proof, stricter than sidebar discovery: every JSONL and dir in the
 * subtree must be inspectable; symlinks, ambiguous headers or depth caps never
 * count as evidence that all descendants exited.
 */
function inspectSubsessionExits(parentFile: unknown, options: DiscoveryOptions = {}): { complete: boolean; blockers: string[] } {
  const descriptor = options.descriptor || getHarness(options.harnessId || 'omp');
  const blockers: string[] = [];
  let complete = true;
  const unknown = (reason: string) => { complete = false; blockers.push(reason); };
  if (!descriptor?.nestedSubsessions || !descriptor.sessionExitCustomType
      || typeof parentFile !== 'string' || !parentFile.endsWith('.jsonl')) {
    return { complete: false, blockers: ['Cannot determine the parent session subtree or exit marker.'] };
  }
  const maxDepth = positiveInt(options.maxDepth, DEFAULT_MAX_DEPTH);
  const maxFiles = positiveInt(options.maxFiles, DEFAULT_SUBSESSION_FILES);
  const maxEntries = positiveInt(options.maxEntries, DEFAULT_MAX_ENTRIES);
  const ids = new Set<NativeSessionId>();
  let files = 0, entries = 0, capped = false;
  const validFile = (file: string) => {
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('not a regular file');
      const header = readSessionHeader(file, descriptor.profileId);
      const id = safeHeaderSessionId(header?.id);
      if (!id) throw new Error('missing valid session header');
      if (ids.has(id)) throw new Error('ambiguous session header');
      ids.add(id);
      return true;
    } catch (error) {
      unknown(`Cannot inspect ${path.basename(file)}: ${errorMessage(error)}`);
      return false;
    }
  };
  if (!validFile(parentFile)) return { complete, blockers };
  const walk = (dirPath: string, depth: number, optional = false): void => {
    if (capped) return;
    let dir;
    try {
      let stat;
      try { stat = fs.lstatSync(dirPath); } catch (error) {
        if (optional && isRecord(error) && error.code === 'ENOENT') return;
        throw error;
      }
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('not a regular directory');
      if (depth > maxDepth) { capped = true; throw new Error('descendant depth limit reached'); }
      dir = fs.opendirSync(dirPath);
      let entry;
      while (!capped && (entry = dir.readSync())) {
        if (++entries > maxEntries) { capped = true; throw new Error('descendant entry limit reached'); }
        const file = path.join(dirPath, entry.name);
        if (entry.isSymbolicLink()) { unknown(`Cannot inspect symbolic link ${entry.name}.`); continue; }
        if (entry.isDirectory()) {
          walk(file, depth + 1);
        } else if (entry.name.endsWith('.jsonl')) {
          if (++files > maxFiles) { capped = true; throw new Error('descendant file limit reached'); }
          if (entry.name === OMP_CHANGE_LOG_FILE) {
            let changeLog: boolean;
            try { changeLog = isOmpChangeLog(file); } catch (error) {
              unknown(`Cannot inspect ${entry.name}: ${errorMessage(error)}`);
              continue;
            }
            if (changeLog) continue;
          }
          // Ordinary artifact directories are not sessions. Only a discovered
          // transcript requires the paired parent-file lineage proof.
          if (!readSessionHeader(`${dirPath}.jsonl`, descriptor.profileId)) {
            unknown(`Missing parent transcript for ${entry.name}.`);
          }
          if (!validFile(file)) continue;
          let tail;
          try { tail = readSessionTailEntry({ file, profileId: descriptor.profileId }); } catch {}
          if (!tail) unknown(`Cannot determine exit state of ${entry.name}.`);
          else if (!isRecord(tail) || tail.type !== 'custom' || tail.customType !== descriptor.sessionExitCustomType) {
            blockers.push(`Waiting for ${entry.name} to exit (idle children still count).`);
          }
        }
      }
    } catch (error) {
      unknown(`Cannot completely inspect descendants: ${errorMessage(error)}`);
    } finally {
      if (dir) try { dir.closeSync(); } catch { unknown('Cannot finish descendant directory inspection.'); }
    }
  };
  walk(parentFile.slice(0, -6), 1, true);
  return { complete, blockers };
}

const VALID_TASK_AGENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Authoritative route -> file snapshot from discovery (omits ambiguous header IDs and lets basename/ordinary roots win). */
interface AuthoritativeRouteSnapshot {
  readonly harnessId: HarnessId;
  readonly byRoute: ReadonlyMap<SessionId, string>;
  readonly truncated: boolean;
}

interface ResolveNestedSubsessionOptions {
  readonly harnessId?: HarnessId;
  readonly descriptor?: HarnessDescriptor;
  readonly snapshot?: AuthoritativeRouteSnapshot;
  readonly rootDir?: string;
  readonly roots?: Partial<Record<HarnessId, string>>;
  readonly privateRoots?: Partial<Record<HarnessId, string>>;
  readonly live?: readonly LiveSourceObservation[];
}

interface NestedSubsessionResolverOptions {
  readonly harnessId?: HarnessId;
  readonly descriptor?: HarnessDescriptor;
  readonly rootDir?: string;
  readonly roots?: Partial<Record<HarnessId, string>>;
  readonly privateRoots?: Partial<Record<HarnessId, string>>;
  /** Snapshot reuse TTL in ms (0 = reuse one lazy snapshot for the resolver's lifetime). */
  readonly snapshotTtlMs?: number;
  readonly live?: (routeId: SessionId) => readonly LiveSourceObservation[];
}

function sameFilePath(left: string, right: string): boolean {
  if (path.resolve(left) === path.resolve(right)) return true;
  try { return fs.realpathSync(left) === fs.realpathSync(right); } catch { return false; }
}

/** Build one authoritative route -> file map for a harness using the exact discovery precedence rules. */
function buildAuthoritativeRouteSnapshot(
  descriptor: HarnessDescriptor,
  options: { rootDir?: string; roots?: Partial<Record<HarnessId, string>>; privateRoots?: Partial<Record<HarnessId, string>> } = {},
): AuthoritativeRouteSnapshot {
  const result = options.rootDir
    ? discoverSessionCandidates(options.rootDir, { descriptor })
    : discoverHarnessSessions([descriptor], { roots: options.roots, privateRoots: options.privateRoots });
  const byRoute = new Map<SessionId, string>();
  for (const candidate of result.candidates) {
    if (!byRoute.has(candidate.routeId)) byRoute.set(candidate.routeId, candidate.file);
  }
  return { harnessId: descriptor.id, byRoute, truncated: result.truncated };
}

/** Safe OMP subagent filename stem (rejects traversal and OMP's `changes.jsonl` log). */
function isValidTaskAgentId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 128
    && VALID_TASK_AGENT_ID_RE.test(value)
    && !value.includes('..')
    && `${value}.jsonl` !== OMP_CHANGE_LOG_FILE;
}

function readLocalNestedCandidate(
  parentFile: unknown,
  agentId: unknown,
  descriptor: HarnessDescriptor | null | undefined,
): { subFile: string; nativeId: NativeSessionId; routeId: SessionId; revision: number } | null {
  if (!descriptor?.nestedSubsessions || typeof parentFile !== 'string' || !parentFile.endsWith('.jsonl')) return null;
  if (!isValidTaskAgentId(agentId)) return null;
  const subDir = parentFile.slice(0, -'.jsonl'.length);
  const subFile = path.join(subDir, `${agentId}.jsonl`);
  let fileStat: fs.Stats;
  try {
    const dirStat = fs.lstatSync(subDir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return null;
    fileStat = fs.lstatSync(subFile);
    if (!fileStat.isFile() || fileStat.isSymbolicLink()) return null;
  } catch {
    return null;
  }
  const header = readSessionHeader(subFile, descriptor.profileId);
  const nativeId = safeHeaderSessionId(header?.id);
  if (!nativeId) return null;
  const routeId = canonicalSessionId(encodeSessionKey(descriptor.id, nativeId));
  const revision = headerCache.get(`${descriptor.profileId}\0${subFile}`)!.revision;
  return { subFile, nativeId, routeId, revision };
}

function liveClaimConflicts(
  live: readonly LiveSourceObservation[] | undefined,
  harnessId: HarnessId,
  nativeId: NativeSessionId,
  subFile: string,
): boolean {
  if (!live?.length) return false;
  for (const observation of live) {
    if (observation.harnessId === harnessId && observation.nativeSessionId === nativeId
        && observation.file && !sameFilePath(observation.file, subFile)) {
      return true;
    }
  }
  return false;
}

/**
 * Resolve one OMP `task` subagent id (`<parent-stem>/<agentId>.jsonl`) to its
 * canonical pi-dish route id (`~sk1_...`), verified back against discovery's
 * authoritative route-to-file mapping so collisions and non-routable copies
 * never produce a link.
 */
function resolveNestedSubsessionRouteId(
  parentFile: unknown,
  agentId: unknown,
  options: ResolveNestedSubsessionOptions = {},
): SessionId | null {
  const descriptor = options.descriptor || getHarness(options.harnessId || 'omp');
  const local = readLocalNestedCandidate(parentFile, agentId, descriptor);
  if (!local || !descriptor) return null;
  if (liveClaimConflicts(options.live, descriptor.id, local.nativeId, local.subFile)) return null;
  const snapshot = options.snapshot ?? buildAuthoritativeRouteSnapshot(descriptor, options);
  if (snapshot.truncated) return null;
  const winnerFile = snapshot.byRoute.get(local.routeId);
  if (!winnerFile || !sameFilePath(winnerFile, local.subFile)) return null;
  return local.routeId;
}

/**
 * Reusable authoritative resolver for a request (snapshotTtlMs: 0) or long-lived
 * SSE stream (snapshotTtlMs > 0). Never scans per chip: refreshes at most once
 * per frame when a previously unseen file appears, and memoizes misses within a frame.
 */
function createNestedSubsessionResolver(options: NestedSubsessionResolverOptions = {}) {
  const descriptor = options.descriptor || getHarness(options.harnessId || 'omp');
  const ttlMs = options.snapshotTtlMs ?? 0;
  let cached: { snapshot: AuthoritativeRouteSnapshot; builtAt: number; revision: number } | null = null;

  const refreshSnapshot = () => {
    if (!descriptor) return null;
    cached = {
      snapshot: buildAuthoritativeRouteSnapshot(descriptor, options),
      builtAt: Date.now(),
      revision: headerRevision,
    };
    return cached;
  };

  function forParentFrame(parentFile: string): (agentId: string) => SessionId | null {
    const frameMemo = new Map<string, SessionId | null>();
    let refreshedInFrame = false;
    return (agentId: string): SessionId | null => {
      if (frameMemo.has(agentId)) return frameMemo.get(agentId)!;
      const local = readLocalNestedCandidate(parentFile, agentId, descriptor);
      if (!local || !descriptor) {
        frameMemo.set(agentId, null);
        return null;
      }
      if (liveClaimConflicts(options.live?.(local.routeId), descriptor.id, local.nativeId, local.subFile)) {
        frameMemo.set(agentId, null);
        return null;
      }
      if (!cached) {
        refreshSnapshot();
        refreshedInFrame = true;
      } else if (ttlMs > 0 && !refreshedInFrame) {
        const expired = Date.now() - cached.builtAt >= ttlMs;
        const winner = cached.snapshot.byRoute.get(local.routeId);
        const alreadyVerified = !cached.snapshot.truncated && !!(winner && sameFilePath(winner, local.subFile));
        if (expired || (!alreadyVerified && local.revision > cached.revision)) {
          refreshSnapshot();
          refreshedInFrame = true;
        }
      }
      const active = cached!;
      if (active.snapshot.truncated) {
        frameMemo.set(agentId, null);
        return null;
      }
      const winnerFile = active.snapshot.byRoute.get(local.routeId);
      const route = winnerFile && sameFilePath(winnerFile, local.subFile) ? local.routeId : null;
      frameMemo.set(agentId, route);
      return route;
    };
  }

  return { forParentFrame };
}

/** Retire all parser-profile observations of a replaced file. */
function invalidateSessionHeader(file: string): void {
  for (const key of headerCache.keys()) {
    if (key.slice(key.indexOf('\0') + 1) === file) headerCache.delete(key);
  }
}
function clearSessionHeaders(): void { headerCache.clear(); }

export = {
  invalidateSessionHeader,
  clearSessionHeaders,
  discoverSessionCandidates,
  discoverHarnessSessions,
  findSessionCandidate,
  discoverSubsessionCandidates,
  inspectSubsessionExits,
  isValidTaskAgentId,
  buildAuthoritativeRouteSnapshot,
  createNestedSubsessionResolver,
  resolveNestedSubsessionRouteId,
  readSessionHeader,
  transcriptNamesAnotherSession,
  safeHeaderSessionId,
  DEFAULT_MAX_DEPTH,
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_ENTRIES,
};
