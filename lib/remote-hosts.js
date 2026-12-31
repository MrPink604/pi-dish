// Generated from src/core/remote-hosts.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EXIT_NEEDS_VAPID = exports.EXIT_NEEDS_BUNDLE = exports.EXIT_NODE_MISSING = exports.EXIT_TMUX_MISSING = exports.DEPLOY_IDLE_MS = exports.STABLE_RESET_MS = exports.BACKOFF_LADDER = exports.DOWN_SPAN_MS = exports.DEFAULT_REMOTE_PORT = void 0;
exports.isValidRemoteName = isValidRemoteName;
exports.listRemotes = listRemotes;
exports.getRemote = getRemote;
exports.errorCode = errorCode;
exports.classifySshStderr = classifySshStderr;
exports.runDir = runDir;
exports.socketPathFor = socketPathFor;
exports.sshArgv = sshArgv;
exports.hostLaunchScript = hostLaunchScript;
exports.shutdown = shutdown;
exports.request = request;
exports.probe = probe;
exports.reachability = reachability;
exports.isAwake = isAwake;
exports.noteRemoteWorking = noteRemoteWorking;
exports.hasRecentRemoteWork = hasRecentRemoteWork;
exports.noteTransportFailure = noteTransportFailure;
exports.noteTransportSuccess = noteTransportSuccess;
exports.isDown = isDown;
/**
 * Fleet transports for settings.json `remotes`: direct HTTP, or a lazily-spawned
 * ssh forward to a loopback-bound peer (optionally deploying this hub's bundle).
 * `name` becomes a URL path segment, so it is validated hard. ssh stderr carries
 * host names and auth detail, so it is reduced to a short code and dropped.
 */
const node_child_process_1 = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const path = require("node:path");
const diagnostic_log_1 = require("./diagnostic-log");
const dish_store_1 = require("./dish-store");
const host_bundle_1 = require("./host-bundle");
const push_notifications_1 = require("./push-notifications");
const helper_values_1 = require("./helper-values");
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
exports.DEFAULT_REMOTE_PORT = 3333;
const PROBE_TIMEOUT_MS = 2500;
const PROBE_TTL_MS = 10_000;
// A host is down once attempts started this far apart failed with no success
// between: longer than an event-loop stall or a Tailscale path switch (~6.5s).
exports.DOWN_SPAN_MS = 8000;
// Re-probe delay while failures are unconfirmed, so a dead host is confirmed
// without waiting for traffic. Two cycles with a timed-out probe exceed the span.
const CONFIRM_DELAY_MS = 1600;
exports.BACKOFF_LADDER = [3000, 4000, 8000, 16_000];
// A peer must be *continuously* reachable this long before failures are forgiven,
// or a flapper re-dials at the 3s slot forever.
exports.STABLE_RESET_MS = 30_000;
const FORWARD_READY_TIMEOUT_MS = 8000;
const FORWARD_POLL_MS = 50;
// Covers ssh connect plus a cold node start on a phone CPU / a full bundle upload.
const DEPLOY_READY_TIMEOUT_MS = 90_000;
const DEPLOY_UPLOAD_TIMEOUT_MS = 300_000;
exports.DEPLOY_IDLE_MS = 10 * 60_000;
const DEPLOY_IDLE_CHECK_MS = 60_000;
// Exit statuses of hostLaunchScript() before the host starts.
exports.EXIT_TMUX_MISSING = 95;
exports.EXIT_NODE_MISSING = 96;
exports.EXIT_NEEDS_BUNDLE = 97;
exports.EXIT_NEEDS_VAPID = 98;
const HOST_READY_RE = /pi-dish running at /;
const MAX_DESCRIPTOR_BYTES = 64 * 1024;
function readRemotesSetting() {
    const remotes = (0, dish_store_1.readStore)('settings.json').remotes;
    return Array.isArray(remotes) ? remotes : [];
}
function isValidRemoteName(name) {
    return typeof name === 'string' && NAME_RE.test(name);
}
/** null when the entry is unusable. */
function normalizeRemote(value) {
    if (!value || typeof value !== 'object')
        return null;
    const entry = value;
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!isValidRemoteName(name))
        return null;
    const token = typeof entry.token === 'string' && entry.token.trim() ? entry.token.trim() : null;
    if (typeof entry.url === 'string' && entry.url.trim()) {
        let url;
        try {
            url = new URL(entry.url.trim());
        }
        catch {
            return null;
        }
        if (url.protocol !== 'http:' && url.protocol !== 'https:')
            return null;
        if (!url.hostname)
            return null;
        return { name, kind: 'direct', origin: url.origin, token };
    }
    if (typeof entry.sshDest === 'string' && entry.sshDest.trim()) {
        const remotePort = entry.remotePort === undefined || entry.remotePort === null
            ? exports.DEFAULT_REMOTE_PORT : Number(entry.remotePort);
        if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535)
            return null;
        const deploy = entry.deploy === true;
        // The forward's far end must match the peer's bind address (tailnet/LAN IP).
        // A deployed host always binds loopback.
        const remoteHost = !deploy && typeof entry.remoteHost === 'string' && entry.remoteHost.trim()
            ? entry.remoteHost.trim() : '127.0.0.1';
        if (/[\s:]/.test(remoteHost))
            return null;
        // The ssh hop authenticates, but an explicit token is honored so a peer that
        // runs with one doesn't 401. Deployed hosts get a fresh token per ssh session.
        return { name, kind: 'ssh', sshDest: entry.sshDest.trim(), remotePort, remoteHost, token: deploy ? null : token, deploy };
    }
    return null;
}
// Only the current slot is retained per alias. A relay reporting a failure
// after a settings change still owns its old slot, even across A → B → A.
const fleets = new Map();
const capturedSlots = new WeakMap();
function fleetSlots() {
    const dir = (0, dish_store_1.dishDir)();
    let fleet = fleets.get(dir);
    if (!fleet) {
        fleet = new Map();
        fleets.set(dir, fleet);
    }
    return fleet;
}
function sameEndpoint(a, b) {
    if (a.token !== b.token)
        return false;
    return a.kind === 'direct'
        ? b.kind === 'direct' && a.origin === b.origin
        : b.kind === 'ssh' && forwardKey(a) === forwardKey(b);
}
function slotFor(remote) {
    const captured = capturedSlots.get(remote);
    if (captured)
        return captured;
    // A caller-supplied remote owns observations but cannot rebind a fleet alias.
    const slot = {
        remote, probe: null, probeUntil: 0, inFlight: null,
        failures: 0, reachableSince: 0, lastWorkAt: 0,
        lastGood: null, lastSuccessAt: 0, streak: null, down: false, confirmTimer: null,
    };
    capturedSlots.set(remote, slot);
    return slot;
}
function bindSlot(fleet, remote) {
    const current = fleet.get(remote.name);
    if (current && sameEndpoint(current.remote, remote))
        return current;
    const slot = slotFor(Object.freeze(remote));
    fleet.set(remote.name, slot);
    return slot;
}
/** First valid entry wins. Snapshot identity stays stable until the endpoint changes. */
function listRemotes() {
    const out = [];
    const seen = new Set();
    const fleet = fleetSlots();
    for (const entry of readRemotesSetting()) {
        const remote = normalizeRemote(entry);
        if (!remote || seen.has(remote.name))
            continue;
        seen.add(remote.name);
        out.push(bindSlot(fleet, remote).remote);
    }
    for (const name of fleet.keys())
        if (!seen.has(name))
            fleet.delete(name);
    return out;
}
function getRemote(name) {
    if (!isValidRemoteName(name))
        return null;
    return listRemotes().find((r) => r.name === name) || null;
}
// Keyed by dish dir too: a test's temp HOME is a different fleet and run dir.
const states = new Map();
const REMOTE_WORK_PATH_RE = /^\/api\/sessions\/(?:new|[^/]+\/(?:prompt|steer|follow-up|resume|command))(?:\?|$)/;
function stateFor(name) {
    const key = `${(0, dish_store_1.dishDir)()}\u0000${name}`;
    let st = states.get(key);
    if (!st) {
        st = { forward: null, forwardFailures: 0 };
        states.set(key, st);
    }
    return st;
}
function backoffMs(failures) {
    return exports.BACKOFF_LADDER[Math.min(failures, exports.BACKOFF_LADDER.length - 1)];
}
function transportError(code) {
    const err = new Error(`remote transport: ${code}`);
    err.transportCode = code;
    return err;
}
/** Never surfaces a message or stderr text. */
function errorCode(err) {
    const failure = err;
    if (failure && failure.transportCode)
        return failure.transportCode;
    const code = failure && failure.code;
    switch (code) {
        case 'ECONNREFUSED': return 'connection_refused';
        case 'ENOENT': return 'no_forward';
        case 'EACCES':
        case 'EPERM': return 'forbidden';
        case 'ETIMEDOUT':
        case 'ESOCKETTIMEDOUT': return 'timeout';
        case 'ENOTFOUND':
        case 'EAI_AGAIN': return 'dns_failed';
        case 'EHOSTUNREACH':
        case 'ENETUNREACH': return 'unreachable';
        case 'ECONNRESET':
        case 'EPIPE': return 'connection_lost';
        default: break;
    }
    if (typeof code === 'string' && (code.startsWith('ERR_TLS') || code.startsWith('CERT_') || code.startsWith('UNABLE_TO_'))) {
        return 'tls_failed';
    }
    return 'unreachable';
}
/** The stderr text itself is discarded. */
function classifySshStderr(text) {
    const s = String(text || '');
    if (/host key verification failed/i.test(s))
        return 'ssh_host_key_failed';
    if (/permission denied|publickey|password|authentication/i.test(s))
        return 'ssh_auth_failed';
    if (/could not resolve hostname|name or service not known|nodename nor servname/i.test(s))
        return 'ssh_dns_failed';
    if (/connection refused/i.test(s))
        return 'ssh_connection_refused';
    if (/timed out/i.test(s))
        return 'ssh_timeout';
    if (/forward|bind|cannot listen/i.test(s))
        return 'ssh_forward_failed';
    if (/no route to host|network is unreachable/i.test(s))
        return 'ssh_unreachable';
    return 'ssh_failed';
}
function runDir() {
    return path.join((0, dish_store_1.dishDir)(), 'run');
}
/** Lives in the 0700 run dir: no other user on a shared host. */
function socketPathFor(name) {
    return path.join(runDir(), `${name}.sock`);
}
/**
 * Spawned as `ssh <argv>`, never a shell string. BatchMode keeps a passphrase
 * prompt from hanging; ExitOnForwardFailure makes a dead forward exit; keepalives
 * notice a silently dropped link. `launch` (deployed remotes) replaces `-N`.
 */
function sshArgv(remote, socketPath = socketPathFor(remote.name), launch) {
    const forward = [
        '-o', 'BatchMode=yes',
        '-o', 'ExitOnForwardFailure=yes',
        '-o', 'ServerAliveInterval=15',
        '-o', 'ServerAliveCountMax=3',
        '-L', `${socketPath}:${remote.remoteHost}:${remote.remotePort}`,
    ];
    return launch === undefined ? ['-N', ...forward, remote.sshDest] : ['-T', ...forward, remote.sshDest, launch];
}
// sshd-started Termux sessions may lack PREFIX/bin, a writable TMPDIR and the
// termux-exec shim `#!/usr/bin/env` needs. No-op elsewhere.
const TERMUX_ENV = [
    'if [ -d /data/data/com.termux/files/usr ]; then',
    ': "${PREFIX:=/data/data/com.termux/files/usr}"; : "${TMPDIR:=$PREFIX/tmp}"; : "${TMUX_TMPDIR:=$TMPDIR}"; export PREFIX TMPDIR TMUX_TMPDIR;',
    'case ":$PATH:" in *":$PREFIX/bin:"*) ;; *) PATH="$PREFIX/bin:$PATH"; export PATH ;; esac;',
    'if [ -z "$LD_PRELOAD" ]; then for l in libtermux-exec-ld-preload.so libtermux-exec.so; do',
    'if [ -f "$PREFIX/lib/$l" ]; then LD_PRELOAD="$PREFIX/lib/$l"; export LD_PRELOAD; break; fi; done; fi;',
    'fi;',
].join(' ');
// Android JobScheduler id of the satellite watchdog; rescheduling the same id replaces it.
const SATELLITE_JOB_ID = 33330;
/**
 * Exits EXIT_* before starting anything; otherwise replaces a host a dropped
 * session left holding the port (matched by bundle path in /proc, never pid
 * alone) and execs the bundle. stdout carries the ready line.
 * On Termux it also installs/schedules the satellite watchdog; the scheduler call
 * runs detached under a timeout because termux-api blocks forever without the
 * Termux:API app, and only success writes the `scheduled` marker.
 */
function hostLaunchScript(hash, port) {
    const script = [
        TERMUX_ENV,
        'B="$HOME/.pi/dish/host";',
        `D="$B/${hash}";`,
        `[ -f "$D/.complete" ] || exit ${exports.EXIT_NEEDS_BUNDLE};`,
        `[ -f "$HOME/.pi/dish/vapid.json" ] || exit ${exports.EXIT_NEEDS_VAPID};`,
        `command -v node >/dev/null 2>&1 || exit ${exports.EXIT_NODE_MISSING};`,
        // Agents must outlive this host, so they run in hidden tmux, never as children.
        `command -v tmux >/dev/null 2>&1 || exit ${exports.EXIT_TMUX_MISSING};`,
        // install.sh's discovery links, pointed at this bundle; a real directory is never replaced.
        'l() { mkdir -p "${2%/*}"; if [ -L "$2" ] || [ ! -e "$2" ]; then ln -sfn "$1" "$2"; fi; };',
        'l "$D/extensions/pi-dish-bridge" "$HOME/.pi/agent/extensions/pi-dish-bridge";',
        'for s in "$D"/skills/*/SKILL.md; do s="${s%/SKILL.md}"; l "$s" "$HOME/.pi/agent/skills/${s##*/}"; done;',
        'if command -v omp >/dev/null 2>&1; then l "$D/extensions/pi-dish-bridge-omp" "$HOME/.omp/agent/extensions/pi-dish-bridge-omp";',
        'for s in "$D"/skills/*/SKILL.md; do s="${s%/SKILL.md}"; l "$s" "$HOME/.omp/agent/skills/${s##*/}"; done; fi;',
        'if [ -d /data/data/com.termux/files/usr ]; then W="$HOME/.pi/dish/satellite"; mkdir -p "$W";',
        'cmp -s "$D/satellite/watchdog" "$W/watchdog" || { cp "$D/satellite/watchdog" "$W/watchdog.new" && chmod 755 "$W/watchdog.new" && mv -f "$W/watchdog.new" "$W/watchdog"; rm -f "$W/scheduled"; };',
        'l "$W/watchdog" "$HOME/.termux/boot/pi-dish-satellite";',
        'if [ ! -f "$W/scheduled" ] && command -v termux-job-scheduler >/dev/null 2>&1; then',
        `( timeout 30 termux-job-scheduler --job-id ${SATELLITE_JOB_ID} --script "$W/watchdog" --period-ms 900000`,
        '--persisted true --battery-not-low false --network any && touch "$W/scheduled" ) </dev/null >/dev/null 2>&1 & fi; fi;',
        'P="$B/host.pid";',
        'if [ -f "$P" ]; then o=$(cat "$P"); if [ -n "$o" ] && grep -qa pi-dish-host "/proc/$o/cmdline" 2>/dev/null; then',
        'kill "$o" 2>/dev/null; i=0; while [ $i -lt 50 ] && kill -0 "$o" 2>/dev/null; do sleep 0.1; i=$((i+1)); done; fi; fi;',
        'echo $$ > "$P";',
        'find "$B" -mindepth 1 -maxdepth 1 -type d ! -name "${D##*/}" -mtime +7 -exec rm -rf {} + 2>/dev/null;',
        'mv -f "$B/host.log" "$B/host.log.1" 2>/dev/null; cd "$HOME";',
        `PORT=${port} HOST=127.0.0.1 PI_DISH_HEADLESS=tmux exec node "$D/lib/pi-dish-host.js" 2>"$B/host.log"`,
    ].join(' ');
    return `sh -c '${script}'`;
}
/** Marked complete only once fully unpacked. */
function hostUploadScript(hash) {
    const script = [
        TERMUX_ENV,
        'set -e; B="$HOME/.pi/dish/host"; mkdir -p "$B"; rm -rf "$B"/.incoming-*;',
        'T="$B/.incoming-$$"; mkdir "$T"; tar -xzf - -C "$T"; touch "$T/.complete";',
        `rm -rf "$B/${hash}"; mv "$T" "$B/${hash}"`,
    ].join(' ');
    return `sh -c '${script}'`;
}
/** Never overwrites an existing far-side key file. */
const VAPID_INSTALL_SCRIPT = `sh -c '${[
    'set -e; umask 077; F="$HOME/.pi/dish/vapid.json"; mkdir -p "$HOME/.pi/dish";',
    '[ -f "$F" ] || { cat > "$F.tmp"; mv "$F.tmp" "$F"; }',
].join(' ')}'`;
function forwardKey(remote) {
    return `${remote.sshDest}\u0000${remote.remoteHost}\u0000${remote.remotePort}\u0000${remote.deploy}`;
}
function ensureForward(remote) {
    const st = stateFor(remote.name);
    const fwd = st.forward;
    // spawnForward installs ready synchronously before a caller can reuse it.
    if (fwd && !fwd.dead && fwd.key === forwardKey(remote))
        return fwd.ready;
    // A just-died forward stays down for its backoff slot instead of being
    // respawned by every queued request.
    if (fwd && fwd.dead && fwd.key === forwardKey(remote) && Date.now() < fwd.retryAt) {
        return Promise.reject(transportError(fwd.error || 'ssh_failed'));
    }
    return spawnForward(remote);
}
function closeForward(st, forward) {
    forward.closed = true;
    forward.agent.destroy();
    clearInterval(forward.idleTimer ?? undefined);
    if (forward.child) {
        try {
            forward.child.kill('SIGTERM');
        }
        catch { }
    }
    try {
        fs.unlinkSync(forward.socketPath);
    }
    catch { }
    if (st.forward === forward)
        st.forward = null;
}
function spawnForward(remote) {
    const st = stateFor(remote.name);
    const key = forwardKey(remote);
    if (st.forward) {
        if (st.forward.key !== key)
            st.forwardFailures = 0;
        closeForward(st, st.forward);
    }
    const socketPath = socketPathFor(remote.name);
    const forward = {
        // The socket path is reused across destinations. Never pool across forwards.
        agent: new http.Agent({ keepAlive: true, timeout: 5000 }),
        key, socketPath, child: null, dead: false, closed: false, error: null, retryAt: 0, ready: null,
        token: null, lastUse: Date.now(), activeConnections: 0, idleTimer: null,
    };
    st.forward = forward;
    const fail = (code) => {
        forward.error = forward.error || code;
        if (!forward.dead && !forward.closed) {
            forward.dead = true;
            forward.retryAt = Date.now() + backoffMs(st.forwardFailures);
            st.forwardFailures = Math.min(st.forwardFailures + 1, exports.BACKOFF_LADDER.length - 1);
        }
    };
    try {
        fs.mkdirSync(runDir(), { recursive: true, mode: 0o700 });
        fs.chmodSync(runDir(), 0o700);
        // A socket left behind by a killed forward makes ssh refuse to bind.
        try {
            fs.unlinkSync(socketPath);
        }
        catch { }
    }
    catch (e) {
        fail(errorCode(e));
        forward.ready = Promise.reject(transportError(forward.error));
        forward.ready.catch(() => { });
        return forward.ready;
    }
    if (remote.deploy) {
        forward.ready = deployForward(remote, st, forward, fail);
        forward.ready.catch(() => { });
        return forward.ready;
    }
    let child;
    try {
        child = (0, node_child_process_1.spawn)('ssh', sshArgv(remote, socketPath), { stdio: ['ignore', 'ignore', 'pipe'] });
    }
    catch {
        fail('ssh_unavailable');
        forward.ready = Promise.reject(transportError(forward.error));
        forward.ready.catch(() => { });
        return forward.ready;
    }
    forward.child = child;
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { forward.error = classifySshStderr(chunk); });
    child.on('error', () => fail('ssh_unavailable'));
    child.on('exit', () => fail(forward.error || 'ssh_failed'));
    forward.ready = new Promise((resolve, reject) => {
        const deadline = Date.now() + FORWARD_READY_TIMEOUT_MS;
        const poll = () => {
            if (forward.closed || forward.dead)
                return reject(transportError(forward.error || 'ssh_failed'));
            if (fs.existsSync(socketPath)) {
                st.forwardFailures = 0;
                return resolve(socketPath);
            }
            if (Date.now() > deadline) {
                fail('ssh_timeout');
                try {
                    child.kill('SIGTERM');
                }
                catch { }
                return reject(transportError('ssh_timeout'));
            }
            setTimeout(poll, FORWARD_POLL_MS).unref();
        };
        poll();
    });
    forward.ready.catch(() => { });
    return forward.ready;
}
/** One remote command whose stdin is `input`; resolves on exit 0. */
function runRemote(remote, script, input, timeoutMs) {
    return new Promise((resolve, reject) => {
        let error = null;
        let settled = false;
        const child = (0, node_child_process_1.spawn)('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', remote.sshDest, script], { stdio: ['pipe', 'ignore', 'pipe'] });
        const finish = (ok) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            if (ok)
                resolve();
            else
                reject(transportError(error || 'host_deploy_failed'));
        };
        const timer = setTimeout(() => { error = 'ssh_timeout'; try {
            child.kill('SIGTERM');
        }
        catch { } }, timeoutMs);
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk) => { error = classifySshStderr(chunk); });
        child.stdin.on('error', () => { });
        child.on('error', () => { error = 'ssh_unavailable'; finish(false); });
        child.on('close', (code) => finish(code === 0));
        if (Buffer.isBuffer(input))
            child.stdin.end(input);
        else
            input.pipe(child.stdin);
    });
}
async function uploadBundle(remote, bundle) {
    const tar = (0, node_child_process_1.spawn)('tar', ['-C', bundle.dir, '-czf', '-', '.'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const packed = new Promise((resolve, reject) => {
        tar.on('error', () => reject(transportError('host_bundle_failed')));
        tar.on('close', (code) => (code === 0 ? resolve() : reject(transportError('host_bundle_failed'))));
    });
    try {
        await Promise.all([runRemote(remote, hostUploadScript(bundle.hash), tar.stdout, DEPLOY_UPLOAD_TIMEOUT_MS), packed]);
    }
    finally {
        try {
            tar.kill('SIGTERM');
        }
        catch { }
    }
}
/**
 * 'ready' once the host announced itself and the local socket exists, else the
 * exit status it ended with first. A later exit is the forward dying (`fail`).
 */
function startHost(remote, forward, hash, fail) {
    return new Promise((resolve, reject) => {
        try {
            fs.unlinkSync(forward.socketPath);
        }
        catch { }
        const child = (0, node_child_process_1.spawn)('ssh', sshArgv(remote, forward.socketPath, hostLaunchScript(hash, remote.remotePort)), { stdio: ['pipe', 'pipe', 'pipe'] });
        forward.child = child;
        let settled = false;
        let announced = false;
        let stdoutTail = '';
        const settle = (outcome) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve(outcome);
        };
        const timer = setTimeout(() => {
            if (settled)
                return;
            settled = true;
            try {
                child.kill('SIGTERM');
            }
            catch { }
            reject(transportError('ssh_timeout'));
        }, DEPLOY_READY_TIMEOUT_MS);
        const poll = () => {
            if (settled)
                return;
            if (fs.existsSync(forward.socketPath))
                settle('ready');
            else
                setTimeout(poll, FORWARD_POLL_MS).unref();
        };
        // Token is the first stdin line; stdin stays open and its end stops the host.
        child.stdin.on('error', () => { });
        child.stdin.write(`${forward.token}\n`);
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
            if (announced)
                return;
            stdoutTail = (stdoutTail + chunk).slice(-4096);
            if (HOST_READY_RE.test(stdoutTail)) {
                announced = true;
                poll();
            }
        });
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk) => { forward.error = classifySshStderr(chunk); });
        child.on('error', () => { forward.error = 'ssh_unavailable'; settle(null); });
        child.on('exit', (code) => {
            if (!settled)
                settle(code);
            else if (!forward.closed)
                fail(forward.error || 'host_exited');
        });
    });
}
/** Does anything on the deployed host still need it running? */
function hostBusy(remote, forward) {
    return new Promise((resolve) => {
        const req = http.request({
            socketPath: forward.socketPath, agent: forward.agent, method: 'GET', path: '/api/sessions', timeout: 5000,
            headers: { accept: 'application/json', authorization: `Bearer ${forward.token}`, host: `${remote.remoteHost}:${remote.remotePort}` },
        }, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => { body += chunk; });
            res.on('error', () => resolve(false));
            res.on('end', () => {
                try {
                    const parsed = JSON.parse(body);
                    const active = (0, helper_values_1.record)(parsed) ? parsed.active : null;
                    resolve(Array.isArray(active) && active.some(row => (0, helper_values_1.record)(row) && (row.turnInProgress === true || row.askPending === true)));
                }
                catch {
                    resolve(false);
                }
            });
        });
        req.on('timeout', () => req.destroy());
        req.on('error', () => resolve(false));
        req.end();
    });
}
async function deployForward(remote, st, forward, fail) {
    try {
        let bundle;
        try {
            bundle = await (0, host_bundle_1.hostBundle)();
        }
        catch {
            throw transportError('host_bundle_failed');
        }
        (0, push_notifications_1.readVapidKeys)();
        const vapid = fs.readFileSync(path.join((0, dish_store_1.dishDir)(), 'vapid.json'));
        for (let attempt = 0; attempt < 3 && !forward.closed; attempt++) {
            forward.token = crypto.randomBytes(32).toString('hex');
            const outcome = await startHost(remote, forward, bundle.hash, fail);
            if (outcome === 'ready') {
                st.forwardFailures = 0;
                forward.lastUse = Date.now();
                let checkingIdle = false;
                forward.idleTimer = setInterval(() => {
                    if (forward.closed || forward.dead) {
                        clearInterval(forward.idleTimer);
                        return;
                    }
                    if (forward.activeConnections > 0 || checkingIdle)
                        return;
                    if (Date.now() - forward.lastUse < exports.DEPLOY_IDLE_MS)
                        return;
                    checkingIdle = true;
                    void hostBusy(remote, forward).then((busy) => {
                        checkingIdle = false;
                        if (!forward.closed && !forward.dead && !busy && forward.activeConnections === 0 && Date.now() - forward.lastUse >= exports.DEPLOY_IDLE_MS) {
                            closeForward(st, forward);
                        }
                    }, () => { checkingIdle = false; });
                }, DEPLOY_IDLE_CHECK_MS);
                forward.idleTimer.unref();
                return forward.socketPath;
            }
            if (outcome === exports.EXIT_NEEDS_BUNDLE)
                await uploadBundle(remote, bundle);
            else if (outcome === exports.EXIT_NEEDS_VAPID)
                await runRemote(remote, VAPID_INSTALL_SCRIPT, vapid, DEPLOY_READY_TIMEOUT_MS);
            else if (outcome === exports.EXIT_NODE_MISSING)
                throw transportError('host_node_missing');
            else if (outcome === exports.EXIT_TMUX_MISSING)
                throw transportError('host_tmux_missing');
            else
                throw transportError(forward.error || 'host_exited');
        }
        throw transportError(forward.closed ? 'ssh_failed' : 'host_deploy_failed');
    }
    catch (error) {
        if (!forward.closed)
            fail(errorCode(error));
        try {
            forward.child?.kill('SIGTERM');
        }
        catch { }
        throw transportError(forward.error || errorCode(error));
    }
}
/** Called on server close. */
function shutdown() {
    for (const st of states.values()) {
        if (st.forward)
            closeForward(st, st.forward);
    }
}
// Never forwarded: the caller's credential (a peer must never see the hub's
// token or local vault bridge credential) and framing headers node owns.
const DROPPED_REQUEST_HEADERS = {
    authorization: true, host: true, connection: true, 'keep-alive': true, 'transfer-encoding': true,
    te: true, trailer: true, 'upgrade-insecure-requests': true, 'proxy-authorization': true, 'proxy-authenticate': true,
    'x-pi-dish-vault-bridge': true,
    // The hub already ran the origin check; a peer's own allowlist would refuse the hub.
    origin: true,
};
function outboundHeaders(headers, token, { upgrade = false } = {}) {
    const out = {};
    for (const [key, value] of Object.entries(headers || {})) {
        if (value === undefined)
            continue;
        if (DROPPED_REQUEST_HEADERS[key.toLowerCase()] === true)
            continue;
        out[key] = value;
    }
    // For a WebSocket handshake the hop-by-hop framing *is* the request: without
    // Connection: Upgrade the peer never emits its upgrade event.
    if (upgrade)
        out.connection = 'Upgrade';
    if (token)
        out.authorization = `Bearer ${token}`;
    return out;
}
function trackForwardConnection(forward, req, upgrade) {
    // Real traffic — including open SSE streams and upgraded sockets — keeps a
    // deployed host from idling out.
    forward.lastUse = Date.now();
    forward.activeConnections++;
    let released = false;
    let handedOff = false;
    const release = () => {
        if (released)
            return;
        released = true;
        forward.activeConnections = Math.max(0, forward.activeConnections - 1);
        forward.lastUse = Date.now();
    };
    req.once('response', (res) => {
        handedOff = true;
        forward.lastUse = Date.now();
        // Avoid attaching a 'data' listener here: that switches IncomingMessage
        // into flowing mode before the caller's handler runs. activeConnections > 0
        // keeps the forward alive until the stream finishes, when release() refreshes lastUse.
        res.once('end', release);
        res.once('close', release);
        res.once('error', release);
        if (res.destroyed || res.readableEnded)
            release();
    });
    if (upgrade) {
        req.once('upgrade', (_res, socket) => {
            handedOff = true;
            forward.lastUse = Date.now();
            socket.once('close', release);
            socket.once('error', release);
            if (socket.destroyed)
                release();
        });
    }
    req.once('error', () => { if (!handedOff)
        release(); });
    req.once('close', () => { if (!handedOff)
        release(); });
}
/**
 * Returns the raw ClientRequest so bodies stream both ways; the caller writes the
 * body, ends the request and handles 'response' / 'upgrade' / 'error'.
 */
async function request(target, options = {}) {
    const remote = target && typeof target === 'object' ? target : getRemote(target);
    if (!remote)
        throw transportError('unknown_host');
    const { method = 'GET', path: reqPath = '/', headers = {}, upgrade = false, freshConnection = false } = options;
    if (method.toUpperCase() === 'POST' && REMOTE_WORK_PATH_RE.test(reqPath)) {
        slotFor(remote).lastWorkAt = Date.now();
    }
    if (remote.kind === 'ssh') {
        const ready = ensureForward(remote);
        const forward = stateFor(remote.name).forward;
        const socketPath = await ready;
        // A replacement forward reuses the alias's socket path, not its authority.
        if (!forward || forward.closed || forward.dead)
            throw transportError('ssh_failed');
        const token = remote.deploy ? forward.token : remote.token;
        const req = http.request({
            socketPath,
            agent: forward.agent,
            method,
            path: reqPath,
            headers: { ...outboundHeaders(headers, token, { upgrade }), host: `${remote.remoteHost}:${remote.remotePort}` },
        });
        trackForwardConnection(forward, req, upgrade);
        return req;
    }
    const url = new URL(remote.origin);
    const secure = url.protocol === 'https:';
    return (secure ? https : http).request({
        ...(freshConnection ? { agent: false } : {}),
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (secure ? 443 : 80),
        method,
        path: reqPath,
        headers: { ...outboundHeaders(headers, remote.token, { upgrade }), host: url.host },
    });
}
function sanitizeDescriptor(value) {
    if (!value || typeof value !== 'object')
        return null;
    const data = value;
    if (typeof data.hostId !== 'string' || !data.hostId)
        return null;
    const capabilities = {};
    if (data.capabilities && typeof data.capabilities === 'object') {
        for (const [key, value] of Object.entries(data.capabilities))
            if (value === true)
                capabilities[key] = true;
    }
    return {
        hostId: data.hostId,
        label: typeof data.label === 'string' ? data.label : null,
        version: typeof data.version === 'string' ? data.version : null,
        capabilities,
    };
}
function probeNow(remote) {
    return new Promise((resolve) => {
        let settled = false;
        let req = null;
        const finish = (result) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            if (req) {
                try {
                    req.destroy();
                }
                catch { }
            }
            resolve({ ...result, at: Date.now() });
        };
        // One deadline over the whole probe, including a cold ssh forward.
        const timer = setTimeout(() => finish({ reachable: false, error: 'timeout' }), PROBE_TIMEOUT_MS);
        (async () => {
            try {
                req = await request(remote, { method: 'GET', path: '/api/host', headers: { accept: 'application/json' } });
            }
            catch (e) {
                return finish({ reachable: false, error: errorCode(e) });
            }
            // Deadline passed while the forward came up. destroy() emits 'error', which
            // would crash the server with no listener.
            if (settled) {
                req.on('error', () => { });
                req.destroy();
                return;
            }
            req.on('error', (e) => finish({ reachable: false, error: errorCode(e) }));
            req.on('response', (res) => {
                if (res.statusCode === 401 || res.statusCode === 403) {
                    res.resume();
                    return finish({ reachable: false, error: 'unauthorized', answered: true });
                }
                if (res.statusCode !== 200) {
                    res.resume();
                    // A 5xx may be a gateway in front of a restarting host.
                    return finish({ reachable: false, error: 'not_pi_dish', ...((res.statusCode ?? 500) < 500 ? { answered: true } : {}) });
                }
                let body = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => {
                    body += chunk;
                    if (body.length > MAX_DESCRIPTOR_BYTES) {
                        res.destroy();
                        finish({ reachable: false, error: 'not_pi_dish', answered: true });
                    }
                });
                res.on('error', (e) => finish({ reachable: false, error: errorCode(e) }));
                res.on('end', () => {
                    let descriptor = null;
                    try {
                        descriptor = sanitizeDescriptor(JSON.parse(body));
                    }
                    catch { }
                    if (!descriptor)
                        return finish({ reachable: false, error: 'not_pi_dish', answered: true });
                    finish({ reachable: true, descriptor });
                });
            });
            req.end();
        })();
    });
}
/** One line per transition, allowlisted fields only. */
function logTransition(event, st, error, now) {
    const code = typeof error === 'string' && /^[a-z0-9_]{1,40}$/.test(error) ? error : 'unreachable';
    const { count = 0, first = now } = st.streak ?? {};
    const entry = { event, host: st.remote.name, failures: count, spanMs: now - first, code };
    console.error(`[hosts] ${JSON.stringify(entry)}`);
    (0, diagnostic_log_1.recordDiagnostic)(entry);
}
function recordSuccess(st, at) {
    if (st.down) {
        logTransition('host_up', st, st.probe && !st.probe.reachable ? st.probe.error : null, at);
        st.down = false;
        st.probeUntil = 0;
    }
    st.lastSuccessAt = at;
    st.streak = null;
    clearTimeout(st.confirmTimer ?? undefined);
    st.confirmTimer = null;
}
/**
 * Marks the host down only when the failed attempts since its last success
 * *started* DOWN_SPAN_MS apart: requests launched together and lost together
 * are one event, however long each one took to time out.
 */
function recordFailure(st, failure, startedAt) {
    // The host answered something after this attempt began, or was already marked down.
    if (startedAt < st.lastSuccessAt || (st.down && st.probe && startedAt < st.probe.at))
        return;
    const streak = st.streak ??= { first: startedAt, last: startedAt, count: 0 };
    streak.first = Math.min(streak.first, startedAt);
    streak.last = Math.max(streak.last, startedAt);
    streak.count++;
    if (!st.down) {
        if (!failure.answered && streak.last - streak.first < exports.DOWN_SPAN_MS) {
            st.probeUntil = 0;
            confirmSoon(st);
            return;
        }
        st.down = true;
        logTransition('host_down', st, failure.error, failure.at);
    }
    st.probe = failure;
    st.reachableSince = 0;
    st.probeUntil = failure.at + backoffMs(st.failures);
    st.failures = Math.min(st.failures + 1, exports.BACKOFF_LADDER.length - 1);
}
function confirmSoon(st) {
    if (st.confirmTimer)
        return;
    st.confirmTimer = setTimeout(() => {
        st.confirmTimer = null;
        // A retired endpoint is never dialed again.
        if (st.streak && !st.down && getRemote(st.remote.name) === st.remote)
            void probe(st.remote);
    }, CONFIRM_DELAY_MS);
    st.confirmTimer.unref();
}
/**
 * Memoized for PROBE_TTL_MS on success; once the host is down, the failure
 * stands until the backoff ladder's next slot, so poll-driven callers can ask
 * freely. Until then a failed probe answers with the last good descriptor.
 */
function probe(target, { force = false } = {}) {
    const remote = target && typeof target === 'object' ? target : getRemote(target);
    if (!remote)
        return Promise.resolve({ reachable: false, error: 'unknown_host', at: Date.now() });
    const st = slotFor(remote);
    if (!force && st.probe && Date.now() < st.probeUntil)
        return Promise.resolve(st.probe);
    if (st.inFlight)
        return st.inFlight;
    const startedAt = Date.now();
    st.inFlight = probeNow(remote).then((result) => {
        st.inFlight = null;
        if (!result.reachable) {
            recordFailure(st, result, startedAt);
            return st.down ? result : st.lastGood ?? result;
        }
        recordSuccess(st, result.at);
        st.probe = st.lastGood = result;
        if (!st.reachableSince)
            st.reachableSince = result.at;
        if (result.at - st.reachableSince >= exports.STABLE_RESET_MS)
            st.failures = 0;
        st.probeUntil = result.at + PROBE_TTL_MS;
        return result;
    });
    return st.inFlight;
}
/**
 * Pure cache read (never dials or spawns), so the /hosts proxy request path can
 * consult it for free. null when absent or expired.
 */
function reachability(target) {
    const remote = target && typeof target === 'object' ? target : getRemote(target);
    if (!remote)
        return null;
    const st = slotFor(remote);
    if (!st.probe || Date.now() >= st.probeUntil)
        return null;
    return { ...st.probe, until: st.probeUntil };
}
/** True when contacting `target` will not wake a sleeping `deploy: true` SSH satellite. */
function isAwake(target) {
    const remote = target && typeof target === 'object' ? target : getRemote(target);
    if (!remote)
        return false;
    if (remote.kind !== 'ssh' || !remote.deploy)
        return true;
    const forward = stateFor(remote.name).forward;
    return !!(forward && forward.key === forwardKey(remote) && !forward.dead && !forward.closed && forward.ready !== null);
}
/** Record observed remote work (e.g. from a fetched slice reporting `working: true`). */
function noteRemoteWorking(target, at = Date.now()) {
    const remote = target && typeof target === 'object' ? target : getRemote(target);
    if (!remote)
        return;
    const st = slotFor(remote);
    if (at > st.lastWorkAt)
        st.lastWorkAt = at;
}
/** Pure in-memory check (never dials): true if any configured remote saw recent session work through this hub. */
function hasRecentRemoteWork(windowMs, now = Date.now()) {
    for (const remote of listRemotes()) {
        const st = slotFor(remote);
        if (st.lastWorkAt > 0 && now - st.lastWorkAt <= windowMs)
            return true;
    }
    return false;
}
/** Real traffic failures (the /hosts proxy's dials) count exactly like a failed probe. */
function noteTransportFailure(target, code, startedAt = Date.now()) {
    const remote = target && typeof target === 'object' ? target : getRemote(target);
    if (!remote)
        return;
    recordFailure(slotFor(remote), { reachable: false, error: code || 'unreachable', at: Date.now() }, startedAt);
}
/** The host answered real traffic. Only a probe lifts a refusal the host itself gave. */
function noteTransportSuccess(target) {
    const remote = target && typeof target === 'object' ? target : getRemote(target);
    if (!remote)
        return;
    const st = slotFor(remote);
    if (st.down && st.probe && !st.probe.reachable && st.probe.answered)
        return;
    recordSuccess(st, Date.now());
}
/** Confirmed down and not heard from since, even if its backoff slot has expired. */
function isDown(target) {
    const remote = target && typeof target === 'object' ? target : getRemote(target);
    return !!remote && slotFor(remote).down;
}
