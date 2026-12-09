// Generated from src/core/helper-bash-call.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.bashCallCommand = bashCallCommand;
/** Where `(?:\\.|(?!quote).)*quote` closes when matched from `start` as the backtracking regex would, else -1. */
function quotedCallClose(code, start, quote) {
    // Every close is at or before the first line terminator (`.` stops there) or unescaped quote (no token spans it).
    let end = start;
    while (end < code.length && !'\n\r\u2028\u2029'.includes(code[end]) && (code[end] !== quote || code[end - 1] === '\\'))
        end++;
    // Fill right to left the close reached from each position, in the regex's order:
    // an escape pair, then one character other than the quote, then the quote itself.
    // A backslash just before `end` has no escape pair: what follows it is a terminator or the end.
    let close = code[end] === quote ? end : -1, closeAfterPair = -1;
    for (let p = end - 1; p >= start; p--) {
        const here = code[p] === quote ? p : code[p] === '\\' && closeAfterPair !== -1 ? closeAfterPair : close;
        closeAfterPair = close;
        close = here;
    }
    return close;
}
/**
 * The command of the first `bash('...')` or `bash("...")` call in Prime kernel code,
 * with `\'`, `\"` and `\\` unescaped, else null. Linear time (getToolSummary runs on
 * the server and on every transcript render): it returns the capture of
 * `/(?:^|[^A-Za-z0-9_])bash\(\s*(['"])((?:\\.|(?!\1).)*)\1/` without that regex's
 * exponential backtracking over a run of backslashes.
 */
function bashCallCommand(code) {
    const head = /(?:^|[^A-Za-z0-9_])bash\(\s*(['"])/g;
    for (let m = head.exec(code); m; m = head.exec(code)) {
        const start = m.index + m[0].length;
        const close = quotedCallClose(code, start, m[1]);
        if (close !== -1)
            return code.slice(start, close).replace(/\\(['"\\])/g, '$1');
        // The regex retries from the next character; this head's quote may precede another call.
        head.lastIndex = m.index + 1;
    }
    return null;
}
