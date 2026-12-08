import { record, finite } from '../core/helper-values';
import type { RefContextEntry, Timestamp } from '../core/helper-types';
import type { CacheExpiryProjection } from '../core/session-api';
import { decodeToolDetails, decodeTaskSubagents, type TaskSubagent, type ToolDetails } from './tool-format';
export interface MessageBlock { readonly type: string; readonly text?: string; readonly thinking?: string; readonly name?: string; readonly id?: string; readonly arguments?: Readonly<Record<string, unknown>>; readonly taskSubagents?: readonly TaskSubagent[]; readonly url?: string; readonly data?: string; readonly path?: string; readonly mimeType?: string }
export interface MessageUsage { readonly input?: number; readonly output?: number; readonly reasoning?: number; readonly cacheRead?: number; readonly cacheWrite?: number; readonly cacheWrite1h?: number; readonly cost?: { readonly input?: number | null; readonly output?: number | null; readonly cacheRead?: number | null; readonly cacheWrite?: number | null; readonly total?: number | null } }
export interface AdvisorNote { readonly note: string; readonly severity?: string; readonly advisor?: string }
/** A change a bot made to its own or a descendant's entry; an undo restores `fields` from the revision before. */
export interface BotChange { readonly botId: string; readonly botName: string; readonly revision: number; readonly fields: readonly string[]; readonly lines: readonly string[] }
/** Metadata attached to bot custom messages (worker report, room, answer, question, routine, purpose, restart, idle rollover). */
export interface BotEventDetails {
  readonly ref?: string; readonly name?: string; readonly state?: string; readonly report?: number;
  readonly fromName?: string; readonly messageId?: number; readonly hop?: number; readonly question?: string;
  readonly routineName?: string; readonly parentName?: string; readonly to?: string;
  /** An idle rollover's window marker: it opened before the prompt cache expired, at `expiresAt`. */
  readonly expiresAt?: number; readonly idleRollover?: boolean;
  /** Context-limit rescue warning metadata before forced rollover. */
  readonly window?: number; readonly percent?: number;
}
export interface MessageDetails { readonly notes?: readonly AdvisorNote[]; readonly jobs?: readonly { readonly label?: string; readonly jobId?: string; readonly type?: string; readonly status?: string; readonly agentId?: string; readonly durationMs?: number }[]; readonly from?: string; readonly message?: string; readonly botChange?: BotChange; readonly botEvent?: BotEventDetails }
export interface ToolOutputTruncated { readonly lines: number; readonly chars: number; readonly url: string }
export interface RenderMessage {
  readonly role: string; readonly id?: string; readonly index?: number; readonly timestamp?: Timestamp; readonly content?: string | readonly (MessageBlock | string)[];
  readonly model?: string; readonly responseModel?: string; readonly provider?: string; readonly stopReason?: string; readonly errorMessage?: string;
  readonly toolName?: string; readonly toolCallId?: string; readonly isError?: boolean; readonly customType?: string; readonly display?: boolean;
  readonly usage?: MessageUsage; readonly cacheExpiry?: CacheExpiryProjection; readonly durationMs?: number; readonly outputTokens?: number; readonly ttftMs?: number; readonly streamMs?: number; readonly sessionRefs?: readonly RefContextEntry[]; readonly details?: MessageDetails;
  /** Formatted tool-result details (OMP bash timing, wait job rows). */
  readonly toolDetails?: ToolDetails;
  /** Server-confirmed plain-text toolResult cap metadata (present only under `?view=client`). */
  readonly outputTruncated?: ToolOutputTruncated;
}
const string = (value: unknown) => typeof value === 'string' ? value : undefined;
const number = (value: unknown) => finite(value) ? value : undefined;
export function decodeMessageUsage(value: unknown): MessageUsage | undefined {
  if (!record(value)) return undefined;
  const cost = record(value.cost) ? value.cost : null, price = (value: unknown) => value === null ? null : number(value);
  return { input: number(value.input), output: number(value.output), reasoning: number(value.reasoning), cacheRead: number(value.cacheRead), cacheWrite: number(value.cacheWrite), cacheWrite1h: number(value.cacheWrite1h),
    cost: cost ? { input: price(cost.input), output: price(cost.output), cacheRead: price(cost.cacheRead), cacheWrite: price(cost.cacheWrite), total: price(cost.total) } : undefined };
}
export function decodeMessageContent(value: unknown, options: { allowTaskCallLinks?: boolean } = {}): RenderMessage['content'] {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return undefined;
  const allowTaskCallLinks = options.allowTaskCallLinks !== false;
  return value.flatMap((block: unknown): (MessageBlock | string)[] => {
    if (typeof block === 'string') return [block];
    if (!record(block) || typeof block.type !== 'string') return [];
    const taskSubagents = allowTaskCallLinks && block.type === 'toolCall' && block.name === 'task' && Array.isArray(block.taskSubagents)
      ? decodeTaskSubagents(block.taskSubagents) : undefined;
    return [{
      type: block.type, text: string(block.text), thinking: string(block.thinking), name: string(block.name), id: string(block.id),
      arguments: record(block.arguments) ? block.arguments : undefined,
      ...(taskSubagents?.length ? { taskSubagents } : {}),
      url: string(block.url), data: string(block.data), path: string(block.path), mimeType: string(block.mimeType),
    }];
  });
}
function decodeCacheExpiry(value: unknown): CacheExpiryProjection | undefined {
  if (!record(value) || !finite(value.refreshedAt) || !finite(value.expiresAt) || !finite(value.retentionMs) ||
      typeof value.retention !== 'string' || !['fixed', 'minimum', 'estimate'].includes(String(value.basis))) return undefined;
  return { refreshedAt: value.refreshedAt, expiresAt: value.expiresAt, retentionMs: value.retentionMs,
    retention: value.retention, basis: value.basis as CacheExpiryProjection['basis'] };
}
function decodeOutputTruncated(value: unknown): ToolOutputTruncated | undefined {
  if (!record(value) || !finite(value.lines) || !finite(value.chars) || typeof value.url !== 'string') return undefined;
  if (!Number.isInteger(value.lines) || value.lines < 1 || !Number.isInteger(value.chars) || value.chars < 1) return undefined;
  if (!value.url.startsWith('/api/sessions/')) return undefined;
  return { lines: value.lines, chars: value.chars, url: value.url };
}
export function decodeRenderMessage(value: unknown, options: { allowTaskCallLinks?: boolean; projected?: boolean } = {}): RenderMessage {
  const row = record(value) ? value : {}, details = record(row.details) ? row.details : null;
  const outputTruncated = options.projected === true && row.role === 'toolResult'
    ? decodeOutputTruncated(row.outputTruncated) : undefined;
  return { role: string(row.role) || '', id: string(row.id), index: finite(row.index) && Number.isInteger(row.index) && row.index >= 0 ? row.index : undefined,
    timestamp: row.timestamp instanceof Date ? new Date(row.timestamp.getTime()) : typeof row.timestamp === 'string' || finite(row.timestamp) ? row.timestamp : undefined,
    content: decodeMessageContent(row.content, options), model: string(row.model), responseModel: string(row.responseModel), provider: string(row.provider), stopReason: string(row.stopReason), errorMessage: string(row.errorMessage),
    toolName: string(row.toolName), toolCallId: string(row.toolCallId), isError: row.isError === true, customType: string(row.customType), display: typeof row.display === 'boolean' ? row.display : undefined,
    toolDetails: row.role === 'toolResult' ? decodeToolDetails(string(row.toolName), row.details) : undefined,
    ...(outputTruncated ? { outputTruncated } : {}),
    usage: decodeMessageUsage(row.usage), cacheExpiry: decodeCacheExpiry(row.cacheExpiry), durationMs: number(row.durationMs), outputTokens: number(row.outputTokens), ttftMs: number(row.ttftMs), streamMs: number(row.streamMs),
    sessionRefs: Array.isArray(row.sessionRefs) ? row.sessionRefs.flatMap((entry: unknown): RefContextEntry[] => record(entry) && typeof entry.ref === 'string' ? [{ ref: entry.ref, name: string(entry.name), host: string(entry.host), cwd: string(entry.cwd), isActive: entry.isActive === true }] : []) : undefined,
    details: details ? { notes: Array.isArray(details.notes) ? details.notes.flatMap((note: unknown): AdvisorNote[] => typeof note === 'string' ? [{ note }] : record(note) && typeof note.note === 'string' ? [{ note: note.note, severity: string(note.severity), advisor: string(note.advisor) }] : []) : undefined,
      jobs: Array.isArray(details.jobs) ? details.jobs.flatMap((job: unknown) => record(job) ? [{ label: string(job.label), jobId: string(job.jobId), type: string(job.type), status: string(job.status), agentId: string(job.agentId), durationMs: number(job.durationMs) }] : []) : undefined,
      from: string(details.from), message: string(details.message), botChange: decodeBotChange(details), botEvent: decodeBotEvent(details) } : undefined };
}
const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
function decodeBotChange(details: Record<string, unknown>): BotChange | undefined {
  if (typeof details.botId !== 'string' || !finite(details.revision)) return undefined;
  return { botId: details.botId, botName: string(details.botName) || '', revision: details.revision, fields: strings(details.fields), lines: strings(details.lines) };
}
function decodeBotEvent(details: Record<string, unknown>): BotEventDetails | undefined {
  const event: BotEventDetails = {
    ref: string(details.ref), name: string(details.name), state: string(details.state), report: number(details.report),
    fromName: string(details.fromName), messageId: number(details.messageId), hop: number(details.hop),
    question: string(details.question), routineName: string(details.routineName), parentName: string(details.parentName), to: string(details.to),
    expiresAt: number(details.expiresAt), idleRollover: details.idleRollover === true ? true : undefined,
    window: number(details.window), percent: number(details.percent),
  };
  return Object.values(event).some(v => v !== undefined) ? event : undefined;
}
