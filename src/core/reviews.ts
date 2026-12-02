/**
 * Review decks: an agent asks the owner for a few decisions as a short
 * sequence of cards (one paragraph, up to four shots and one to three
 * questions each) shown inline in the session's transcript. This module owns
 * the bounded deck format, the answer checks, the message an agent receives
 * and the durable per-session store; review-handlers.ts owns the routes,
 * media, waiters and delivery.
 *
 * The bounds are hard: a deck over them is refused at creation with an error
 * that says how to split it, because prompt guidance alone drifts. A full
 * review (`mode: "full"`) has larger bounds, a summary and document exhibits,
 * and is answered only in the review view; readers that did not ask for it
 * (`?modes=full`) never see its cards (`clientReview`).
 */
import crypto = require('crypto');
import fs = require('fs');
import path = require('path');
import { dishDir, replaceFileDurably } from './dish-store';
import { literalPrompt, visibleText } from './page-forms';
import { record } from './helper-values';

export const REVIEWS_CAPABILITY = 'reviewsV1';
export const REVIEWS_DISMISS_CAPABILITY = 'reviewsDismissV1';
/** `GET /api/reviews`: the host-wide list of open reviews. */
export const REVIEW_INBOX_CAPABILITY = 'reviewInboxV1';
/** `mode: "full"` reviews: sections, document exhibits, `requires: ["full"]` and the `modes=full` read gate. */
export const REVIEWS_FULL_CAPABILITY = 'reviewsFullV1';
export const REVIEW_CLIENT_HEADER = 'x-pi-dish-client';
export const REVIEW_CLIENT_VALUE = '1';
export const MAX_CARDS = 6;
export const MAX_QUESTIONS_PER_CARD = 3;
export const MAX_MEDIA_PER_CARD = 4;
export const MAX_CONTEXT_CHARS = 500;
export const MAX_REJECT_REASON = 500;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 6;
const MAX_TITLE = 120;
const MAX_PROMPT = 300;
const MAX_LABEL = 120;
const MAX_SHORT = 200;
const MAX_BUTTON = 40;
const MAX_URL = 2048;
export const MAX_TEXT_ANSWER = 2000;
export const MAX_NOTE = 1000;
/** A deck's JSON as posted; far above anything the bounds above allow, so it only stops abuse. */
export const MAX_SPEC_BYTES = 64 * 1024;
/** A submission's JSON body; checked before validating answers. */
export const MAX_SUBMIT_BYTES = 64 * 1024;
/** Open decks per session: an agent that keeps posting without waiting is refused. */
export const MAX_OPEN_REVIEWS = 10;
/** Decks kept per session, answered and cancelled ones evicted oldest first. */
const KEPT_REVIEWS = 50;
const MAX_MESSAGE_BYTES = 32 * 1024;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
export const REVIEW_ID_RE = /^rv_[0-9a-f]{16}$/;
export const SUBMISSION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

// Full reviews (`mode: "full"`): larger hard bounds, still refused with a 400 that says how to fix it.
export const MAX_FULL_CARDS = 12;
export const MAX_FULL_CONTEXT_CHARS = 1500;
export const MAX_SUMMARY_CHARS = 600;
/** Summary plus every section's context. */
export const MAX_FULL_PROSE_CHARS = 9000;
export const MAX_FULL_QUESTIONS = 24;
export const MAX_FULL_MEDIA_PER_CARD = 12;
export const MAX_FULL_MEDIA = 60;
export const MAX_FULL_DOCS = 3;
export const MAX_FULL_SPEC_BYTES = 128 * 1024;
/** A full review's submission: its text defaults alone can pass 64 KiB under the 128 KiB spec, with room left for typed answers. */
export const MAX_FULL_SUBMIT_BYTES = 256 * 1024;
/** A delivery diagnostic as read back: an error text, cut so the answers it reports on always fit. At most 6 bytes a character in JSON. */
const MAX_DIAGNOSTIC_CHARS = 1000;
/**
 * The largest answer set read back as compact JSON: the normalized answers (at most the submission plus a
 * `default` flag and a placeholder per question), the title, the changed ids and the delivery record with
 * its diagnostic cut to MAX_DIAGNOSTIC_CHARS.
 */
export const MAX_RESULT_BYTES = MAX_FULL_SUBMIT_BYTES + 16 * 1024;
/** Of a session's MAX_OPEN_REVIEWS, how many may be full reviews. */
export const MAX_OPEN_FULL_REVIEWS = 3;
/** A document exhibit: a short text file, attached rather than pasted into a context. */
export const MAX_DOC_BYTES = 256 * 1024;
export const DOC_EXTENSIONS: readonly string[] = ['.md', '.txt'];

export type ReviewMode = 'quick' | 'full';
export type ReviewPriority = 'normal' | 'blocking';
export type MediaKind = 'image' | 'doc';
export const MEDIA_KINDS: readonly MediaKind[] = ['image', 'doc'];

export type QuestionType = 'choice' | 'multi' | 'approve' | 'text';
export const QUESTION_TYPES: readonly QuestionType[] = ['choice', 'multi', 'approve', 'text'];

export interface ReviewOption { value: string; label: string; description: string | null }
interface QuestionBase { id: string; prompt: string }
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
export interface ReviewMediaSpec { src: string; label: string | null; alt: string | null; id?: string; kind?: MediaKind; group?: string | null }
/** `feedback` (verdicts on exhibits, answered from slice 4) is absent on decks stored before full reviews. */
export interface ReviewCard { id: string; title: string; context: string; media: ReviewMediaSpec[]; questions: ReviewQuestion[]; feedback?: boolean }
/** `mode`, `summary` and `priority` are absent on decks stored before full reviews; read them through `reviewMode`. */
export interface ReviewSpec {
  title: string; companionPage: string | null; wait: boolean; cards: ReviewCard[];
  mode?: ReviewMode; summary?: string | null; priority?: ReviewPriority;
}

/** How a shot is served: one of the review's resolved local files, or a URL the browser loads itself. */
export type MediaSource = { kind: 'asset'; slot: number } | { kind: 'url'; url: string };
/** A local file a shot resolved to when the deck was created; `kind`/`maxBytes` are absent on images stored before full reviews. */
export interface ReviewAsset { path: string; realPath: string; mimeType: string; kind?: MediaKind; maxBytes?: number }

export type AnswerValue = string | string[] | null;
export interface QuestionAnswer { value: AnswerValue; default: boolean; note?: string; other?: string }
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

// ---- the deck format -----------------------------------------------------------

function unknownKeys(value: Record<string, unknown>, allowed: readonly string[], where: string, errors: string[]): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) errors.push(`${where} has unknown key "${key}" (allowed: ${allowed.join(', ')})`);
  }
}

function text(value: unknown, where: string, max: number, errors: string[], required: boolean): string | null {
  if (value === undefined || value === null) {
    if (required) errors.push(`${where} is required`);
    return null;
  }
  if (typeof value !== 'string') { errors.push(`${where} must be text`); return null; }
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) errors.push(`${where} must not be empty`);
    return null;
  }
  if (trimmed.length > max) { errors.push(`${where} is ${trimmed.length} characters; max is ${max}`); return null; }
  return trimmed;
}

function flag(value: unknown, where: string, fallback: boolean, errors: string[]): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') { errors.push(`${where} must be true or false`); return fallback; }
  return value;
}

function list(value: unknown, where: string, min: number, max: number, errors: string[], advice: string): unknown[] | null {
  if (value === undefined && min === 0) return [];
  if (!Array.isArray(value)) { errors.push(`${where} must be a list`); return null; }
  if (value.length > max) { errors.push(`${where} has ${value.length} items; max is ${max} — ${advice}`); return null; }
  if (value.length < min) { errors.push(`${where} needs at least ${min} item${min === 1 ? '' : 's'}`); return null; }
  return value;
}

function claimId(value: unknown, where: string, ids: Set<string>, errors: string[]): string | null {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    errors.push(`${where} must be 1-64 characters of letters, digits, ".", "_", ":" or "-", starting with a letter or digit`);
    return null;
  }
  if (ids.has(value)) { errors.push(`${where} "${value}" is repeated`); return null; }
  ids.add(value);
  return value;
}

const PAGE_SRC_RE = /^\/page\/([A-Za-z0-9_-]{8,128})(?:\/[^?#]*)?$/;

/** The token a `/page/<token>[/asset]` reference names, or null. */
export function pageToken(src: string): string | null {
  const match = PAGE_SRC_RE.exec(src);
  return match ? match[1] : null;
}

function companionPage(value: unknown, errors: string[]): string | null {
  const page = text(value, 'companionPage', MAX_URL, errors, false);
  if (page === null) return null;
  if (pageToken(page) || /^https:\/\/[^\s]+$/i.test(page)) return page;
  errors.push('companionPage must be a /page/<token> path or an https URL');
  return null;
}

/** The extension of a src: a URL's (/page/, https) path part, a local file's literal name, where `?` and `#` are ordinary characters. */
function srcExtension(src: string): string {
  const url = src.startsWith('/page/') || /^https:\/\//i.test(src);
  return path.extname(url ? src.split(/[?#]/)[0] : src).toLowerCase();
}

/** A `kind` the agent left out: a document by extension (.md, .txt), otherwise an image as before full reviews. */
export function inferMediaKind(src: string): MediaKind {
  return DOC_EXTENSIONS.includes(srcExtension(src)) ? 'doc' : 'image';
}

function validateMedia(raw: unknown, where: string, index: number, ids: Set<string>, full: boolean, errors: string[]): ReviewMediaSpec | null {
  if (typeof raw === 'string') raw = { src: raw };
  if (!record(raw)) { errors.push(`${where} must be an object with "src"`); return null; }
  unknownKeys(raw, ['src', 'label', 'alt', 'id', 'kind', 'group'], where, errors);
  const before = errors.length;
  const src = text(raw.src, `${where}.src`, MAX_URL, errors, true);
  if (src && /[\0\n]/.test(src)) { errors.push(`${where}.src must be one line`); return null; }
  if (src && /^[a-z][a-z0-9+.-]*:/i.test(src) && !/^https:\/\//i.test(src)) {
    errors.push(`${where}.src must be a file path, a /page/<token>/… path or an https URL`);
    return null;
  }
  // Feedback keys are `<cardId>.<mediaId>`, so an exhibit always has an id.
  const id = claimId(raw.id ?? `m${index + 1}`, `${where}.id`, ids, errors);
  let kind: MediaKind | null = src ? inferMediaKind(src) : null;
  if (raw.kind !== undefined) {
    kind = MEDIA_KINDS.includes(raw.kind as MediaKind) ? raw.kind as MediaKind : null;
    if (!kind) errors.push(`${where}.kind must be one of ${MEDIA_KINDS.join(', ')}`);
  }
  const group = raw.group === undefined || raw.group === null ? null : claimId(raw.group, `${where}.group`, new Set(), errors);
  const label = text(raw.label, `${where}.label`, MAX_LABEL, errors, full);
  if (src && kind === 'doc') {
    if (!full) errors.push(`${where} is a document; documents need "mode": "full" (or link it through companionPage)`);
    else if (/^https:\/\//i.test(src)) errors.push(`${where}.src: a document must be a file this session can reach or a /page/<token>/… path, not an https URL`);
    else if (!DOC_EXTENSIONS.includes(srcExtension(src))) errors.push(`${where}.src: a document must be a ${DOC_EXTENSIONS.join(' or ')} file`);
  }
  if (!src || !id || !kind || errors.length !== before) return null;
  return { src, label, alt: text(raw.alt, `${where}.alt`, MAX_SHORT, errors, false), id, kind, group };
}

function validateOptions(raw: unknown, where: string, errors: string[]): ReviewOption[] | null {
  const items = list(raw, where, MIN_OPTIONS, MAX_OPTIONS, errors, 'narrow the choice before asking');
  if (!items) return null;
  const values = new Set<string>();
  const options: ReviewOption[] = [];
  items.forEach((item, index) => {
    const at = `${where}[${index}]`;
    if (typeof item === 'string') item = { value: item };
    if (!record(item)) { errors.push(`${at} must be text or an object with "value"`); return; }
    unknownKeys(item, ['value', 'label', 'description'], at, errors);
    const value = text(item.value, `${at}.value`, 64, errors, true);
    if (value === null) return;
    if (values.has(value)) { errors.push(`${at}.value "${value}" is repeated`); return; }
    values.add(value);
    options.push({
      value,
      label: text(item.label, `${at}.label`, MAX_LABEL, errors, false) ?? value,
      description: text(item.description, `${at}.description`, MAX_SHORT, errors, false),
    });
  });
  return options.length === items.length ? options : null;
}

const QUESTION_KEYS: Record<QuestionType, readonly string[]> = {
  choice: ['id', 'type', 'prompt', 'options', 'default', 'why', 'allowOther'],
  multi: ['id', 'type', 'prompt', 'options', 'default', 'why', 'allowOther'],
  approve: ['id', 'type', 'prompt', 'approveLabel', 'reviseLabel', 'default', 'why'],
  text: ['id', 'type', 'prompt', 'placeholder', 'default', 'required'],
};

function validateQuestion(raw: unknown, where: string, ids: Set<string>, errors: string[]): ReviewQuestion | null {
  if (!record(raw)) { errors.push(`${where} must be an object`); return null; }
  const type = raw.type;
  if (typeof type !== 'string' || !(QUESTION_TYPES as readonly string[]).includes(type)) {
    errors.push(`${where}.type must be one of ${QUESTION_TYPES.join(', ')}`);
    return null;
  }
  const kind = type as QuestionType;
  const named = typeof raw.id === 'string' ? `${where} ("${raw.id}")` : where;
  unknownKeys(raw, QUESTION_KEYS[kind], named, errors);
  const id = claimId(raw.id, `${named}.id`, ids, errors);
  const prompt = text(raw.prompt, `${named}.prompt`, MAX_PROMPT, errors, true);
  const before = errors.length;
  let question: ReviewQuestion | null = null;
  if (kind === 'choice' || kind === 'multi') {
    const options = validateOptions(raw.options, `${named}.options`, errors);
    let fallback: string | string[] | null = null;
    if (options && raw.default !== undefined && raw.default !== null) {
      const values = options.map(option => option.value);
      if (kind === 'choice') {
        if (typeof raw.default === 'string' && values.includes(raw.default)) fallback = raw.default;
        else errors.push(`${named}.default must be one of the option values (${values.join(', ')})`);
      } else if (Array.isArray(raw.default) && raw.default.every(item => typeof item === 'string' && values.includes(item))) {
        fallback = values.filter(value => (raw.default as string[]).includes(value));
      } else {
        errors.push(`${named}.default must be a list of option values (${values.join(', ')})`);
      }
    }
    if (options) {
      question = {
        id: id ?? '', type: kind, prompt: prompt ?? '', options, default: fallback,
        why: text(raw.why, `${named}.why`, MAX_SHORT, errors, false),
        allowOther: flag(raw.allowOther, `${named}.allowOther`, true, errors),
      };
    }
  } else if (kind === 'approve') {
    let fallback: 'approve' | 'revise' | null = null;
    if (raw.default === 'approve' || raw.default === 'revise') fallback = raw.default;
    else if (raw.default !== undefined && raw.default !== null) errors.push(`${named}.default must be "approve" or "revise"`);
    question = {
      id: id ?? '', type: 'approve', prompt: prompt ?? '', default: fallback,
      approveLabel: text(raw.approveLabel, `${named}.approveLabel`, MAX_BUTTON, errors, false) ?? 'Approve',
      reviseLabel: text(raw.reviseLabel, `${named}.reviseLabel`, MAX_BUTTON, errors, false) ?? 'Revise',
      why: text(raw.why, `${named}.why`, MAX_SHORT, errors, false),
    };
  } else {
    question = {
      id: id ?? '', type: 'text', prompt: prompt ?? '',
      placeholder: text(raw.placeholder, `${named}.placeholder`, MAX_LABEL, errors, false),
      default: text(raw.default, `${named}.default`, MAX_TEXT_ANSWER, errors, false),
      required: flag(raw.required, `${named}.required`, false, errors),
    };
  }
  return errors.length === before && id && prompt ? question : null;
}

function validateCard(raw: unknown, where: string, cardIds: Set<string>, questionIds: Set<string>, full: boolean, errors: string[]): ReviewCard | null {
  if (!record(raw)) { errors.push(`${where} must be an object`); return null; }
  const named = typeof raw.id === 'string' ? `${where} ("${raw.id}")` : where;
  unknownKeys(raw, ['id', 'title', 'context', 'media', 'questions', 'feedback'], named, errors);
  const before = errors.length;
  const id = claimId(raw.id, `${named}.id`, cardIds, errors);
  const title = text(raw.title, `${named}.title`, MAX_TITLE, errors, true);
  const maxContext = full ? MAX_FULL_CONTEXT_CHARS : MAX_CONTEXT_CHARS;
  let context: string | null = null;
  if (typeof raw.context === 'string' && raw.context.trim().length > maxContext) {
    errors.push(`${named}.context is ${raw.context.trim().length} characters; max is ${maxContext} — ${full
      ? 'say what this section decides; attach long text as a "doc" exhibit'
      : 'one short paragraph: what is being decided and what changes'}`);
  } else {
    context = text(raw.context, `${named}.context`, maxContext, errors, true);
  }
  const mediaItems = list(raw.media, `${named}.media`, 0, full ? MAX_FULL_MEDIA_PER_CARD : MAX_MEDIA_PER_CARD, errors, full
    ? 'show only the exhibits this section is judged on; split the rest into another section'
    : 'show only the shots the decision depends on; link the rest through companionPage, or use "mode": "full"');
  const mediaIds = new Set<string>();
  const media = (mediaItems ?? []).map((item, index) => validateMedia(item, `${named}.media[${index}]`, index, mediaIds, full, errors));
  const questionItems = list(raw.questions, `${named}.questions`, full ? 0 : 1, MAX_QUESTIONS_PER_CARD, errors,
    full ? 'split into separate sections or drop non-decisions' : 'split into separate cards or drop non-decisions');
  const questions = (questionItems ?? []).map((item, index) => validateQuestion(item, `${named}.questions[${index}]`, questionIds, errors));
  const feedback = flag(raw.feedback, `${named}.feedback`, full, errors);
  // Verdicts on exhibits are answered in the review view only; a quick deck has no way to give them.
  if (!full && feedback) errors.push(`${named}.feedback needs "mode": "full"; a quick card asks through its questions`);
  // No reading-only walls: a section is there to be answered or judged.
  if (full && questionItems && mediaItems && !questionItems.length && !(feedback && mediaItems.length)) {
    errors.push(`${named} has no question and no exhibit with feedback on — ask something here, attach what is judged, or drop the section`);
  }
  if (errors.length !== before || !id || !title || !context) return null;
  return {
    id, title, context,
    media: media.filter((item): item is ReviewMediaSpec => item !== null),
    questions: questions.filter((item): item is ReviewQuestion => item !== null),
    feedback,
  };
}

/** A full review's whole-review totals, checked once every section is valid. */
function checkFullTotals(summary: string | null, cards: readonly ReviewCard[], errors: string[]): void {
  const prose = (summary?.length ?? 0) + cards.reduce((sum, card) => sum + card.context.length, 0);
  if (prose > MAX_FULL_PROSE_CHARS) {
    errors.push(`the summary and section contexts are ${prose} characters; max is ${MAX_FULL_PROSE_CHARS} — lead with the decision and attach long text as a "doc" exhibit`);
  }
  const questions = cards.reduce((sum, card) => sum + card.questions.length, 0);
  if (questions > MAX_FULL_QUESTIONS) {
    errors.push(`the review asks ${questions} questions; max is ${MAX_FULL_QUESTIONS} — ask the rest in a follow-up review after these answers`);
  }
  const exhibits = cards.flatMap(card => card.media);
  if (exhibits.length > MAX_FULL_MEDIA) {
    errors.push(`the review has ${exhibits.length} exhibits; max is ${MAX_FULL_MEDIA} — keep the ones the decisions depend on; link the rest through companionPage`);
  }
  const docs = exhibits.filter(item => item.kind === 'doc').length;
  if (docs > MAX_FULL_DOCS) errors.push(`the review has ${docs} documents; max is ${MAX_FULL_DOCS} — merge them, or link the rest through companionPage`);
}

/** The deck as posted, checked against the format and its hard bounds; every problem is listed with where it is. */
export function validateReviewSpec(raw: unknown): { spec: ReviewSpec } | { errors: string[] } {
  const errors: string[] = [];
  if (!record(raw)) return { errors: ['the review must be a JSON object with "title" and "cards"'] };
  const full = raw.mode === 'full';
  const maxBytes = full ? MAX_FULL_SPEC_BYTES : MAX_SPEC_BYTES;
  if (Buffer.byteLength(JSON.stringify(raw)) > maxBytes) {
    return { errors: [`the review is over ${maxBytes / 1024} KiB of JSON; shorten it`] };
  }
  unknownKeys(raw, ['title', 'companionPage', 'wait', 'cards', 'mode', 'summary', 'priority'], 'the review', errors);
  if (raw.mode !== undefined && raw.mode !== 'quick' && !full) errors.push('mode must be "quick" or "full"');
  const title = text(raw.title, 'title', MAX_TITLE, errors, true);
  const page = companionPage(raw.companionPage, errors);
  const wait = flag(raw.wait, 'wait', true, errors);
  let summary: string | null = null;
  if (full) summary = text(raw.summary, 'summary', MAX_SUMMARY_CHARS, errors, true);
  else if (raw.summary !== undefined) errors.push('summary needs "mode": "full"; a quick deck leads with each card\'s context');
  let priority: ReviewPriority = 'normal';
  if (raw.priority === 'blocking') priority = 'blocking';
  else if (raw.priority !== undefined && raw.priority !== 'normal') errors.push('priority must be "normal" or "blocking"');
  const items = list(raw.cards, 'cards', 1, full ? MAX_FULL_CARDS : MAX_CARDS, errors, full
    ? 'judge fewer things now, or post a follow-up review after these answers'
    : 'ask fewer things now, or post a follow-up deck after these answers');
  const cardIds = new Set<string>();
  const questionIds = new Set<string>();
  const validated = (items ?? []).map((item, index) => validateCard(item, `cards[${index}]`, cardIds, questionIds, full, errors));
  const cards = validated.filter((card): card is ReviewCard => card !== null);
  if (full && !errors.length) checkFullTotals(summary, cards, errors);
  if (errors.length || !title) return { errors: errors.length ? errors : ['title is required'] };
  return { spec: { title, companionPage: page, wait, cards, mode: full ? 'full' : 'quick', summary, priority } };
}

export function reviewMode(spec: Pick<ReviewSpec, 'mode'>): ReviewMode {
  return spec.mode === 'full' ? 'full' : 'quick';
}

/** Browser features needed to answer the review; a browser lacking one shows "Reload pi-dish to open". */
export function reviewRequires(spec: Pick<ReviewSpec, 'mode'>): string[] {
  return reviewMode(spec) === 'full' ? ['full'] : [];
}

/** The largest submission body this review accepts. */
export function maxSubmitBytes(spec: Pick<ReviewSpec, 'mode'>): number {
  return reviewMode(spec) === 'full' ? MAX_FULL_SUBMIT_BYTES : MAX_SUBMIT_BYTES;
}

/** Whether a read asked for full reviews (`?modes=full`); a browser that cannot render them never sends it. */
export function requestsFullReviews(modes: unknown): boolean {
  const values = Array.isArray(modes) ? modes : [modes];
  return values.some(value => typeof value === 'string' && value.split(',').some(mode => mode.trim() === 'full'));
}

export function reviewQuestions(spec: ReviewSpec): ReviewQuestion[] {
  return spec.cards.flatMap(card => card.questions);
}

// ---- answers ---------------------------------------------------------------------

function sameValue(a: AnswerValue, b: AnswerValue): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => item === b[index]);
  }
  return a === b;
}

function answerText(value: unknown, where: string, max: number, errors: string[]): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') { errors.push(`${where} must be text`); return null; }
  const trimmed = value.trim();
  if (trimmed.length > max) { errors.push(`${where} is ${trimmed.length} characters; max is ${max}`); return null; }
  return trimmed || null;
}

/**
 * The owner's answers checked against the deck: `{ [questionId]: { value?, note?, other? } }`.
 * A question left out is unanswered. `default` is true when the answer is the
 * question's own default with no "other" text.
 */
export function validateReviewAnswers(spec: ReviewSpec, raw: unknown): { answers: Record<string, QuestionAnswer> } | { errors: string[] } {
  const errors: string[] = [];
  if (!record(raw)) return { errors: ['answers must be an object keyed by question id'] };
  const questions = reviewQuestions(spec);
  const known = new Set(questions.map(question => question.id));
  for (const key of Object.keys(raw)) if (!known.has(key)) errors.push(`unknown question "${key}"`);
  const answers: Record<string, QuestionAnswer> = {};
  for (const question of questions) {
    const entry = raw[question.id] === undefined ? {} : raw[question.id];
    const where = `"${question.id}"`;
    if (!record(entry)) { errors.push(`${where} must be an object with "value"`); continue; }
    const choice = question.type === 'choice' || question.type === 'multi';
    unknownKeys(entry, question.type === 'text' ? ['value'] : choice ? ['value', 'note', 'other'] : ['value', 'note'], where, errors);
    const note = question.type === 'text' ? null : answerText(entry.note, `${where}.note`, MAX_NOTE, errors);
    const other = choice ? answerText(entry.other, `${where}.other`, MAX_NOTE, errors) : null;
    if (other && choice && !question.allowOther) errors.push(`${where} takes no "other" answer`);
    let value: AnswerValue = null;
    const given = entry.value === undefined ? null : entry.value;
    if (question.type === 'choice') {
      if (given !== null && (typeof given !== 'string' || !question.options.some(option => option.value === given))) {
        errors.push(`${where} must be one of ${question.options.map(option => option.value).join(', ')}`);
      } else value = given;
    } else if (question.type === 'multi') {
      if (given !== null && (!Array.isArray(given) || !given.every(item => typeof item === 'string' && question.options.some(option => option.value === item)))) {
        errors.push(`${where} must be a list of ${question.options.map(option => option.value).join(', ')}`);
      } else if (Array.isArray(given)) {
        value = question.options.map(option => option.value).filter(item => given.includes(item));
      }
    } else if (question.type === 'approve') {
      if (given !== null && given !== 'approve' && given !== 'revise') errors.push(`${where} must be "approve" or "revise"`);
      else value = given;
    } else if (question.type === 'text') {
      value = answerText(given, where, MAX_TEXT_ANSWER, errors);
      if (question.required && value === null) errors.push(`${where} is required`);
    }
    const answer: QuestionAnswer = { value, default: question.default !== null && !other && sameValue(value, question.default) };
    if (note) answer.note = note;
    if (other) answer.other = other;
    answers[question.id] = answer;
  }
  return errors.length ? { errors } : { answers };
}

/** Questions with a default whose answer is not it, in deck order. */
export function changedQuestions(spec: ReviewSpec, answers: Record<string, QuestionAnswer>): string[] {
  return reviewQuestions(spec).filter(question => question.default !== null && !answers[question.id]?.default).map(question => question.id);
}

/** Optional short rejection reason, bounded at MAX_REJECT_REASON chars. */
export function validateRejectReason(raw: unknown): { reason: string | null } | { error: string } {
  if (raw === undefined || raw === null) return { reason: null };
  if (typeof raw !== 'string') return { error: 'reason must be text' };
  const trimmed = raw.trim();
  if (trimmed.length > MAX_REJECT_REASON) return { error: `reason is ${trimmed.length} characters; max is ${MAX_REJECT_REASON}` };
  return { reason: trimmed || null };
}

/** The delivery tracker for a submitted, rejected or dismissed review, or null. */
export function reviewDelivery(review: Pick<ReviewRecord, 'submission' | 'resolution'>): ReviewDelivery | null {
  return review.submission?.delivery ?? review.resolution?.delivery ?? null;
}

/** A delivery record with its error text cut to MAX_DIAGNOSTIC_CHARS (a failed send can report a whole upstream body). */
function boundedDiagnostic(delivery: ReviewDelivery | null): ReviewDelivery | null {
  if (!delivery?.error || delivery.error.length <= MAX_DIAGNOSTIC_CHARS) return delivery;
  return { ...delivery, error: `${delivery.error.slice(0, MAX_DIAGNOSTIC_CHARS)}… (cut)` };
}

/** What the agent receives, from the waiting CLI or `answers`: the design's structured answer. */
export function reviewResult(review: ReviewRecord) {
  const submission = review.submission;
  const resolution = review.resolution ?? null;
  return {
    reviewId: review.id,
    title: review.spec.title,
    status: review.status,
    revision: submission || resolution ? 1 : 0,
    submittedAt: submission ? new Date(submission.submittedAt).toISOString() : null,
    ...(resolution ? {
      resolvedAt: new Date(resolution.resolvedAt).toISOString(),
      reason: resolution.reason,
    } : {}),
    changedFromDefault: submission?.changed ?? [],
    answers: submission?.answers ?? {},
    delivery: boundedDiagnostic(submission?.delivery ?? resolution?.delivery ?? null),
  };
}

// ---- the delivered message ---------------------------------------------------------

function isoSeconds(at: number): string {
  return new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function formatValue(value: AnswerValue): string {
  if (value === null) return '(no answer)';
  if (Array.isArray(value)) return value.length ? value.map(item => visibleText(item)).join(', ') : '(none)';
  return visibleText(value);
}

function block(label: string, value: string): string[] {
  if (!value.includes('\n')) return [`${label}: ${value}`];
  return [`${label}: |`, ...value.split('\n').map(line => `  ${line}`)];
}

/** Where the recipient reads the whole answer set: the CLI, or a bot's review_answers tool with the CLI for a relay without it. */
function answersHint(reviewId: string, bot: boolean): string {
  const cli = `pi-dish-review answers ${reviewId}`;
  return bot ? `review_answers ${reviewId} (or, without that tool: ${cli})` : cli;
}

/**
 * Changed answers and answers with a note first, unchanged defaults
 * summarized, then answers to questions without a default; the footer names
 * the full answer set. Rejected and dismissed decks produce unambiguous
 * machine-readable notices instead of answers. The whole message fits
 * MAX_MESSAGE_BYTES. In an OMP session every line has OMP prompt syntax
 * defused (see page-forms). The footer names how the recipient reads the full
 * answer set (see answersHint).
 */
export function formatReviewMessage(review: ReviewRecord, ompRecipient: boolean, bot = false): string {
  const literal = ompRecipient ? literalPrompt : (line: string) => line;
  const title = visibleText(review.spec.title.replace(/\s+/g, ' '));
  if (review.status === 'rejected') {
    const resolution = review.resolution;
    if (!resolution) throw new Error('the rejected review has no resolution');
    const header = literal(`[review response: ${title} (${review.id}), REJECTED by the user at ${isoSeconds(resolution.resolvedAt)}]`);
    const raw: string[] = [];
    if (resolution.reason) {
      raw.push(...block('reason', visibleText(resolution.reason)));
      raw.push('The user rejected this proposal (no answers were submitted). Do not proceed with it as proposed.');
    } else {
      raw.push('The user rejected this proposal (no answers were submitted; no reason given). Do not proceed with it as proposed.');
    }
    const footer = `status: ${answersHint(review.id, bot)}`;
    return [header, ...raw.map(literal), footer].join('\n');
  }
  if (review.status === 'dismissed') {
    const resolution = review.resolution;
    if (!resolution) throw new Error('the dismissed review has no resolution');
    const header = literal(`[review response: ${title} (${review.id}), DISMISSED by the user (no answers) at ${isoSeconds(resolution.resolvedAt)}]`);
    const body = literal('The user declined to answer this review. Proceed on your own judgement or drop it.');
    const footer = `status: ${answersHint(review.id, bot)}`;
    return [header, body, footer].join('\n');
  }
  const submission = review.submission;
  if (!submission) throw new Error('the review has no submission');
  const header = literal(`[review response: ${title} (${review.id}), submitted ${isoSeconds(submission.submittedAt)}]`);
  const raw: string[] = [];
  const questions = reviewQuestions(review.spec);
  const unanswered: string[] = [];
  let summarized = 0;
  const emit = (question: ReviewQuestion, answer: QuestionAnswer) => {
    const suffix = question.default !== null && !answer.default ? ` (default ${formatValue(question.default)})` : '';
    const hasValue = typeof answer.value === 'string' || (Array.isArray(answer.value) && answer.value.length > 0);
    if (answer.other && !hasValue) raw.push(...block(`${question.id}: other${suffix}`, visibleText(answer.other)));
    else {
      raw.push(...block(`${question.id}${suffix}`, formatValue(answer.value)));
      if (answer.other) raw.push(...block('  other', visibleText(answer.other)));
    }
    if (answer.note) raw.push(...block('  note', visibleText(answer.note)));
  };
  for (const question of questions) {
    const answer = submission.answers[question.id] ?? { value: null, default: false };
    if (question.default === null) continue;
    if (answer.default && !answer.note) { summarized++; continue; }
    emit(question, answer);
  }
  if (summarized) raw.push(raw.length ? 'all other questions with a default: default' : 'no changes from defaults');
  for (const question of questions) {
    if (question.default !== null) continue;
    const answer = submission.answers[question.id] ?? { value: null, default: false };
    if (answer.value === null && !answer.other && !answer.note) { unanswered.push(question.id); continue; }
    emit(question, answer);
  }
  if (unanswered.length) raw.push(`unanswered: ${unanswered.join(', ')}`);
  const lines = raw.map(literal);
  const footer = `full answer set: ${answersHint(review.id, bot)}`;
  const omitted = (count: number) => `… (${count} more lines in the full answer set)`;
  let used = Buffer.byteLength(header) + Buffer.byteLength(footer) + Buffer.byteLength(omitted(lines.length)) + 3;
  const kept: string[] = [];
  for (const [index, line] of lines.entries()) {
    const cost = Buffer.byteLength(line) + 1;
    if (used + cost > MAX_MESSAGE_BYTES) { kept.push(omitted(lines.length - index)); break; }
    kept.push(line);
    used += cost;
  }
  return [header, ...kept, footer].join('\n');
}

// ---- the store ----------------------------------------------------------------------

export function newReviewId(): string {
  return `rv_${crypto.randomBytes(8).toString('hex')}`;
}

export function newResolutionId(): string {
  return `res_${crypto.randomBytes(8).toString('hex')}`;
}

function storeDir(): string {
  return path.join(dishDir(), 'reviews');
}

/** One owner-only file per session, named by a hash of its canonical id. */
function storeFile(sessionId: string): string {
  return path.join(storeDir(), `${crypto.createHash('sha256').update(sessionId).digest('hex').slice(0, 32)}.json`);
}

function isOutcome(value: unknown): value is ReviewOutcome {
  return value === 'rejected' || value === 'dismissed';
}

/** The spec fields every reader projects (inbox index, client deck, answer checks): checked here so one bad file is skipped, not thrown later. */
function isStoredSpec(spec: unknown): boolean {
  return record(spec) && typeof spec.title === 'string' && Array.isArray(spec.cards)
    && spec.cards.every(card => record(card) && Array.isArray(card.questions) && Array.isArray(card.media));
}

function normalizeStoredRecord(value: unknown, sessionId: string): ReviewRecord | null {
  if (!record(value)) return null;
  const rawStatus = value.status;
  const validStatus = rawStatus === 'open' || rawStatus === 'submitted' || rawStatus === 'cancelled'
    || rawStatus === 'rejected' || rawStatus === 'dismissed';
  if (!validStatus) return null;
  if (typeof value.id !== 'string' || !REVIEW_ID_RE.test(value.id) || value.sessionId !== sessionId
    || typeof value.createdAt !== 'number' || !isStoredSpec(value.spec) || !Array.isArray(value.media) || !Array.isArray(value.assets)) {
    return null;
  }
  const hasSubmission = value.submission !== null;
  if (hasSubmission && (!record(value.submission) || typeof value.submission.id !== 'string' || !record(value.submission.delivery))) {
    return null;
  }
  if ((rawStatus === 'submitted') !== hasSubmission) return null;

  const hasResolution = value.resolution !== undefined && value.resolution !== null;
  if (!hasResolution) {
    if (rawStatus === 'rejected' || rawStatus === 'dismissed') return null;
    return value as unknown as ReviewRecord;
  }
  if (rawStatus !== 'cancelled' && rawStatus !== 'rejected' && rawStatus !== 'dismissed') return null;
  if (!record(value.resolution) || typeof value.resolution.id !== 'string'
    || typeof value.resolution.resolvedAt !== 'number'
    || (value.resolution.reason !== null && typeof value.resolution.reason !== 'string')
    || !record(value.resolution.delivery)) {
    return null;
  }
  const rawOutcome = value.resolution.outcome;
  let outcome: ReviewOutcome;
  if (rawStatus === 'cancelled') {
    if (!isOutcome(rawOutcome)) return null;
    outcome = rawOutcome;
  } else {
    if (rawOutcome !== undefined && rawOutcome !== rawStatus) return null;
    outcome = rawStatus;
  }
  const normalizedResolution: ReviewResolution = {
    ...(value.resolution as unknown as ReviewResolution),
    outcome,
  };
  return {
    ...(value as unknown as ReviewRecord),
    status: outcome,
    resolution: normalizedResolution,
  };
}

function serializeStoredRecord(review: ReviewRecord): Record<string, unknown> {
  if (review.status === 'rejected' || review.status === 'dismissed') {
    if (!review.resolution) throw new Error(`review ${review.id} (${review.status}) is missing resolution`);
    // Persist legacy-compatible status `'cancelled'` so an older pi-dish reader
    // can still load this file without failing closed on unrelated sibling decks.
    return {
      ...review,
      status: 'cancelled',
      submission: null,
      resolution: { ...review.resolution, outcome: review.status },
    };
  }
  return review as unknown as Record<string, unknown>;
}

function readFile(file: string): { sessionId: string; reviews: ReviewRecord[] } | null {
  let source: string;
  try { source = fs.readFileSync(file, 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  // Fails closed: read as empty, a corrupt store could replay a delivered answer.
  const data: unknown = JSON.parse(source);
  if (!record(data) || typeof data.sessionId !== 'string' || !Array.isArray(data.reviews)) throw new Error(`${file} is malformed`);
  const sessionId = data.sessionId;
  const parsed: ReviewRecord[] = [];
  for (const item of data.reviews) {
    const normalized = normalizeStoredRecord(item, sessionId);
    if (!normalized) throw new Error(`${file} holds a malformed review`);
    parsed.push(normalized);
  }
  return { sessionId, reviews: parsed };
}

/** A session's decks, oldest first; a store that exists but cannot be read throws. */
export function readReviews(sessionId: string): ReviewRecord[] {
  return readFile(storeFile(sessionId))?.reviews ?? [];
}

export function writeReviews(sessionId: string, reviews: ReviewRecord[]): void {
  fs.mkdirSync(storeDir(), { recursive: true, mode: 0o700 });
  // Settled terminal decks are evicted first; open ones are bounded at creation.
  let kept = reviews;
  while (kept.length > KEPT_REVIEWS) {
    const index = kept.findIndex(review => {
      if (review.status === 'open') return false;
      const state = reviewDelivery(review)?.state;
      return state !== 'pending' && state !== 'delivering';
    });
    if (index < 0) break;
    kept = [...kept.slice(0, index), ...kept.slice(index + 1)];
  }
  replaceFileDurably(storeFile(sessionId), JSON.stringify({ sessionId, reviews: kept.map(serializeStoredRecord) }) + '\n');
}

/** Reads, changes and writes one deck; null when the session has no such deck. */
export function updateReview(sessionId: string, reviewId: string, change: (review: ReviewRecord) => void): ReviewRecord | null {
  const reviews = readReviews(sessionId);
  const review = reviews.find(item => item.id === reviewId);
  if (!review) return null;
  change(review);
  writeReviews(sessionId, reviews);
  return review;
}

/** Removes one session's review store file, if it exists. */
export function deleteReviews(sessionId: string): void {
  try { fs.unlinkSync(storeFile(sessionId)); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** Every stored session's decks; an unreadable file is reported and skipped. */
export function readAllReviews(log: (line: string) => void): ReviewRecord[] {
  let names: string[];
  try { names = fs.readdirSync(storeDir()); } catch { return []; }
  const out: ReviewRecord[] = [];
  for (const name of names) {
    if (!/^[0-9a-f]{32}\.json$/.test(name)) continue;
    try { out.push(...readFile(path.join(storeDir(), name))?.reviews ?? []); }
    catch (error) { log(`[reviews] ${name}: ${error instanceof Error ? error.message : String(error)}`); }
  }
  return out;
}

/** Look up one deck by its review id across stored sessions; unreadable files are reported and skipped. */
export function findReviewById(reviewId: string, log: (line: string) => void): ReviewRecord | null {
  if (!REVIEW_ID_RE.test(reviewId)) return null;
  let names: string[];
  try { names = fs.readdirSync(storeDir()); } catch { return null; }
  for (const name of names) {
    if (!/^[0-9a-f]{32}\.json$/.test(name)) continue;
    try {
      const match = readFile(path.join(storeDir(), name))?.reviews.find(item => item.id === reviewId);
      if (match) return match;
    } catch (error) {
      log(`[reviews] ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return null;
}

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

// Decks from before `priority` (and agents that never set it) mark it with a title leading "Blocked"/"Blocking", optionally bracketed.
const BLOCKED_TITLE_RE = /^\s*\[?\s*block(?:ed|ing)\b/i;

export function reviewBlocked(spec: Pick<ReviewSpec, 'priority' | 'title'>): boolean {
  return spec.priority === 'blocking' || BLOCKED_TITLE_RE.test(spec.title);
}

/** The title a push notification shows: "Blocked: " leads when `priority` says so and the title does not already. */
export function reviewPushTitle(spec: Pick<ReviewSpec, 'priority' | 'title'>): string {
  return spec.priority === 'blocking' && !BLOCKED_TITLE_RE.test(spec.title) ? `Blocked: ${spec.title}` : spec.title;
}

export function inboxReview(review: ReviewRecord): InboxReview {
  return {
    id: review.id, sessionId: review.sessionId, title: review.spec.title,
    mode: reviewMode(review.spec), summary: review.spec.summary ?? null, createdAt: review.createdAt,
    cards: review.spec.cards.length, questions: reviewQuestions(review.spec).length,
    media: review.spec.cards.reduce((sum, card) => sum + card.media.length, 0),
    blocked: reviewBlocked(review.spec), requires: reviewRequires(review.spec),
  };
}

/** Inbox order: blocked first, then oldest. */
export function compareInbox(a: InboxReview, b: InboxReview): number {
  return Number(b.blocked) - Number(a.blocked) || a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

// ---- the browser's view -------------------------------------------------------------

/**
 * A shot or exhibit as the browser loads it: `asset` is a slot under the review's media route; otherwise `url`.
 * A browser that does not know a `kind` shows a labelled file row with an Open link.
 */
export interface ClientMedia {
  id: string; kind: MediaKind; group: string | null;
  label: string | null; alt: string | null; asset: number | null; url: string | null;
}
export interface ClientCard { id: string; title: string; context: string; feedback: boolean; questions: ReviewQuestion[]; media: ClientMedia[] }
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
export function clientReview(review: ReviewRecord, fullReader: boolean): ClientReview {
  const status: ClientReviewWireStatus = review.status === 'rejected' || review.status === 'dismissed' ? 'cancelled' : review.status;
  const outcome: ReviewOutcome | undefined = review.status === 'rejected' || review.status === 'dismissed' ? review.status : undefined;
  const mode = reviewMode(review.spec);
  return {
    id: review.id,
    sessionId: review.sessionId,
    createdAt: review.createdAt,
    anchorMessageIndex: review.anchorMessageIndex,
    title: review.spec.title,
    mode,
    summary: review.spec.summary ?? null,
    priority: review.spec.priority ?? 'normal',
    requires: reviewRequires(review.spec),
    companionPage: review.spec.companionPage,
    wait: review.spec.wait,
    status,
    ...(outcome ? { outcome } : {}),
    cards: mode === 'full' && !fullReader ? [] : review.spec.cards.map((card, cardIndex) => ({
      id: card.id, title: card.title, context: card.context, feedback: card.feedback ?? false, questions: card.questions,
      media: card.media.map((item, index) => {
        const source = review.media[cardIndex]?.[index];
        return {
          id: item.id ?? `m${index + 1}`, kind: item.kind ?? 'image', group: item.group ?? null,
          label: item.label, alt: item.alt,
          asset: source?.kind === 'asset' ? source.slot : null,
          url: source?.kind === 'url' ? source.url : null,
        };
      }),
    })),
    submission: review.submission,
    ...(outcome && review.resolution ? { resolution: { ...review.resolution, outcome } } : {}),
  };
}
