// Generated from src/core/agy-start-log.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AGY_START_LOG_ENV = void 0;
exports.newAgyStartLogPath = newAgyStartLogPath;
exports.removeAgyStartLog = removeAgyStartLog;
exports.describeStartError = describeStartError;
exports.openAgyStartLog = openAgyStartLog;
exports.recordAgyStartFailure = recordAgyStartFailure;
/**
 * A bounded on-disk record of one Antigravity relay start. pi-dish names the
 * file and passes it in `PI_DISH_AGY_START_LOG`; the relay appends its
 * handshake steps, agy's version, stderr volume and exit status up to
 * publishing its claim, and pi-dish deletes the file once it accepts that claim.
 * When no registration arrives in time, pi-dish keeps the file, appends its
 * verdict and the recognised events from the tail of agy's own log (which
 * pi-dish prunes within hours), and quotes the last step in the error it returns.
 *
 * Lines are `<ISO time> <kind>: <text>`. Every text is composed here or by the
 * relay from its own values; nothing agy prints is copied. agy's stderr is
 * only counted, error messages are reduced to fixed descriptions, and agy log
 * lines contribute only allowlisted tokens. Every file operation is
 * best-effort: a start log never affects the launch it describes.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const dish_store_1 = require("./dish-store");
exports.AGY_START_LOG_ENV = 'PI_DISH_AGY_START_LOG';
const MAX_START_LOGS = 20;
/** The relay's share; pi-dish's verdict and the agy log events come on top. */
const MAX_RELAY_BYTES = 24 * 1024;
const AGY_LOG_EVENTS = 30;
const AGY_LOG_TAIL_BYTES = 64 * 1024;
/** Code Assist calls agy's startup and turns wait on. */
const AGY_LOG_METHODS = ['loadCodeAssist', 'FetchConfig', 'fetchAvailableModels', 'fetchAdminControls', 'fetchUserInfo', 'streamGenerateContent'];
const ACP_METHODS = ['initialize', 'session/new', 'session/load', 'session/resume', 'session/list', 'session/prompt', 'session/close'];
const AGY_LOG_PHRASES = [
    'Booting backend', 'authenticated successfully', 'serving AICode FetchConfig flags', 'UseAICodeMendel routing switch changed',
    'Created conversation', 'failed to create conversation: canceled', 'context deadline exceeded',
    'The service is currently unavailable', 'Received signal terminated', 'Language server shutting down',
];
function line(kind, text) {
    return `${new Date().toISOString()} ${kind}: ${text}\n`;
}
/** Keep the newest `keep` records; ISO-stamped names sort oldest first. */
function prune(keep) {
    const dir = path.join((0, dish_store_1.dishDir)(), 'agy', 'start-logs');
    try {
        const names = fs.readdirSync(dir).filter(name => name.endsWith('.log')).sort();
        for (const name of names.slice(0, Math.max(0, names.length - keep))) {
            try {
                fs.unlinkSync(path.join(dir, name));
            }
            catch { }
        }
    }
    catch { }
}
/** A fresh path for one launch, leaving room for it under the cap. */
function newAgyStartLogPath() {
    const dir = path.join((0, dish_store_1.dishDir)(), 'agy', 'start-logs');
    try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    catch { }
    prune(MAX_START_LOGS - 1);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    return path.join(dir, `${stamp}-${crypto.randomBytes(4).toString('hex')}.log`);
}
/** Delete an accepted start's record; a failure leaves a stale file, never a failed launch. */
function removeAgyStartLog(file) {
    try {
        fs.rmSync(file, { force: true });
    }
    catch { }
}
/**
 * A fixed description of a startup failure. agy-supplied text (JSON-RPC error
 * messages, the stderr tail in its exit error) is never passed through.
 */
function describeStartError(error) {
    const message = error instanceof Error ? error.message : '';
    if (error instanceof Error && error.code === 'ENOENT')
        return 'the agy command was not found';
    const timeout = / timed out after (\d+)ms$/.exec(message);
    if (timeout)
        return `timed out after ${timeout[1]}ms`;
    const exited = /^agy exited with code (-?\d+|null)\b/.exec(message);
    if (exited)
        return `agy exited with code ${exited[1]}`;
    if (/Authentication required|not signed in/i.test(message))
        return 'agy is not signed in';
    if (message.startsWith('Cannot bind bridge socket '))
        return 'the bridge socket could not be bound';
    return 'an error whose text is not recorded';
}
/** The relay's writer for the path pi-dish passed; null when it passed none. */
function openAgyStartLog(file) {
    if (!file)
        return null;
    let written = 0;
    let full = false;
    let done = false;
    const append = (text) => {
        // Synchronous: a pane kill must not lose the step that was waiting.
        try {
            fs.appendFileSync(file, text, { mode: 0o600 });
        }
        catch { }
    };
    const trace = (kind, text) => {
        if (done || full)
            return;
        const entry = line(kind, text);
        written += Buffer.byteLength(entry);
        if (written > MAX_RELAY_BYTES) {
            full = true;
            append(line('info', 'start log limit reached; later relay lines dropped'));
            return;
        }
        append(entry);
    };
    return {
        trace,
        finish(step) {
            trace('step', step);
            done = true;
        },
    };
}
/** One agy glog line reduced to its time, level and allowlisted tokens; null when nothing is recognised. */
function agyLogEvent(entry) {
    const head = /^([IWEF])\d{4} (\d\d:\d\d:\d\d\.\d{6}) /.exec(entry);
    if (!head)
        return null;
    const tokens = [];
    const request = /ACP Request received: (\S+)/.exec(entry);
    if (request && ACP_METHODS.includes(request[1]))
        tokens.push(`request ${request[1]}`);
    for (const method of AGY_LOG_METHODS)
        if (new RegExp(`\\b${method}\\b`).test(entry))
            tokens.push(method);
    const status = /\(code (\d{3})\)/.exec(entry);
    if (status)
        tokens.push(`status ${status[1]}`);
    for (const phrase of AGY_LOG_PHRASES)
        if (entry.includes(phrase))
            tokens.push(phrase);
    return tokens.length ? `${head[2]} ${head[1]} ${tokens.join('; ')}` : null;
}
function agyLogEvents(file) {
    // Only agy logs pi-dish itself directs, never a path read from elsewhere.
    if (path.dirname(file) !== path.join((0, dish_store_1.dishDir)(), 'agy', 'logs'))
        return [];
    let fd = null;
    try {
        fd = fs.openSync(file, 'r');
        const size = fs.fstatSync(fd).size;
        const length = Math.min(size, AGY_LOG_TAIL_BYTES);
        const buffer = Buffer.alloc(length);
        fs.readSync(fd, buffer, 0, length, size - length);
        return buffer.toString('utf8').split('\n').map(agyLogEvent).filter(event => event !== null).slice(-AGY_LOG_EVENTS);
    }
    catch {
        return [];
    }
    finally {
        if (fd !== null)
            try {
                fs.closeSync(fd);
            }
            catch { }
    }
}
/**
 * Keep a failed start's record: append pi-dish's verdict and agy's recognised
 * log events, and return the sentence its launch error carries.
 */
function recordAgyStartFailure(file, verdict) {
    let text = '';
    try {
        text = fs.readFileSync(file, 'utf8');
    }
    catch { }
    const entries = text.split('\n').map(entry => /^(\S+) ([a-z-]+): (.*)$/.exec(entry)).filter(match => match !== null);
    const last = (kind) => entries.filter(match => match[2] === kind).at(-1) ?? null;
    const step = last('step');
    const agyLog = last('agy-log')?.[3] ?? null;
    const stderr = last('stderr')?.[3] ?? null;
    const exit = last('exit')?.[3] ?? null;
    const now = Date.now();
    const events = agyLog ? agyLogEvents(agyLog) : [];
    try {
        fs.appendFileSync(file, line('pi-dish', verdict) + events.map(event => line('agy-log-event', event)).join(''), { mode: 0o600 });
    }
    catch { }
    prune(MAX_START_LOGS);
    const parts = [];
    if (step) {
        const seconds = Math.max(0, (now - Date.parse(step[1])) / 1000).toFixed(1);
        parts.push(`Last startup step: ${step[3]} (${seconds}s before pi-dish gave up).`);
    }
    else {
        parts.push('The relay recorded no startup step.');
    }
    if (exit)
        parts.push(`${exit}.`);
    if (stderr)
        parts.push(`agy stderr: ${stderr}.`);
    if (events.length)
        parts.push(`Last agy log event: ${events.at(-1)}.`);
    if (agyLog)
        parts.push(`agy log: ${agyLog}.`);
    parts.push(`Start log: ${file}`);
    return parts.join(' ');
}
