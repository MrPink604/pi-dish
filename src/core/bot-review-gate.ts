import { record as isRecord } from './helper-values';
import { literalPrompt, visibleText } from './page-forms';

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

const HEADER_LINE_RE = /^(STATUS|BRANCH|COMMIT):[ \t]+(.+)$/i;
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;
const BRANCH_CHARSET_RE = /^[A-Za-z0-9._/-]+$/;
const CARET_MENTION_RE = /(^|\s)\^/;
const DEFAULT_BRANCHES = new Set(['main', 'master', 'head', 'origin/main', 'origin/master']);
const PLACEHOLDER_RE = /\{\{(sha|branch|report|author|worktree)\}\}/g;

/** Footer appended to an author brief when a review gate is attached. */
export function reviewGateContract(expectedBranch?: string): string {
  const branchHint = expectedBranch?.trim() || '<git branch name>';
  return [
    '---',
    'Review gate: when your work is committed and pushed to your feature branch and ready for review (not merged), start your final answer with these exact header lines, then a blank line, then your report:',
    'STATUS: ready-for-review',
    `BRANCH: ${branchHint}`,
    'COMMIT: <git commit SHA, 7-40 hex chars>',
    'If you hit a blocker, need a decision, left uncommitted changes, or did not commit, omit this header so the bot wakes directly.',
  ].join('\n');
}

/** Validate and normalize a `spawn_worker` `review` argument before spawning anything. */
export function validateReviewGateSpec(
  raw: ReviewGateSpec,
  reportMode: 'all' | 'none',
): { ok: true; spec: ReviewGateSpec } | { ok: false; error: string } {
  if (reportMode === 'none') {
    return { ok: false, error: 'Refused: review requires report: "all" (default), not "none".' };
  }
  if (!raw.brief.trim()) {
    return { ok: false, error: 'Refused: review.brief must be a non-empty template.' };
  }
  if (CARET_MENTION_RE.test(raw.brief)) {
    return { ok: false, error: 'Refused: review.brief must not contain "^" at the start or after whitespace.' };
  }
  const optionalKeys = ['name', 'host', 'cwd', 'harness', 'model', 'thinking'] as const;
  const spec: ReviewGateSpec = { brief: raw.brief };
  for (const key of optionalKeys) {
    const value = raw[key];
    if (value === undefined) continue;
    const trimmed = value.trim();
    if (!trimmed) return { ok: false, error: `Refused: review.${key} must be non-empty when set.` };
    if (key === 'host' && trimmed === 'self') continue;
    spec[key] = trimmed;
  }
  return { ok: true, spec };
}

/** Default reviewer worker name when `review.name` is omitted. */
export function reviewerNameFor(authorName: string, spec: Pick<ReviewGateSpec, 'name'>): string {
  return spec.name?.trim() || `review-${authorName}`;
}

/** Read the raw `stopReason` of the last assistant message in a `sessions show` window. */
export function lastMessageStopReason(window: unknown): string | undefined {
  const page = isRecord(window) ? window : {};
  const messages = Array.isArray(page.messages) ? page.messages : [];
  const last: unknown = messages.at(-1);
  if (!isRecord(last) || last.role !== 'assistant') return undefined;
  return typeof last.stopReason === 'string' ? last.stopReason : undefined;
}

function unwrapBackticks(value: string): string {
  return value.length >= 2 && value.startsWith('`') && value.endsWith('`') ? value.slice(1, -1).trim() : value;
}

function validFeatureBranch(branch: string): boolean {
  return !!branch && !/\s/.test(branch) && BRANCH_CHARSET_RE.test(branch) && !DEFAULT_BRANCHES.has(branch.toLowerCase());
}

/**
 * Strictly parse the leading review-ready header block of an author's answer.
 * Leading empty newlines are ignored; indented lines, extra/unknown header keys,
 * duplicate keys, missing blank-line separators, default branches, invalid SHAs,
 * or mismatches against `expectedBranch` return null (fail-safe to waking the bot).
 */
export function parseReviewReadyReport(text: string, expectedBranch?: string): ReviewReadyReport | null {
  const withoutLeadingNewlines = text.replace(/^(?:\r?\n)+/, '');
  if (!withoutLeadingNewlines) return null;
  const lines = withoutLeadingNewlines.split('\n');
  const fields: Partial<Record<'STATUS' | 'BRANCH' | 'COMMIT', string>> = {};
  let count = 0;
  for (const rawLine of lines) {
    const line = rawLine.replace(/\r$/, '');
    if (/^[ \t]*$/.test(line)) break;
    const match = HEADER_LINE_RE.exec(line);
    if (!match) return null;
    const key = match[1].toUpperCase() as 'STATUS' | 'BRANCH' | 'COMMIT';
    if (fields[key] !== undefined) return null;
    const value = match[2].trim();
    if (!value) return null;
    fields[key] = value;
    count++;
  }
  if (count !== 3 || !fields.STATUS || !fields.BRANCH || !fields.COMMIT) return null;
  if (fields.STATUS.toLowerCase() !== 'ready-for-review') return null;
  const commit = unwrapBackticks(fields.COMMIT);
  if (!COMMIT_SHA_RE.test(commit)) return null;
  const branch = unwrapBackticks(fields.BRANCH);
  if (!validFeatureBranch(branch)) return null;
  if (expectedBranch && branch !== expectedBranch) return null;
  return { branch, commit: commit.toLowerCase() };
}

/**
 * Wake-time classifier for an author worker with a pending review gate.
 * Accepts only a clean first report from an open, idle session whose raw
 * `stopReason` is `'stop'` and whose header strictly declares `ready-for-review`,
 * a valid feature branch, and a commit SHA. Anything ambiguous returns null.
 */
export function classifyAuthorReport(
  signals: AuthorReportSignals,
  expectedBranch?: string,
): ReviewReadyReport | null {
  if (signals.reports !== 1) return null;
  if (signals.state !== 'finished') return null;
  if (signals.stopReason !== 'stop') return null;
  if (signals.failed || signals.expired || signals.stopped) return null;
  if (typeof signals.answerText !== 'string') return null;
  return parseReviewReadyReport(signals.answerText, expectedBranch);
}

/** Single-pass template expansion for `review.brief`, escaping OMP prompt syntax and any caret after whitespace. */
export function renderReviewBrief(template: string, values: ReviewBriefValues): string {
  return template
    .replace(PLACEHOLDER_RE, (_, key: keyof ReviewBriefValues) => literalPrompt(visibleText(values[key])))
    .replace(/(^|\s)\^/g, '$1\\^');
}

/** Short note written into the bot transcript when the review gate spawns a reviewer. */
export function formatReviewGateQuietNote(opts: {
  authorName: string;
  authorRef: string;
  reviewerName: string;
  reviewerRef: string;
  branch: string;
  commit: string;
}): string {
  return [
    `[worker report] "${opts.authorName}" (${opts.authorRef}) finished.`,
    `Review gate spawned reviewer "${opts.reviewerName}" (${opts.reviewerRef}) for \`${opts.branch}\` @ \`${opts.commit}\`. Its report will wake you; read the author's full report with \`sessions read ${opts.authorRef}\` if needed.`,
  ].join('\n\n');
}

/** One-line context prepended to a review-gate reviewer's report when it wakes the bot. */
export function formatReviewOfContext(reviewOf: ReviewOfRecord): string {
  return `Review gate for "${reviewOf.authorName}" (${reviewOf.authorRef}, branch \`${reviewOf.branch}\` @ \`${reviewOf.commit}\`):`;
}
