// Generated from src/core/bot-review-gate.ts; edit that source and run npm run build:core.
/** Reviewer specification attached to an author's `spawn_worker` call. */
export interface ReviewGateSpec {
    name?: string;
    brief: string;
    host?: string;
    cwd?: string;
    harness?: string;
    model?: string;
    thinking?: string;
}
/** Durable review-gate state stored on an author worker's `WorkerRecord`. */
export interface ReviewGateState {
    spec: ReviewGateSpec;
    state: 'pending' | 'spawning' | 'spawned' | 'degraded';
    reportRequestId?: string;
    reviewerDispatchId?: string;
    reviewerRef?: string;
    reviewerName?: string;
    branch?: string;
    commit?: string;
    degradeNote?: string;
}
/** Back-link stored on a reviewer worker spawned by a review gate. */
export interface ReviewOfRecord {
    authorDispatchId: string;
    authorRef: string;
    authorName: string;
    branch: string;
    commit: string;
}
/** Parsed commit and branch from a clean author report. */
export interface ReviewReadyReport {
    branch: string;
    commit: string;
}
/** Signals captured on the normal WorkerWatch path and evaluated at wake time. */
export interface AuthorReportSignals {
    reports: number;
    state: string;
    stopReason?: string;
    failed?: 'error' | 'aborted';
    expired?: boolean;
    stopped: boolean;
    answerText?: string;
}
/** Placeholder values substituted into `review.brief`. */
export interface ReviewBriefValues {
    sha: string;
    branch: string;
    report: string;
    author: string;
    worktree: string;
}
/** Footer appended to an author brief when a review gate is attached. */
export declare function reviewGateContract(expectedBranch?: string): string;
/** Validate and normalize a `spawn_worker` `review` argument before spawning anything. */
export declare function validateReviewGateSpec(raw: ReviewGateSpec, reportMode: 'all' | 'none'): {
    ok: true;
    spec: ReviewGateSpec;
} | {
    ok: false;
    error: string;
};
/** Default reviewer worker name when `review.name` is omitted. */
export declare function reviewerNameFor(authorName: string, spec: Pick<ReviewGateSpec, 'name'>): string;
/** Read the raw `stopReason` of the last assistant message in a `sessions show` window. */
export declare function lastMessageStopReason(window: unknown): string | undefined;
/**
 * Strictly parse the leading review-ready header block of an author's answer.
 * Leading empty newlines are ignored; indented lines, extra/unknown header keys,
 * duplicate keys, missing blank-line separators, default branches, invalid SHAs,
 * or mismatches against `expectedBranch` return null (fail-safe to waking the bot).
 */
export declare function parseReviewReadyReport(text: string, expectedBranch?: string): ReviewReadyReport | null;
/**
 * Wake-time classifier for an author worker with a pending review gate.
 * Accepts only a clean first report from an open, idle session whose raw
 * `stopReason` is `'stop'` and whose header strictly declares `ready-for-review`,
 * a valid feature branch, and a commit SHA. Anything ambiguous returns null.
 */
export declare function classifyAuthorReport(signals: AuthorReportSignals, expectedBranch?: string): ReviewReadyReport | null;
/** Single-pass template expansion for `review.brief` (safe against `$` and nested `{{...}}`). */
export declare function renderReviewBrief(template: string, values: ReviewBriefValues): string;
/** Short note written into the bot transcript when the review gate spawns a reviewer. */
export declare function formatReviewGateQuietNote(opts: {
    authorName: string;
    authorRef: string;
    reviewerName: string;
    reviewerRef: string;
    branch: string;
    commit: string;
}): string;
/** One-line context prepended to a review-gate reviewer's report when it wakes the bot. */
export declare function formatReviewOfContext(reviewOf: ReviewOfRecord): string;
