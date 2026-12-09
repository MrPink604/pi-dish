// Generated from src/core/composer-drafts.ts; edit that source and run npm run build:core.
import type { RouteHandler } from './http-boundary';
export declare const COMPOSER_DRAFTS_CAPABILITY = "composerDraftsV1";
/** UTF-8 bytes of draft text; larger saves answer 413 and the draft stays on the device. */
export declare const MAX_DRAFT_BYTES: number;
export interface StoredDraft {
    text: string;
    rev: string;
    updatedAt: number | null;
}
export interface ComposerDraftPorts {
    sessionKnown(id: string): boolean;
    sessionPrivate(id: string): boolean;
}
/** The stored draft; only a missing file is no draft: an unreadable or malformed one throws `draft file unreadable`. */
export declare function readDraft(sessionId: string): StoredDraft;
export declare function createComposerDraftHandlers(ports: ComposerDraftPorts): {
    get: RouteHandler;
    put: RouteHandler;
    /** An accepted prompt equal to the stored draft clears it (a sender whose page predates draft sync). */
    clearIfSent(sessionId: string, message: unknown): void;
    removeSession(sessionId: string): void;
    /** Drops drafts untouched for 30 days. */
    prune(now?: number): void;
};
