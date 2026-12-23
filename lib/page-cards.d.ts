// Generated from src/core/page-cards.ts; edit that source and run npm run build:core.
/**
 * Page cards: a published single-file page shown live in its session's
 * transcript. The card is a field of the page's `pages.json` row, so it shares
 * the page's token, title, live file and revocation. The browser wraps the
 * HTML in its own sandboxed frame (src/browser/page-cards.ts); a value the
 * page proposes comes back here as text and reaches the session as a message.
 */
import type { IncomingMessage } from 'http';
import type { RouteHandler } from './http-boundary';
import * as pages from './pages';
/** `/api/sessions/:id/cards`; bump the name on a breaking change. */
export declare const PAGE_CARDS_CAPABILITY = "pageCardsV1";
export declare const MAX_CARD_HTML_BYTES: number;
export declare const MAX_CARD_VALUE_BYTES: number;
export interface PageCardPorts {
    sessionKnown(sessionId: string): boolean;
    /** Resolves to null once the session took it, or to why that is unconfirmed (SessionCommandHandlers.deliverText). */
    deliverMessage(sessionId: string, text: string): Promise<string | null>;
    /** Whether the session's transcript is in a private root now. */
    sessionIsPrivate(sessionId: string): boolean;
    /** Whether the request carries the private-session PIN's unlock. */
    unlocked(req: IncomingMessage): boolean;
    transcriptFile(sessionId: string): string | null;
}
export interface PageCardHandlers {
    list: RouteHandler;
    html: RouteHandler;
    send: RouteHandler;
    /** Tells a session's open streams that its cards changed; they read the list again. */
    changed(sessionId: string): void;
    subscribe(sessionId: string, listener: () => void): () => void;
    /** Whether a page is a private session's card. Once seen private it stays so, whatever becomes of the transcript. */
    isPrivate(token: string, page: pages.PageDto): boolean;
    /** isPrivate, for a request without the unlock. */
    refused(req: IncomingMessage, token: string, page: pages.PageDto): boolean;
    /** Call before deleting transcripts, and the result with the files that went: it revokes their private sessions' cards. */
    beforeDelete(): (deleted: readonly string[]) => void;
}
/** The message a session receives for one value. Its JSON was checked by the caller. */
export declare function formatCardMessage(title: unknown, token: string, json: string, auto: boolean, ompRecipient: boolean): string;
export declare function createPageCardHandlers(ports: PageCardPorts): PageCardHandlers;
