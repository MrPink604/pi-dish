/**
 * Which harness versions pi-dish trusts. A version is verified when it is in
 * the static list the fixtures and captures were checked against, or when this
 * host has observed it complete a turn normally (or an operator, e.g. a fleet
 * smoke test, marked it). Unverified is a cosmetic notice only: a version that
 * really breaks the protocol fails its launch through the handshake checks.
 *
 * Observations live in `~/.pi/dish/harness-versions/observed.json`, a 0600
 * file in its own 0700 directory (the dish directory itself is often 0755),
 * replaced atomically. Writers serialise on an O_EXCL `observed.json.lock`.
 */
import fs = require('fs');
import path = require('path');
import { setTimeout as sleep } from 'timers/promises';
import { dishDir, replaceFileDurably } from './dish-store';
import { record } from './helper-values';

/** Versions the fake agents and protocol captures were verified against, per harness. */
export const STATIC_VERIFIED_VERSIONS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  agy: Object.freeze(['1.5.10', '1.5.13']),
});

/** Own entries only: a harness named `constructor` has no static list. */
const staticVersions = (harness: string): readonly string[] =>
  Object.hasOwn(STATIC_VERIFIED_VERSIONS, harness) ? STATIC_VERIFIED_VERSIONS[harness]! : [];

/**
 * Extension UI status key carrying the notice. Browsers render it on the
 * harness chip; older browsers show it as an ordinary status line.
 */
export const HARNESS_VERSION_STATUS_KEY = 'harness-version';

/** Observed versions kept per harness, most recent first. */
const MAX_OBSERVED = 50;
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/;
const HARNESS_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** How long a writer waits for the lock, and when a held lock counts as abandoned. */
const LOCK_WAIT_MS = 2000;
const LOCK_STALE_MS = 10_000;

export interface ObservedVersion { readonly version: string; readonly at: string; readonly via: string }

const storeDir = () => path.join(dishDir(), 'harness-versions');
const storeFile = () => path.join(storeDir(), 'observed.json');
const lockFile = () => `${storeFile()}.lock`;

/** What this process already persisted, keyed by store file, harness and version. */
const persisted = new Set<string>();

/** The stored per-harness lists; an unreadable file reads as empty. */
function readHarnesses(): Record<string, unknown> {
  try {
    const data: unknown = JSON.parse(fs.readFileSync(storeFile(), 'utf8'));
    return record(data) && record(data.harnesses) ? { ...data.harnesses } : {};
  } catch { return {}; }
}

function entries(list: unknown): ObservedVersion[] {
  return Array.isArray(list) ? list.flatMap(entry => record(entry) && typeof entry.version === 'string' && VERSION_RE.test(entry.version)
    ? [{ version: entry.version, at: typeof entry.at === 'string' ? entry.at : '', via: typeof entry.via === 'string' ? entry.via : '' }]
    : []) : [];
}

export function observedHarnessVersions(harness: string): ObservedVersion[] {
  const harnesses = readHarnesses();
  return Object.hasOwn(harnesses, harness) ? entries(harnesses[harness]) : [];
}

export function harnessVersionVerified(harness: string, version: string): boolean {
  return staticVersions(harness).includes(version)
    || persisted.has(`${storeFile()}\0${harness}\0${version}`)
    || observedHarnessVersions(harness).some(entry => entry.version === version);
}

/** Takes the O_EXCL lock, breaking one older than LOCK_STALE_MS; false after LOCK_WAIT_MS. */
async function acquireLock(): Promise<boolean> {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lockFile(), 'wx', 0o600));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    try {
      if (Date.now() - fs.statSync(lockFile()).mtimeMs > LOCK_STALE_MS) { fs.unlinkSync(lockFile()); continue; }
    } catch { continue; }
    if (Date.now() >= deadline) return false;
    await sleep(20 + Math.random() * 30);
  }
}

/**
 * Records `version` of `harness` as seen working on this host: `added`,
 * `known` when it already was, or `busy` when another writer held the lock
 * past LOCK_WAIT_MS (logged; the next good turn records it). `via` says who
 * vouched: `turn` or `cli`.
 */
export async function recordHarnessVersionOk(harness: string, version: string, via = 'turn'): Promise<'added' | 'known' | 'busy'> {
  if (!HARNESS_RE.test(harness) || !VERSION_RE.test(version)) throw new TypeError(`Invalid harness version: ${harness} ${version}`);
  const key = `${storeFile()}\0${harness}\0${version}`;
  if (persisted.has(key)) return 'known';
  if (staticVersions(harness).includes(version)) { persisted.add(key); return 'known'; }
  fs.mkdirSync(storeDir(), { recursive: true, mode: 0o700 });
  if (!await acquireLock()) {
    console.error(`[pi-dish] harness version store is locked; ${harness} ${version} not recorded this time`);
    return 'busy';
  }
  try {
    const harnesses = readHarnesses();
    const current = Object.hasOwn(harnesses, harness) ? entries(harnesses[harness]) : [];
    if (!current.some(entry => entry.version === version)) {
      harnesses[harness] = [{ version, at: new Date().toISOString(), via }, ...current].slice(0, MAX_OBSERVED);
      replaceFileDurably(storeFile(), JSON.stringify({ version: 1, harnesses }, null, 2) + '\n');
      persisted.add(key);
      return 'added';
    }
  } finally {
    try { fs.unlinkSync(lockFile()); } catch {}
  }
  persisted.add(key);
  return 'known';
}

/** The notice for an unverified version, or null when there is nothing to say. */
export function unverifiedVersionNotice(harness: string, label: string, version: string | null): string | null {
  if (!version || harnessVersionVerified(harness, version)) return null;
  const tested = staticVersions(harness);
  return `${label} ${version} is unverified on this host${tested.length ? ` (tested with ${tested.join(', ')})` : ''}`
    + '; it is marked verified after its first normal turn';
}
