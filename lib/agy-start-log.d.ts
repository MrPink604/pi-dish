// Generated from src/core/agy-start-log.ts; edit that source and run npm run build:core.
export declare const AGY_START_LOG_ENV = "PI_DISH_AGY_START_LOG";
export type AgyStartTrace = (kind: 'step' | 'info' | 'stderr' | 'exit' | 'agy-log', text: string) => void;
export interface AgyStartLog {
    trace: AgyStartTrace;
    /** The relay published its claim: record that last step and stop writing. */
    finish(step: string): void;
}
/** A fresh path for one launch; the oldest records beyond the cap are removed. */
export declare function newAgyStartLogPath(): string;
/** The relay's writer for the path pi-dish passed; null when it passed none. */
export declare function openAgyStartLog(file: string | null | undefined): AgyStartLog | null;
/**
 * Keep a failed start's record: append pi-dish's verdict and agy's log tail,
 * and return the sentence its launch error carries.
 */
export declare function recordAgyStartFailure(file: string, verdict: string): string;
