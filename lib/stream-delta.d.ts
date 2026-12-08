// Generated from src/core/stream-delta.ts; edit that source and run npm run build:core.
export type StreamDeltaBlockType = 'text' | 'thinking';
export interface StreamDeltaBlock {
    readonly type: StreamDeltaBlockType;
    readonly text: string;
}
export interface StreamDeltaPatch {
    readonly i: number;
    readonly type: StreamDeltaBlockType;
    readonly append: string;
}
export interface StreamDeltaBaseMeta {
    readonly base: number;
    readonly seq: 0;
    readonly len: number;
    readonly hash: string;
}
export interface StreamDeltaFrame {
    readonly base: number;
    readonly seq: number;
    readonly len: number;
    readonly hash: string;
    readonly blocks: readonly StreamDeltaPatch[];
}
export interface StreamDeltaIntegrity {
    readonly len: number;
    readonly hash: string;
}
/** Extract append-only text/thinking blocks; returns null on toolCall, media, string content, or non-assistant. */
export declare function extractDeltaBlocks(message: unknown): StreamDeltaBlock[] | null;
/** Envelope identity for an assistant stream message; any change forces a fresh full base snapshot. */
export declare function assistantEnvelopeSignature(message: unknown): string | null;
/** FNV-1a 32-bit checksum and total UTF-16 code-unit length across all blocks and boundaries. */
export declare function deltaBlocksIntegrity(blocks: readonly StreamDeltaBlock[]): StreamDeltaIntegrity;
/** Append-only patches from `prev` to `next`, or null on any non-append mutation. */
export declare function computeDeltaPatches(prev: readonly StreamDeltaBlock[], next: readonly StreamDeltaBlock[]): StreamDeltaPatch[] | null;
export declare function decodeDeltaBaseMeta(value: unknown): StreamDeltaBaseMeta | null;
export declare function decodeDeltaFrame(value: unknown): StreamDeltaFrame | null;
/** Apply a validated delta frame without mutating `prev`; returns null on index/type/length/hash mismatch. */
export declare function applyDeltaPatches(prev: readonly StreamDeltaBlock[], frame: StreamDeltaFrame): StreamDeltaBlock[] | null;
