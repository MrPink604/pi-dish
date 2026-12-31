// Generated from src/core/diagnostic-log.ts; edit that source and run npm run build:core.
export type Diagnostic = {
    event: 'host_down' | 'host_up';
    host: string;
    failures: number;
    spanMs: number;
    code: string;
} | {
    event: 'event-loop-delay';
    ms: number;
};
/** Writes one record at a time; while `maxQueued` are waiting, new ones are dropped. */
export declare function createDiagnosticLog(file: string, { maxBytes, maxQueued }?: {
    maxBytes?: number | undefined;
    maxQueued?: number | undefined;
}): (entry: Diagnostic) => void;
/** Called once by a starting server; until then nothing is recorded, so code under test never writes to a real HOME. */
export declare function startDiagnosticLog(file?: string): void;
export declare function recordDiagnostic(entry: Diagnostic): void;
