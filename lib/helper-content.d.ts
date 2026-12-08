// Generated from src/core/helper-content.ts; edit that source and run npm run build:core.
import type { ImageBlock, VideoBlock } from './helper-types';
export declare function extractTextContent(content: unknown): string;
/** Text blocks only: extractTextContent joins non-text blocks as empty lines, so it can't equal a prompt's echo once an image is attached. */
export declare function extractTextBlocks(content: unknown): string;
/** Prime's Python kernel tool wraps shell access in bash('...'): surface that command, else the first code line. */
export declare function ipythonCodeSummary(code: unknown): string;
export declare function getToolSummary(toolName: string, args: unknown): string;
/**
 * Unwrap Prime's `BashResult(exit_code=0, output='...', duration=0.017)` repr to
 * its output. Null for anything else, including a partial streaming prefix.
 * Linear time (the server classifies with it on the request path): the quoted
 * output is any run without line terminators whose quote characters are each
 * escaped, ending at the latest quote the closing tail accepts — the language
 * and capture of `output=(['"])((?:\\.|(?!\2).)*)\2`, without its backtracking.
 */
export declare function parseIpythonResult(text: unknown): {
    exitCode: number;
    output: string;
    durationMs: number | null;
} | null;
/** The object or array formatJsonToolOutput pretty-prints, else null; the server shares it so it never caps output the browser would format. */
export declare function parseJsonToolOutput(content: string): object | null;
export declare function pythonReprUnescape(text: string): string;
/** Drives `.message.no-text` (focus mode, tool grouping); shared by static and streaming renderers. */
export declare function messageHasVisibleText(msg: unknown): boolean;
export declare function getToolOutputText(partialResult: unknown): string;
/** Live events carry `{ data, mimeType }`; history pages project bytes to `{ url, mimeType }`. mimeType defaults to image/png. */
export declare function extractImageBlocks(content: unknown): ImageBlock[];
/** Extract explicit video blocks or video-typed file/attachment blocks from message content. */
export declare function extractVideoBlocks(content: unknown): VideoBlock[];
