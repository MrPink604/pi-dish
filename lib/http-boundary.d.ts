// Generated from src/core/http-boundary.ts; edit that source and run npm run build:core.
import type { Request, RequestHandler, Response } from 'express';
import type { ParsedQs } from 'qs';
export type ApplicationRequest = Request<Record<string, string>, unknown, unknown, ParsedQs, Record<string, unknown>>;
export type ApplicationResponse = Response<unknown, Record<string, unknown>>;
export type RouteHandler = RequestHandler<Record<string, string>, unknown, unknown, ParsedQs, Record<string, unknown>>;
/** Express leaves parsed JSON untyped; every route body is a boundary object. */
export declare function requestBody(req: {
    body?: unknown;
}): Record<string, unknown>;
/** Errors carry their HTTP status as ad-hoc fields; both spellings are in use. */
export interface HttpError extends Error {
    statusCode?: number;
    status?: number;
}
export declare function errorMessage(error: unknown): string;
/**
 * For server logs. An error whose message carries client-only detail (a
 * harness's captured terminal output) supplies a `logSummary`; log that instead.
 */
export declare function logSafeErrorMessage(error: unknown): string;
/**
 * A wrapper error built from `cause`'s message keeps `cause`'s log-safe
 * summary (plus `suffix`), for `logSafeErrorMessage` and `console.error`.
 */
export declare function carryLogSummary<E extends Error>(cause: unknown, wrapped: E, suffix?: string): E;
export declare function errorStatus(error: unknown, fallback: number): number;
export declare function httpError(message: string, statusCode: number): HttpError;
