// Generated from src/core/pages.ts; edit that source and run npm run build:core.
export interface CreatePageOptions {
    root: string;
    title?: unknown;
    sessionId?: unknown;
    renderer?: unknown;
    /** The session a form on this page answers to; once set it stays until the token rotates. */
    formRecipient?: unknown;
    /** Shows the page as a live card in that session's transcript; publishing without it keeps an existing card. */
    card?: PageCard | null;
}
/**
 * Where a page shows as a live card (page-cards.ts): after which message, and when it was last published there.
 * `private` is set once its session was seen to be private, and outlives that session's transcript.
 */
export interface PageCard {
    sessionId: string;
    anchor: number | null;
    at: number;
    private?: boolean;
}
/** A newly constructed persistence record, before a later untrusted disk read. */
export interface PageRecord {
    root: string;
    title: unknown;
    sessionId: unknown;
    renderer?: unknown;
    formRecipient?: unknown;
    card?: PageCard;
    createdAt: number;
}
/** Reads preserve legacy fields, including absent or malformed metadata. */
export interface PageDto extends Record<string, unknown> {
    root?: unknown;
    title?: unknown;
    sessionId: unknown;
    renderer?: unknown;
    formRecipient?: unknown;
    card?: unknown;
    createdAt?: unknown;
}
export interface ListedPageDto extends PageDto {
    token: unknown;
}
/** Re-publishing a resolved root reuses its token and refreshes its metadata. */
export declare function createPage({ root, title, sessionId, renderer, formRecipient, card }: CreatePageOptions): string;
export declare function revokePage(token: string): boolean;
/** Records a page's form recipient if none is set yet (a form added after publishing). */
export declare function bindFormRecipient(token: string, sessionId: string): void;
export declare function getPage(token: string): PageDto | null;
/** A page's card, or null when it has none or the stored one is malformed. */
export declare function pageCard(page: PageDto): PageCard | null;
export declare function markCardPrivate(token: string): void;
/** Newest first; do not drop malformed rows that the legacy list exposed. */
export declare function listPages(): ListedPageDto[];
