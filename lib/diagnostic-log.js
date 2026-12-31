// Generated from src/core/diagnostic-log.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createDiagnosticLog = createDiagnosticLog;
exports.startDiagnosticLog = startDiagnosticLog;
exports.recordDiagnostic = recordDiagnostic;
/**
 * The server's own diagnostics in ~/.pi/dish/logs/diagnostics.jsonl, which
 * outlives the tmux pane it logs to. Only the values below are written, never
 * log or error text. Best effort: recording never throws, waits or blocks.
 */
const node_fs_1 = require("node:fs");
const path = require("node:path");
const dish_store_1 = require("./dish-store");
const http_boundary_1 = require("./http-boundary");
/** Opens for append without following a symlink or waiting for a FIFO's reader. */
async function openLog(file) {
    const handle = await node_fs_1.promises.open(file, node_fs_1.constants.O_WRONLY | node_fs_1.constants.O_APPEND | node_fs_1.constants.O_CREAT | node_fs_1.constants.O_NOFOLLOW | node_fs_1.constants.O_NONBLOCK, 0o600);
    try {
        if (!(await handle.stat()).isFile())
            throw new Error('not a regular file');
        await handle.chmod(0o600);
        return handle;
    }
    catch (error) {
        await handle.close();
        throw error;
    }
}
async function append(file, line, maxBytes) {
    const dir = path.dirname(file);
    await node_fs_1.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    // Through a handle, so a symlinked directory is refused and its target's mode left alone.
    const folder = await node_fs_1.promises.open(dir, node_fs_1.constants.O_RDONLY | node_fs_1.constants.O_DIRECTORY | node_fs_1.constants.O_NOFOLLOW);
    try {
        await folder.chmod(0o700);
    }
    finally {
        await folder.close();
    }
    let handle = await openLog(file);
    try {
        const { size } = await handle.stat();
        if (size > 0 && size + Buffer.byteLength(line) > maxBytes) {
            // A failed rotation drops the record, so the file never outgrows its cap.
            await node_fs_1.promises.rename(file, `${file}.1`);
            await handle.close();
            handle = await openLog(file);
        }
        await handle.appendFile(line);
    }
    finally {
        await handle.close();
    }
}
/** Writes one record at a time; while `maxQueued` are waiting, new ones are dropped. */
function createDiagnosticLog(file, { maxBytes = 1024 * 1024, maxQueued = 100 } = {}) {
    const queue = [];
    let reported = false;
    const drain = async () => {
        for (let line = queue[0]; line !== undefined; queue.shift(), line = queue[0]) {
            try {
                await append(file, line, maxBytes);
            }
            catch (error) {
                if (!reported)
                    console.error(`[diagnostics] cannot write ${file}: ${(0, http_boundary_1.errorMessage)(error)}`);
                reported = true;
            }
        }
    };
    return entry => {
        if (queue.length >= maxQueued)
            return;
        queue.push(`${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`);
        if (queue.length === 1)
            void drain();
    };
}
let write = null;
/** Called once by a starting server; until then nothing is recorded, so code under test never writes to a real HOME. */
function startDiagnosticLog(file = path.join((0, dish_store_1.dishDir)(), 'logs', 'diagnostics.jsonl')) {
    write = createDiagnosticLog(file);
}
function recordDiagnostic(entry) {
    write?.(entry);
}
