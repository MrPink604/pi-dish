// Generated from src/core/shares.ts; edit that source and run npm run build:core.
import type { SessionId } from './contracts';
export interface SessionShareRecord {
    sessionId: SessionId;
    createdAt: number;
    /** Absent on rows from before pd-7hi7; those never serve. */
    binding: SessionShareBinding;
    kind?: never;
}
export interface HtmlShareRecord {
    kind: 'html';
    createdAt: number;
    sessionId?: never;
}
/**
 * The transcript a token was created for: its inode and header id, never its
 * pathname. Appending keeps both; a file replaced under the same name, or a
 * rewrite to a new inode (e.g. an Antigravity re-import), changes them (pd-7hi7).
 */
export interface SessionShareBinding {
    harnessId: string;
    dev: string;
    ino: string;
    headerId: string | null;
}
export interface SessionShareDto {
    kind: 'session';
    sessionId: unknown;
    binding: unknown;
}
export interface HtmlShareDto {
    kind: 'html';
}
export type ShareDto = SessionShareDto | HtmlShareDto;
/** Identify the transcript open on fd (positional reads leave its offset at 0). */
export declare function transcriptBinding(fd: number, harnessId: string): SessionShareBinding;
export declare function sameBinding(current: SessionShareBinding, stored: unknown): boolean;
export declare function createShare(sessionId: unknown, binding: SessionShareBinding): string;
export declare function createHtmlShare(html: string | NodeJS.ArrayBufferView): string;
export declare function findShare(sessionId: unknown, binding: SessionShareBinding): string | null;
export declare function revokeShare(sessionId: unknown, binding: SessionShareBinding): string | null;
export declare function getShare(token: string): ShareDto | null;
export declare function getShareHtmlPath(token: string): string | null;
