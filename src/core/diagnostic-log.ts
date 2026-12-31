/**
 * The server's own diagnostics in ~/.pi/dish/logs/diagnostics.jsonl, which
 * outlives the tmux pane it logs to. Only the values below are written, never
 * log or error text. Best effort: recording never throws, waits or blocks.
 */
import { constants, promises as fs } from 'node:fs';
import path = require('node:path');
import { dishDir } from './dish-store';
import { errorMessage } from './http-boundary';

export type Diagnostic =
  | { event: 'host_down' | 'host_up'; host: string; failures: number; spanMs: number; code: string }
  | { event: 'event-loop-delay'; ms: number };

/** Opens for append without following a symlink or waiting for a FIFO's reader. */
async function openLog(file: string): Promise<fs.FileHandle> {
  const handle = await fs.open(file,
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    if (!(await handle.stat()).isFile()) throw new Error('not a regular file');
    await handle.chmod(0o600);
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function append(file: string, line: string, maxBytes: number): Promise<void> {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  // Through a handle, so a symlinked directory is refused and its target's mode left alone.
  const folder = await fs.open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await folder.chmod(0o700); } finally { await folder.close(); }
  let handle = await openLog(file);
  try {
    const { size } = await handle.stat();
    if (size > 0 && size + Buffer.byteLength(line) > maxBytes) {
      // A failed rotation drops the record, so the file never outgrows its cap.
      await fs.rename(file, `${file}.1`);
      await handle.close();
      handle = await openLog(file);
    }
    await handle.appendFile(line);
  } finally {
    await handle.close();
  }
}

/** Writes one record at a time; while `maxQueued` are waiting, new ones are dropped. */
export function createDiagnosticLog(file: string, { maxBytes = 1024 * 1024, maxQueued = 100 } = {}): (entry: Diagnostic) => void {
  const queue: string[] = [];
  let reported = false;
  const drain = async (): Promise<void> => {
    for (let line = queue[0]; line !== undefined; queue.shift(), line = queue[0]) {
      try {
        await append(file, line, maxBytes);
      } catch (error) {
        if (!reported) console.error(`[diagnostics] cannot write ${file}: ${errorMessage(error)}`);
        reported = true;
      }
    }
  };
  return entry => {
    if (queue.length >= maxQueued) return;
    queue.push(`${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`);
    if (queue.length === 1) void drain();
  };
}

let write: ((entry: Diagnostic) => void) | null = null;

/** Called once by a starting server; until then nothing is recorded, so code under test never writes to a real HOME. */
export function startDiagnosticLog(file = path.join(dishDir(), 'logs', 'diagnostics.jsonl')): void {
  write = createDiagnosticLog(file);
}

export function recordDiagnostic(entry: Diagnostic): void {
  write?.(entry);
}
