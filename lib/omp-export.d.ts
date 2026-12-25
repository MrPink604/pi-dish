// Generated from src/core/omp-export.ts; edit that source and run npm run build:core.
export interface OmpShareTool {
    name: string;
    description: string;
}
export interface OmpShareSnapshot {
    systemPrompt?: string;
    tools?: OmpShareTool[];
}
/** Native export fields remain opaque except for the validated entries array. */
export interface OmpExportData {
    [key: string]: unknown;
    entries: unknown[];
}
export interface OmpExportOptions {
    snapshot?: unknown;
    /** Transcript bytes already read; exported from a temporary view instead of sessionPath. */
    content?: string;
}
/** Imports retain Buffer's permissive base64 decoding; exports enforce the alphabet. */
export declare function readOmpExportData(html: string, policy?: 'export' | 'import'): OmpExportData;
export declare function injectOmpExportSnapshot(html: string, snapshot: unknown): string;
/** Strips trailing `<vault-attachments>` blocks from user messages in exported JSONL copies. */
export declare function stripVaultAttachmentsFromJsonl(raw: string): string;
/** Strips trailing `<vault-attachments>` blocks from user messages in imported OMP HTML shares. */
export declare function stripVaultAttachmentsFromOmpHtml(html: string): string;
export declare function exportOmpSessionHtml(sessionPath: string, outputPath: string, { snapshot, content }?: OmpExportOptions): Promise<string>;
