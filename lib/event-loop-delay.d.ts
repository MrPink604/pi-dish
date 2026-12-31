// Generated from src/core/event-loop-delay.ts; edit that source and run npm run build:core.
export interface EventLoopDelayPorts {
    now(): number;
    every(ms: number, tick: () => void): {
        unref(): void;
    };
    log(line: string): void;
}
/**
 * Logs `{"event":"event-loop-delay","ms":N}` when nothing else could run for over half a second, so a dropout the hub
 * reports can be matched to one. At most one line per ten seconds; it carries the longest delay since the last.
 */
export declare function watchEventLoopDelay({ now, every, log, }?: Partial<EventLoopDelayPorts>): void;
