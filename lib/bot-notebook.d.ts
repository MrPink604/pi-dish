// Generated from src/core/bot-notebook.ts; edit that source and run npm run build:core.
/**
 * Pure section parsing, patching, section reading, and over-cap diagnostics for
 * a bot's markdown notebook (`context_notes`).
 *
 * Sections are markdown `## ` headings (column 0, outside closed fenced code
 * blocks); each section runs to the next `## ` heading or the end of the
 * notebook. Headings match strictly on the text after `## `, trimmed.
 */
export declare const BOT_MEMORY_KIND = "bot.memory";
export interface NotebookSection {
    /** Trimmed text after `## `. */
    heading: string;
    /** Start character offset of the `## ` line in the document. */
    start: number;
    /** End character offset of the heading line (before any `\r` or `\n`). */
    headingEnd: number;
    /** Start character offset of the section body (after the heading line's newline, or `doc.length`). */
    bodyStart: number;
    /** End character offset of the section (start of the next `## ` line, or `doc.length`). */
    end: number;
}
export type NotebookPatchOp = {
    op: 'replace_section';
    heading: string;
    text: string;
} | {
    op: 'append_section';
    heading: string;
    text: string;
} | {
    op: 'add_section';
    heading: string;
    text: string;
    after?: string;
} | {
    op: 'delete_section';
    heading: string;
} | {
    op: 'replace_text';
    find: string;
    text: string;
};
export type NotebookResult<T> = {
    ok: true;
    value: T;
} | {
    ok: false;
    error: string;
};
export interface NotebookSectionSize {
    label: string;
    bytes: number;
}
export interface NotebookPatchMemory {
    notebook: string;
    notebookSavedIn: number;
    lastPatchTask?: string;
    readonly windows: readonly unknown[];
}
export interface NotebookPatchStore {
    taskId: string;
    snapshot: () => Promise<NotebookPatchMemory | undefined>;
    commit: <T>(change: (memory: NotebookPatchMemory) => T) => Promise<T>;
}
/** Parse all `## ` sections in `doc`, ignoring `## ` lines inside closed fenced code blocks. */
export declare function parseNotebookSections(doc: string): NotebookSection[];
export declare function formatExistingHeadings(sections: readonly NotebookSection[]): string;
/** Read a single `## ` section by trimmed heading, including its heading line. */
export declare function readNotebookSection(doc: string, heading: string): NotebookResult<string>;
/**
 * UTF-8 byte breakdown of `doc`, largest first: each `## ` section (its full
 * span up to the next `## ` heading or EOF) plus `(preamble)` when text precedes
 * the first `## ` heading. The returned byte counts sum to `Buffer.byteLength(doc, 'utf8')`.
 */
export declare function notebookSectionSizes(doc: string): NotebookSectionSize[];
/** Refusal message when `candidate` exceeds `maxBytes`, with exact byte deficit and top-20 section sizes. */
export declare function formatOverCapRefusal(candidate: string, maxBytes: number): string;
/**
 * Apply `ops` sequentially and atomically to `notebook`, checking `maxBytes` on
 * the resulting notebook. Any op failure or cap violation returns `{ ok: false }`
 * without modifying anything.
 */
export declare function applyNotebookPatch(notebook: string, ops: readonly NotebookPatchOp[], maxBytes: number): NotebookResult<{
    notebook: string;
    bytes: number;
}>;
/**
 * Replay-safe patch execution over a durable notebook store: checks `lastPatchTask`
 * before applying so a crashed tool task that already committed returns success
 * with the current byte count instead of re-applying or failing.
 */
export declare function executeNotebookPatch(store: NotebookPatchStore, ops: readonly NotebookPatchOp[], maxBytes: number): Promise<NotebookResult<{
    bytes: number;
}>>;
