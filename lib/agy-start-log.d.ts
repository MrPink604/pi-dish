// Generated from src/core/agy-start-log.ts; edit that source and run npm run build:core.
export declare const AGY_START_LOG_ENV = "PI_DISH_AGY_START_LOG";
export type AgyStartTrace = (kind: 'step' | 'info' | 'stderr' | 'exit' | 'agy-log', text: string) => void;
export interface AgyStartLog {
    trace: AgyStartTrace;
    /** The relay published its claim: record that last step and stop writing. */
    finish(step: string): void;
}
/** A fresh path for one launch, leaving room for it under the cap. */
export declare function newAgyStartLogPath(): string;
/** Delete an accepted start's record; a failure leaves a stale file, never a failed launch. */
export declare function removeAgyStartLog(file: string): void;
/**
 * A fixed description of a startup failure. agy-supplied text (JSON-RPC error
 * messages, the stderr tail in its exit error) is never passed through.
 */
export declare function describeStartError(error: unknown): string;
/** The relay's writer for the path pi-dish passed; null when it passed none. */
export declare function openAgyStartLog(file: string | null | undefined): AgyStartLog | null;
/**
 * Keep a failed start's record: append pi-dish's verdict and agy's recognised
 * log events, and return the sentence its launch error carries.
 */
export declare function recordAgyStartFailure(file: string, verdict: string): string;
