import { recordDiagnostic } from './diagnostic-log';

const SAMPLE_MS = 100;
const REPORT_OVER_MS = 500;
const REPORT_EVERY_MS = 10_000;

export interface EventLoopDelayPorts {
  now(): number;
  every(ms: number, tick: () => void): { unref(): void };
  log(line: string): void;
}

/**
 * Logs `{"event":"event-loop-delay","ms":N}` when nothing else could run for over half a second, so a dropout the hub
 * reports can be matched to one. At most one line per ten seconds; it carries the longest delay since the last.
 */
export function watchEventLoopDelay({
  now = () => performance.now(), every = (ms, tick) => setInterval(tick, ms), log = line => console.warn(line),
}: Partial<EventLoopDelayPorts> = {}): void {
  let last = now();
  let loggedAt = -Infinity;
  let longest = 0;
  every(SAMPLE_MS, () => {
    const at = now();
    longest = Math.max(longest, at - last - SAMPLE_MS);
    last = at;
    if (longest <= REPORT_OVER_MS || at - loggedAt < REPORT_EVERY_MS) return;
    const entry = { event: 'event-loop-delay' as const, ms: Math.round(longest) };
    log(JSON.stringify(entry));
    recordDiagnostic(entry);
    loggedAt = at;
    longest = 0;
  }).unref();
}
