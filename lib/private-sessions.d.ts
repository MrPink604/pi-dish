// Generated from src/core/private-sessions.ts; edit that source and run npm run build:core.
import type { HarnessDescriptor, HarnessId } from './contracts';
/**
 * Private sessions live outside every fleet-backed-up path. The root follows
 * the XDG state convention and is resolved per call (tests swap HOME), never
 * captured at module load.
 */
declare function privateRootPath(harnessId: HarnessId, env?: NodeJS.ProcessEnv): string;
/** Null for harnesses without private-session support (prime today). */
declare function privateRootFor(descriptor: Pick<HarnessDescriptor, 'privateRootPath'> | null | undefined): string | null;
/** Create the root (0700) before a spawn writes into it. */
declare function ensurePrivateRoot(root: string): void;
/**
 * The one privacy rule for a transcript path, fixed for one operation (a
 * catalog build or an authorization): a bridge may name any harness's private
 * root, so every root counts; a path that cannot be placed (not an absolute
 * string) is private, and no path at all proves nothing. A path is private
 * inside a root lexically or physically, so a symlinked root, ancestor or `..`
 * cannot move it out. Only existing roots are resolved, once per snapshot: nothing
 * is physically under an absent root, and a retargeted link is seen by the next one.
 */
declare function privacySnapshot(descriptors: Iterable<Pick<HarnessDescriptor, 'privateRootPath'>>): (file: unknown) => boolean;
/** One-off check; an operation classifying several paths shares a `privacySnapshot`. */
declare function pathMayBePrivate(file: unknown, descriptors: Iterable<Pick<HarnessDescriptor, 'privateRootPath'>>): boolean;
/**
 * A transcript to resume: its canonical path (the writer's identity) and the private root its new sessions belong
 * in, or null. Privacy is decided on the path as named, before canonicalizing it, against every registered private
 * root: a symlink in a private root may lead out of it, and a transcript may sit in another harness's root. pi 1.8+
 * writes /new, /fork and /clone of a session resumed without `--session-dir` into the ordinary store of its cwd.
 * Throws when the path does not resolve.
 */
declare function resumeTarget(descriptor: Pick<HarnessDescriptor, 'privateRootPath'>, file: string, descriptors: Iterable<Pick<HarnessDescriptor, 'privateRootPath'>>): {
    file: string;
    sessionDir: string | null;
};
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
declare function sessionRootsFor(descriptor: HarnessDescriptor, options?: {
    roots?: Partial<Record<HarnessId, string>>;
    privateRoots?: Partial<Record<HarnessId, string>>;
}): SessionRoot[];
declare const _default: {
    privateRootPath: typeof privateRootPath;
    privateRootFor: typeof privateRootFor;
    ensurePrivateRoot: typeof ensurePrivateRoot;
    privacySnapshot: typeof privacySnapshot;
    pathMayBePrivate: typeof pathMayBePrivate;
    resumeTarget: typeof resumeTarget;
    sessionRootsFor: typeof sessionRootsFor;
};
export = _default;
