// Generated from src/core/reviews.ts; edit that source and run npm run build:core.
export declare const REVIEWS_CAPABILITY = "reviewsV1";
export declare const REVIEWS_DISMISS_CAPABILITY = "reviewsDismissV1";
/** `GET /api/reviews`: the host-wide list of open reviews. */
export declare const REVIEW_INBOX_CAPABILITY = "reviewInboxV1";
/** `mode: "full"` reviews: sections, document exhibits, `requires: ["full"]` and the `modes=full` read gate. */
export declare const REVIEWS_FULL_CAPABILITY = "reviewsFullV1";
export declare const REVIEW_CLIENT_HEADER = "x-pi-dish-client";
export declare const REVIEW_CLIENT_VALUE = "1";
export declare const MAX_CARDS = 6;
export declare const MAX_QUESTIONS_PER_CARD = 3;
export declare const MAX_MEDIA_PER_CARD = 4;
export declare const MAX_CONTEXT_CHARS = 500;
export declare const MAX_REJECT_REASON = 500;
export declare const MAX_TEXT_ANSWER = 2000;
export declare const MAX_NOTE = 1000;
/** A deck's JSON as posted; far above anything the bounds above allow, so it only stops abuse. */
export declare const MAX_SPEC_BYTES: number;
/** A submission's JSON body; checked before validating answers. */
export declare const MAX_SUBMIT_BYTES: number;
/** Open decks per session: an agent that keeps posting without waiting is refused. */
export declare const MAX_OPEN_REVIEWS = 10;
export declare const REVIEW_ID_RE: RegExp;
export declare const SUBMISSION_ID_RE: RegExp;
export declare const MAX_FULL_CARDS = 12;
export declare const MAX_FULL_CONTEXT_CHARS = 1500;
export declare const MAX_SUMMARY_CHARS = 600;
/** Summary plus every section's context. */
export declare const MAX_FULL_PROSE_CHARS = 9000;
export declare const MAX_FULL_QUESTIONS = 24;
export declare const MAX_FULL_MEDIA_PER_CARD = 12;
export declare const MAX_FULL_MEDIA = 60;
export declare const MAX_FULL_DOCS = 3;
export declare const MAX_FULL_SPEC_BYTES: number;
/** A full review's submission: its text defaults alone can pass 64 KiB under the 128 KiB spec, with room left for typed answers. */
export declare const MAX_FULL_SUBMIT_BYTES: number;
/**
 * The largest answer set read back as compact JSON: the normalized answers (at most the submission plus a
 * `default` flag and a placeholder per question), the title, the changed ids and the delivery record with
 * its diagnostic cut to MAX_DIAGNOSTIC_CHARS.
 */
export declare const MAX_RESULT_BYTES: number;
/** Of a session's MAX_OPEN_REVIEWS, how many may be full reviews. */
export declare const MAX_OPEN_FULL_REVIEWS = 3;
/** A document exhibit: a short text file, attached rather than pasted into a context. */
export declare const MAX_DOC_BYTES: number;
export declare const DOC_EXTENSIONS: readonly string[];
export type ReviewMode = 'quick' | 'full';
export type ReviewPriority = 'normal' | 'blocking';
export type MediaKind = 'image' | 'doc';
export declare const MEDIA_KINDS: readonly MediaKind[];
export type QuestionType = 'choice' | 'multi' | 'approve' | 'text';
export declare const QUESTION_TYPES: readonly QuestionType[];
export interface ReviewOption {
    value: string;
    label: string;
    description: string | null;
}
interface QuestionBase {
    id: string;
    prompt: string;
}
export interface ChoiceQuestion extends QuestionBase {
    type: 'choice' | 'multi';
    options: ReviewOption[];
    default: string | string[] | null;
    why: string | null;
    allowOther: boolean;
}
export interface ApproveQuestion extends QuestionBase {
    type: 'approve';
    approveLabel: string;
    reviseLabel: string;
    default: 'approve' | 'revise' | null;
    why: string | null;
}
export interface TextQuestion extends QuestionBase {
    type: 'text';
    placeholder: string | null;
    default: string | null;
    required: boolean;
}
export type ReviewQuestion = ChoiceQuestion | ApproveQuestion | TextQuestion;
/**
 * A shot or exhibit as the agent named it: a local file, a `/page/<token>/…` path or an https URL.
 * `id`, `kind` and `group` are absent on decks stored before full reviews; read them through `mediaId`/`mediaKind`.
 */
export interface ReviewMediaSpec {
    src: string;
    label: string | null;
    alt: string | null;
    id?: string;
    kind?: MediaKind;
    group?: string | null;
}
/** `feedback` (verdicts on exhibits, answered from slice 4) is absent on decks stored before full reviews. */
export interface ReviewCard {
    id: string;
    title: string;
    context: string;
    media: ReviewMediaSpec[];
    questions: ReviewQuestion[];
    feedback?: boolean;
}
/** `mode`, `summary` and `priority` are absent on decks stored before full reviews; read them through `reviewMode`. */
export interface ReviewSpec {
    title: string;
    companionPage: string | null;
    wait: boolean;
    cards: ReviewCard[];
    mode?: ReviewMode;
    summary?: string | null;
    priority?: ReviewPriority;
}
/** How a shot is served: one of the review's resolved local files, or a URL the browser loads itself. */
export type MediaSource = {
    kind: 'asset';
    slot: number;
} | {
    kind: 'url';
    url: string;
};
/** A local file a shot resolved to when the deck was created; `kind`/`maxBytes` are absent on images stored before full reviews. */
export interface ReviewAsset {
    path: string;
    realPath: string;
    mimeType: string;
    kind?: MediaKind;
    maxBytes?: number;
}
export type AnswerValue = string | string[] | null;
export interface QuestionAnswer {
    value: AnswerValue;
    default: boolean;
    note?: string;
    other?: string;
}
export type DeliveryState = 'pending' | 'delivering' | 'delivered' | 'failed' | 'uncertain';
export interface ReviewDelivery {
    state: DeliveryState;
    /** `waiter`: the agent's waiting CLI took it; `message`: it arrived as a session message. */
    via: 'waiter' | 'message' | null;
    at: number | null;
    error: string | null;
}
export interface ReviewSubmission {
    id: string;
    submittedAt: number;
    answers: Record<string, QuestionAnswer>;
    changed: string[];
    delivery: ReviewDelivery;
}
export type ReviewOutcome = 'rejected' | 'dismissed';
/** Terminal user rejection or dismissal of a deck (no answers submitted). */
export interface ReviewResolution {
    outcome: ReviewOutcome;
    id: string;
    resolvedAt: number;
    reason: string | null;
    delivery: ReviewDelivery;
}
export type ReviewStatus = 'open' | 'submitted' | 'cancelled' | 'rejected' | 'dismissed';
/** Wire status recognized by both legacy and current browsers; check `outcome`/`resolution` for reject/dismiss. */
export type ClientReviewWireStatus = 'open' | 'submitted' | 'cancelled';
export interface ReviewRecord {
    id: string;
    sessionId: string;
    createdAt: number;
    /** The transcript's last message index when the deck was created; null when unknown. */
    anchorMessageIndex: number | null;
    spec: ReviewSpec;
    /** Per card, per shot: where it is served from. */
    media: MediaSource[][];
    assets: ReviewAsset[];
    status: ReviewStatus;
    submission: ReviewSubmission | null;
    /** Present when status is 'rejected' or 'dismissed'. */
    resolution?: ReviewResolution | null;
}
/** The token a `/page/<token>[/asset]` reference names, or null. */
export declare function pageToken(src: string): string | null;
/** A `kind` the agent left out: a document by extension (.md, .txt), otherwise an image as before full reviews. */
export declare function inferMediaKind(src: string): MediaKind;
/** The deck as posted, checked against the format and its hard bounds; every problem is listed with where it is. */
export declare function validateReviewSpec(raw: unknown): {
    spec: ReviewSpec;
} | {
    errors: string[];
};
export declare function reviewMode(spec: Pick<ReviewSpec, 'mode'>): ReviewMode;
/** Browser features needed to answer the review; a browser lacking one shows "Reload pi-dish to open". */
export declare function reviewRequires(spec: Pick<ReviewSpec, 'mode'>): string[];
/** The largest submission body this review accepts. */
export declare function maxSubmitBytes(spec: Pick<ReviewSpec, 'mode'>): number;
/** Whether a read asked for full reviews (`?modes=full`); a browser that cannot render them never sends it. */
export declare function requestsFullReviews(modes: unknown): boolean;
export declare function reviewQuestions(spec: ReviewSpec): ReviewQuestion[];
/**
 * The owner's answers checked against the deck: `{ [questionId]: { value?, note?, other? } }`.
 * A question left out is unanswered. `default` is true when the answer is the
 * question's own default with no "other" text.
 */
export declare function validateReviewAnswers(spec: ReviewSpec, raw: unknown): {
    answers: Record<string, QuestionAnswer>;
} | {
    errors: string[];
};
/** Questions with a default whose answer is not it, in deck order. */
export declare function changedQuestions(spec: ReviewSpec, answers: Record<string, QuestionAnswer>): string[];
/** Optional short rejection reason, bounded at MAX_REJECT_REASON chars. */
export declare function validateRejectReason(raw: unknown): {
    reason: string | null;
} | {
    error: string;
};
/** The delivery tracker for a submitted, rejected or dismissed review, or null. */
export declare function reviewDelivery(review: Pick<ReviewRecord, 'submission' | 'resolution'>): ReviewDelivery | null;
/** What the agent receives, from the waiting CLI or `answers`: the design's structured answer. */
export declare function reviewResult(review: ReviewRecord): {
    reviewId: string;
    title: string;
    status: ReviewStatus;
    revision: number;
    submittedAt: string | null;
    resolvedAt?: string | undefined;
    reason?: string | null | undefined;
    changedFromDefault: string[];
    answers: Record<string, QuestionAnswer>;
    delivery: ReviewDelivery | null;
};
/**
 * Changed answers and answers with a note first, unchanged defaults
 * summarized, then answers to questions without a default; the footer names
 * the full answer set. Rejected and dismissed decks produce unambiguous
 * machine-readable notices instead of answers. The whole message fits
 * MAX_MESSAGE_BYTES. In an OMP session every line has OMP prompt syntax
 * defused (see page-forms). The footer names how the recipient reads the full
 * answer set (see answersHint).
 */
export declare function formatReviewMessage(review: ReviewRecord, ompRecipient: boolean, bot?: boolean): string;
export declare function newReviewId(): string;
export declare function newResolutionId(): string;
/** A session's decks, oldest first; a store that exists but cannot be read throws. */
export declare function readReviews(sessionId: string): ReviewRecord[];
export declare function writeReviews(sessionId: string, reviews: ReviewRecord[]): void;
/** Reads, changes and writes one deck; null when the session has no such deck. */
export declare function updateReview(sessionId: string, reviewId: string, change: (review: ReviewRecord) => void): ReviewRecord | null;
/** Removes one session's review store file, if it exists. */
export declare function deleteReviews(sessionId: string): void;
/** Every stored session's decks; an unreadable file is reported and skipped. */
export declare function readAllReviews(log: (line: string) => void): ReviewRecord[];
/** Look up one deck by its review id across stored sessions; unreadable files are reported and skipped. */
export declare function findReviewById(reviewId: string, log: (line: string) => void): ReviewRecord | null;
/** One open review as the host-wide inbox lists it: metadata only, never cards or answers. */
export interface InboxReview {
    id: string;
    sessionId: string;
    title: string;
    mode: ReviewMode;
    /** A full review's summary; null for a quick deck. */
    summary: string | null;
    createdAt: number;
    cards: number;
    questions: number;
    media: number;
    blocked: boolean;
    /** Browser features needed to answer it; a browser that lacks one shows "Reload pi-dish to open". */
    requires: string[];
}
export declare function reviewBlocked(spec: Pick<ReviewSpec, 'priority' | 'title'>): boolean;
/** The title a push notification shows: "Blocked: " leads when `priority` says so and the title does not already. */
export declare function reviewPushTitle(spec: Pick<ReviewSpec, 'priority' | 'title'>): string;
export declare function inboxReview(review: ReviewRecord): InboxReview;
/** Inbox order: blocked first, then oldest. */
export declare function compareInbox(a: InboxReview, b: InboxReview): number;
/**
 * A shot or exhibit as the browser loads it: `asset` is a slot under the review's media route; otherwise `url`.
 * A browser that does not know a `kind` shows a labelled file row with an Open link.
 */
export interface ClientMedia {
    id: string;
    kind: MediaKind;
    group: string | null;
    label: string | null;
    alt: string | null;
    asset: number | null;
    url: string | null;
}
export interface ClientCard {
    id: string;
    title: string;
    context: string;
    feedback: boolean;
    questions: ReviewQuestion[];
    media: ClientMedia[];
}
/** What the inline deck renders: the spec with each shot resolved, plus status and answers. */
export interface ClientReview {
    id: string;
    sessionId: string;
    createdAt: number;
    anchorMessageIndex: number | null;
    title: string;
    mode: ReviewMode;
    summary: string | null;
    priority: ReviewPriority;
    /** Browser features needed to answer it; a browser that lacks one shows "Reload pi-dish to open" and never its cards. */
    requires: string[];
    companionPage: string | null;
    wait: boolean;
    /** Legacy-safe closed status (`cancelled` for rejected/dismissed); capable clients read `outcome`/`resolution`. */
    status: ClientReviewWireStatus;
    outcome?: ReviewOutcome;
    cards: ClientCard[];
    submission: ReviewSubmission | null;
    resolution?: ReviewResolution | null;
}
/**
 * The browser's view of a review. A reader that did not ask for full reviews
 * (`fullReader` false: no `?modes=full`) gets a full review without its cards:
 * a browser from before full reviews drops a review with no cards, and one
 * that checks `requires` shows "Reload pi-dish to open". Answers and status
 * (and `reviewResult`) are unchanged, so an older CLI still reads them.
 */
export declare function clientReview(review: ReviewRecord, fullReader: boolean): ClientReview;
export {};
