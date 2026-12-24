#!/usr/bin/env node
// Generated edge from skills/pi-dish-vault/scripts/pi-dish-vault.ts; edit that source and run npm run build:edges.
'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
exports.SYNC_PROBE = exports.SEARCH_PREFIX = exports.PAIR_PROBE = exports.CHECK_PREFIX = exports.CREATE_PREFIX = exports.FIELDS = exports.ENVELOPE_PREFIX = void 0;
exports.validateIdentityName = validateIdentityName;
exports.resolveIdentityConfigHome = resolveIdentityConfigHome;
exports.normalizeOriginFlag = normalizeOriginFlag;
exports.parseRunArgs = parseRunArgs;
exports.encodeEnvelope = encodeEnvelope;
exports.parseCreateArgs = parseCreateArgs;
exports.encodeCreate = encodeCreate;
exports.decodeCreateReply = decodeCreateReply;
exports.aacInvocation = aacInvocation;
exports.decodeSearchReply = decodeSearchReply;
/**
 * Ask the operator for one Bitwarden item through Bitwarden Agent Access
 * (`aac`), approved from pi-dish. `run` wraps `aac run`: the hub's
 * pi-dish-vault-listener asks pi-dish for the decision, and on approval aac
 * injects the fields into one command's environment — never into our output.
 * The `--domain` query carries an envelope naming the item, fields, reason and
 * session, so the approval card can say who is asking and why.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const node_child_process_1 = require("node:child_process");
let core;
try {
    core = require(path.join(__dirname, '..', '..', 'lib', 'pi-dish-client.js'));
}
catch (e) {
    process.stderr.write(`pi-dish-vault: could not load the shared pi-dish client library (${e instanceof Error && e.message ? e.message : e}).\n`
        + 'Install the skills by symlinking the skill directories from the pi-dish repo '
        + '(run ./install.sh in the pi-dish checkout) so this script sits next to skills/lib/.\n');
    process.exit(1);
}
const fail = core.makeFail('pi-dish-vault');
exports.ENVELOPE_PREFIX = 'pidish-vault:v1:';
exports.FIELDS = ['username', 'password', 'totp', 'uri', 'notes'];
/** `field:<name>` requests a custom (text or hidden) field; the listener bundles those into `notes`. */
const CUSTOM_FIELD_RE = /^field:[^\u0000-\u001f\u007f]{1,128}$/;
const isField = (field) => exports.FIELDS.includes(field) || CUSTOM_FIELD_RE.test(field);
/** aac's slot that carries the custom-field bundle to the `__inject` step. */
const BUNDLE_ENV = 'PI_DISH_VAULT_BUNDLE';
const INJECT = '__inject';
const DEFAULT_TIMEOUT_SEC = 300;
const MAX_TIMEOUT_SEC = 600;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DEFAULT_LENGTH = 32;
const MIN_LENGTH = 16;
const MAX_LENGTH = 128;
const MAX_ORIGIN_CHARS = 256;
const IDENTITY_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const HELP = {
    run: `run — fetch one Bitwarden item, approved in pi-dish, into one command's environment.

Usage: run --item <id-or-name> --env VAR=field [--env ...] [--origin <origin>] [--identity <name>] [--reason <text>] [--timeout <secs>] -- <cmd> [args...]

Flags:
  --item NAME      Bitwarden item id or exact name
  --env VAR=FIELD  inject FIELD as $VAR; repeatable. FIELD is username, password, totp,
                   uri, notes, or field:<name> for a custom (text or hidden) field
  --origin ORIGIN  bare http(s)://host[:port] target origin for origin-checked policies
  --identity NAME  use an isolated aac XDG_CONFIG_HOME for this named identity
  --reason TEXT    one short, honest line shown on the approval card
  --timeout SECS   how long to wait for the decision (default ${DEFAULT_TIMEOUT_SEC}, max ${MAX_TIMEOUT_SEC})
  --session ID     this caller's session id, when discovery cannot infer it

Example:
  run --item fleet-sudo-desktop --env PW=password --reason "install rocprofiler" \\
    -- sh -c 'printf "%s\\n" "$PW" | sudo -S pacman -S --needed rocprofiler'
  run --item opencode-api-key --env KEY=field:api-key --reason "rotate the OpenCode key" -- ./rotate.sh`,
    search: `search — list vault items you may request: ids, kinds, names, URIs and the fields each
item has (field:<name> for custom fields), never values. No approval needed.

Usage: search [--identity <name>] [text...] [--json]

Without text, lists every requestable item (up to 100). Request an item by its id
with \`run --item <id>\`; names are not unique. A field the item lacks is refused.`,
    sync: `sync — ask the vault listener to run \`bw sync\`, so items the operator just added or
changed show up in search and requests. No approval needed.

Usage: sync [--identity <name>]

Fails while the vault is locked or Bitwarden is unreachable; the listener's window says which.`,
    create: `create — add one new login to the vault, approved in pi-dish. The listener generates the
password; it never passes through this host. The login lands in the listener's create folder.

Usage: create --name <name> [--username <user>] [--uri <url>] [--length <n>] [--identity <name>] [--reason <text>] [--timeout <secs>] [--json]

Flags:
  --name NAME      the new item's name; refused when a visible item already has it
  --username USER  login username (optional)
  --uri URL        login URI (optional)
  --length N       generated password length, ${MIN_LENGTH}-${MAX_LENGTH} (default ${DEFAULT_LENGTH})
  --identity NAME  use an isolated aac XDG_CONFIG_HOME for this named identity
  --reason TEXT    one short, honest line shown on the approval card
  --timeout SECS   how long to wait for the decision (default ${DEFAULT_TIMEOUT_SEC}, max ${MAX_TIMEOUT_SEC})
  --session ID     this caller's session id, when discovery cannot infer it

Prints the new item's id; use it with \`run --item <id> --env PW=password\` to set the
password where it is needed (that release is approved separately).`,
    pair: `pair — pair this host with the hub's vault listener (once per host).

Usage: pair [--identity <name>] <psk-token>

The operator prints a token with \`pair <host-name>\` in the listener's tmux window.`,
    status: `status — show whether aac is installed and which listener connections are cached.

Usage: status [--identity <name>]`,
};
function validateIdentityName(raw) {
    const name = raw.trim();
    if (!IDENTITY_NAME_RE.test(name) || name === '.' || name === '..' || name.includes('..')) {
        throw new Error('--identity must be 1-64 letters, digits, dots, dashes or underscores');
    }
    return name;
}
/** Resolves and creates (0700) the isolated XDG_CONFIG_HOME for a named aac identity. */
function resolveIdentityConfigHome(identity, env = process.env) {
    const valid = validateIdentityName(identity);
    const explicitHome = (env.PI_DISH_VAULT_IDENTITY_HOME || '').trim();
    const baseDir = (env.PI_DISH_VAULT_IDENTITIES_DIR || '').trim()
        || path.join(os.homedir(), '.pi', 'dish', 'vault', 'identities');
    const dir = explicitHome ? path.resolve(explicitHome) : path.join(path.resolve(baseDir), valid);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    return dir;
}
function aacEnvFor(identity) {
    if (!identity)
        return process.env;
    return { ...process.env, XDG_CONFIG_HOME: resolveIdentityConfigHome(identity, process.env) };
}
/** Validates a bare single-line http(s)://host[:port] origin (matching vault-approvals parseOrigin). */
function normalizeOriginFlag(raw) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > MAX_ORIGIN_CHARS || /[\u0000-\u0020\u007f]/.test(trimmed)) {
        throw new Error('--origin must be a bare http(s) origin (scheme://host[:port])');
    }
    if (!/^https?:\/\//i.test(trimmed) || trimmed.includes('?') || trimmed.includes('#')
        || trimmed.includes('@') || trimmed.includes('\\') || trimmed.includes('*') || /%2a/i.test(trimmed)) {
        throw new Error('--origin must be a bare http(s) origin (scheme://host[:port])');
    }
    let parsed;
    try {
        parsed = new URL(trimmed);
    }
    catch {
        throw new Error('--origin must be a bare http(s) origin (scheme://host[:port])');
    }
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
        || parsed.username || parsed.password || parsed.search || parsed.hash
        || parsed.pathname !== '/' || !parsed.hostname || parsed.hostname.includes('*') || parsed.origin === 'null') {
        throw new Error('--origin must be a bare http(s) origin (scheme://host[:port])');
    }
    const afterScheme = trimmed.slice(parsed.protocol.length + 2);
    if (afterScheme.includes('/')) {
        throw new Error('--origin must be a bare http(s) origin (scheme://host[:port])');
    }
    return parsed.origin;
}
/** `run` arguments; everything after `--` is the command. */
function parseRunArgs(argv) {
    const split = argv.indexOf('--');
    if (split < 0 || split === argv.length - 1)
        throw new Error('give the command after --');
    const flags = argv.slice(0, split);
    const args = {
        item: '', env: [], fields: [], origin: null, identity: null, reason: null,
        timeout: DEFAULT_TIMEOUT_SEC, command: argv.slice(split + 1),
    };
    for (let i = 0; i < flags.length; i++) {
        const flag = flags[i];
        const value = flags[i + 1];
        if (value === undefined)
            throw new Error(`${flag} needs a value`);
        i++;
        if (flag === '--item')
            args.item = value;
        else if (flag === '--origin')
            args.origin = normalizeOriginFlag(value);
        else if (flag === '--identity')
            args.identity = mergeIdentity(args.identity, validateIdentityName(value));
        else if (flag === '--reason')
            args.reason = value;
        else if (flag === '--session')
            args.session = value;
        else if (flag === '--timeout') {
            const seconds = Number(value);
            if (!Number.isInteger(seconds) || seconds < 10 || seconds > MAX_TIMEOUT_SEC)
                throw new Error(`--timeout must be 10-${MAX_TIMEOUT_SEC} seconds`);
            args.timeout = seconds;
        }
        else if (flag === '--env') {
            const split = value.indexOf('=');
            const name = split < 0 ? '' : value.slice(0, split);
            const field = split < 0 ? '' : value.slice(split + 1);
            if (!ENV_NAME_RE.test(name) || name === BUNDLE_ENV || !isField(field)) {
                throw new Error(`--env must be VAR=field with field one of ${exports.FIELDS.join(', ')}, field:<name>`);
            }
            args.env.push(value);
            if (!args.fields.includes(field))
                args.fields.push(field);
        }
        else
            throw new Error(`unknown option: ${flag}`);
    }
    if (!args.item.trim())
        throw new Error('--item is required');
    if (!args.env.length)
        throw new Error('at least one --env VAR=field is required');
    return args;
}
function encodeEnvelope(body) {
    const payload = { item: body.item, fields: body.fields, timeoutSec: body.timeoutSec };
    if (body.origin)
        payload.origin = body.origin;
    if (body.reason)
        payload.reason = body.reason;
    if (body.session)
        payload.session = body.session;
    return exports.ENVELOPE_PREFIX + Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}
function parseCreateArgs(argv) {
    const args = { name: '', username: null, uri: null, length: DEFAULT_LENGTH, identity: null, reason: null, timeout: DEFAULT_TIMEOUT_SEC, json: false };
    for (let i = 0; i < argv.length; i++) {
        const flag = argv[i];
        if (flag === '--json') {
            args.json = true;
            continue;
        }
        const value = argv[i + 1];
        if (value === undefined)
            throw new Error(`${flag} needs a value`);
        i++;
        if (flag === '--name')
            args.name = value.trim();
        else if (flag === '--username')
            args.username = value.trim() || null;
        else if (flag === '--uri')
            args.uri = value.trim() || null;
        else if (flag === '--identity')
            args.identity = mergeIdentity(args.identity, validateIdentityName(value));
        else if (flag === '--reason')
            args.reason = value.trim() || null;
        else if (flag === '--session')
            args.session = value;
        else if (flag === '--length') {
            const length = Number(value);
            if (!Number.isInteger(length) || length < MIN_LENGTH || length > MAX_LENGTH)
                throw new Error(`--length must be ${MIN_LENGTH}-${MAX_LENGTH}`);
            args.length = length;
        }
        else if (flag === '--timeout') {
            const seconds = Number(value);
            if (!Number.isInteger(seconds) || seconds < 10 || seconds > MAX_TIMEOUT_SEC)
                throw new Error(`--timeout must be 10-${MAX_TIMEOUT_SEC} seconds`);
            args.timeout = seconds;
        }
        else
            throw new Error(`unknown option: ${flag}`);
    }
    if (!args.name)
        throw new Error('--name is required');
    return args;
}
/** The listener answers `CREATE_PREFIX` + this payload: refusals and the new id travel as JSON in `notes`. */
exports.CREATE_PREFIX = 'pidish-vault:create:';
function encodeCreate(args) {
    const payload = { name: args.name, length: args.length, timeoutSec: args.timeoutSec };
    if (args.username)
        payload.username = args.username;
    if (args.uri)
        payload.uri = args.uri;
    if (args.reason)
        payload.reason = args.reason;
    if (args.session)
        payload.session = args.session;
    return exports.CREATE_PREFIX + Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}
/** The listener's verdict in an `aac --output json connect` reply. */
function decodeCreateReply(stdout) {
    const notes = core.record(core.record(JSON.parse(stdout)).credential ?? {}).notes;
    if (typeof notes !== 'string')
        throw new Error('the listener returned no result (is it up to date?)');
    const verdict = core.record(JSON.parse(notes));
    if (typeof verdict.error === 'string')
        throw new Error(verdict.error);
    if (typeof verdict.id !== 'string' || !verdict.id)
        throw new Error('the listener returned no item id');
    return { id: verdict.id, name: typeof verdict.name === 'string' ? verdict.name : '', folder: typeof verdict.folder === 'string' ? verdict.folder : '' };
}
/** This session as the approval card should show it; null when the CLI runs outside a pi-dish session. */
async function sessionClaim(explicit) {
    let found;
    try {
        found = core.discoverSessionWithSource(explicit);
    }
    catch {
        return null;
    }
    if (!found.id)
        return null;
    const nativeId = core.nativeSessionId(found.id) || String(found.id);
    const entry = core.registryEntries().find(candidate => core.registryRouteId(candidate) === found.id);
    let host = null;
    try {
        const { data } = await core.request(core.defaultBase(), '/api/host');
        const label = core.record(data ?? {}).label;
        host = typeof label === 'string' && label ? label : null;
    }
    catch { }
    let idPart;
    if (found.source === 'pid') {
        idPart = nativeId;
    }
    else {
        const short = core.stableSessionRef(nativeId);
        idPart = short.length > 8 ? short.slice(0, 8) : short;
    }
    return {
        ref: host ? `${host}/${idPart}` : idPart,
        name: typeof entry?.name === 'string' && entry.name ? entry.name : null,
        host,
    };
}
function aacArgv(argv) {
    const relay = process.env.PI_DISH_VAULT_RELAY_URL;
    return relay ? ['--relay-url', relay, ...argv] : [...argv];
}
const aacBin = () => process.env.AAC_BIN || 'aac';
/**
 * aac injects only its five built-in slots. With custom fields the listener
 * returns them (and notes, if asked) as one JSON bundle in `notes`; aac puts
 * that in BUNDLE_ENV for this script's `__inject` step, which sets the
 * requested variables and runs the command. Only names cross argv.
 */
function aacInvocation(args, self) {
    const bundled = args.env.filter(mapping => {
        const field = mapping.slice(mapping.indexOf('=') + 1);
        return field === 'notes' || field.startsWith('field:');
    });
    if (!bundled.some(mapping => mapping.includes('=field:')))
        return { env: args.env, command: args.command };
    const direct = args.env.filter(mapping => !bundled.includes(mapping));
    return {
        env: [...direct, `${BUNDLE_ENV}=notes`],
        command: [process.execPath, self, INJECT, JSON.stringify(bundled), '--', ...args.command],
    };
}
/** aac's exit code for a refused credential request; a command that exits 4 itself is indistinguishable. */
const AAC_REFUSED = 4;
/** The listener answers `CHECK_PREFIX` + the request payload itself, without approval: `{"ok":true}` or `{"error":"<why>"}`. */
exports.CHECK_PREFIX = 'pidish-vault:check:';
async function run(argv, globalIdentity) {
    const args = parseRunArgs(argv);
    const identity = mergeIdentity(globalIdentity, args.identity);
    const env = aacEnvFor(identity);
    const envelope = encodeEnvelope({
        item: args.item.trim(), fields: args.fields, origin: args.origin, reason: args.reason?.trim() || null,
        session: await sessionClaim(args.session), timeoutSec: args.timeout,
    });
    const invocation = aacInvocation(args, __filename);
    // aac logs its INFO status lines to stdout, mixed into the command's output; JSON mode logs only warnings.
    const aacArgs = aacArgv(['--output', 'json', 'run', '--domain', envelope, '--timeout', String(args.timeout),
        ...invocation.env.flatMap(mapping => ['--env', mapping]), '--', ...invocation.command]);
    process.stderr.write(`pi-dish-vault: requesting ${args.item}; approve it in pi-dish if asked\n`);
    const started = Date.now();
    const child = (0, node_child_process_1.spawn)(aacBin(), aacArgs, { stdio: 'inherit', env });
    for (const signal of ['SIGINT', 'SIGTERM'])
        process.on(signal, () => child.kill(signal));
    child.on('error', error => fail(`could not run ${aacBin()}: ${error.message} (install aac v0.11.0 or set AAC_BIN)`));
    child.on('exit', (code, signal) => {
        if (code === AAC_REFUSED)
            process.stderr.write(`pi-dish-vault: ${explainRefusal(envelope, args.timeout, (Date.now() - started) / 1000, env)}\n`);
        process.exit(signal ? 1 : code ?? 1);
    });
}
async function create(argv, globalIdentity) {
    const args = parseCreateArgs(argv);
    const identity = mergeIdentity(globalIdentity, args.identity);
    const env = aacEnvFor(identity);
    const probe = encodeCreate({ ...args, session: await sessionClaim(args.session), timeoutSec: args.timeout });
    process.stderr.write(`pi-dish-vault: waiting for approval to create ${args.name} in pi-dish (up to ${args.timeout}s)…\n`);
    const result = (0, node_child_process_1.spawnSync)(aacBin(), aacArgv(['--output', 'json', 'connect', '--domain', probe, '--timeout', String(args.timeout)]), { encoding: 'utf8', env });
    if (result.error)
        return fail(`could not run ${aacBin()}: ${result.error.message} (install aac v0.11.0 or set AAC_BIN)`);
    if (result.status === AAC_REFUSED)
        return fail(`not created: denied in pi-dish, or no decision within ${args.timeout}s`);
    if (result.status !== 0) {
        const detail = (result.stderr || result.stdout || '').trim().split('\n').pop() || 'no output';
        return fail(`create failed (exit ${result.status}): ${detail}`);
    }
    let created;
    try {
        created = decodeCreateReply(result.stdout);
    }
    catch (error) {
        return fail(`not created: ${core.errorMessage(error)}`);
    }
    if (args.json)
        return core.print(created, true);
    process.stdout.write(`${created.id}\t${created.name}\t${created.folder}\n`);
}
/** aac says only "Request denied"; ask the listener whether it refused the request before approval, and why. */
function explainRefusal(envelope, timeoutSec, elapsedSec, env) {
    const probe = exports.CHECK_PREFIX + envelope.slice(exports.ENVELOPE_PREFIX.length);
    const result = (0, node_child_process_1.spawnSync)(aacBin(), aacArgv(['--output', 'json', 'connect', '--domain', probe, '--timeout', '30']), { encoding: 'utf8', env });
    let verdict = {};
    try {
        const notes = core.record(core.record(JSON.parse(result.stdout)).credential ?? {}).notes;
        if (typeof notes === 'string')
            verdict = core.record(JSON.parse(notes));
    }
    catch { }
    if (typeof verdict.error === 'string')
        return `refused before approval: ${verdict.error}`;
    // The listener answers 5 s before the requester's own timeout.
    if (elapsedSec >= timeoutSec - 10)
        return `no decision in pi-dish within ${timeoutSec}s`;
    return 'denied in pi-dish, or approved but not released (the listener window says why), unless the command itself exited 4';
}
/** The `__inject` step aac runs: unpack BUNDLE_ENV into the requested variables, then run the command. */
function inject(argv) {
    const split = argv.indexOf('--');
    const mappings = JSON.parse(argv[0] ?? '[]');
    const command = argv.slice(split + 1);
    if (split !== 1 || !Array.isArray(mappings) || !command.length)
        return fail('internal: malformed inject step');
    const bundle = core.record(JSON.parse(process.env[BUNDLE_ENV] || '{}'));
    const custom = core.record(bundle.fields ?? {});
    const env = { ...process.env };
    delete env[BUNDLE_ENV];
    for (const mapping of mappings) {
        if (typeof mapping !== 'string')
            return fail('internal: malformed inject step');
        const at = mapping.indexOf('=');
        const name = mapping.slice(0, at), field = mapping.slice(at + 1);
        const value = field === 'notes' ? bundle.notes : custom[field.slice('field:'.length)];
        if (typeof value !== 'string')
            return fail(`the listener released no ${field} (is it up to date?)`);
        env[name] = value;
    }
    const child = (0, node_child_process_1.spawn)(command[0], command.slice(1), { stdio: 'inherit', env });
    for (const signal of ['SIGINT', 'SIGTERM'])
        process.on(signal, () => child.kill(signal));
    child.on('error', error => fail(`could not run ${command[0]}: ${error.message}`));
    child.on('exit', (code, signal) => process.exit(signal ? 1 : code ?? 1));
}
/** aac v0.11.0 pairs non-interactively only alongside a request; the listener answers this probe itself. */
exports.PAIR_PROBE = 'pidish-vault:pair';
/** Run aac, turning a spawn error or a non-zero status into one attributable line. */
function runAac(argv, verb, env = process.env) {
    const result = (0, node_child_process_1.spawnSync)(aacBin(), argv, { encoding: 'utf8', env });
    if (result.error) {
        fail(`could not run ${aacBin()}: ${result.error.message}`);
        return null;
    }
    if (result.status !== 0) {
        const detail = (result.stderr || result.stdout || '').trim().split('\n').pop() || 'no output';
        fail(`${verb} failed (exit ${result.status}): ${detail}`);
        return null;
    }
    return result.stdout;
}
function mergeIdentity(globalIdentity, localIdentity) {
    if (globalIdentity && localIdentity && globalIdentity !== localIdentity) {
        throw new Error('--identity cannot be specified with different values');
    }
    return localIdentity ?? globalIdentity;
}
function takeIdentityFlag(argv) {
    let identity = null;
    const rest = [];
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--identity') {
            const value = argv[i + 1];
            if (value === undefined)
                throw new Error('--identity needs a value');
            identity = mergeIdentity(identity, validateIdentityName(value));
            i++;
            continue;
        }
        rest.push(argv[i]);
    }
    return { identity, rest };
}
function pair(argv, globalIdentity) {
    const parsed = takeIdentityFlag(argv);
    const identity = mergeIdentity(globalIdentity, parsed.identity);
    const token = parsed.rest[0];
    if (!token || parsed.rest.length > 1)
        return fail('usage: pair [--identity <name>] <psk-token>');
    const paired = runAac(aacArgv(['connect', '--token', token, '--domain', exports.PAIR_PROBE, '--output', 'json', '--timeout', '30']), 'pairing', aacEnvFor(identity));
    if (paired === null)
        return;
    process.stdout.write('Paired with the vault listener. `status` lists the cached connection.\n');
}
/** The listener answers this probe itself with item metadata as JSON in `notes`. */
exports.SEARCH_PREFIX = 'pidish-vault:search:';
/** The listing carried in an `aac --output json connect` reply. */
function decodeSearchReply(stdout) {
    const notes = core.record(core.record(JSON.parse(stdout)).credential ?? {}).notes;
    if (typeof notes !== 'string')
        throw new Error('the listener returned no listing (is it up to date?)');
    const listing = core.record(JSON.parse(notes));
    const strings = (value) => Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : [];
    const results = Array.isArray(listing.results) ? listing.results.flatMap((entry) => {
        const row = core.record(entry ?? {});
        return typeof row.id === 'string' ? [{
                id: row.id, name: typeof row.name === 'string' ? row.name : '', kind: typeof row.kind === 'string' ? row.kind : '',
                uris: strings(row.uris), fields: strings(row.fields),
            }] : [];
    }) : [];
    return { results, truncated: listing.truncated === true };
}
function search(argv, globalIdentity) {
    const parsed = takeIdentityFlag(argv);
    const identity = mergeIdentity(globalIdentity, parsed.identity);
    const args = parsed.rest;
    const json = args.includes('--json');
    const text = args.filter(arg => arg !== '--json').join(' ').trim();
    const probe = exports.SEARCH_PREFIX + Buffer.from(text, 'utf8').toString('base64url');
    const reply = runAac(aacArgv(['--output', 'json', 'connect', '--domain', probe, '--timeout', '30']), 'search', aacEnvFor(identity));
    if (reply === null)
        return;
    const listing = decodeSearchReply(reply);
    if (json)
        return core.print(listing, true);
    for (const entry of listing.results) {
        process.stdout.write(`${entry.id}\t${entry.kind}\t${entry.name}\t${entry.uris.join(' ')}\n`);
        if (entry.fields.length)
            process.stdout.write(`  fields: ${entry.fields.join(', ')}\n`);
    }
    if (!listing.results.length)
        process.stdout.write('# No matching items.\n');
    if (listing.truncated)
        process.stdout.write('# More items match; narrow the search.\n');
}
/** The listener answers this probe itself: `bw sync`, then an empty credential. */
exports.SYNC_PROBE = 'pidish-vault:sync';
function sync(argv, globalIdentity) {
    const parsed = takeIdentityFlag(argv);
    const identity = mergeIdentity(globalIdentity, parsed.identity);
    if (parsed.rest.length)
        return fail(`unknown option: ${parsed.rest[0]}`);
    if (runAac(aacArgv(['--output', 'json', 'connect', '--domain', exports.SYNC_PROBE, '--timeout', '60']), 'sync', aacEnvFor(identity)) === null)
        return;
    process.stdout.write('Vault synced.\n');
}
function status(argv, globalIdentity) {
    const parsed = takeIdentityFlag(argv);
    const identity = mergeIdentity(globalIdentity, parsed.identity);
    if (parsed.rest.length)
        return fail(`unknown option: ${parsed.rest[0]}`);
    const result = (0, node_child_process_1.spawnSync)(aacBin(), ['connections', 'list'], { encoding: 'utf8', env: aacEnvFor(identity) });
    if (result.error)
        return fail(`aac is not installed (${result.error.message}); install aac v0.11.0 or set AAC_BIN`);
    process.stdout.write(result.stdout || '');
    if (result.status !== 0)
        process.stderr.write(result.stderr || '');
    process.exitCode = result.status ?? 1;
}
async function main() {
    const rawArgv = process.argv.slice(2);
    let globalIdentity = null;
    let offset = 0;
    try {
        while (offset < rawArgv.length && rawArgv[offset] === '--identity') {
            const value = rawArgv[offset + 1];
            if (value === undefined)
                throw new Error('--identity needs a value');
            globalIdentity = mergeIdentity(globalIdentity, validateIdentityName(value));
            offset += 2;
        }
    }
    catch (error) {
        fail(core.errorMessage(error));
        return;
    }
    const [command, ...rest] = rawArgv.slice(offset);
    if (!command || command === '--help' || command === '-h' || command === 'help') {
        const topic = command === 'help' ? rest[0] : undefined;
        if (topic && HELP[topic])
            return void process.stdout.write(HELP[topic] + '\n');
        return void process.stdout.write(`pi-dish-vault — Bitwarden items for agents, approved in pi-dish\n\nCommands:\n${Object.values(HELP).map(text => `  ${text.split('\n')[0]}`).join('\n')}\n\nRun \`help <command>\` for flags.\n`);
    }
    if (rest.includes('--help') && HELP[command] && !rest.includes('--'))
        return void process.stdout.write(HELP[command] + '\n');
    try {
        if (command === 'run')
            return await run(rest, globalIdentity);
        if (command === 'create')
            return await create(rest, globalIdentity);
        if (command === INJECT)
            return inject(rest);
        if (command === 'pair')
            return pair(rest, globalIdentity);
        if (command === 'search')
            return search(rest, globalIdentity);
        if (command === 'sync')
            return sync(rest, globalIdentity);
        if (command === 'status')
            return status(rest, globalIdentity);
        fail(`unknown command: ${command} (run --help for the command list)`);
    }
    catch (error) {
        fail(core.errorMessage(error));
    }
}
if (require.main === module)
    void main();
