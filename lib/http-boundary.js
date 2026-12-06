// Generated from src/core/http-boundary.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.requestBody = requestBody;
exports.errorMessage = errorMessage;
exports.logSafeErrorMessage = logSafeErrorMessage;
exports.carryLogSummary = carryLogSummary;
exports.errorStatus = errorStatus;
exports.httpError = httpError;
const node_util_1 = require("node:util");
const helper_values_1 = require("./helper-values");
/** Express leaves parsed JSON untyped; every route body is a boundary object. */
function requestBody(req) {
    return (req.body ?? {});
}
function errorMessage(error) {
    return (0, helper_values_1.record)(error) && typeof error.message === 'string' ? error.message : String(error);
}
/**
 * For server logs. An error whose message carries client-only detail (a
 * harness's captured terminal output) supplies a `logSummary`; log that instead.
 */
function logSafeErrorMessage(error) {
    return (0, helper_values_1.record)(error) && typeof error.logSummary === 'string' ? error.logSummary : errorMessage(error);
}
/**
 * A wrapper error built from `cause`'s message keeps `cause`'s log-safe
 * summary (plus `suffix`), for `logSafeErrorMessage` and `console.error`.
 */
function carryLogSummary(cause, wrapped, suffix = '') {
    if (!(0, helper_values_1.record)(cause) || typeof cause.logSummary !== 'string')
        return wrapped;
    const logSummary = cause.logSummary + suffix;
    Object.defineProperties(wrapped, {
        logSummary: { value: logSummary },
        [node_util_1.inspect.custom]: { value: () => `${wrapped.name}: ${logSummary}` },
    });
    return wrapped;
}
function errorStatus(error, fallback) {
    if ((0, helper_values_1.record)(error)) {
        if (typeof error.statusCode === 'number')
            return error.statusCode;
        if (typeof error.status === 'number')
            return error.status;
    }
    return fallback;
}
function httpError(message, statusCode) {
    return Object.assign(new Error(message), { statusCode });
}
