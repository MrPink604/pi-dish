'use strict';
/**
 * Shared plumbing for the vended pi-dish skill CLIs. install.sh symlinks each
 * skill directory into <agent dir>/skills/, and Node resolves requires through
 * the link's realpath, so a skill reaches this module as
 * `<skill>/../../lib/pi-dish-client.js`. Not a skill of its own.
 * Zero runtime dependencies, CommonJS, no server imports.
 */
import fs = require('node:fs');
import path = require('node:path');
import os = require('node:os');
import { execFileSync } from 'node:child_process';
import { resolveSessionRefAmong, stableSessionRef } from '../../src/core/helper-refs';
import { bashCallCommand } from '../../src/core/helper-bash-call';
import { turnEnd } from '../../src/core/session-api';


/** Consumed wire fields only. Unconsumed payloads remain opaque. */
export interface SessionFields {
  id?: unknown;
  name?: unknown;
  cwd?: unknown;
  model?: unknown;
  isActive?: unknown;
  turnInProgress?: unknown;
  compacting?: unknown;
  askPending?: unknown;
  subagentLive?: unknown;
  lastActivity?: unknown;
  searchScore?: unknown;
  matchCount?: unknown;
  snippets?: unknown;
}
export interface SessionRow extends SessionFields { id: string }
export interface SessionCatalog {
  active?: unknown;
  children?: unknown;
  previous?: unknown;
  indexing?: unknown;
  discoveryTruncated?: unknown;
}
export interface SearchResponse { results?: unknown; total?: unknown; indexing?: unknown }
export interface ResolveResponse { session?: unknown; ref?: unknown }
export interface TranscriptPayload {
  session?: unknown; messages?: unknown; totalMessages?: unknown;
  firstIndex?: unknown; lastIndex?: unknown; hasMore?: unknown;
}
interface TranscriptMessage {
  role?: unknown; timestamp?: unknown; toolName?: unknown; isError?: unknown;
  customType?: unknown; content?: unknown; errorMessage?: unknown;
}
interface TranscriptBlock {
  type?: unknown; text?: unknown; thinking?: unknown; name?: unknown; arguments?: unknown;
}
export interface FleetHost {
  name?: unknown;
  label?: unknown;
  hostId?: unknown;
  self?: unknown;
  reachable?: unknown;
  /** No answer yet, but not down either: check it before `reachable`, which is then false. */
  unconfirmed?: unknown;
  error?: unknown;
  capabilities?: unknown;
}
export interface RegistryEntry {
  sessionId: unknown;
  nativeSessionId?: unknown;
  harnessId?: unknown;
  sessionFile?: unknown;
  socketPath?: unknown;
  cwd?: unknown;
  name?: unknown;
  model?: unknown;
  pid?: unknown;
  updatedAt?: unknown;
  turnInProgress?: unknown;
  compacting?: unknown;
  wrapper?: unknown;
  tmux?: unknown;
}
export interface HttpResult { data: unknown; status: number }
export interface TextResult { text: string; status: number }
export interface RequestOptions extends Omit<RequestInit, 'headers'> {
  headers?: Record<string, string>;
}
export interface ParsedRef { hostPart: string | null; hostIdForm: boolean; id: string }
export interface ResolvedHost { host: unknown; entry: FleetHost | null }
export interface ResolvedSession {
  host: unknown;
  id: string;
  session: SessionRow;
  ref?: string | null;
}
export interface SearchBucket { host?: unknown; results?: readonly SessionRow[] | null }
export interface SearchRow { host: unknown; session: SessionRow }
/** `maxChars` caps the rendered text (null or absent: no cap), dropping the oldest messages first. */
export interface TranscriptOptions { host?: unknown; ref?: string; limit?: number; thinking?: boolean; maxChars?: number | null }

/** Preserve native property access: nullish receivers fail; field values stay unknown. */
export function record(value: unknown): Record<string, unknown> {
  if (value == null) throw new TypeError(`Cannot read properties of ${value}`);
  return Object(value);
}
export function errorMessage(value: unknown): string {
  return String(record(value ?? {}).message ?? value);
}
export function errorStatus(value: unknown): unknown { return record(value ?? {}).status; }
export function errorBody(value: unknown): Record<string, unknown> { return record(record(value ?? {}).body ?? {}); }
function isSessionRow(value: unknown): value is SessionRow {
  return typeof record(value ?? {}).id === 'string' && !!record(value ?? {}).id;
}
export function sessionRows(value: unknown): SessionRow[] {
  return Array.isArray(value) ? value.filter(isSessionRow) : [];
}
/** Wire arrays stay opaque until a particular operation consumes a row. */
export function wireArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
export function fleetHost(value: unknown): FleetHost {
  return record(value);
}
/** Check only when a caller actually invokes a string operation. */
export function stringValue(value: unknown, message: string): string {
  if (typeof value !== 'string') throw new TypeError(message);
  return value;
}
function isRegistryEntry(value: unknown): value is RegistryEntry {
  return !!record(value ?? {}).sessionId;
}
class HttpError extends Error {
  constructor(message: string, readonly status: number, readonly body: unknown) { super(message); }
}

/** `fail` bound to one CLI's name, so every error line is attributable. */
function makeFail(name: string) {
  return function fail(message: unknown) {
    process.stderr.write(`${name}: ${message}\n`);
    process.exitCode = 1;
  };
}

function print(value: unknown, json?: boolean) {
  process.stdout.write((typeof value === 'string' && !json ? value : JSON.stringify(value, null, 2)) + '\n');
}

export interface CommandLine {
  command: string;
  positional: string[];
  json: boolean;
  session?: string;
  url?: string;
  /** Command-specific value flags, keyed without their leading dashes. */
  values: Record<string, string | undefined>;
}

/**
 * Parse `<command> [args] [flags]`: `--json`, `--session` and `--url` are
 * common, `flags` adds command-specific value flags.
 */
function parseCommandLine(argv: readonly string[], fallback: string, flags: readonly string[] = []): CommandLine {
  const line: CommandLine = { command: argv[0] || fallback, positional: [], json: false, values: {} };
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') { line.json = true; continue; }
    if (!arg.startsWith('-')) { line.positional.push(arg); continue; }
    const name = arg.startsWith('--') ? arg.slice(2) : '';
    if (name !== 'session' && name !== 'url' && !flags.includes(name)) throw new Error(`unknown option: ${arg}`);
    if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`);
    const value = argv[++i];
    if (name === 'session') line.session = value;
    else if (name === 'url') line.url = value;
    else line.values[name] = value;
  }
  return line;
}

function parentPid(pid: number): number | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const match = stat.match(/^\d+ \([\s\S]*\) \S (\d+) /);
    return match ? Number(match[1]) : null;
  } catch {
    // macOS has no /proc; keep the same discovery contract via ps without
    // involving a shell. (The cwd fallback below still works if ps is absent.)
    try {
      const value = execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }).trim();
      return /^\d+$/.test(value) ? Number(value) : null;
    } catch {
      return null;
    }
  }
}

function ancestorPidDepths() {
  const result = new Map<number, number>();
  let pid: number | null = process.pid;
  let depth = 0;
  while (pid && !result.has(pid)) {
    result.set(pid, depth++);
    pid = parentPid(pid);
  }
  return result;
}

function isNestedSessionFile(entry: RegistryEntry): boolean {
  return typeof entry.sessionFile === 'string' && !!entry.sessionFile && !entry.sessionFile.includes('\0')
    && fs.existsSync(`${path.dirname(entry.sessionFile)}.jsonl`);
}

function pidAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return record(e).code === 'EPERM';
  }
}

function registryEntries(): RegistryEntry[] {
  const dir = path.join(os.homedir(), '.pi', 'dish', 'sessions');
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((name) => name.endsWith('.json')).flatMap((name) => {
    try {
      const entry: unknown = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (!isRegistryEntry(entry)) return [];
      // Mirror scanRegistry's liveness rules without its pruning: a dead
      // session must not win cwd fallback or inflate the live count.
      if (entry.socketPath && (typeof entry.socketPath !== 'string' || !fs.existsSync(entry.socketPath))) return [];
      if (typeof entry.pid === 'number' && Number.isInteger(entry.pid) && !pidAlive(entry.pid)) return [];
      return [entry];
    } catch {
      return [];
    }
  });
}

const harnessOf = (entry: RegistryEntry) => record(entry?.wrapper ?? {}).harnessId || entry?.harnessId || 'pi';

/** The id the HTTP routes speak for a registry entry (harness-qualified). */
function registryRouteId(entry: RegistryEntry): unknown {
  const harnessId = harnessOf(entry);
  const nativeSessionId = entry?.nativeSessionId || entry?.sessionId;
  if (harnessId === 'pi') return nativeSessionId;
  return '~sk1_' + Buffer.from(JSON.stringify([harnessId, nativeSessionId]), 'utf8').toString('base64url');
}

/** CLI harness inference intentionally accepts a missing native id. The
 * canonical reference decoder instead requires both tuple fields; keep this
 * policy separate so spawn can still inherit a known harness. */
function decodeRouteId(routeId: unknown) {
  const raw = String(routeId || '');
  if (!raw.startsWith('~sk1_')) return null;
  try {
    const tuple: unknown = JSON.parse(Buffer.from(raw.slice(5), 'base64url').toString('utf8'));
    if (!Array.isArray(tuple) || typeof tuple[0] !== 'string' || !tuple[0]) return null;
    return { harnessId: tuple[0], nativeSessionId: typeof tuple[1] === 'string' ? tuple[1] : null };
  } catch { return null; }
}

/**
 * The harness a route id belongs to: an encoded key names it, a bare id is a
 * legacy raw Pi id. `null` means the id cannot answer the question (a
 * truncated or malformed key), so callers must ask instead of guessing.
 */
function sessionHarnessId(routeId: unknown) {
  const raw = String(routeId || '');
  if (!raw) return null;
  if (!raw.startsWith('~sk1_')) return 'pi';
  return decodeRouteId(raw)?.harnessId || null;
}

/** The harness-native session id a route id carries (its own id, for Pi). */
function nativeSessionId(routeId: unknown) {
  const raw = String(routeId || '');
  if (!raw) return null;
  if (!raw.startsWith('~sk1_')) return raw;
  return decodeRouteId(raw)?.nativeSessionId || null;
}

export type SessionDiscoverySource = 'explicit' | 'env' | 'pid' | 'cwd';
export interface DiscoveredSession {
  id: unknown;
  source: SessionDiscoverySource;
}

/**
 * Identify the session this CLI is running inside together with how it was
 * discovered: explicit `--session` flag, `PI_DISH_SESSION_ID` env stamp,
 * process ancestry against the bridge registry, or a unique cwd match.
 */
function discoverSessionWithSource(explicit?: string, options: { noneMessage?: string } = {}): DiscoveredSession {
  if (explicit) return { id: explicit, source: 'explicit' };
  if (process.env.PI_DISH_SESSION_ID) return { id: process.env.PI_DISH_SESSION_ID, source: 'env' };
  const entries = registryEntries();
  const ancestors = ancestorPidDepths();
  const byPid = entries
    .filter((entry) => typeof entry.pid === 'number' && Number.isInteger(entry.pid) && ancestors.has(entry.pid))
    .filter((entry, _i, all) => harnessOf(entry) !== 'pi' || !all.some((other) => other.pid === entry.pid && harnessOf(other) !== 'pi'));
  if (byPid.length) {
    byPid.sort((a, b) => (ancestors.get(a.pid as number)! - ancestors.get(b.pid as number)!)
      || (Number(isNestedSessionFile(a)) - Number(isNestedSessionFile(b)))
      || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return { id: registryRouteId(byPid[0]), source: 'pid' };
  }
  const cwd = path.resolve(process.cwd());
  const byCwd = entries.filter((entry) => {
    // A bot runs nothing in a directory, so sharing one with it identifies nobody.
    if (!entry.cwd || entry.harnessId === 'bot') return false;
    // Let Node reject malformed cwd at this operation, preserving its native
    // error code/message without making cwd a registry-admission condition.
    const resolved: unknown = typeof entry.cwd === 'string'
      ? path.resolve(entry.cwd) : Reflect.apply(path.resolve, path, [entry.cwd]);
    return resolved === cwd;
  });
  if (byCwd.length === 1) return { id: registryRouteId(byCwd[0]), source: 'cwd' };
  if (!entries.length) throw new Error(options.noneMessage || 'no live pi-dish bridge sessions found');
  throw new Error(`could not identify this session; pass --session <id> (${entries.length} live sessions)`);
}

/**
 * Identify the session this CLI is running inside: explicit flag, env stamp,
 * then process ancestry against the bridge registry, then a unique cwd match.
 */
function discoverSession(explicit?: string, options: { noneMessage?: string } = {}): unknown {
  return discoverSessionWithSource(explicit, options).id;
}

/** Discovery that shrugs instead of throwing (publishing works without an id). */
function discoverSessionQuietly(explicit?: string) {
  try { return discoverSession(explicit) || null; } catch { return null; }
}

// One token for this server. A `/hosts/<name>` request is still a request to
// the local server: it attaches each peer's own credential when it proxies, so
// the CLI never holds per-host tokens.
const TOKEN = process.env.PI_DISH_TOKEN || '';

function defaultBase(explicit?: string) {
  return explicit || process.env.PI_DISH_URL || 'http://127.0.0.1:3333';
}

function authHeaders(extra?: Record<string, string>) {
  const headers = { ...(extra || {}) };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  return headers;
}

function httpError(status: number, data: unknown, statusText?: string) {
  return new HttpError(String(record(data ?? {}).error || `HTTP ${status}${statusText ? ` ${statusText}` : ''}`), status, data);
}

async function request(base: string, pathname: string, init: RequestOptions = {}): Promise<HttpResult> {
  const response = await fetch(new URL(pathname, base), { ...init, headers: authHeaders(init.headers) });
  let data: unknown;
  try { data = await response.json(); } catch (error) {
    if (init.signal?.aborted) throw init.signal.reason ?? error;
    data = null;
  }
  if (!response.ok) throw httpError(response.status, data);
  return { data, status: response.status };
}

/**
 * Text-mode fetch, for routes that answer markdown (the agent docs). A failing
 * response still gets its JSON error body parsed when it has one — the
 * with-body / bodiless distinction is how capability skew is detected.
 */
async function requestText(base: string, pathname: string, init: RequestOptions = {}): Promise<TextResult> {
  const response = await fetch(new URL(pathname, base), { ...init, headers: authHeaders(init.headers) });
  const text = await response.text();
  if (!response.ok) {
    let data: unknown = null;
    try { data = JSON.parse(text); } catch {}
    throw httpError(response.status, data && typeof data === 'object' ? data : null);
  }
  return { text, status: response.status };
}

// Cross-host reach is only a path prefix: the local server proxies every route
// under /hosts/<name>; no host means this server.
function hostPath(host: unknown, pathname: string) {
  return host ? `/hosts/${encodeURIComponent(String(host))}${pathname}` : pathname;
}

async function api(base: string, host: unknown, pathname: string, init?: RequestOptions): Promise<HttpResult> {
  try {
    return await request(base, hostPath(host, pathname), init);
  } catch (e) {
    // The proxy answers an unconfigured name with a bare 404 (the fleet map is
    // not a discovery surface), so confirm against the fleet before blaming it.
    if (host && errorStatus(e) === 404 && !errorBody(e).error) {
      const unknown = await unknownHostError(base, host);
      if (unknown) throw unknown;
    }
    throw e;
  }
}

async function unknownHostError(base: string, host: unknown) {
  const hosts = await fleetHosts(base);
  if (!hosts) return null;
  const names = hosts.map((entry) => fleetHost(entry).name).filter(Boolean);
  if (names.includes(host)) return null;
  const known = names.length ? names.join(', ') : 'no remotes configured';
  return new Error(`unknown host "${host}" (known: ${known}); run 'hosts' to list the fleet`);
}

function jsonInit(body: unknown, headers: Record<string, string> = {}): RequestOptions {
  return { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body || {}) };
}

// Memoized per process: ref resolution, capability gating and `--host`
// validation all want the same list, and a fleet probe is not free.
let fleetPromise: Promise<unknown[] | null> | null = null;
function fleetHosts(base: string, signal?: AbortSignal): Promise<unknown[] | null> {
  if (!fleetPromise) {
    fleetPromise = request(base, '/api/hosts', signal ? { signal } : undefined)
      .then(({ data }) => wireArray(record(data ?? {}).hosts))
      // A server too old (or too closed) to answer is not an error here: the
      // callers all degrade to capability-absent behaviour.
      .catch(() => null);
  }
  return fleetPromise;
}

/** Absent capability means unsupported — mixed-version fleets are the norm. */
function hostSupports(value: unknown, capability: string) {
  const entry: FleetHost = record(value ?? {});
  return !!(value && entry.capabilities && record(entry.capabilities)[capability]);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Parse a session ref: `[host/]id`, where a `<uuid>:<id>` head is the
 * machine-produced provenance form. Pure — the host part is only named here.
 */
function parseRef(raw: unknown): ParsedRef {
  const ref = String(raw ?? '').trim();
  if (!ref) throw new Error('a session ref is required');
  const slash = ref.indexOf('/');
  if (slash !== -1) {
    const hostPart = ref.slice(0, slash);
    const id = ref.slice(slash + 1);
    if (!hostPart) throw new Error(`invalid ref "${ref}": nothing before the "/" to name a host`);
    if (!id) throw new Error(`invalid ref "${ref}": nothing after the "/" to name a session`);
    return { hostPart, hostIdForm: false, id };
  }
  const colon = ref.indexOf(':');
  if (colon > 0) {
    const head = ref.slice(0, colon);
    const rest = ref.slice(colon + 1);
    // Provenance form. The id part is whole, never a prefix: this ref shape is
    // machine-produced, so a partial match would be a bug, not a shortcut.
    if (UUID_RE.test(head) && rest) return { hostPart: head, hostIdForm: true, id: rest };
  }
  return { hostPart: null, hostIdForm: false, id: ref };
}

/**
 * The calling session as `<hostId>:<sessionId>`, qualified with this machine's
 * persisted host id. Every server accepts that form, so the CLI need not know
 * whether its URL lands on its own host. Without a host id the id stays bare.
 */
function fleetCallerId(sessionId: unknown): string {
  const id = String(sessionId);
  if (parseRef(id).hostIdForm) return id;
  let hostId = '';
  try { hostId = fs.readFileSync(path.join(os.homedir(), '.pi', 'dish', 'host-id'), 'utf8').trim(); } catch {}
  return UUID_RE.test(hostId) ? `${hostId}:${id}` : id;
}

function hostLabelOf(value: unknown) {
  if (!value) return null;
  const entry = fleetHost(value);
  if (entry.self) return '(self)';
  return entry.name || entry.label || entry.hostId || null;
}

/**
 * Resolve a ref's host part against this server's fleet: remote name first,
 * then host uuid (exact or an unambiguous ≥8-char prefix), then label. `self`
 * and any match on this host's own entry mean local (no proxy prefix).
 */
async function resolveHostPart(base: string, hostPart: string | null): Promise<ResolvedHost> {
  if (!hostPart) return { host: null, entry: null };
  const hosts = await fleetHosts(base);
  if (hostPart.toLowerCase() === 'self') {
    const entry = hosts ? hosts.find((value) => fleetHost(value).self) : null;
    return { host: null, entry: entry ? fleetHost(entry) : null };
  }
  if (!hosts) {
    throw new Error(`cannot resolve host "${hostPart}": this server did not answer /api/hosts`);
  }
  const lower = hostPart.toLowerCase();
  let entry = hosts.find((value) => {
    const h = fleetHost(value);
    return h.name && h.name === hostPart;
  });
  if (!entry) entry = hosts.find((value) => {
    const h = fleetHost(value);
    return h.hostId && stringValue(h.hostId, 'h.hostId.toLowerCase is not a function').toLowerCase() === lower;
  });
  if (!entry && lower.length >= 8) {
    const prefixed = hosts.filter((value) => {
      const h = fleetHost(value);
      return h.hostId && stringValue(h.hostId, 'h.hostId.toLowerCase is not a function').toLowerCase().startsWith(lower);
    });
    if (prefixed.length === 1) entry = prefixed[0];
    else if (prefixed.length > 1) {
      throw new Error(`ambiguous host id prefix "${hostPart}" (${prefixed.map(hostLabelOf).join(', ')})`);
    }
  }
  if (!entry) entry = hosts.find((value) => {
    const h = fleetHost(value);
    return h.label && stringValue(h.label, 'h.label.toLowerCase is not a function').toLowerCase() === lower;
  });
  if (!entry) {
    const known = hosts.map((h) => hostLabelOf(h)).filter(Boolean).join(', ') || 'none';
    throw new Error(`unknown host "${hostPart}" (known: ${known}); run 'hosts' to list the fleet`);
  }
  const resolved = fleetHost(entry);
  return { host: resolved.self ? null : resolved.name, entry: resolved };
}

/** The fleet entry a `--host NAME` flag names, when the fleet is readable and that host has answered it. */
async function entryForHostName(base: string, host: unknown): Promise<FleetHost | null> {
  if (!host) {
    const hosts = await fleetHosts(base);
    const entry = hosts ? hosts.find((h) => fleetHost(h).self) : null;
    return entry ? fleetHost(entry) : null;
  }
  const hosts = await fleetHosts(base);
  const entry = hosts ? hosts.find((h) => fleetHost(h).name === host) : null;
  return entry && !fleetHost(entry).unconfirmed ? fleetHost(entry) : null;
}

function ambiguousRefError(ref: unknown, matches: readonly SessionRow[] | null | undefined) {
  const lines = (matches || []).map((m) => {
    const state = m.isActive ? 'active' : 'inactive';
    return `  ${m.id}\t${state}\t${m.name || 'Unnamed'}\t${m.cwd || ''}`;
  });
  return new Error(
    `ambiguous session id prefix "${ref}" — ${matches?.length || 0} sessions match; use a longer prefix or the full id:\n`
    + lines.join('\n'),
  );
}

function sessionCatalog(data: unknown) {
  const catalog: SessionCatalog = record(data ?? {});
  const list = [...sessionRows(catalog.active), ...sessionRows(catalog.previous)];
  const byId = new Map<string, SessionRow>();
  for (const session of list) if (session?.id && !byId.has(session.id)) byId.set(session.id, session);
  return byId;
}

/**
 * Resolve locally for hosts that predate /api/sessions/resolve or its ref
 * aliases: a short alias becomes the full route id the host does understand.
 */
async function resolveSessionClientSide(base: string, host: unknown, id: string, exactOnly?: boolean, init?: RequestOptions): Promise<SessionRow> {
  const { data } = await api(base, host, '/api/sessions', init);
  const catalog = [...sessionCatalog(data).values()];
  if (!exactOnly && String(id).length < 4) throw new Error('id prefix must be at least 4 characters');
  const { session, matches } = resolveSessionRefAmong(catalog, id, { exactOnly });
  if (session) return session;
  if (matches.length > 1) throw ambiguousRefError(id, matches);
  throw new Error(`Session not found: ${id}`);
}

/**
 * Resolve a ref to `{ host, id, session, ref }`. A full id resolves to
 * itself, so existing callers passing bare ids are unaffected; `ref` is the
 * short handle the owning host recommends for it, when it serves one. `live`
 * is for polling a full id: a live session is answered without a store walk.
 */
async function resolveSessionRef(base: string, rawRef: unknown, hostFlag?: string | null, init?: RequestOptions, live = false): Promise<ResolvedSession> {
  const ref = parseRef(rawRef);
  let host: unknown = hostFlag || null;
  let entry: FleetHost | null = null;

  if (ref.hostPart) {
    const resolved = await resolveHostPart(base, ref.hostPart);
    if (hostFlag) {
      const flagEntry = await entryForHostName(base, hostFlag);
      const flagHost = flagEntry && flagEntry.self ? null : hostFlag;
      if (flagHost !== resolved.host) {
        throw new Error(`ref "${rawRef}" names host "${ref.hostPart}" but --host ${hostFlag} was also given`);
      }
    }
    host = resolved.host;
    entry = resolved.entry;
  } else {
    // A --host name is deliberately *not* pre-validated here: an unknown one
    // still has to reach the proxy so the "unknown host" message comes from
    // the same place it always did.
    entry = await entryForHostName(base, host);
  }

  if (hostSupports(entry, 'resolve')) {
    try {
      const response = await api(base, host, `/api/sessions/resolve?id=${encodeURIComponent(ref.id)}${live ? '&live=1' : ''}`, init);
      const data: ResolveResponse = record(response.data ?? {});
      if (isSessionRow(data.session)) {
        // The provenance form is machine-produced and whole: the server's
        // prefix matching must not turn a stale recorded id into a
        // near-miss on some other session.
        if (ref.hostIdForm && data.session.id !== ref.id) throw new Error(`Session not found: ${ref.id}`);
        return { host, id: data.session.id, session: data.session, ref: typeof data.ref === 'string' ? data.ref : null };
      }
    } catch (e) {
      // A JSON error body is the host's own verdict — not found, or ambiguous.
      if (errorBody(e).error) {
        if (Array.isArray(errorBody(e).matches)) throw ambiguousRefError(ref.id, sessionRows(errorBody(e).matches));
        // …except a miss on a host whose resolver predates ref aliases, which
        // cannot expand a native id or uuid tail. Resolve it here instead.
        if (errorStatus(e) !== 404 || hostSupports(entry, 'refAliases')) throw e;
      }
      // A bodiless 404 is version skew, not a missing session: fall through.
      if (errorStatus(e) !== 404) throw e;
    }
  }
  const session = await resolveSessionClientSide(base, host, ref.id, ref.hostIdForm, init);
  return { host, id: session.id, session };
}

function activityMs(value: unknown) {
  if (value == null) return 0;
  if (typeof value === 'number') return value;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Merge per-host search results into one ranked list. The client is the
 * aggregator: there is no server-side merged endpoint, and there must not be
 * one. Rows are sorted by searchScore descending, then the unscored tail by
 * lastActivity descending.
 */
function mergeSearchResults(hostResults: readonly SearchBucket[] | null | undefined, limit?: number): SearchRow[] {
  const rows: SearchRow[] = [];
  for (const bucket of hostResults || []) {
    for (const session of bucket?.results || []) {
      if (session) rows.push({ host: bucket.host ?? null, session });
    }
  }
  rows.sort((a, b) => {
    const scoreA = typeof a.session.searchScore === 'number' && Number.isFinite(a.session.searchScore) ? a.session.searchScore : null;
    const scoreB = typeof b.session.searchScore === 'number' && Number.isFinite(b.session.searchScore) ? b.session.searchScore : null;
    if ((scoreA === null) !== (scoreB === null)) return scoreA === null ? 1 : -1;
    if (scoreA !== null && scoreB !== null && scoreA !== scoreB) return scoreB - scoreA;
    return activityMs(b.session.lastActivity) - activityMs(a.session.lastActivity);
  });
  const max = typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? limit : rows.length;
  return rows.slice(0, max);
}

// Same priority as the session index's tool-arg extraction: the args a coding
// session is recognised by come first, so a bulky `oldText` cannot crowd out
// the path it edits.
const TOOL_ARG_PRIORITY = new Set([
  'path', 'file_path', 'filename', 'file', 'cwd', 'command', 'cmd',
  'url', 'pattern', 'query',
]);

function oneLine(value: unknown) {
  return String(value).replace(/\s+/g, ' ').trim();
}

function clip(text: string, max: number) {
  return text.length > max ? text.slice(0, Math.max(0, max - 1)).trimEnd() + '…' : text;
}

function summarizeToolArgs(args: unknown, max = 120) {
  if (!args || typeof args !== 'object') return '';
  const first: string[] = [];
  const rest: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (value == null) continue;
    let text;
    if (typeof value === 'string') text = value;
    else if (typeof value === 'object') text = Array.isArray(value) ? `[${value.length} items]` : '{…}';
    else text = String(value);
    text = oneLine(text);
    if (!text) continue;
    (TOOL_ARG_PRIORITY.has(key) ? first : rest).push(`${key}=${text}`);
  }
  return clip(first.concat(rest).join(' '), max);
}

function truncateResult(text: unknown, maxLines = 8, maxChars = 600) {
  const source = String(text ?? '');
  const lines = source.split('\n');
  let body = lines.slice(0, maxLines).join('\n');
  let omitted = Math.max(0, lines.length - maxLines);
  if (body.length > maxChars) {
    const cut = body.slice(0, maxChars);
    omitted = Math.max(omitted, lines.length - cut.split('\n').length);
    body = cut.trimEnd() + '…';
  }
  return omitted > 0 ? `${body}\n… (+${omitted} more lines)` : body;
}

function shortId(id: unknown) {
  const value = String(id || '');
  return value.length > 12 ? value.slice(0, 12) : value;
}

function stamp(value: unknown) {
  if (value == null) return '';
  const ms = typeof value === 'number' ? value : Date.parse(String(value));
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + 'Z';
}

const ROLE_HEADINGS: Readonly<Record<string, string>> = {
  user: 'user',
  assistant: 'assistant',
  toolResult: 'tool result',
  branchSummary: 'branch summary',
  custom: 'custom',
};

/**
 * Render a /messages payload as readable markdown. Pure: everything it needs
 * is in `payload` (the resolved list entry merged with the route's own
 * `session`) and `options`.
 */
function renderTranscript(input: unknown, options: TranscriptOptions = {}) {
  const payload: TranscriptPayload = record(input ?? {});
  const session: SessionFields = record(payload.session ?? {});
  const messages: unknown[] = Array.isArray(payload.messages) ? payload.messages : [];
  const out = [];
  const name = session.name || 'Unnamed session';
  out.push(`# ${name} (${shortId(session.id)})`);
  if (options.host) out.push(`- host: ${options.host}`);
  out.push(`- id: ${session.id || ''}`);
  if (session.cwd) out.push(`- cwd: ${session.cwd}`);
  if (session.model) out.push(`- model: ${session.model}`);
  out.push(`- state: ${session.isActive ? 'active' : 'inactive'}`);
  if (session.lastActivity) out.push(`- last activity: ${stamp(session.lastActivity) || session.lastActivity}`);
  const total = payload?.totalMessages;
  if (Number.isFinite(total)) {
    const range = Number.isFinite(payload.firstIndex) && Number.isFinite(payload.lastIndex)
      ? ` (indexes ${payload.firstIndex}–${payload.lastIndex})` : '';
    out.push(`- messages: ${messages.length} of ${total}${range}`);
  }

  if (!messages.length) {
    out.push('', '_No messages in this window._');
    return out.join('\n') + '\n';
  }

  // One section per message, oldest first, so a cap can drop whole messages.
  const sections: string[] = [];
  for (const value of messages) {
    const message: TranscriptMessage = record(value);
    const heading = ROLE_HEADINGS[String(message.role)] || message.role || 'message';
    const when = stamp(message.timestamp);
    const extra = [];
    if (message.role === 'toolResult' && message.toolName) extra.push(message.toolName);
    if (message.isError) extra.push('error');
    if (message.role === 'custom' && message.customType) extra.push(message.customType);
    const suffix = extra.length ? ` [${extra.join(' · ')}]` : '';
    const section = [`## ${heading}${suffix}${when ? ` · ${when}` : ''}`];

    const body = [];
    const content: unknown[] = Array.isArray(message.content) ? message.content : [];
    for (const value of content) {
      if (!value || typeof value !== 'object') continue;
      const block: TranscriptBlock = record(value);
      if (block.type === 'text') {
        const text = String(block.text ?? '');
        if (message.role === 'toolResult') body.push(truncateResult(text));
        else if (text.trim()) body.push(text.replace(/\s+$/, ''));
      } else if (block.type === 'thinking' || block.type === 'redacted_thinking') {
        // Reasoning is verbose and rarely what a reader came for.
        if (!options.thinking) continue;
        const text = String(block.thinking ?? block.text ?? '');
        body.push(['<thinking>', text.replace(/\s+$/, ''), '</thinking>'].join('\n'));
      } else if (block.type === 'toolCall') {
        // Mirror the web summary for prime's kernel tool: bash('...') wraps
        // shell work; otherwise the first code line carries the intent.
        let args = summarizeToolArgs(block.arguments);
        const code = record(block.arguments ?? {}).code;
        if (block.name === 'ipython' && typeof code === 'string') {
          const inner = bashCallCommand(code) ?? code.split('\n')[0];
          args = oneLine(inner).slice(0, 120);
        }
        body.push(`⚙ ${block.name || 'tool'}${args ? `: ${args}` : ''}`);
      } else if (block.type === 'image') {
        body.push('[image]');
      }
    }
    if (message.errorMessage) body.push(`! ${oneLine(message.errorMessage)}`);
    section.push(body.length ? body.join('\n\n') : '_(no displayable content)_');
    sections.push(section.join('\n'));
  }

  // The newest messages are what a reader came for: past the cap, drop from
  // the oldest end, and clip a lone message that is still too long.
  let dropped = 0, clipped = 0;
  const maxChars = options.maxChars;
  if (maxChars && maxChars > 0) {
    const budget = maxChars - out.join('\n').length;
    let size = sections.reduce((sum, section) => sum + section.length + 2, 0);
    while (size > budget && sections.length - dropped > 1) size -= sections[dropped++].length + 2;
    const last = sections.length - 1;
    if (size > budget && dropped === last) {
      const keep = Math.max(200, budget - 2);
      clipped = sections[last].length - keep;
      if (clipped > 0) sections[last] = sections[last].slice(0, keep).trimEnd();
    }
  }
  for (const section of sections.slice(dropped)) out.push('', section);

  const ref = options.ref || session.id || '<ref>';
  const limit = options.limit || messages.length;
  if (clipped > 0) {
    out.push('', `— Message cut: ${clipped} more chars not shown (--max-chars ${maxChars}). Read it whole with: read ${ref} --max-chars 0`);
  }
  const first = typeof payload.firstIndex === 'number' && Number.isFinite(payload.firstIndex) ? payload.firstIndex : null;
  if (dropped > 0 && first !== null) {
    const older = first + dropped;
    out.push('', `— Cut to fit --max-chars ${maxChars}: the ${dropped} oldest message${dropped === 1 ? '' : 's'} of this window not shown; ${older} older message${older === 1 ? '' : 's'} in all. Page back with: read ${ref} --limit ${limit} --before ${older} (or --max-chars 0 for no cap)`);
  } else if (dropped > 0) {
    out.push('', `— Cut to fit --max-chars ${maxChars}: the ${dropped} oldest message${dropped === 1 ? '' : 's'} of this window not shown; --max-chars 0 for no cap.`);
  } else if (payload.hasMore && first !== null && first > 0) {
    out.push('', `— ${first} older message${first === 1 ? '' : 's'}. Page back with: read ${ref} --limit ${limit} --before ${first}`);
  }
  return out.join('\n') + '\n';
}

export {
  makeFail, print, parseCommandLine,
  registryEntries, registryRouteId, sessionHarnessId, nativeSessionId,
  discoverSession, discoverSessionWithSource, discoverSessionQuietly, fleetCallerId,
  TOKEN, defaultBase, request, requestText, hostPath, api, jsonInit,
  fleetHosts, hostSupports, parseRef, resolveHostPart, entryForHostName, resolveSessionRef,
  resolveSessionClientSide, stableSessionRef,
  mergeSearchResults, renderTranscript, turnEnd,
};
