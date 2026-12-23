// Generated from src/core/session-launch.ts; edit that source and run npm run build:core.
"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.LaunchError = void 0;
exports.cleanupProcesses = cleanupProcesses;
exports.createSessionLaunch = createSessionLaunch;
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const promises_1 = require("timers/promises");
const util_1 = require("util");
const harness_launch_spec_1 = require("./harness-launch-spec");
const rpc_session_1 = require("./rpc-session");
const bridge_session_1 = require("./bridge-session");
const prime_daemon_1 = require("./prime-daemon");
const private_sessions_1 = require("./private-sessions");
const session_ownership_1 = require("./session-ownership");
const process_identity_1 = require("./process-identity");
const helper_models_1 = require("./helper-models");
const dish_store_1 = require("./dish-store");
const helper_values_1 = require("./helper-values");
const http_boundary_1 = require("./http-boundary");
const agy_start_log_1 = require("./agy-start-log");
const hostIdentity = require("./host-identity");
const cu_agent_leases_1 = require("./cu-agent-leases");
const tmux = __importStar(require("./tmux"));
class LaunchError extends Error {
    status;
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}
exports.LaunchError = LaunchError;
/**
 * Expands `~` and requires an existing directory. A missing cwd otherwise surfaces
 * from child_process as `spawn <cmd> ENOENT`, which reads as a missing binary.
 */
function checkedLaunchCwd(cwd) {
    if (typeof cwd !== 'string' || !cwd)
        return cwd;
    const resolved = cwd.startsWith('~') ? path.join(process.env.HOME, cwd.slice(1).replace(/^\//, '')) : cwd;
    let stat;
    try {
        stat = fs.statSync(resolved);
    }
    catch (error) {
        const code = error.code;
        if (code === 'ENOENT' || code === 'ENOTDIR')
            throw new LaunchError(`cwd ${resolved} does not exist on ${hostIdentity.getHostLabel()}`, 400);
        throw new LaunchError(`cannot inspect cwd ${resolved} on ${hostIdentity.getHostLabel()}: ${code ?? (0, http_boundary_1.errorMessage)(error)}`, 400);
    }
    if (!stat.isDirectory())
        throw new LaunchError(`cwd ${resolved} is not a directory on ${hostIdentity.getHostLabel()}`, 400);
    return resolved;
}
class BridgeSocketConfigError extends LaunchError {
    constructor(message) {
        super(`Invalid pi-dish bridge socket configuration: ${message}`, 500);
    }
}
/** Spawn-registration poll bounds; see the interval rule in performTmuxLaunch. */
const REGISTRY_POLL_MIN_MS = 20;
const REGISTRY_POLL_MAX_MS = 300;
const PANE_EXIT_POLL_MS = 250;
/**
 * A launch whose command died before registering. The message (returned to the
 * client) carries the pane's last output; logs see only the exit classification.
 */
class HarnessStartupExitError extends LaunchError {
    /** What server logs get (see `logSafeErrorMessage`): never the captured output. */
    logSummary;
    constructor(label, exit, detail = null) {
        const output = exit.state === 'dead' ? exit.output : '';
        const status = exit.state !== 'dead' ? ''
            : exit.status !== null ? ` with status ${exit.status}` : exit.signal ? ` on signal ${exit.signal}` : '';
        const sqliteBusy = /SQLITE_BUSY|database is locked/i.test(output);
        const summary = `${label} exited${status} during startup, before registering with pi-dish.`;
        let message = summary + (output ? ` Last output:\n${output}` : ' Its terminal output was not captured.');
        if (sqliteBusy) {
            message += `\n${label} could not lock one of its SQLite databases: another process holds a write lock on it, `
                + 'so relaunching fails the same way until that process commits or exits.';
        }
        if (detail)
            message += `\n${detail}`;
        super(message, 500);
        this.name = 'HarnessStartupExitError';
        this.logSummary = `${summary}${sqliteBusy ? ' (SQLite database locked)' : output ? ' (output returned to client)' : ''}`;
    }
    [util_1.inspect.custom]() {
        return `${this.name}: ${this.logSummary}`;
    }
}
const MAX_BRIDGE_SOCKET_PATH_BYTES = 103;
const BRIDGE_SOCKET_BASENAME = `${'0'.repeat(24)}.sock`;
const RESERVED_CU_BROKER_ENV_KEYS = [
    'CU_BROKER_SESSION_SECRET',
    'CU_BROKER_CLAIM_NONCE',
    'CU_BROKER_CLAIM_FILE',
    'CU_BROKER_SESSION_ID',
    'CU_BROKER_LABEL',
    'CU_BROKER_MCP_TOKEN',
    'CU_BROKER_AGENT_SOCKET',
    'CU_BROKER_CONTROL_SOCKET',
    'CU_BROKER_SOCKET',
    'CU_BROKER_AUTO_ACQUIRE',
    'CU_BROKER_TTL_SEC',
    'CU_BROKER_HEARTBEAT_SEC',
    'CU_BROKER_CLAIM_WAIT_MS',
    'CU_BROKER_HTTP_TIMEOUT_MS',
    'CU_BROKER_MCP_ENTRYPOINT',
    'CU_BROKER_EVENT_HISTORY_SIZE',
];
const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ENV_ASSIGNMENT_RE = /^([A-Za-z_][A-Za-z0-9_]*)=/;
async function collectInheritedCuBrokerEnvKeys(socket, tmuxSession) {
    const keys = new Set(RESERVED_CU_BROKER_ENV_KEYS);
    for (const key of Object.keys(process.env)) {
        if (key.startsWith('CU_BROKER_') && ENV_VAR_NAME_RE.test(key)) {
            keys.add(key);
        }
    }
    for (const key of await tmux.environmentNamesWithPrefix(socket, 'CU_BROKER_', tmuxSession)) {
        keys.add(key);
    }
    return [...keys].sort();
}
/**
 * Strip reserved `CU_BROKER_*` assignments from both the tmux `-e` env map and
 * any leading launch command / `env` wrappers before applying the managed
 * `env -u ... <allowlist>` prefix.
 */
function stripReservedCuBrokerEnv(env, command) {
    for (const key of Object.keys(env)) {
        if (key.startsWith('CU_BROKER_'))
            delete env[key];
    }
    let start = 0;
    while (start < command.length) {
        const word = command[start];
        const match = typeof word === 'string' ? ENV_ASSIGNMENT_RE.exec(word) : null;
        if (match && match[1].startsWith('CU_BROKER_')) {
            start++;
            continue;
        }
        break;
    }
    let trimmed = command.slice(start);
    while (trimmed.length >= 2 && (trimmed[0] === 'env' || trimmed[0] === '/usr/bin/env' || trimmed[0] === '/bin/env')) {
        const keptArgs = [];
        let idx = 1;
        let stoppedAtDoubleDash = false;
        while (idx < trimmed.length) {
            const token = trimmed[idx];
            if (typeof token !== 'string')
                break;
            if (token === '--') {
                stoppedAtDoubleDash = true;
                idx++;
                break;
            }
            if (token === '-u' || token === '--unset') {
                const next = trimmed[idx + 1];
                if (typeof next === 'string') {
                    if (!next.startsWith('CU_BROKER_'))
                        keptArgs.push(token, next);
                    idx += 2;
                    continue;
                }
                keptArgs.push(token);
                idx++;
                continue;
            }
            if (token.startsWith('--unset=')) {
                if (!token.slice('--unset='.length).startsWith('CU_BROKER_'))
                    keptArgs.push(token);
                idx++;
                continue;
            }
            if (token.startsWith('-')) {
                keptArgs.push(token);
                idx++;
                continue;
            }
            const match = ENV_ASSIGNMENT_RE.exec(token);
            if (match) {
                if (!match[1].startsWith('CU_BROKER_'))
                    keptArgs.push(token);
                idx++;
                continue;
            }
            break;
        }
        const rest = trimmed.slice(idx);
        if (!keptArgs.length && !stoppedAtDoubleDash && rest.length) {
            trimmed = rest;
            continue;
        }
        trimmed = [trimmed[0], ...keptArgs, ...(stoppedAtDoubleDash ? ['--'] : []), ...rest];
        break;
    }
    return trimmed;
}
function forbidden(error) {
    if (error instanceof session_ownership_1.LifecycleInterruption)
        return { kind: 'interrupted', error, status: (0, http_boundary_1.errorStatus)(error, 500) };
    return { kind: 'fallback-forbidden', error, status: (0, http_boundary_1.errorStatus)(error, 500) };
}
function unclassifiedTmuxFailure(descriptor, error, expectedTmuxServer) {
    if (error instanceof BridgeSocketConfigError || error instanceof session_ownership_1.LifecycleInterruption
        || error instanceof tmux.TmuxServerLostError || error instanceof cu_agent_leases_1.CuSeatBusyError
        || error instanceof cu_agent_leases_1.CuBrokerUnavailableError || error instanceof cu_agent_leases_1.CuTransferUnavailableError
        || expectedTmuxServer)
        return forbidden(error);
    // Only an unclassified launch exception permits the headless RPC fallback.
    return { kind: descriptor.rpcFallback ? 'fallback-permitted' : 'fallback-forbidden', error, status: (0, http_boundary_1.errorStatus)(error, 500) };
}
function findSessionBySpawnToken(token, harnessId) {
    let files;
    try {
        files = fs.readdirSync(bridge_session_1.REGISTRY_DIR);
    }
    catch {
        return null;
    }
    let found = null;
    for (const name of files) {
        if (!name.endsWith('.json'))
            continue;
        try {
            const entry = JSON.parse(fs.readFileSync(path.join(bridge_session_1.REGISTRY_DIR, name), 'utf8'));
            const identity = (0, session_ownership_1.registryIdentity)(entry);
            if (!(0, helper_values_1.record)(entry) || entry.spawnToken !== token || !identity || identity.harnessId !== harnessId)
                continue;
            if (!(0, bridge_session_1.validRegistryClaimShape)(entry))
                continue;
            if (found)
                return { kind: 'conflict' };
            found = { entry, identity };
        }
        catch { }
    }
    return found ? { kind: 'single', registration: found } : null;
}
function validateBridgeSocketConfig(env) {
    const override = env.PI_DISH_SOCKET_DIR || null;
    if (override && !path.isAbsolute(override)) {
        throw new BridgeSocketConfigError('PI_DISH_SOCKET_DIR must be an absolute path');
    }
    const socketDir = override ? path.resolve(override) : path.join(env.HOME || os.homedir(), '.pi', 'dish', 'sockets');
    const socketPath = path.join(socketDir, BRIDGE_SOCKET_BASENAME);
    const bytes = Buffer.byteLength(socketPath);
    if (bytes > MAX_BRIDGE_SOCKET_PATH_BYTES) {
        const action = override
            ? 'Set PI_DISH_SOCKET_DIR to a shorter absolute directory.'
            : 'Set PI_DISH_SOCKET_DIR to a short absolute directory.';
        throw new BridgeSocketConfigError(`Unix socket path is ${bytes} bytes (maximum ${MAX_BRIDGE_SOCKET_PATH_BYTES}): ${socketPath}. ${action}`);
    }
    if (!fs.existsSync(socketDir))
        return;
    let stat;
    try {
        stat = fs.statSync(socketDir);
    }
    catch (error) {
        throw new BridgeSocketConfigError(`cannot inspect ${socketDir}: ${(0, http_boundary_1.errorMessage)(error)}`);
    }
    if (!stat.isDirectory()) {
        throw new BridgeSocketConfigError(`${override ? 'PI_DISH_SOCKET_DIR' : 'default socket path'} is not a directory: ${socketDir}`);
    }
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
        throw new BridgeSocketConfigError(`${socketDir} is owned by uid ${stat.uid}, expected uid ${process.getuid()}`);
    }
    const mode = stat.mode & 0o777;
    if (mode === 0o700)
        return;
    if (override) {
        throw new BridgeSocketConfigError(`${socketDir} has mode ${mode.toString(8).padStart(4, '0')}, expected 0700. Choose or create a private PI_DISH_SOCKET_DIR; pi-dish will not change an existing override directory's permissions.`);
    }
    if (typeof process.getuid !== 'function') {
        throw new BridgeSocketConfigError(`cannot verify ownership before repairing the default socket directory ${socketDir} from mode ${mode.toString(8).padStart(4, '0')} to 0700`);
    }
    try {
        fs.chmodSync(socketDir, 0o700);
    }
    catch (error) {
        throw new BridgeSocketConfigError(`cannot repair the owned default socket directory ${socketDir} to mode 0700: ${(0, http_boundary_1.errorMessage)(error)}`);
    }
}
function materializeLaunchWrapper(descriptor, token) {
    if (descriptor.spawnTokenMode !== 'wrapper')
        return null;
    if (!descriptor.wrapperEntrypoint) {
        throw new BridgeSocketConfigError(`${descriptor.label} uses wrapper token injection without a wrapper entrypoint`);
    }
    const dir = path.join((0, dish_store_1.dishDir)(), 'launch-wrappers');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = fs.statSync(dir);
    if (!stat.isDirectory() || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
        throw new BridgeSocketConfigError(`launch wrapper directory is not owned by this user: ${dir}`);
    }
    if ((stat.mode & 0o777) !== 0o700)
        fs.chmodSync(dir, 0o700);
    // The path rides in the harness argv, which any local user can read: name it by its own nonce, never the token.
    const wrapperPath = path.join(dir, `${descriptor.id}-${crypto.randomBytes(16).toString('hex')}.ts`);
    // OMP rewrites bare host imports only in this wrapper's tree, so the imports must live here.
    // Each binding is a positional createHarnessBridge argument after the token; undefined when absent.
    const hostModules = descriptor.wrapperHostPackage ? [
        `(await import(${JSON.stringify(descriptor.wrapperHostPackage)})).AgentSession`,
        ...(descriptor.wrapperHostModules ?? []).map(specifier => `await import(${JSON.stringify(specifier)})`),
    ] : [];
    const hostImport = hostModules.flatMap((expression, index) => [`let host${index};`, `try { host${index} = ${expression}; } catch {}`]);
    if (hostImport.length)
        hostImport.push('');
    const hostArgs = hostModules.map((_expression, index) => `, host${index}`).join('');
    const source = [
        '// Generated by pi-dish; retained for resident harness reload/recovery.',
        `import { createHarnessBridge } from ${JSON.stringify(descriptor.wrapperEntrypoint)};`,
        ...hostImport,
        `export default createHarnessBridge(${JSON.stringify(token)}${hostArgs});`,
        '',
    ].join('\n');
    fs.writeFileSync(wrapperPath, source, { mode: 0o600, flag: 'wx' });
    return wrapperPath;
}
function injectLaunchWrapper(descriptor, args, wrapperPath) {
    if (!wrapperPath)
        return args;
    const index = descriptor.wrapperEntrypoint === null ? -1 : args.indexOf(descriptor.wrapperEntrypoint);
    if (index < 0)
        throw new BridgeSocketConfigError(`${descriptor.label} launch args do not contain its wrapper entrypoint`);
    const injected = [...args];
    injected[index] = wrapperPath;
    return injected;
}
function discoveryBridgeInstalled(descriptor, env) {
    if (!descriptor.wrapperEntrypoint || typeof descriptor.discoveryExtensionsDir !== 'function')
        return false;
    const bridgeDir = path.dirname(descriptor.wrapperEntrypoint);
    try {
        const installed = fs.realpathSync(path.join(descriptor.discoveryExtensionsDir(env), path.basename(bridgeDir)));
        return installed === fs.realpathSync(bridgeDir);
    }
    catch {
        return false;
    }
}
function stripLaunchWrapperArgs(descriptor, args) {
    const index = descriptor.wrapperEntrypoint === null ? -1 : args.indexOf(descriptor.wrapperEntrypoint);
    const flag = args[index - 1];
    if (index < 1 || typeof flag !== 'string' || !flag.startsWith('-')) {
        throw new BridgeSocketConfigError(`${descriptor.label} launch args do not contain its wrapper entrypoint flag`);
    }
    return [...args.slice(0, index - 1), ...args.slice(index + 1)];
}
function cleanupProcesses(error) {
    if (!(0, helper_values_1.record)(error) || !Array.isArray(error.remainingProcesses))
        return null;
    return error.remainingProcesses.filter((value) => (0, helper_values_1.record)(value) && typeof value.pid === 'number' && typeof value.startTime === 'string');
}
/** realpath equality; never a bare prefix match. */
function samePath(left, right) {
    if (typeof left !== 'string' || !left || typeof right !== 'string' || !right)
        return false;
    try {
        return fs.realpathSync(left) === fs.realpathSync(right);
    }
    catch {
        return path.resolve(left) === path.resolve(right);
    }
}
function launchResumeFile(args) {
    for (let index = 0; index < args.length; index++) {
        const word = args[index];
        if (typeof word !== 'string')
            continue;
        if (word === '--resume')
            return typeof args[index + 1] === 'string' && args[index + 1] ? String(args[index + 1]) : null;
        if (word.startsWith('--resume='))
            return word.slice('--resume='.length) || null;
    }
    return null;
}
function hasDaemonSocketArg(argv) {
    return argv.some(word => typeof word === 'string' && (word === '--daemon-socket' || word.startsWith('--daemon-socket=')));
}
/** Resume matches the transcript; a new session is the single new root in the launch cwd. */
async function waitForPrimeRoot(daemon, { cwd, resumeFile, snapshot, timeout, shouldAbort }) {
    const deadline = Date.now() + timeout;
    for (;;) {
        if (shouldAbort?.())
            return null;
        const roots = await daemon.refresh();
        const matches = roots.filter(session => resumeFile
            ? samePath(session.summary.sessionFile, resumeFile)
            : !snapshot.has(session.activeSessionId) && samePath(session.summary.cwd, cwd));
        if (matches.length === 1)
            return { kind: 'single', summary: matches[0].summary };
        if (matches.length > 1)
            return { kind: 'ambiguous', count: matches.length };
        if (shouldAbort?.() || Date.now() >= deadline)
            return null;
        await (0, promises_1.setTimeout)(Math.min(200, Math.max(1, deadline - Date.now())));
    }
}
function sanitizeTmuxSessionName(rawName) {
    if (!rawName)
        return null;
    const sanitized = String(rawName).replace(/[.:\s]+/g, '-').replace(/[^a-zA-Z0-9_-]+/g, '').slice(0, 48);
    return sanitized || null;
}
async function generateHeadlessSessionName(socket, descriptor, preferredName) {
    const base = sanitizeTmuxSessionName(preferredName) || `${descriptor.id}-${crypto.randomBytes(4).toString('hex')}`;
    let candidate = base;
    let counter = 1;
    while (await tmux.hasSession(socket, candidate))
        candidate = `${base}-${counter++}`;
    return candidate;
}
function pilotModel(value) {
    return (0, helper_values_1.record)(value) && typeof value.id === 'string' && typeof value.provider === 'string'
        && (value.selector == null || typeof value.selector === 'string')
        && (value.thinking == null || (Array.isArray(value.thinking) && value.thinking.every(level => typeof level === 'string')));
}
function rpcModelRef(value) {
    if (typeof value === 'string')
        return (0, helper_models_1.formatModelRef)(value);
    if (!(0, helper_values_1.record)(value))
        return null;
    return (0, helper_models_1.formatModelRef)({
        provider: value.provider ? String(value.provider) : undefined,
        id: value.id ? String(value.id) : undefined,
        modelId: value.modelId ? String(value.modelId) : undefined,
    });
}
function createSessionLaunch(observations) {
    let headlessTmuxBroken = false;
    let headlessSpawnChain = Promise.resolve();
    function headlessTmuxEnabled(descriptor) {
        const mode = process.env.PI_DISH_HEADLESS || '';
        if (mode === 'rpc' && descriptor.rpcFallback)
            return false;
        if (!tmux.isTmuxAvailable())
            return false;
        if (!descriptor.rpcFallback)
            return true;
        if (mode === 'tmux')
            return true;
        if (headlessTmuxBroken)
            return false;
        const home = os.homedir();
        return fs.existsSync(path.join(home, '.pi', 'agent', 'extensions', 'pi-dish-bridge'));
    }
    // Serialized so new-session identification never races another root pi-dish is starting.
    let primeLaunchChain = Promise.resolve();
    function withPrimeLaunch(action) {
        const run = primeLaunchChain.then(action, action);
        primeLaunchChain = run.then(() => { }, () => { });
        return run;
    }
    async function performTmuxLaunch(options) {
        if (options.descriptor.liveTransport !== 'prime-daemon')
            return runTmuxLaunch(options, null);
        const daemon = (0, prime_daemon_1.getPrimeDaemon)();
        return withPrimeLaunch(() => runTmuxLaunch(options, { daemon, snapshot: new Set() }));
    }
    async function runTmuxLaunch({ descriptor, target, args, cwd, name, hidden, knownSessionId = null, restartPane = null, expectedTmuxServer = null, cuSlice2, cuBindTransfer = false, env: overrides }, prime) {
        if (!tmux.isTmuxAvailable())
            throw new LaunchError('tmux is not available on this host', 400);
        const socket = target.socket;
        if (!tmux.isSocketAllowed(socket))
            throw new LaunchError('Invalid tmux socket', 400);
        if (!restartPane && !target.tmuxSession && !target.newTmuxSession) {
            throw new LaunchError('target needs tmuxSession or newTmuxSession', 400);
        }
        const spec = (0, harness_launch_spec_1.harnessLaunchSpec)(descriptor);
        const env = { ...spec.env };
        // A persistent tmux server may carry stale HOME/socket settings; command
        // assignments win, including an explicitly empty socket override.
        if (!Object.hasOwn(env, 'HOME'))
            env.HOME = os.homedir();
        if (overrides)
            Object.assign(env, overrides);
        if (process.env.PI_DISH_URL)
            env.PI_DISH_URL = process.env.PI_DISH_URL;
        const launchCwd = cwd ? String(cwd) : env.HOME;
        let spawnToken = '';
        let wrapperPath = null;
        let agyStartLog = null;
        let command;
        if (prime) {
            // Prime's TUI is a daemon client (no wrapper or spawn token); the explicit
            // socket keeps pi-dish on the same daemon as its client.
            command = [...spec.argv, ...(hasDaemonSocketArg(spec.argv) ? args : ['--daemon-socket', prime.daemon.socketPath, ...args])];
            for (const session of await prime.daemon.refresh())
                prime.snapshot.add(session.activeSessionId);
        }
        else {
            if (!Object.hasOwn(env, 'PI_DISH_SOCKET_DIR'))
                env.PI_DISH_SOCKET_DIR = process.env.PI_DISH_SOCKET_DIR || '';
            validateBridgeSocketConfig(env);
            spawnToken = crypto.randomBytes(16).toString('hex');
            env.PI_DISH_SPAWN_TOKEN = spawnToken;
            const discoveryInstalled = discoveryBridgeInstalled(descriptor, { ...process.env, ...env });
            wrapperPath = discoveryInstalled ? null : materializeLaunchWrapper(descriptor, spawnToken);
            // A launch that sets its own agent directory (bot sign-in, into the relay's) must not keep a configured profile's:
            // pi applies `--agent-dir` over PI_CODING_AGENT_DIR, and the last one it is given. The configured command loses its
            // own `--agent-dir` words and the relay's goes last, among the arguments a wrapper forwards to pi (in
            // `sh -c 'exec pi "$@"' --` the `--` is the shell's $0, not pi's option terminator).
            const agentDir = descriptor.id === 'pi' ? overrides?.PI_CODING_AGENT_DIR : undefined;
            const baseArgv = agentDir ? spec.argv.filter((arg, i) => arg !== '--agent-dir' && spec.argv[i - 1] !== '--agent-dir') : spec.argv;
            command = [...(descriptor.launchCommand ? descriptor.launchCommand() : baseArgv),
                ...(discoveryInstalled
                    ? stripLaunchWrapperArgs(descriptor, args)
                    : injectLaunchWrapper(descriptor, args, wrapperPath)),
                ...(agentDir ? ['--agent-dir', agentDir] : [])];
            // A relay hosts the bridge in this pane and spawns the harness itself, so
            // it needs the configured command, which its own env cannot imply.
            const configuredCommand = descriptor.commandEnv ? process.env[descriptor.commandEnv] : undefined;
            if (descriptor.launchCommand && descriptor.commandEnv && configuredCommand) {
                env[descriptor.commandEnv] = configuredCommand;
            }
            if (descriptor.id === 'agy') {
                for (const key of ['PI_DISH_AGY_AUTONOMOUS_IDLE_MS', 'PI_DISH_AGY_UNFINISHED_IDLE_MS', 'PI_DISH_AGY_BRAIN_DIR']) {
                    if (!Object.hasOwn(env, key) && process.env[key])
                        env[key] = process.env[key];
                }
                agyStartLog = (0, agy_start_log_1.newAgyStartLogPath)();
                env[agy_start_log_1.AGY_START_LOG_ENV] = agyStartLog;
            }
            // The tmux server keeps the environment it started with, so credentials and config scope added to pi-dish's own
            // environment later (an auth broker, its token, PI_CONFIG_FILES) reach a new OMP pane only through its env file.
            if (descriptor.id === 'omp') {
                for (const [key, value] of Object.entries(process.env)) {
                    if ((key === 'PI_CONFIG_FILES' || key.startsWith('OMP_AUTH_BROKER_')) && value && !Object.hasOwn(env, key))
                        env[key] = value;
                }
            }
        }
        let cuLeaseHandle = null;
        let cuLeaseAttached = false;
        let respawnBeforeAction = restartPane?.beforeAction;
        let respawnTmuxSession = target.tmuxSession;
        // P1-1: Never probe/mint CU leases on a legacy `restartPane` path (guard has
        // not run yet), and honor any pre-probed `cuSlice2` decision without re-probing.
        if (descriptor.id === 'omp' && observations.cuLeases?.configured() && cuSlice2 !== false) {
            if (restartPane && cuBindTransfer && observations.cuLeases.prepareTransfer) {
                // P1-1: Run pane-process identity check and beforeAction guard BEFORE staging
                // a bind_transfer claim, then pass the sync finalCheck into tmux.respawnPane.
                if (restartPane.paneProcess) {
                    const currentPaneProcess = await tmux.paneProcessIdentity(socket, restartPane.paneId);
                    if (!(0, session_ownership_1.sameProcessIdentity)(currentPaneProcess, restartPane.paneProcess)) {
                        throw new LaunchError('The tmux pane process changed before restart', 409);
                    }
                }
                const finalCheck = restartPane.beforeAction ? await restartPane.beforeAction() : null;
                finalCheck?.();
                respawnBeforeAction = finalCheck ? () => finalCheck : null;
                if (!respawnTmuxSession) {
                    respawnTmuxSession = (await tmux.paneLocation(socket, restartPane.paneId).catch(() => null))?.tmuxSession ?? null;
                }
                const expectedPid = restartPane.paneProcess && Number.isInteger(Number(restartPane.paneProcess.pid))
                    ? Number(restartPane.paneProcess.pid)
                    : null;
                const expectedPidStartTime = restartPane.paneProcess?.startTime !== undefined && restartPane.paneProcess?.startTime !== null
                    ? String(restartPane.paneProcess.startTime)
                    : null;
                cuLeaseHandle = await observations.cuLeases.prepareTransfer({
                    sessionId: restartPane.sessionId,
                    expectedPid,
                    expectedPidStartTime,
                });
                if (!cuLeaseHandle) {
                    throw new cu_agent_leases_1.CuTransferUnavailableError();
                }
            }
            else if (!restartPane) {
                cuLeaseHandle = await observations.cuLeases.prepareSpawn({
                    knownSessionId: knownSessionId ?? null,
                    ...(cuSlice2 !== undefined ? { assumeSlice2: cuSlice2 } : {}),
                });
            }
        }
        try {
            if (cuLeaseHandle) {
                // P1-10 (+ Fleet addendum):
                // 1. Strip reserved CU_BROKER_* assignments from `env` (so nothing enters
                //    the pane environment or leaks into sibling windows) and from the launch command.
                // 2. Unset EVERY inherited CU_BROKER_* variable FIRST by prefix (from
                //    process.env, tmux server/session env, and the full reserved baseline
                //    including CU_BROKER_AGENT_SOCKET).
                // 3. THEN set the managed allowlist (CU_BROKER_SESSION_ID,
                //    CU_BROKER_CLAIM_FILE, CU_BROKER_LABEL) so omp keeps the fresh managed
                //    CU_BROKER_SESSION_ID (needed by Fleet's future reclaim).
                // `env` execs the target in place, preserving the pane's exact (pid, pidStartTime).
                const sanitizedCommand = stripReservedCuBrokerEnv(env, command);
                const unsetKeys = await collectInheritedCuBrokerEnvKeys(socket, respawnTmuxSession);
                const unsetArgs = unsetKeys.flatMap(key => ['-u', key]);
                const allowlistPairs = [
                    `CU_BROKER_SESSION_ID=${cuLeaseHandle.env.CU_BROKER_SESSION_ID}`,
                    `CU_BROKER_CLAIM_FILE=${cuLeaseHandle.env.CU_BROKER_CLAIM_FILE}`,
                    `CU_BROKER_LABEL=${cuLeaseHandle.env.CU_BROKER_LABEL}`,
                ];
                command = ['env', ...unsetArgs, ...allowlistPairs, ...sanitizedCommand];
            }
            let paneId;
            let restartedPaneProcess = null;
            try {
                if (restartPane) {
                    paneId = restartPane.paneId;
                    await tmux.respawnPane({
                        socket, paneId, cwd: launchCwd, command, env,
                        expectedProcess: restartPane.paneProcess,
                        beforeAction: respawnBeforeAction,
                    });
                    if (descriptor.closeMode === 'owned-agent')
                        restartedPaneProcess = await tmux.paneProcessIdentity(socket, paneId);
                    if (restartPane.registry)
                        (0, bridge_session_1.pruneRegisteredSession)(restartPane.registry);
                    tmux.removeSpawn(restartPane.sessionId, restartPane.spawn);
                }
                else {
                    ({ paneId } = await tmux.spawnInTmux({
                        socket,
                        tmuxSession: target.tmuxSession,
                        newTmuxSessionName: target.newTmuxSession,
                        windowName: name || target.windowName || null,
                        cwd: launchCwd,
                        command,
                        env,
                        expectedServer: expectedTmuxServer,
                    }));
                }
            }
            catch (error) {
                if (error instanceof session_ownership_1.LifecycleInterruption || error instanceof tmux.TmuxServerLostError)
                    throw error;
                const action = restartPane ? 'restart tmux pane' : 'open tmux window';
                throw new LaunchError(`Failed to ${action}: ${(0, http_boundary_1.errorMessage)(error)}`, 500);
            }
            // Keep a pane whose command dies before registering, so its error can be shown.
            const paneHold = prime ? 'none' : await tmux.holdPaneOnExit(socket, paneId);
            const heldOnExit = paneHold !== 'none';
            const spawnedServerProcess = await tmux.serverIdentity(socket);
            const spawnedPaneProcess = await tmux.paneProcessIdentity(socket, paneId);
            // Bind the CU agent lease promptly to the omp pane's (pid, pidStartTime)
            // right after spawnInTmux (never waiting for bridge registration)
            // so cua-driver-mcp's claim handoff resolves immediately.
            if (cuLeaseHandle && observations.cuLeases) {
                try {
                    await observations.cuLeases.bindSpawnedProcess(cuLeaseHandle, spawnedPaneProcess);
                }
                catch (bindError) {
                    const cleanupTimeoutMs = 3000;
                    const knownProcesses = spawnedPaneProcess ? [spawnedPaneProcess] : [];
                    try {
                        await tmux.killPaneAndWait(socket, paneId, {
                            timeout: cleanupTimeoutMs,
                            knownProcesses,
                            expectedServer: spawnedServerProcess,
                            expectedPaneProcess: spawnedPaneProcess,
                        });
                    }
                    catch (cleanupError) {
                        const error = new LaunchError(`${(0, http_boundary_1.errorMessage)(bindError)}, and tmux cleanup failed: ${(0, http_boundary_1.errorMessage)(cleanupError)}`, 500);
                        return {
                            kind: 'cleanup-incomplete',
                            error,
                            status: 500,
                            cleanup: {
                                socket,
                                paneId,
                                knownProcesses: cleanupProcesses(cleanupError) ?? knownProcesses,
                                timeout: cleanupTimeoutMs,
                                serverProcess: spawnedServerProcess,
                                paneProcess: spawnedPaneProcess,
                            },
                        };
                    }
                    throw bindError;
                }
            }
            const timeoutMs = Number(process.env.PI_DISH_SPAWN_TIMEOUT_MS) || 30000;
            const timeoutLabel = timeoutMs < 1000 ? `${timeoutMs}ms` : `${Math.round(timeoutMs / 1000)}s`;
            const deadline = Date.now() + timeoutMs;
            const timeoutReason = prime
                ? `${descriptor.label} did not appear in its daemon roster within ${timeoutLabel}`
                : `${descriptor.label} did not register within ${timeoutLabel}`;
            const resumeFile = prime ? launchResumeFile(args) : null;
            let registrationError = null;
            let serverLostError = null;
            let startupExit = null;
            const verifyExpectedServer = async () => {
                if (!expectedTmuxServer)
                    return;
                if (!(0, process_identity_1.processIdentityAlive)(expectedTmuxServer) || !(0, session_ownership_1.sameProcessIdentity)(await tmux.serverIdentity(socket), expectedTmuxServer)) {
                    throw new tmux.TmuxServerLostError(`expected tmux server pid ${expectedTmuxServer.pid} is no longer running`, false);
                }
            };
            const acceptPrimeRoot = async (summary) => {
                await verifyExpectedServer();
                const paneProcess = await tmux.paneProcessIdentity(socket, paneId);
                if (restartPane && (!restartedPaneProcess || !(0, session_ownership_1.sameProcessIdentity)(paneProcess, restartedPaneProcess))) {
                    throw new Error('Prime client pane changed before replacement registration');
                }
                if (restartPane && (!resumeFile || !samePath(summary.sessionFile, resumeFile))) {
                    throw new Error('Prime replacement did not resume the original transcript');
                }
                const routeId = (0, session_ownership_1.routeSessionId)('prime', summary.nativeSessionId);
                tmux.recordSpawn(routeId, {
                    socket, paneId, paneProcess,
                    primeAgent: {
                        daemonSocket: prime.daemon.socketPath,
                        activeSessionId: summary.activeSessionId,
                        workerInstanceId: summary.workerInstanceId,
                        sessionFile: summary.sessionFile,
                    },
                });
                return { kind: 'ready', id: routeId };
            };
            const acceptRegistration = async ({ entry, identity }) => {
                await verifyExpectedServer();
                let accepted = entry;
                if (descriptor.id !== 'pi') {
                    (0, bridge_session_1.invalidateRegistryCache)();
                    const current = (0, bridge_session_1.getRegisteredSessionByNativeId)(identity.harnessId, identity.nativeSessionId);
                    if (!current || !(0, bridge_session_1.sameRegistryClaim)(current, entry)) {
                        throw new Error(`${descriptor.label} registry claim changed before socket identity could be proved`);
                    }
                    await (0, session_ownership_1.proveBridgeRegistryClaim)(current);
                    accepted = current;
                }
                const acceptedIdentity = (0, session_ownership_1.registryIdentity)(accepted);
                if (!acceptedIdentity)
                    throw new Error(`${descriptor.label} registry identity is unavailable`);
                await verifyExpectedServer();
                const routeId = (0, session_ownership_1.routeSessionId)(acceptedIdentity.harnessId, acceptedIdentity.nativeSessionId);
                const paneProcess = await tmux.paneProcessIdentity(socket, paneId);
                tmux.recordSpawn(routeId, {
                    socket, paneId, spawnToken,
                    bridgeInstanceId: accepted.bridgeInstanceId || accepted.instanceId || null,
                    paneProcess, wrapperPath,
                });
                (0, bridge_session_1.invalidateRegistryCache)();
                if (cuLeaseHandle && observations.cuLeases) {
                    const acceptedPid = typeof accepted.pid === 'number' && Number.isInteger(accepted.pid) && accepted.pid > 1
                        ? accepted.pid
                        : (paneProcess?.pid ?? null);
                    const acceptedStart = accepted.startTime !== undefined && accepted.startTime !== null
                        ? String(accepted.startTime)
                        : (paneProcess?.startTime ?? null);
                    observations.cuLeases.attachSpawnedSession(cuLeaseHandle, {
                        sessionId: routeId,
                        pid: acceptedPid,
                        pidStartTime: acceptedStart,
                    });
                    cuLeaseAttached = true;
                }
                if (agyStartLog)
                    (0, agy_start_log_1.removeAgyStartLog)(agyStartLog);
                if (descriptor.id === 'pi')
                    tmux.sendKeys(socket, paneId, '/dish-prime').catch(() => { });
                if (heldOnExit)
                    await tmux.releasePaneHold(socket, paneId);
                return { kind: 'ready', id: routeId };
            };
            if (prime) {
                const observation = await waitForPrimeRoot(prime.daemon, {
                    cwd: launchCwd, resumeFile, snapshot: prime.snapshot, timeout: timeoutMs,
                    shouldAbort: expectedTmuxServer ? () => !(0, process_identity_1.processIdentityAlive)(expectedTmuxServer) : undefined,
                });
                if (expectedTmuxServer && !(0, process_identity_1.processIdentityAlive)(expectedTmuxServer)) {
                    serverLostError = new tmux.TmuxServerLostError(`expected tmux server pid ${expectedTmuxServer.pid} died while waiting for registration`, false);
                }
                else if (observation?.kind === 'ambiguous') {
                    registrationError = new LaunchError(`${descriptor.label} produced ${observation.count} daemon roots for one launch; refusing to select one.`, 409);
                }
                else if (observation?.kind === 'single') {
                    try {
                        return await acceptPrimeRoot(observation.summary);
                    }
                    catch (error) {
                        if (error instanceof tmux.TmuxServerLostError)
                            serverLostError = error;
                        else
                            registrationError = new LaunchError(`${descriptor.label} daemon identity proof failed: ${(0, http_boundary_1.errorMessage)(error)}`, 500);
                    }
                }
            }
            else {
                let nextPaneCheck = Date.now() + PANE_EXIT_POLL_MS;
                while (Date.now() < deadline) {
                    if (expectedTmuxServer && !(0, process_identity_1.processIdentityAlive)(expectedTmuxServer)) {
                        serverLostError = new tmux.TmuxServerLostError(`expected tmux server pid ${expectedTmuxServer.pid} died while waiting for registration`, false);
                        break;
                    }
                    const scanStartedAt = Date.now();
                    const observation = findSessionBySpawnToken(spawnToken, descriptor.id);
                    if (observation?.kind === 'conflict') {
                        registrationError = new LaunchError(`${descriptor.label} produced multiple bridge registrations for one launch token; refusing to select one.`, 409);
                        break;
                    }
                    if (observation?.kind === 'single') {
                        try {
                            return await acceptRegistration(observation.registration);
                        }
                        catch (error) {
                            if (error instanceof tmux.TmuxServerLostError)
                                serverLostError = error;
                            else
                                registrationError = new LaunchError(`${descriptor.label} bridge identity proof failed: ${(0, http_boundary_1.errorMessage)(error)}`, 500);
                            break;
                        }
                    }
                    // Stop waiting once the pane's command died; the final scan below still lets a surviving child's registration win.
                    if (Date.now() >= nextPaneCheck) {
                        const pane = await tmux.paneCommandState(socket, paneId, { capture: paneHold === 'held' });
                        if (pane.state !== 'running') {
                            startupExit = pane;
                            break;
                        }
                        nextPaneCheck = Date.now() + PANE_EXIT_POLL_MS;
                    }
                    // Poll cheap registrations promptly; pace expensive scans toward 300 ms.
                    const interval = Math.min(REGISTRY_POLL_MAX_MS, Math.max(REGISTRY_POLL_MIN_MS, (Date.now() - scanStartedAt) * 20));
                    await (0, promises_1.setTimeout)(Math.min(interval, Math.max(1, deadline - Date.now())));
                }
                // A registration arriving in the final sleep must win over timeout cleanup.
                const deadlineEntry = registrationError || serverLostError ? null : findSessionBySpawnToken(spawnToken, descriptor.id);
                if (deadlineEntry?.kind === 'conflict') {
                    registrationError = new LaunchError(`${descriptor.label} produced multiple bridge registrations for one launch token; refusing to select one.`, 409);
                }
                if (!registrationError && !serverLostError && deadlineEntry?.kind === 'single') {
                    try {
                        return await acceptRegistration(deadlineEntry.registration);
                    }
                    catch (error) {
                        if (error instanceof tmux.TmuxServerLostError)
                            serverLostError = error;
                        else
                            registrationError = new LaunchError(`${descriptor.label} bridge identity proof failed: ${(0, http_boundary_1.errorMessage)(error)}`, 500);
                    }
                }
            }
            // Recorded before the pane closes, while the relay can still append to it.
            const agyStartFailure = agyStartLog
                ? (0, agy_start_log_1.recordAgyStartFailure)(agyStartLog, serverLostError?.message ?? registrationError?.message
                    ?? (startupExit ? 'the relay pane exited before registering' : `${timeoutReason}; closing the pane`))
                : null;
            if (serverLostError)
                return forbidden(serverLostError);
            if (expectedTmuxServer && !(0, session_ownership_1.sameProcessIdentity)(await tmux.serverIdentity(socket), expectedTmuxServer)) {
                return forbidden(new tmux.TmuxServerLostError(`expected tmux server pid ${expectedTmuxServer.pid} was lost during launch`, false));
            }
            if (startupExit) {
                // The pane's command exiting does not prove its writer did (a wrapper can leave a child on
                // the transcript), so never clean up into an RPC fallback: report and stop.
                if (startupExit.state === 'dead' && (0, session_ownership_1.sameProcessIdentity)(await tmux.serverIdentity(socket), spawnedServerProcess)) {
                    await tmux.killPaneIfDead(socket, paneId);
                }
                return forbidden(registrationError ?? new HarnessStartupExitError(descriptor.label, startupExit, agyStartFailure));
            }
            if (restartPane && descriptor.closeMode === 'owned-agent') {
                // A resident replacement can outlive its client; pane exit doesn't prove a second writer is safe.
                const error = new LaunchError(`${registrationError?.message || `${timeoutReason} — the tmux pane was left open for inspection; no second replacement was launched.`}`, registrationError?.status || 500);
                return { kind: 'detached-replacement-uncertain', error, status: error.status,
                    placement: { socket, paneId, detachedWorker: true, knownProcesses: [] } };
            }
            // Hidden writers must be fully gone before an RPC fallback can be allowed.
            const shouldCleanup = hidden || !descriptor.rpcFallback || !!registrationError;
            if (shouldCleanup) {
                const cleanupTimeoutMs = Math.min(5000, Math.max(1000, timeoutMs));
                const initialKnown = spawnedPaneProcess ? [spawnedPaneProcess] : [];
                try {
                    await tmux.killPaneAndWait(socket, paneId, {
                        timeout: cleanupTimeoutMs,
                        knownProcesses: initialKnown,
                        expectedServer: spawnedServerProcess,
                    });
                }
                catch (cleanupError) {
                    const message = registrationError
                        ? `${registrationError.message}, and tmux cleanup failed: ${(0, http_boundary_1.errorMessage)(cleanupError)}`
                        : descriptor.rpcFallback
                            ? `${timeoutReason}, and hidden tmux cleanup failed; refusing to start an RPC fallback that could write the same session file: ${(0, http_boundary_1.errorMessage)(cleanupError)}`
                            : `${timeoutReason}, and tmux cleanup failed: ${(0, http_boundary_1.errorMessage)(cleanupError)}`;
                    const error = new LaunchError(message, 500);
                    return {
                        kind: 'cleanup-incomplete',
                        error,
                        status: error.status,
                        cleanup: {
                            socket,
                            paneId,
                            knownProcesses: cleanupProcesses(cleanupError) ?? initialKnown,
                            timeout: cleanupTimeoutMs,
                            serverProcess: spawnedServerProcess,
                            paneProcess: spawnedPaneProcess,
                        },
                    };
                }
            }
            if (registrationError)
                return forbidden(registrationError);
            const wrapperHint = prime
                ? `Ensure the Prime daemon socket ${prime.daemon.socketPath} is reachable.`
                : agyStartFailure ?? (descriptor.wrapperEntrypoint
                    ? `Ensure ${descriptor.label} can load ${descriptor.wrapperEntrypoint}.`
                    : 'Ensure the pi-dish-bridge extension is installed in Pi’s global extensions.');
            const error = new LaunchError(`${timeoutReason} — ${shouldCleanup ? 'the tmux window was closed' : 'the tmux window was left open for inspection'}. ${wrapperHint}`, 500);
            if (!shouldCleanup) {
                if (heldOnExit)
                    await tmux.releasePaneHold(socket, paneId);
                const state = await tmux.paneProcessState(socket, paneId);
                if (state.paneExists || state.knownProcesses.length) {
                    return { kind: 'explicit-uncertain', error, status: error.status,
                        placement: { socket, paneId, knownProcesses: state.knownProcesses } };
                }
            }
            return unclassifiedTmuxFailure(descriptor, error, expectedTmuxServer);
        }
        finally {
            if (cuLeaseHandle && !cuLeaseAttached && observations.cuLeases) {
                await observations.cuLeases.abortSpawn(cuLeaseHandle);
            }
        }
    }
    async function spawnHarnessInTmux(options) {
        try {
            return await performTmuxLaunch(options);
        }
        catch (error) {
            return unclassifiedTmuxFailure(options.descriptor, error, options.expectedTmuxServer);
        }
    }
    function spawnHarnessHeadlessTmux(options) {
        // Name selection and session creation share one chain to avoid races.
        const run = headlessSpawnChain.then(async () => {
            try {
                if (options.expectedTmuxServer && !(0, process_identity_1.processIdentityAlive)(options.expectedTmuxServer)) {
                    throw new tmux.TmuxServerLostError(`expected tmux server pid ${options.expectedTmuxServer.pid} is no longer running`, true);
                }
                fs.mkdirSync(tmux.tmuxTmpdir(), { recursive: true, mode: 0o700 });
                const socket = tmux.headlessTmuxSocket();
                const sessionName = await generateHeadlessSessionName(socket, options.descriptor, options.name);
                return await spawnHarnessInTmux({ ...options, target: { socket, newTmuxSession: sessionName }, hidden: true });
            }
            catch (error) {
                return unclassifiedTmuxFailure(options.descriptor, error, options.expectedTmuxServer);
            }
        });
        headlessSpawnChain = run.then(() => { }, () => { });
        return run;
    }
    /** A fallback-permitted tmux failure retires headless tmux for this process and continues via RPC. */
    async function launchInTmuxOrRpc(options, action, rpcFallback) {
        const { target } = options;
        if (target?.type === 'tmux')
            return spawnHarnessInTmux({ ...options, target });
        if (options.expectedTmuxServer) {
            if (!tmux.isTmuxAvailable()) {
                return forbidden(new LaunchError('tmux is not available on this host', 400));
            }
            return spawnHarnessHeadlessTmux(options);
        }
        if (headlessTmuxEnabled(options.descriptor)) {
            const outcome = await spawnHarnessHeadlessTmux(options);
            if (outcome.kind !== 'fallback-permitted')
                return outcome;
            headlessTmuxBroken = true;
            console.error(`Headless tmux ${action} failed — falling back to an RPC child:`, (0, http_boundary_1.logSafeErrorMessage)(outcome.error));
        }
        if (!options.descriptor.rpcFallback) {
            return forbidden(new LaunchError(`${options.descriptor.label} requires tmux and does not support RPC fallback.`, 400));
        }
        return rpcFallback();
    }
    async function validateHarnessPilotSelection(descriptor, { model, thinking, cwd }) {
        // ACP rejects an unknown model or thought level only after the relay pane
        // has spawned, so validate the pick against `agy models` first.
        if (descriptor.id === 'agy') {
            const requested = typeof model === 'string' ? model.trim() : '';
            const level = typeof thinking === 'string' ? thinking.trim() : '';
            if (!requested && !level)
                return;
            const parsed = requested ? (0, helper_models_1.parseModelId)(requested) : null;
            if (parsed?.provider && parsed.provider !== 'google-antigravity') {
                throw new LaunchError(`${descriptor.label} only offers Gemini models on the google-antigravity provider.`, 400);
            }
            if (parsed?.id && !parsed.id.startsWith('gemini-')) {
                throw new LaunchError(`${descriptor.label} only offers Gemini models; ${requested} is not one.`, 400);
            }
            const catalogCwd = checkedLaunchCwd(cwd);
            let models;
            try {
                models = await observations.runHarnessModelCommand(descriptor, { cwd: catalogCwd });
            }
            catch (error) {
                throw new LaunchError(`Could not read the ${descriptor.label} model catalog: ${(0, http_boundary_1.errorMessage)(error)}`, 400);
            }
            const rows = Array.isArray(models) ? models.filter(pilotModel) : [];
            const selected = parsed
                ? rows.find(entry => entry.id === parsed.id || entry.selector === requested || `${entry.provider}/${entry.id}` === requested)
                : undefined;
            if (parsed && !selected) {
                throw new LaunchError(`Model ${requested} is not available from ${descriptor.label}; choose one from the Antigravity catalog.`, 400);
            }
            // Without a model the pick applies to the session's default model, so
            // the valid levels are the union the catalog reports.
            const levels = selected?.thinking?.length
                ? selected.thinking
                : [...new Set(rows.flatMap(entry => entry.thinking ?? []))];
            if (level && !levels.includes(level)) {
                const valid = levels.length ? levels.join(', ') : 'none';
                throw new LaunchError(`Thinking level ${level} is not valid for ${requested || `${descriptor.label} models`}; valid levels: ${valid}.`, 400);
            }
            return;
        }
        if (descriptor.id !== 'omp' || (!model && !thinking))
            return;
        if (thinking && !model)
            throw new LaunchError('Choose an Oh My Pi model before overriding its thinking level.', 400);
        const models = await observations.runHarnessModelCommand(descriptor, { cwd: checkedLaunchCwd(cwd) });
        const selected = Array.isArray(models)
            ? models.find((entry) => pilotModel(entry) && (entry.selector === model || `${entry.provider}/${entry.id}` === model))
            : undefined;
        if (!pilotModel(selected))
            throw new LaunchError(`Model ${model} is not available from Oh My Pi in this working directory.`, 400);
        if (thinking && !selected.thinking?.some(level => level === thinking)) {
            const valid = selected.thinking?.length ? selected.thinking.join(', ') : 'none';
            throw new LaunchError(`Thinking level ${thinking} is not valid for ${model}; valid levels: ${valid}.`, 400);
        }
    }
    async function launchNewSession({ descriptor, name, model, thinking, cwd, target, private: privateSession = false, env }) {
        try {
            cwd = checkedLaunchCwd(cwd);
            const sessionDir = privateSession ? (0, private_sessions_1.privateRootFor)(descriptor) : null;
            if (privateSession && !sessionDir)
                throw new LaunchError(`${descriptor.label} does not support private sessions.`, 400);
            if (sessionDir)
                (0, private_sessions_1.ensurePrivateRoot)(sessionDir);
            // agy has no rename ACP method: it sets the title after the first prompt,
            // so reject a name before launching instead of orphaning the pane.
            if (descriptor.id === 'agy' && name) {
                throw new LaunchError(`${descriptor.label} does not support naming a new session; it sets the title after the first prompt.`, 400);
            }
            const args = descriptor.argv.new({
                model: model ?? undefined, thinking: thinking ?? undefined, cwd, ...(sessionDir ? { sessionDir } : {}),
            });
            return await launchInTmuxOrRpc({ descriptor, target, args, cwd, name, ...(env ? { env } : {}) }, 'spawn', async () => {
                // An RPC child inherits this server's environment, not the requested one.
                if (env)
                    throw new LaunchError(`${descriptor.label} could not start in tmux, and only a tmux launch can set ${Object.keys(env).join(' and ')}.`, 409);
                const rpc = await (0, rpc_session_1.createRPCSession)({
                    model: model ?? undefined, thinking: thinking ?? undefined, cwd: cwd ?? undefined,
                    ...(sessionDir ? { sessionDir } : {}),
                });
                return { kind: 'ready', id: rpc.id };
            });
        }
        catch (error) {
            return forbidden(error);
        }
    }
    async function resumeRpcSession({ sessionFile, sessionDir = null, cwd, model, thinking }) {
        try {
            const rpc = await (0, rpc_session_1.resumeRPCSession)(sessionFile, cwd || process.env.HOME, sessionDir);
            if (model && rpcModelRef(rpc.state?.model) !== model) {
                const parsed = (0, helper_models_1.parseModelId)(model);
                if (!parsed.provider || !parsed.id)
                    throw new Error('Saved model must include its provider');
                await rpc.setModel(parsed.provider, parsed.id);
            }
            if (thinking && rpc.state?.thinkingLevel !== thinking)
                await rpc.setThinkingLevel(thinking);
            return { kind: 'ready', id: rpc.id };
        }
        catch (error) {
            return forbidden(error);
        }
    }
    async function launchResumedSession({ descriptor, sessionFile, sessionDir = null, sessionId, cwd, name, target, model, thinking, expectedTmuxServer, cuSlice2 }) {
        try {
            const args = descriptor.argv.resume({ file: sessionFile, model: model ?? undefined, sessionDir });
            if (thinking && (descriptor.id === 'pi' || descriptor.id === 'omp'))
                args.push('--thinking', thinking);
            return await launchInTmuxOrRpc({ descriptor, target, args, cwd, name, knownSessionId: sessionId ?? null, expectedTmuxServer, cuSlice2 }, 'resume', () => resumeRpcSession({ sessionFile, sessionDir, cwd, model, thinking }));
        }
        catch (error) {
            return forbidden(error);
        }
    }
    return { validateHarnessPilotSelection, launchNewSession, launchResumedSession, resumeRpcSession, spawnHarnessInTmux };
}
