// Generated from src/core/shares.ts; edit that source and run npm run build:core.
import type { SessionId } from './contracts';
export interface SessionShareRecord {
    sessionId: SessionId;
    createdAt: number;
    /** The source resolved at creation; a legacy record carries neither (pd-7hi7). */
    harnessId?: string;
    file?: string;
    kind?: never;
}
export interface HtmlShareRecord {
    kind: 'html';
    createdAt: number;
    sessionId?: never;
}
/** The transcript a session token was created for. */
export interface SessionShareBinding {
    harnessId: string;
    file: string;
}
export interface SessionShareDto {
    kind: 'session';
    sessionId: unknown;
    harnessId: unknown;
    file: unknown;
    legacy: boolean;
}
export interface HtmlShareDto {
    kind: 'html';
}
export type ShareDto = SessionShareDto | HtmlShareDto;
export interface SessionShareToken {
    token: string;
}
/** A live claim and discovery may spell one file differently. */
export declare function sameShareFile(a: string, b: string): boolean;
export declare function createShare(sessionId: unknown, binding: SessionShareBinding): string;
/** Bind a legacy record to the source it was just served from. */
export declare function bindShare(token: string, binding: SessionShareBinding): void;
export declare function createHtmlShare(html: string | NodeJS.ArrayBufferView): string;
export declare function revokeShare(sessionId: unknown): boolean;
export declare function getShare(token: string): ShareDto | null;
export declare function getShareForSession(sessionId: unknown): SessionShareToken | null;
export declare function getShareHtmlPath(token: string): string | null;
