// Generated from src/core/page-cards.ts; edit that source and run npm run build:core.
import type { RouteHandler } from './http-boundary';
/** `/api/sessions/:id/cards`; bump the name on a breaking change. */
export declare const PAGE_CARDS_CAPABILITY = "pageCardsV1";
export declare const MAX_CARD_HTML_BYTES: number;
export declare const MAX_CARD_VALUE_BYTES: number;
export interface PageCardPorts {
    sessionKnown(sessionId: string): boolean;
    /** Resolves to null once the session took it, or to why that is unconfirmed (SessionCommandHandlers.deliverText). */
    deliverMessage(sessionId: string, text: string): Promise<string | null>;
}
export interface PageCardHandlers {
    list: RouteHandler;
    html: RouteHandler;
    send: RouteHandler;
    /** Tells a session's open streams that its cards changed; they read the list again. */
    changed(sessionId: string): void;
    subscribe(sessionId: string, listener: () => void): () => void;
}
/** The message a session receives for one value. Its JSON was checked by the caller. */
export declare function formatCardMessage(title: unknown, token: string, json: string, auto: boolean, ompRecipient: boolean): string;
export declare function createPageCardHandlers(ports: PageCardPorts): PageCardHandlers;
