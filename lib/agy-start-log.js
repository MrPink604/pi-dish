// Generated from src/core/agy-start-log.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AGY_START_LOG_ENV = void 0;
exports.newAgyStartLogPath = newAgyStartLogPath;
exports.openAgyStartLog = openAgyStartLog;
exports.recordAgyStartFailure = recordAgyStartFailure;
/**
 * A bounded on-disk record of one Antigravity relay start. pi-dish names the
 * file and passes it in `PI_DISH_AGY_START_LOG`; the relay appends its
 * handshake steps, agy's stderr and exit status up to publishing its claim, and
 * pi-dish deletes the file once it accepts that claim. When no registration
 * arrives in time, pi-dish keeps the file, appends its verdict and the tail of
 * agy's own log (which pi-dish prunes within hours), and quotes the last step
 * in the error it returns.
 *
 * Lines are `<ISO time> <kind>: <text>`. Only method names, process ids, exit
 * codes, stderr and agy log lines are written: never the spawn token, the
 * configured command or prompt text.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const dish_store_1 = require("./dish-store");
exports.AGY_START_LOG_ENV = 'PI_DISH_AGY_START_LOG';
const MAX_START_LOGS = 20;
/** The relay's share; pi-dish's verdict and the agy log tail come on top. */
const MAX_RELAY_BYTES = 24 * 1024;
const MAX_LINE_CHARS = 400;
const AGY_LOG_TAIL_LINES = 30;
const AGY_LOG_TAIL_CHARS = 240;
const AGY_LOG_TAIL_BYTES = 64 * 1024;
function line(kind, text) {
    const flat = text.replace(/\s*\n\s*/g, ' | ');
    return `${new Date().toISOString()} ${kind}: ${flat.length > MAX_LINE_CHARS ? `${flat.slice(0, MAX_LINE_CHARS)}…` : flat}\n`;
}
/** A fresh path for one launch; the oldest records beyond the cap are removed. */
function newAgyStartLogPath() {
    const dir = path.join((0, dish_store_1.dishDir)(), 'agy', 'start-logs');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
        // ISO-stamped names sort oldest first.
        const names = fs.readdirSync(dir).filter(name => name.endsWith('.log')).sort();
        for (const name of names.slice(0, Math.max(0, names.length - (MAX_START_LOGS - 1)))) {
            try {
                fs.unlinkSync(path.join(dir, name));
            }
            catch { }
        }
    }
    catch { }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    return path.join(dir, `${stamp}-${crypto.randomBytes(4).toString('hex')}.log`);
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
function agyLogTail(file) {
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
        // agy's glog lines only: multi-line JSON bodies it dumps are skipped.
        return buffer.toString('utf8').split('\n').filter(entry => /^[IWEF]\d{4} /.test(entry))
            .slice(-AGY_LOG_TAIL_LINES)
            .map(entry => entry.length > AGY_LOG_TAIL_CHARS ? `${entry.slice(0, AGY_LOG_TAIL_CHARS)}…` : entry);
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
 * Keep a failed start's record: append pi-dish's verdict and agy's log tail,
 * and return the sentence its launch error carries.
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
    const tail = agyLog ? agyLogTail(agyLog) : [];
    try {
        fs.appendFileSync(file, line('pi-dish', verdict) + tail.map(entry => line('agy-log-tail', entry)).join(''), { mode: 0o600 });
    }
    catch { }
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
    else if (stderr)
        parts.push(`agy stderr: ${stderr}`);
    if (agyLog)
        parts.push(`agy log: ${agyLog}.`);
    parts.push(`Start log: ${file}`);
    return parts.join(' ');
}
