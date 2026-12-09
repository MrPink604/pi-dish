import type { HarnessDescriptor, HarnessId } from './contracts';

import fs = require('fs');
import os = require('os');
import path = require('path');

/**
 * Private sessions live outside every fleet-backed-up path. The root follows
 * the XDG state convention and is resolved per call (tests swap HOME), never
 * captured at module load.
 */
function privateRootPath(harnessId: HarnessId, env: NodeJS.ProcessEnv = process.env): string {
  const stateHome = env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state');
  return path.join(stateHome, 'pi-dish', 'private-sessions', harnessId);
}

/** Null for harnesses without private-session support (prime today). */
function privateRootFor(descriptor: Pick<HarnessDescriptor, 'privateRootPath'> | null | undefined): string | null {
  return typeof descriptor?.privateRootPath === 'function' ? descriptor.privateRootPath() : null;
}

/** Create the root (0700) before a spawn writes into it. */
function ensurePrivateRoot(root: string): void {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  // mkdir's mode is filtered by the umask and ignored for an existing root.
  fs.chmodSync(root, 0o700);
}

/**
 * Realpath of the original spelling (the kernel follows a symlink before its
 * `..`, as the open will), or of its nearest existing ancestor plus the rest (a
 * fresh /new has no file yet). Null when a `..` would have to be folded lexically.
 */
function canonicalPath(file: string): string | null {
  let head = file;
  const tail: string[] = [];
  for (;;) {
    try { return path.join(fs.realpathSync.native(head), ...tail); } catch {}
    const parent = path.dirname(head), name = path.basename(head);
    if (parent === head || name === '..') return null;
    tail.unshift(name);
    head = parent;
  }
}
const inside = (file: string, root: string) => file.startsWith(root + path.sep);

/**
 * The one privacy rule for a transcript path, fixed for one operation (a
 * catalog build or an authorization): a bridge may name any harness's private
 * root, so every root counts; a path that cannot be placed (not an absolute
 * string) is private, and no path at all proves nothing. A path is private
 * inside a root lexically or physically, so a symlinked root, ancestor or `..`
 * cannot move it out. Only existing roots are resolved, once per snapshot: nothing
 * is physically under an absent root, and a retargeted link is seen by the next one.
 */
function privacySnapshot(descriptors: Iterable<Pick<HarnessDescriptor, 'privateRootPath'>>): (file: unknown) => boolean {
  const lexical: string[] = [], physical: string[] = [];
  for (const descriptor of descriptors) {
    const root = privateRootFor(descriptor);
    if (!root) continue;
    lexical.push(path.resolve(root));
    try { physical.push(fs.realpathSync.native(root)); } catch {}
  }
  const verdicts = new Map<string, boolean>();
  return file => {
    if (file == null) return false;
    if (typeof file !== 'string' || !path.isAbsolute(file)) return true;
    let verdict = verdicts.get(file);
    if (verdict === undefined) {
      const resolved = path.resolve(file);
      verdict = lexical.some(root => inside(resolved, root));
      if (!verdict && physical.length) {
        const canonical = canonicalPath(file);
        verdict = canonical === null || physical.some(root => inside(canonical, root));
      }
      verdicts.set(file, verdict);
    }
    return verdict;
  };
}

/** One-off check; an operation classifying several paths shares a `privacySnapshot`. */
function pathMayBePrivate(file: unknown, descriptors: Iterable<Pick<HarnessDescriptor, 'privateRootPath'>>): boolean {
  return privacySnapshot(descriptors)(file);
}

/**
 * pi's `--session-dir` for resuming `file`: its private root when the transcript is private. Without one, pi 1.8+
 * writes the session's /new, /fork and /clone into the ordinary store of its cwd, outside the private root.
 */
function privateSessionDirArgs(harnessId: HarnessId, file: string | undefined): string[] {
  if (file === undefined) return [];
  const root = privateRootPath(harnessId);
  return pathMayBePrivate(file, [{ privateRootPath: () => root }]) ? ['--session-dir', root] : [];
}

interface SessionRoot {
  readonly root: string;
  readonly singleWorkspace: boolean;
  readonly private: boolean;
}

/**
 * Every directory that can hold one harness's sessions, primary first. The
 * private root is a single flat workspace (`pi --session-dir` writes
 * `<ts>_<id>.jsonl`). A `roots` override suppresses the real private root
 * unless `privateRoots` names one, so fixtures never mix in real private sessions.
 */
function sessionRootsFor(descriptor: HarnessDescriptor,
  options: { roots?: Partial<Record<HarnessId, string>>; privateRoots?: Partial<Record<HarnessId, string>> } = {}): SessionRoot[] {
  const roots: SessionRoot[] = [];
  const override = options.roots?.[descriptor.id];
  roots.push({ root: override || descriptor.rootPath(), singleWorkspace: false, private: false });
  const privateRoot = options.privateRoots?.[descriptor.id] ?? (override ? null : privateRootFor(descriptor));
  if (privateRoot && privateRoot !== roots[0].root) {
    roots.push({ root: privateRoot, singleWorkspace: true, private: true });
  }
  return roots;
}

export = { privateRootPath, privateRootFor, ensurePrivateRoot, privacySnapshot, pathMayBePrivate, privateSessionDirArgs, sessionRootsFor };
