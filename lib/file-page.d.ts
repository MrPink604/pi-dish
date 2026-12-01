// Generated from src/core/file-page.ts; edit that source and run npm run build:core.
import type { FileViewerFile } from './file-mention';
export interface FilePageOptions {
    token: string;
    root: string;
    title?: unknown;
    file: FileViewerFile;
    /** Owner app view (main listener, not anonymous public share): show Back-to-chat control. */
    owner?: boolean;
}
export declare const FILE_PAGE_VIDEO_SCRIPT_HASH: string;
export declare function renderFilePage({ token, root, title, file, owner }: FilePageOptions): string;
