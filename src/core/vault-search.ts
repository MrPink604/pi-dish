/**
 * Runs the hub's own `pi-dish-vault search --json` CLI for item metadata only.
 * Never logs or returns `error.message` or `error.cmd` (they carry search text).
 */
import { execFile } from 'node:child_process';
import { VAULT_CUSTOM_FIELD_RE, VAULT_FIELDS, VAULT_ITEM_ID_RE } from './helper-refs';
import { runtimeResourcePath } from './runtime-resources';
import { asRecord } from './wire-protocol';

export interface VaultSearchItem {
  readonly id: string; readonly name: string; readonly kind: string; readonly uris: readonly string[]; readonly fields: readonly string[];
}
export interface VaultSearchReply { readonly results: readonly VaultSearchItem[]; readonly truncated: boolean }
export type VaultSearchResult = { readonly ok: true; readonly value: VaultSearchReply } | { readonly ok: false; readonly status: 429 | 502; readonly error: string };
export interface VaultSearchOptions {
  readonly scriptPath?: string; readonly timeoutMs?: number; readonly maxBuffer?: number; readonly env?: () => NodeJS.ProcessEnv;
}

const PASS_ENV = ['XDG_CONFIG_HOME', 'AAC_BIN', 'PI_DISH_VAULT_RELAY_URL'] as const;
const isVaultField = (value: unknown): value is string =>
  typeof value === 'string' && ((VAULT_FIELDS as readonly string[]).includes(value) || VAULT_CUSTOM_FIELD_RE.test(value));

export function decodeVaultSearchReply(stdout: string): VaultSearchReply | null {
  let parsed: unknown;
  try { parsed = JSON.parse(stdout); } catch { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray((parsed as Record<string, unknown>).results)) return null;
  const obj = parsed as Record<string, unknown>;
  const results: VaultSearchItem[] = [];
  for (const raw of obj.results as unknown[]) {
    const row = asRecord(raw);
    if (typeof row.id !== 'string' || !VAULT_ITEM_ID_RE.test(row.id)) continue;
    results.push({
      id: row.id, name: typeof row.name === 'string' ? row.name : '', kind: typeof row.kind === 'string' ? row.kind : '',
      uris: Array.isArray(row.uris) ? row.uris.filter((u): u is string => typeof u === 'string') : [],
      fields: Array.isArray(row.fields) ? row.fields.filter(isVaultField) : [],
    });
  }
  return { results, truncated: obj.truncated === true };
}

export function createVaultSearch(rootDirectory: string, options: VaultSearchOptions = {}): (text: string) => Promise<VaultSearchResult> {
  const scriptPath = options.scriptPath ?? runtimeResourcePath(rootDirectory, 'skills/pi-dish-vault/scripts/pi-dish-vault.js');
  const timeout = options.timeoutMs ?? 40_000, maxBuffer = options.maxBuffer ?? 1024 * 1024, getEnv = options.env ?? (() => process.env);
  let inFlight = false;
  return (text: string) => {
    if (inFlight) return Promise.resolve({ ok: false, status: 429, error: 'A vault search is already running' });
    inFlight = true;
    const src = getEnv(), env: NodeJS.ProcessEnv = { PATH: src.PATH || '', HOME: src.HOME || '', NO_COLOR: src.NO_COLOR || '1' };
    for (const key of PASS_ENV) if (src[key]) env[key] = src[key];
    return new Promise<VaultSearchResult>(resolve => {
      execFile(process.execPath, [scriptPath, 'search', '--json', ` ${text}`], { timeout, maxBuffer, encoding: 'utf8', env }, (error, stdout, stderr) => {
        inFlight = false;
        if (error) {
          const err = error as NodeJS.ErrnoException & { killed?: boolean; signal?: NodeJS.Signals | null };
          if (err.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && (err.killed || err.signal === 'SIGTERM' || err.code === 'ETIMEDOUT')) {
            console.error('[vault] search timed out'); return resolve({ ok: false, status: 502, error: 'search timed out' });
          }
          const code = typeof err.code === 'number' || typeof err.code === 'string' ? err.code : (err.signal ?? 'unknown');
          console.error(`[vault] search failed (exit ${code})`);
          const lines = (typeof stderr === 'string' ? stderr : '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
          return resolve({ ok: false, status: 502, error: lines.length ? lines[lines.length - 1]!.slice(0, 300) : 'Vault search failed' });
        }
        const decoded = decodeVaultSearchReply(stdout);
        if (!decoded) { console.error('[vault] search returned invalid JSON'); return resolve({ ok: false, status: 502, error: 'Vault search returned invalid JSON' }); }
        resolve({ ok: true, value: decoded });
      });
    });
  };
}
