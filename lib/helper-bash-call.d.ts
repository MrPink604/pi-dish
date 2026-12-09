// Generated from src/core/helper-bash-call.ts; edit that source and run npm run build:core.
/**
 * The command of the first `bash('...')` or `bash("...")` call in Prime kernel code,
 * with `\'`, `\"` and `\\` unescaped, else null. Linear time (getToolSummary runs on
 * the server and on every transcript render): it returns the capture of
 * `/(?:^|[^A-Za-z0-9_])bash\(\s*(['"])((?:\\.|(?!\1).)*)\1/` without that regex's
 * exponential backtracking over a run of backslashes.
 */
export declare function bashCallCommand(code: string): string | null;
