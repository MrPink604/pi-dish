// Generated from src/core/transcript-catchup.ts; edit that source and run npm run build:core.
export interface CatchupEffects {
    assistant: boolean;
    echoes: string[];
    mood?: {
        description: string;
        face: string;
    };
}
/** Fold the omitted prefix without projecting tool results or decoding render rows.
 * Only the last mood is visible; every pending prompt needs its own matching echo. */
export declare function catchupEffects(rows: readonly unknown[], start: number, end: number, collectEchoes: boolean): CatchupEffects;
