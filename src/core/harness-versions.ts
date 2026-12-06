/**
 * Which harness versions pi-dish trusts. A version is verified when it is in
 * the static list the fixtures and captures were checked against, or when this
 * host has observed it complete a turn normally (or an operator, e.g. a fleet
 * smoke test, marked it). Unverified is a cosmetic notice only: a version that
 * really breaks the protocol fails its launch through the handshake checks.
 *
 * Observations live in `~/.pi/dish/harness-versions/observed.json`, a 0600
 * file in its own 0700 directory (the dish directory itself is often 0755),
 * replaced atomically.
 */
import fs = require('fs');
import path = require('path');
import { dishDir, replaceFileDurably } from './dish-store';
import { record } from './helper-values';

/** Versions the fake agents and protocol captures were verified against, per harness. */
export const STATIC_VERIFIED_VERSIONS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  agy: Object.freeze(['1.5.10', '1.5.13']),
});

/**
 * Extension UI status key carrying the notice. Browsers render it on the
 * harness chip; older browsers show it as an ordinary status line.
 */
export const HARNESS_VERSION_STATUS_KEY = 'harness-version';

/** Observed versions kept per harness, most recent first. */
const MAX_OBSERVED = 50;
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/;
const HARNESS_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export interface ObservedVersion { readonly version: string; readonly at: string; readonly via: string }

const storeDir = () => path.join(dishDir(), 'harness-versions');
const storeFile = () => path.join(storeDir(), 'observed.json');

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
  return entries(readHarnesses()[harness]);
}

export function harnessVersionVerified(harness: string, version: string): boolean {
  return (STATIC_VERIFIED_VERSIONS[harness] ?? []).includes(version)
    || persisted.has(`${storeFile()}\0${harness}\0${version}`)
    || observedHarnessVersions(harness).some(entry => entry.version === version);
}

/**
 * Records `version` of `harness` as seen working on this host. Returns false
 * when it was already known. `via` says who vouched: `turn` or `cli`.
 */
export function recordHarnessVersionOk(harness: string, version: string, via = 'turn'): boolean {
  if (!HARNESS_RE.test(harness) || !VERSION_RE.test(version)) throw new TypeError(`Invalid harness version: ${harness} ${version}`);
  const key = `${storeFile()}\0${harness}\0${version}`;
  if (persisted.has(key)) return false;
  if ((STATIC_VERIFIED_VERSIONS[harness] ?? []).includes(version)) { persisted.add(key); return false; }
  const harnesses = readHarnesses();
  const current = entries(harnesses[harness]);
  if (current.some(entry => entry.version === version)) { persisted.add(key); return false; }
  harnesses[harness] = [{ version, at: new Date().toISOString(), via }, ...current].slice(0, MAX_OBSERVED);
  fs.mkdirSync(storeDir(), { recursive: true, mode: 0o700 });
  replaceFileDurably(storeFile(), JSON.stringify({ version: 1, harnesses }, null, 2) + '\n');
  persisted.add(key);
  return true;
}

/** The notice for an unverified version, or null when there is nothing to say. */
export function unverifiedVersionNotice(harness: string, label: string, version: string | null): string | null {
  if (!version || harnessVersionVerified(harness, version)) return null;
  const tested = STATIC_VERIFIED_VERSIONS[harness] ?? [];
  return `${label} ${version} is unverified on this host${tested.length ? ` (tested with ${tested.join(', ')})` : ''}`
    + '; it is marked verified after its first normal turn';
}
