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

/** Realpath of the file, or of its nearest existing ancestor plus the rest (a fresh /new has no file yet). */
function canonicalPath(file: string): string {
  let head = path.resolve(file);
  const tail: string[] = [];
  for (;;) {
    try { return path.join(fs.realpathSync.native(head), ...tail); } catch {}
    const parent = path.dirname(head);
    if (parent === head) return path.resolve(file);
    tail.unshift(path.basename(head));
    head = parent;
  }
}
// Roots are few and stable; only an existing root's realpath is remembered.
const canonicalRoots = new Map<string, string>();
function canonicalRoot(root: string): string {
  const cached = canonicalRoots.get(root);
  if (cached) return cached;
  const canonical = canonicalPath(root);
  if (fs.existsSync(root)) canonicalRoots.set(root, canonical);
  return canonical;
}
const inside = (file: string, root: string) => file.startsWith(root + path.sep);

/**
 * Private when the path is inside the root lexically or canonically, so a
 * symlinked root or ancestor cannot move a file out of it. `canonical` lets a
 * caller checking several roots realpath the file once.
 */
function isPrivateSessionFile(descriptor: Pick<HarnessDescriptor, 'privateRootPath'> | null | undefined,
  file: string | null | undefined, canonical?: string): boolean {
  const root = privateRootFor(descriptor);
  if (!root || typeof file !== 'string' || !path.isAbsolute(file)) return false;
  return inside(path.resolve(file), path.resolve(root)) || inside(canonical ?? canonicalPath(file), canonicalRoot(root));
}

/**
 * The one privacy rule for a transcript path: a bridge may name any harness's
 * private root, so every root counts, and a path that cannot be placed (not an
 * absolute string) is private. No path at all proves nothing.
 */
function pathMayBePrivate(file: unknown, descriptors: Iterable<Pick<HarnessDescriptor, 'privateRootPath'>>): boolean {
  if (file == null) return false;
  if (typeof file !== 'string' || !path.isAbsolute(file)) return true;
  const canonical = canonicalPath(file);
  for (const descriptor of descriptors) if (isPrivateSessionFile(descriptor, file, canonical)) return true;
  return false;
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

export = { privateRootPath, privateRootFor, ensurePrivateRoot, isPrivateSessionFile, pathMayBePrivate, sessionRootsFor };
