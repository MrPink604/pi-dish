import fs = require('node:fs');
import os = require('node:os');
import path = require('node:path');
import type { RequestHandler } from 'express';
import { BridgeSession } from './bridge-session';
import { PrimeDaemonSession } from './prime-daemon';
import { getHarness } from './harnesses';
import { asRecord } from './wire-protocol';
import { record as isRecord } from './helper-values';
import { catchupEffects, type CatchupEffects } from './transcript-catchup';
import { primeLiveSession } from './live-sessions';
import type { CatalogRuntime } from './session-catalog-runtime';
import { errorMessage } from './http-boundary';
import {
  extractImageBlocks, extractTextBlocks, extractTextContent, extractVideoBlocks, getToolSummary, parseIpythonResult, parseJsonToolOutput,
} from './helper-content.js';
import { stripVaultAttachmentsContext } from './helper-refs';
import { isVideoMimeType } from './helper-media';
import { sendRangedBuffer } from './range-response';
import { collectActivePath, walkBranchTree } from './helper-tree';
import { refreshHarnessPricing } from './harness-pricing';
import * as piSDK from './pi-sdk';
import { subsessionLabel } from './session-catalog';
import { createNestedSubsessionResolver, transcriptNamesAnotherSession } from './session-discovery';
import {
  extractTaskSubagents, projectToolDetails, stripUntrustedTaskCallBlock, type TaskSubagentProjection,
} from './tool-event-stream';
import {
  getSessionStats, readSessionBranch, readSessionMessageById, readSessionMessages, readSessionSearchText,
} from './session-files';
import type { SessionMessage, SessionStats } from './session-files';
import {
  isOffsetIndexCandidate, readSessionMessageByIdAsync, readSessionPageAsync,
  readSessionStatsAsync, searchSessionMessagesAsync,
} from './session-offset-index';
import { estimateSessionPlanLimits, isPlanLimitsHub, quotaSpend, sumSlotsInRange, WEEK_MS } from './plan-limits';
import { readDishSettings } from './dish-store';
import * as remoteHosts from './remote-hosts';
import { liveSessionSupports, routeIdentity, sessionIdentityFields } from './session-ownership';
import type { LiveSession, SessionOwnership } from './session-ownership';
import type { SessionSource } from './session-source';

export interface SessionReadPorts {
  ownership: SessionOwnership;
  catalog: CatalogRuntime;
  findSessionSource(id: string, options?: { exact?: boolean }): SessionSource | null;
  privateRefused?(req: Parameters<ReadHandler>[0], sessionId: string): boolean;
}

export interface SessionExportOptions {
  /** External native snapshot; the OMP exporter narrows consumed members. */
  shareSnapshot?: unknown;
  snapshotResolved?: boolean;
  /** Transcript bytes to export instead of re-reading source.file. */
  content?: string;
}

type ReadHandler = RequestHandler<Record<string, string>, unknown, unknown,
  Record<string, unknown>, Record<string, unknown>>;

export interface SessionReadHandlers {
  image: ReadHandler;
  media: ReadHandler;
  messages: ReadHandler;
  search: ReadHandler;
  stats: ReadHandler;
  tree: ReadHandler;
  export: ReadHandler;
  exportSessionHtml(source: SessionSource, outputPath: string, options?: SessionExportOptions): Promise<string>;
  getOmpShareSnapshot(source: SessionSource): Promise<unknown>;
}

const VALID_ENTRY_ID_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,198}[A-Za-z0-9])?$/;
const BLOB_REF_RE = /^blob:sha256:([0-9a-f]{64})$/;
const CLIENT_THINKING_DROP_KEYS = new Set(['thinkingSignature', 'signature', 'encrypted_content']);
/** Above the browser's 2,000-char `<pre>` preview, so the capped page renders the same preview and "(truncated)" note. */
const TOOL_OUTPUT_CAP = 2048;
/** Results the browser renders through a parser or a card rather than the plain preview. */
const UNCAPPED_TOOL_NAMES: Record<string, true> = { spawn_worker: true, codemode: true, wait: true, eval: true };

/**
 * `?view=client&outputCap=1` only: the plain-text preview prefix and the full text's counts, or null when the
 * browser would render this result through anything that reads past the preview. The entry id binds the
 * on-demand full read (`limit=1&before=index+1`) to this exact message.
 */
function capToolOutput(message: SessionMessage): { content: unknown; outputCap: { lines: number; chars: number } } | null {
  if (message.role !== 'toolResult' || typeof message.id !== 'string' || !message.id) return null;
  if (typeof message.toolName === 'string' && Object.hasOwn(UNCAPPED_TOOL_NAMES, message.toolName)) return null;
  if (extractImageBlocks(message.content).length || extractVideoBlocks(message.content).length) return null;
  // The browser drops blocks that are neither strings nor typed records; counting them as empty lines would skew outputCap.
  if (Array.isArray(message.content) && message.content.some(block => typeof block !== 'string' && !(isRecord(block) && typeof block.type === 'string'))) return null;
  const full = extractTextContent(message.content);
  if (full.length <= TOOL_OUTPUT_CAP || parseIpythonResult(full) || parseJsonToolOutput(full)) return null;
  const high = full.charCodeAt(TOOL_OUTPUT_CAP - 1);
  const end = high >= 0xd800 && high <= 0xdbff ? TOOL_OUTPUT_CAP - 1 : TOOL_OUTPUT_CAP;
  let lines = 1;
  for (let at = full.indexOf('\n'); at !== -1; at = full.indexOf('\n', at + 1)) lines++;
  const prefix = full.slice(0, end);
  return { content: typeof message.content === 'string' ? prefix : [{ type: 'text', text: prefix }], outputCap: { lines, chars: full.length } };
}

function stripClientBlockKeys(block: Record<string, unknown>, keys: ReadonlySet<string>): Record<string, unknown> | null {
  if (!Object.keys(block).some(key => keys.has(key))) return null;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(block)) if (!keys.has(key)) out[key] = value;
  return out;
}

interface TaskMessageProjection {
  forCall(msgIdx: number, blockIdx: number): readonly TaskSubagentProjection[] | undefined;
  forResult(msgIdx: number): readonly TaskSubagentProjection[] | undefined;
}

/** Normalize provider-suffixed toolCallIds (`call_X|fc_Y` -> `call_X`). */
function normalizeTaskToolCallId(id: string): string {
  const pipe = id.indexOf('|');
  return pipe > 0 ? id.slice(0, pipe) : id;
}

interface PendingTaskCall {
  readonly callKey: string;
  readonly rawId: string;
  readonly normId: string;
}

/**
 * Pair task toolCall occurrences to their matching toolResult message index in
 * chronological order, purely in memory (zero filesystem reads).
 * - Matches exact IDs first and provider-normalized IDs (`call_X` <-> `call_X|fc_Y`).
 * - A reused ID in a later turn pairs only with its own occurrence and never relinks
 *   an earlier card.
 * - Fails closed on ambiguity (duplicate open calls sharing a raw/normalized ID, or
 *   multiple toolResults claiming the same call occurrence).
 */
export function pairTaskCallsInMemory(messages: readonly SessionMessage[]): Map<string, number> {
  return pairTaskCallsSparse(messages.map((msg, msgIdx) => ({ msgIdx, msg })));
}

function pairTaskCallsSparse(entries: readonly { readonly msgIdx: number; readonly msg: SessionMessage }[]): Map<string, number> {
  const pairs = new Map<string, number>();
  const pending: PendingTaskCall[] = [];
  const recentPairedByRaw = new Map<string, string>();
  const recentPairedByNorm = new Map<string, string>();
  const poisonedNorms = new Set<string>();

  for (const { msgIdx, msg } of entries) {
    if (msg.role === 'assistant' && Array.isArray(msg.content)) {
      for (let blockIdx = 0; blockIdx < msg.content.length; blockIdx++) {
        const block = asRecord(msg.content[blockIdx]);
        if (block.type !== 'toolCall' || block.name !== 'task' || typeof block.id !== 'string' || !block.id) continue;
        const rawId = block.id;
        const normId = normalizeTaskToolCallId(rawId);
        // Only start a clean pairing scope for this normalized ID if no earlier
        // call sharing it is still awaiting a result.
        if (!pending.some(c => c.normId === normId)) {
          recentPairedByNorm.delete(normId);
          poisonedNorms.delete(normId);
        }
        recentPairedByRaw.delete(rawId);
        pending.push({ callKey: `${msgIdx}:${blockIdx}`, rawId, normId });
      }
      continue;
    }
    if (msg.role !== 'toolResult' || msg.toolName !== 'task' || typeof msg.toolCallId !== 'string' || !msg.toolCallId) {
      continue;
    }
    const resRaw = msg.toolCallId;
    const resNorm = normalizeTaskToolCallId(resRaw);
    const resHasPipe = resRaw.includes('|');
    const exactMatches = pending.filter(c => c.rawId === resRaw);
    // Normalize `call_X|fc_Y` <-> `call_X` ONLY when exactly one side is bare; two different suffixes never match.
    const compatMatches = pending.filter(c =>
      c.rawId === resRaw || (c.normId === resNorm && resHasPipe !== c.rawId.includes('|')));

    if (exactMatches.length === 1 && (resHasPipe || compatMatches.length === 1) && !poisonedNorms.has(resNorm)) {
      const matched = exactMatches[0]!;
      pending.splice(pending.indexOf(matched), 1);
      pairs.set(matched.callKey, msgIdx);
      recentPairedByRaw.set(matched.rawId, matched.callKey);
      recentPairedByNorm.set(resNorm, matched.callKey);
      continue;
    }
    if (exactMatches.length === 0 && compatMatches.length === 1 && !poisonedNorms.has(resNorm)) {
      const matched = compatMatches[0]!;
      pending.splice(pending.indexOf(matched), 1);
      pairs.set(matched.callKey, msgIdx);
      recentPairedByRaw.set(matched.rawId, matched.callKey);
      recentPairedByNorm.set(resNorm, matched.callKey);
      continue;
    }
    if (exactMatches.length > 1 || compatMatches.length > 1) {
      for (let i = pending.length - 1; i >= 0; i--) {
        const c = pending[i]!;
        if (c.rawId === resRaw || (c.normId === resNorm && resHasPipe !== c.rawId.includes('|'))) {
          pending.splice(i, 1);
        }
      }
      poisonedNorms.add(resNorm);
      const prevNormKey = recentPairedByNorm.get(resNorm);
      if (prevNormKey) { pairs.delete(prevNormKey); recentPairedByNorm.delete(resNorm); }
      continue;
    }
    // A second toolResult with no matching pending call invalidates the already-paired call for this ID.
    const prevRawKey = recentPairedByRaw.get(resRaw);
    if (prevRawKey) {
      pairs.delete(prevRawKey);
      recentPairedByRaw.delete(resRaw);
    }
    if (!resHasPipe && compatMatches.length === 0) {
      const prevNormKey = recentPairedByNorm.get(resNorm);
      if (prevNormKey) {
        pairs.delete(prevNormKey);
        recentPairedByNorm.delete(resNorm);
        poisonedNorms.add(resNorm);
      }
    }
  }
  return pairs;
}

/** Copy only the projected image/video blocks and verified task subagent links; never mutate the borrowed parser cache. */
function messageForClient(
  sessionId: string,
  message: SessionMessage,
  index: number,
  taskProjection?: TaskMessageProjection,
  clientView = false,
  capOutput = false,
) {
  let content: unknown = message.content;
  let contentChanged = false;
  if (Array.isArray(message.content)) {
    const resourceId = typeof message.id === 'string' && VALID_ENTRY_ID_RE.test(message.id)
      ? message.id : String(index);
    content = message.content.map((value: unknown, blockIndex: number) => {
      const block = asRecord(value);
      if (block.type === 'image' && typeof block.data === 'string' && block.data) {
        contentChanged = true;
        const { data: _data, ...metadata } = block;
        return {
          ...metadata,
          mimeType: block.mimeType || 'image/png',
          url: `/api/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(resourceId)}/images/${blockIndex}`,
        };
      }
      if (block.type === 'video' && typeof block.data === 'string' && block.data) {
        contentChanged = true;
        const { data: _data, ...metadata } = block;
        return {
          ...metadata,
          mimeType: isVideoMimeType(block.mimeType) ? block.mimeType : 'video/mp4',
          url: `/api/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(resourceId)}/media/${blockIndex}`,
        };
      }
      if (clientView && block.type === 'thinking') {
        const trimmed = stripClientBlockKeys(block, CLIENT_THINKING_DROP_KEYS);
        if (trimmed) {
          contentChanged = true;
          return trimmed;
        }
      }
      if (block.type === 'toolCall') {
        const cleaned = stripUntrustedTaskCallBlock(block);
        let base = cleaned || block;
        let blockChanged = !!cleaned;
        if (clientView && Object.prototype.hasOwnProperty.call(base, 'partialJson')) {
          const { partialJson: _partialJson, ...rest } = base;
          base = rest;
          blockChanged = true;
        }
        const verified = block.name === 'task' ? taskProjection?.forCall(index, blockIndex) : undefined;
        if (verified?.length) {
          contentChanged = true;
          return { ...base, taskSubagents: verified };
        }
        if (blockChanged) {
          // Strip any persisted/untrusted taskSubagents or route fields from raw JSONL blocks.
          contentChanged = true;
          return base;
        }
      }
      return value;
    });
  }
  let details: unknown = message.details;
  let detailsChanged = false;
  if (message.role === 'toolResult') {
    if (message.toolName === 'task') {
      const verified = taskProjection?.forResult(index);
      const rawDetails = isRecord(message.details) ? message.details : null;
      const hasRawSubagents = !!(rawDetails && Object.prototype.hasOwnProperty.call(rawDetails, 'subagents'));
      if (clientView) {
        detailsChanged = true;
        details = verified?.length ? { subagents: verified } : undefined;
      } else if (verified?.length) {
        detailsChanged = true;
        details = { ...(rawDetails || {}), subagents: verified };
      } else if (hasRawSubagents) {
        // Strip any persisted/untrusted details.subagents when the server produced no verified entries.
        detailsChanged = true;
        const { subagents: _stripped, ...rest } = rawDetails!;
        details = rest;
      }
    } else if (clientView && message.details !== undefined) {
      detailsChanged = true;
      details = projectToolDetails(message.toolName, message.details, { historical: true });
    }
  }
  const capped = capOutput ? capToolOutput(message) : null;
  return {
    ...message,
    ...(contentChanged ? { content } : {}),
    ...(detailsChanged ? { details } : {}),
    ...(capped || {}),
    index,
  };
}

function imageBlockBytes(session: SessionSource, data: string): Buffer | null {
  const ref = BLOB_REF_RE.exec(data);
  if (!ref) return Buffer.from(data, 'base64');
  const blobsPath = getHarness(session.harnessId)?.blobsPath?.();
  if (!blobsPath) return null;
  try { return fs.readFileSync(path.join(blobsPath, ref[1])); } catch { return null; }
}

/**
 * Prime's `get_session_tree` answers `{ flatNodes: [{ entry }], leafId }`; the
 * browser expects pi's projected node shape, built from the daemon's in-memory
 * entries because the file can lag the leaf.
 */
function primeSessionTree(value: unknown): piSDK.SessionTree {
  const source = asRecord(value);
  const flatNodes = Array.isArray(source.flatNodes) ? source.flatNodes : [];
  interface PrimeTreeNode { entry: Record<string, unknown>; label: string | null; children: PrimeTreeNode[] }
  const byId = new Map<string, PrimeTreeNode>();
  const ordered: PrimeTreeNode[] = [];
  for (const flat of flatNodes) {
    const entry = asRecord(asRecord(flat).entry);
    if (typeof entry.id !== 'string' || !entry.id || byId.has(entry.id)) continue;
    const label = asRecord(flat).label;
    const node = { entry, label: typeof label === 'string' && label ? label : null, children: [] };
    byId.set(entry.id, node);
    ordered.push(node);
  }
  const roots: PrimeTreeNode[] = [];
  for (const node of ordered) {
    const parent = typeof node.entry.parentId === 'string' ? byId.get(node.entry.parentId) : undefined;
    (parent ? parent.children : roots).push(node);
  }
  const leafId = typeof source.leafId === 'string' && byId.has(source.leafId) ? source.leafId : null;
  const activePathIds = collectActivePath(leafId, id => {
    const parentId = byId.get(id)?.entry.parentId;
    return typeof parentId === 'string' ? parentId : null;
  });
  const preview = (content: unknown) => extractTextContent(content).replace(/[\n\t]/g, ' ').trim().slice(0, 120);
  const nodes: piSDK.SessionTreeNode[] = [];
  // Same flattening as pi's getSessionTree: depth grows only at branch points.
  walkBranchTree(roots, (node, depth) => {
    const entry = node.entry;
    const id = String(entry.id);
    const result: piSDK.SessionTreeNode = {
      id, parentId: typeof entry.parentId === 'string' ? entry.parentId : null,
      type: entry.type as piSDK.SessionTreeNode['type'], timestamp: String(entry.timestamp ?? ''),
      depth, active: activePathIds.has(id), isLeaf: id === leafId, label: node.label, childCount: node.children.length,
    };
    if (entry.type === 'message') {
      const message = asRecord(entry.message);
      result.role = typeof message.role === 'string' ? message.role : undefined;
      if (message.role === 'user') result.text = preview(stripVaultAttachmentsContext(extractTextBlocks(message.content)));
      else if (message.role === 'assistant') result.text = preview(message.content);
      if (message.role === 'assistant') {
        result.model = typeof message.model === 'string' ? message.model : undefined;
        result.stopReason = typeof message.stopReason === 'string' ? message.stopReason : undefined;
        result.errorMessage = typeof message.errorMessage === 'string' ? message.errorMessage : undefined;
        result.toolCalls = Array.isArray(message.content) ? message.content.flatMap((block: unknown) => {
          const call = asRecord(block);
          return call.type === 'toolCall' && typeof call.id === 'string'
            ? [{ id: call.id, name: String(call.name ?? ''), args: getToolSummary(String(call.name ?? ''), call.arguments) }]
            : [];
        }) : [];
      } else if (message.role === 'toolResult') {
        result.toolName = typeof message.toolName === 'string' ? message.toolName : undefined;
        result.toolCallId = typeof message.toolCallId === 'string' ? message.toolCallId : undefined;
        result.isError = message.isError === true;
      }
    } else if (entry.type === 'compaction') {
      result.tokensBefore = typeof entry.tokensBefore === 'number' ? entry.tokensBefore : undefined;
    } else if (entry.type === 'model_change') {
      result.modelId = typeof entry.modelId === 'string' ? entry.modelId : undefined;
      result.provider = typeof entry.provider === 'string' ? entry.provider : undefined;
    } else if (entry.type === 'branch_summary') {
      result.summary = typeof entry.summary === 'string' ? entry.summary.slice(0, 120) : undefined;
    }
    nodes.push(result);
    return node.children;
  });
  return { nodes, leafId, activePathIds: [...activePathIds] };
}

/** Leaf-only tree read, falling back to the full tree for older bridges. */
export async function liveTreeLeafId(session: InstanceType<typeof BridgeSession>): Promise<unknown> {
  if (!session.treeLeafUnsupported) {
    try {
      const result = await session.readTreeLeaf();
      return (isRecord(result) ? result.leafId : undefined) ?? null;
    } catch (error) {
      if (!/unknown command/i.test(errorMessage(error))) throw error;
      // Remember per connection: a reconnect may be a newer extension.
      session.treeLeafUnsupported = true;
    }
  }
  const result = await session.readTree();
  return (isRecord(result) ? result.leafId : undefined) ?? null;
}

export function createSessionReadHandlers({ ownership, catalog, findSessionSource, privateRefused }: SessionReadPorts): SessionReadHandlers {
  const { liveSessionHistoryPending, getRegisteredSession, getRPCSession, getLiveSession, describeRuntime } = ownership;

  /** Fail-closed recheck after an async index build (covers locked, made-private, or deleted mid-wait). */
  function accessDenied(req: Parameters<ReadHandler>[0], sessionId: string, expectedFile?: string): boolean {
    try {
      if (privateRefused?.(req, sessionId)) return true;
      const current = findSessionSource(sessionId);
      if (!current || (expectedFile && current.file !== expectedFile) || !fs.existsSync(current.file)) return true;
      if (current.routeId !== sessionId && privateRefused?.(req, current.routeId)) return true;
      return false;
    } catch { return true; }
  }

  /** Any transport: bridge registry, pi-dish RPC child, Prime daemon root. */
  function isLive(sessionId: string): boolean {
    return !!getRegisteredSession(sessionId) || !!getRPCSession(sessionId)?.alive
      || !!primeLiveSession(sessionId);
  }

  /** Live context usage, whichever backend reports it (roster beats transport stats). */
  function getLiveContextUsage(sessionId: string): unknown {
    const registered = getRegisteredSession(sessionId);
    if (registered?.contextUsage) return registered.contextUsage;
    const stats = getRPCSession(sessionId)?.lastStats;
    if (stats != null) return (isRecord(stats) && stats.contextUsage) || null;
    const primeStats = primeLiveSession(sessionId)?.lastStats;
    return isRecord(primeStats) ? primeStats.contextUsage || null : null;
  }

  async function getOmpShareSnapshot(session: SessionSource): Promise<unknown> {
    if (session.profileId !== 'omp-v1') return undefined;
    const registered = getRegisteredSession(session.routeId);
    if (asRecord(registered?.capabilities).shareSnapshot !== true) return undefined;
    try {
      const live = await getLiveSession(session.routeId);
      if (!(live instanceof BridgeSession) || !liveSessionSupports(live, 'shareSnapshot')) return undefined;
      return await live.getShareSnapshot();
    } catch {
      // A native export remains useful when the live-only snapshot is unavailable.
      return undefined;
    }
  }

  async function exportSessionHtml(session: SessionSource, outputPath: string,
    { shareSnapshot, snapshotResolved = false, content }: SessionExportOptions = {}): Promise<string> {
    if (!snapshotResolved) shareSnapshot = await getOmpShareSnapshot(session);
    return piSDK.exportSessionHtml(session.file, outputPath, session.profileId, { shareSnapshot, content });
  }

  async function withResAbort<T>(res: Parameters<ReadHandler>[1], run: (signal: AbortSignal) => Promise<T>): Promise<{ aborted: true } | { aborted: false; value: T }> {
    const ac = new AbortController();
    const onClose = () => { if (!res.writableEnded) ac.abort(); };
    res.on('close', onClose);
    try {
      const value = await run(ac.signal);
      return ac.signal.aborted || res.writableEnded ? { aborted: true } : { aborted: false, value };
    } catch (error) {
      if (ac.signal.aborted) return { aborted: true };
      throw error;
    } finally { res.off('close', onClose); }
  }

  async function serveMessageMediaBlock(req: Parameters<ReadHandler>[0], res: Parameters<ReadHandler>[1], allowVideo: boolean) {
    const messageId = req.params.messageId;
    const blockIndex = Number(req.params.blockIndex);
    if (!VALID_ENTRY_ID_RE.test(messageId) || !Number.isInteger(blockIndex) || blockIndex < 0) {
      res.status(400).json({ error: allowVideo ? 'valid message id and media index required' : 'valid message id and image index required' });
      return;
    }
    const session = findSessionSource(req.params.id);
    if (!session) { res.status(404).json({ error: 'Session not found' }); return; }
    const legacyIndex = /^\d+$/.test(messageId) ? Number(messageId) : null;
    let message: SessionMessage | null | undefined;
    if (isOffsetIndexCandidate(session)) {
      const outcome = await withResAbort(res, signal => readSessionMessageByIdAsync(session, messageId, legacyIndex, signal));
      if (outcome.aborted) return;
      message = outcome.value;
    } else {
      message = readSessionMessageById(session, messageId);
      if (!message && legacyIndex != null && Number.isSafeInteger(legacyIndex)) message = readSessionMessages(session)[legacyIndex];
    }
    if (accessDenied(req, req.params.id, session.file)) { res.status(404).json({ error: 'Session not found' }); return; }
    const content = message?.content;
    const block = asRecord(content == null ? undefined : Reflect.get(Object(content), String(blockIndex)));
    const isImage = block.type === 'image';
    const isVideo = allowVideo && block.type === 'video';
    if ((!isImage && !isVideo) || typeof block.data !== 'string' || !block.data) {
      res.status(404).json({ error: allowVideo ? 'Media not found' : 'Image not found' }); return;
    }
    const bytes = imageBlockBytes(session, block.data);
    if (!bytes) { res.status(404).json({ error: allowVideo ? 'Media not found' : 'Image not found' }); return; }
    const mimeType = isVideo
      ? (isVideoMimeType(block.mimeType) ? block.mimeType.trim().toLowerCase() : 'video/mp4')
      : (typeof block.mimeType === 'string' && /^image\/[A-Za-z0-9.+-]+$/.test(block.mimeType)
          ? block.mimeType : 'image/png');
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // An SVG opened as a page would run its scripts on pi-dish's origin; sandboxed it still shows in an <img>.
    if (/^image\/svg/i.test(mimeType)) res.setHeader('Content-Security-Policy', 'sandbox');
    if (isVideo) {
      sendRangedBuffer(req, res, bytes, { mimeType });
      return;
    }
    res.type(mimeType).send(bytes);
  }

  function sendAsyncError(req: Parameters<ReadHandler>[0], res: Parameters<ReadHandler>[1], error: unknown): void {
    if (res.writableEnded) return;
    if (accessDenied(req, req.params.id)) { res.status(404).json({ error: 'Session not found' }); return; }
    res.status(500).json({ error: errorMessage(error) });
  }

  const image: ReadHandler = async (req, res) => {
    try { await serveMessageMediaBlock(req, res, false); }
    catch (error) { sendAsyncError(req, res, error); }
  };
  const media: ReadHandler = async (req, res) => {
    try { await serveMessageMediaBlock(req, res, true); }
    catch (error) { sendAsyncError(req, res, error); }
  };

  const messages: ReadHandler = async (req, res) => {
    try { await sendMessages(req, res); }
    catch (error) { sendAsyncError(req, res, error); }
  };

  async function sendMessages(req: Parameters<ReadHandler>[0], res: Parameters<ReadHandler>[1]) {
    const sessionId = req.params.id;
    const clientView = req.query.view === 'client';
    const capOutput = clientView && req.query.outputCap === '1';
    const viewField = clientView ? { view: 'client' as const } : {};
    const isActive = isLive(sessionId);
    const source = findSessionSource(sessionId);
    if (!source) {
      res.json({ ...viewField, messages: [], session: { id: sessionId, isActive }, totalMessages: 0,
        firstIndex: null, lastIndex: null, hasMore: false });
      return;
    }
    // Pricing is optional response metadata, never a transcript dependency.
    if (source.harnessId === 'pi' || source.harnessId === 'omp') void refreshHarnessPricing(source.harnessId);
    const cursor = (value: unknown): number | null => {
      const n = parseInt(String(value), 10);
      return Number.isFinite(n) ? n : null;
    };
    const limit = Math.max(1, Math.min(500, parseInt(String(req.query.limit), 10) || 50));
    const before = req.query.before != null ? cursor(req.query.before) : null;
    const after = req.query.after != null ? cursor(req.query.after) : null;
    const routeId = source.routeId;
    const identity = sessionIdentityFields(source.harnessId, source.nativeSessionId);
    const info: Record<string, unknown> = { ...catalog.parseSessionFile(source) };
    const label = subsessionLabel(source);
    if (label) info.name = label;
    // Restoring an agy session's model writes no transcript entry, so a live relay's own report wins over the last one.
    const liveModel = source.harnessId === 'agy' ? getRegisteredSession(sessionId)?.model : null;
    if (typeof liveModel === 'string' && liveModel) info.model = liveModel.slice(liveModel.indexOf('/') + 1);
    const liveUsage = asRecord(getLiveContextUsage(sessionId));
    if (liveUsage.tokens != null) info.contextTokens = liveUsage.tokens;
    if (liveUsage.percent != null) info.contextPercent = Math.round(Number(liveUsage.percent) * 10) / 10;
    if (liveUsage.contextWindow) info.contextWindow = liveUsage.contextWindow;
    // `after` alone (including older pages sending `limit`) still means every
    // subsequent row. Opted-in readers can page the gap from either end.
    const tailLimit = clientView ? cursor(req.query.tailLimit) : null;
    let liveLeaf: unknown = undefined;
    let hasLiveLeaf = false;
    if (source.harnessId === 'omp' && isActive) {
      try {
        const sess = await getLiveSession(sessionId);
        if (sess instanceof BridgeSession && liveSessionSupports(sess, 'treeRead')) {
          liveLeaf = await liveTreeLeafId(sess);
          hasLiveLeaf = true;
        }
      } catch {
        // History stays readable when the captured bridge disappears.
      }
    }
    let totalMessages: number, startIdx: number, endIdx: number;
    let emptyBranch = false;
    let catchup: { afterId: string | null; skipped?: CatchupEffects } | undefined;
    let pageMessages: readonly SessionMessage[];
    let all: readonly SessionMessage[] | undefined;
    let sparseTaskByIdx: Map<number, SessionMessage> | null = null;
    let sparseTaskEntries: readonly { readonly msgIdx: number; readonly msg: SessionMessage }[] | undefined;

    if (isOffsetIndexCandidate(source)) {
      const outcome = await withResAbort(res, async signal => {
        const pageOpts = { limit, before, after, tailLimit, collectEchoes: req.query.echoes === '1', signal };
        if (hasLiveLeaf) {
          try { return await readSessionPageAsync(source, { ...pageOpts, leafId: liveLeaf }); }
          catch (err) {
            if (!(err instanceof Error && err.message.startsWith('Session tree leaf not found'))) throw err;
          }
        }
        return readSessionPageAsync(source, pageOpts);
      });
      if (outcome.aborted) return;
      ({ totalMessages, startIdx, endIdx, pageMessages, catchup, sparseTaskEntries } = outcome.value);
      emptyBranch = outcome.value.emptyBranch === true;
      if (sparseTaskEntries) sparseTaskByIdx = new Map(sparseTaskEntries.map(entry => [entry.msgIdx, entry.msg]));
    } else {
      if (hasLiveLeaf) {
        try { ({ messages: all, emptyBranch } = readSessionBranch(source, liveLeaf)); } catch {}
      }
      if (!all) ({ messages: all, emptyBranch } = readSessionBranch(source));
      totalMessages = all.length;
      if (after != null) {
        startIdx = Math.max(0, after + 1); endIdx = totalMessages - 1;
        if (tailLimit != null && tailLimit > 0) {
          const afterId = all[after]?.id;
          catchup = { afterId: typeof afterId === 'string' ? afterId : null };
          const first = totalMessages - Math.min(300, tailLimit);
          if (first > startIdx) {
            catchup.skipped = catchupEffects(all, startIdx, first, req.query.echoes === '1');
            startIdx = first;
          }
        }
      } else if (before != null) {
        endIdx = before - 1; startIdx = Math.max(0, endIdx - limit + 1);
      } else {
        endIdx = totalMessages - 1; startIdx = Math.max(0, endIdx - limit + 1);
      }
      pageMessages = startIdx <= endIdx && totalMessages > 0 ? all.slice(startIdx, endIdx + 1) : [];
    }
    if (accessDenied(req, sessionId, source.file)) { res.status(404).json({ error: 'Session not found' }); return; }
    // A worker watch reports what it reads as this session's answer. Checked after the read, so a file replaced before
    // or during it is refused.
    if (req.query.watch === '1' && transcriptNamesAnotherSession(source)) {
      res.status(409).json({ error: 'The transcript no longer belongs to this session' });
      return;
    }
    if (startIdx > endIdx || totalMessages === 0) {
      res.json({ ...viewField, catchup, messages: [], session: { ...identity, isActive, ...info }, totalMessages,
        firstIndex: null, lastIndex: null, hasMore: startIdx > 0 && totalMessages > 0,
        ...(totalMessages === 0 && emptyBranch ? { emptyBranch: true } : {}) });
      return;
    }
    const descriptor = getHarness(source.harnessId);
    let taskProjection: TaskMessageProjection | undefined;
    if (descriptor?.nestedSubsessions && source.file.endsWith('.jsonl')) {
      const hasTaskCallInPage = pageMessages.some(m =>
        m.role === 'assistant' && Array.isArray(m.content)
          && m.content.some(block => isRecord(block) && block.type === 'toolCall' && block.name === 'task'));
      const hasTaskResultInPage = pageMessages.some(m => m.role === 'toolResult' && m.toolName === 'task');
      if (hasTaskCallInPage || hasTaskResultInPage) {
        // Pure in-memory occurrence pairing (zero filesystem work for off-page invocations).
        const pairedResultByCall = hasTaskCallInPage
          ? (sparseTaskEntries ? pairTaskCallsSparse(sparseTaskEntries) : all ? pairTaskCallsInMemory(all) : null)
          : null;
        // Lazily builds at most ONE authoritative discovery snapshot for the whole page request.
        const resolveAgent = createNestedSubsessionResolver({
          descriptor,
          snapshotTtlMs: 0,
          live: route => ownership.liveSourceObservations(route),
        }).forParentFrame(source.file);
        const resolvedByMsgIdx = new Map<number, readonly TaskSubagentProjection[]>();
        const resolveResultMsg = (msgIdx: number): readonly TaskSubagentProjection[] => {
          const cached = resolvedByMsgIdx.get(msgIdx);
          if (cached) return cached;
          const msg = all ? all[msgIdx] : (sparseTaskByIdx?.get(msgIdx) ?? pageMessages[msgIdx - startIdx]);
          const subagents = msg && msg.role === 'toolResult' && msg.toolName === 'task'
            ? extractTaskSubagents(msg.details, resolveAgent, { allowProjectedSubagents: false })
            : [];
          resolvedByMsgIdx.set(msgIdx, subagents);
          return subagents;
        };
        taskProjection = {
          forCall(msgIdx, blockIdx) {
            const resIdx = pairedResultByCall?.get(`${msgIdx}:${blockIdx}`);
            return resIdx !== undefined ? resolveResultMsg(resIdx) : undefined;
          },
          forResult(msgIdx) {
            return resolveResultMsg(msgIdx);
          },
        };
      }
    }
    const slice = pageMessages.map((m, i) => messageForClient(routeId, m, startIdx + i, taskProjection, clientView, capOutput));
    res.json({ ...viewField, catchup, messages: slice, session: { ...identity, isActive, ...info }, totalMessages,
      firstIndex: startIdx, lastIndex: endIdx, hasMore: startIdx > 0 });
  }

  const search: ReadHandler = async (req, res) => {
    try { await sendSearch(req, res); }
    catch (error) { sendAsyncError(req, res, error); }
  };

  async function sendSearch(req: Parameters<ReadHandler>[0], res: Parameters<ReadHandler>[1]) {
    const sessionId = req.params.id;
    const rawQuery = req.query.q || '';
    // Express permits structured query values; those fail like a string method call would.
    if (typeof rawQuery !== 'string') throw new TypeError('query.trim is not a function');
    const query = rawQuery.trim().toLowerCase();
    if (!query) { res.json({ matches: [], totalMessages: 0 }); return; }
    const mode = String(req.query.mode || 'message');
    if (mode !== 'message' && mode !== 'any') {
      res.status(400).json({ error: 'mode must be message or any' }); return;
    }
    const source = findSessionSource(sessionId);
    if (!source) { res.status(404).json({ error: 'Session not found' }); return; }
    const tokens = query.split(/\s+/).filter(Boolean);
    if (isOffsetIndexCandidate(source)) {
      const outcome = await withResAbort(res, signal => searchSessionMessagesAsync(source, tokens, mode, signal));
      if (outcome.aborted) return;
      if (accessDenied(req, sessionId, source.file)) { res.status(404).json({ error: 'Session not found' }); return; }
      res.json(outcome.value);
      return;
    }
    // Per-message text is memoized with the parsed messages, so a repeat search
    // over an unchanged session only scans strings.
    const { messages: all, texts } = readSessionSearchText(source);
    const matches = [];
    for (let i = 0; i < all.length; i++) {
      const text = texts[i] || '';
      const matched = mode === 'any' ? tokens.some(t => text.includes(t)) : tokens.every(t => text.includes(t));
      if (text && matched) matches.push({ index: i, role: all[i].role });
    }
    res.json({ matches, totalMessages: all.length });
  }

  const stats: ReadHandler = async (req, res) => {
    const sessionId = req.params.id;
    try {
      const source = findSessionSource(sessionId);
      if (!source) {
        if (liveSessionHistoryPending(sessionId)) {
          res.status(409).json({ error: 'Session has no persisted history yet' }); return;
        }
        res.status(404).json({ error: 'Session not found' }); return;
      }
      if (source.harnessId === 'pi' || source.harnessId === 'omp') await refreshHarnessPricing(source.harnessId);
      let sessionStats: Readonly<SessionStats>;
      if (isOffsetIndexCandidate(source)) {
        const outcome = await withResAbort(res, signal => readSessionStatsAsync(source, signal));
        if (outcome.aborted) return;
        sessionStats = outcome.value;
      } else {
        sessionStats = getSessionStats(source);
      }
      const runtime = await describeRuntime(sessionId);
      if (accessDenied(req, sessionId, source.file)) { res.status(404).json({ error: 'Session not found' }); return; }
      const {
        tokens, reasoningTokens, hardCacheMisses, cost, costs, costUnavailable, responseTiming, ttftTiming,
        userMessages, assistantMessages, toolCalls, toolResults, compactions,
        genMs, genOutput, streamMs, streamOutput, providers, apis, fastCalls, planModelSpends,
      } = sessionStats;
      const now = Date.now();
      const planModelSpendsWire = planModelSpends?.length
        ? planModelSpends.map(m => {
          const week = sumSlotsInRange(m.slots, now - WEEK_MS, now);
          // Cost fields are quota-equivalent $ (Fast/Ultrafast turns scaled): only plan-limit rates consume them,
          // including older cached pages.
          return {
            provider: m.provider,
            model: m.model,
            totalCostUsd: quotaSpend(m.provider, m.model, { cost: m.totalCostUsd, fastCost: m.fastCostUsd, ultrafastCost: m.ultrafastCostUsd }).usd,
            currentWeekCostUsd: quotaSpend(m.provider, m.model, week).usd,
            handoverCostUsd: m.handoverCostUsd,
            currentWeekHandoverCostUsd: week.rolloverCost,
          };
        })
        : null;
      const isHub = isPlanLimitsHub(remoteHosts.listRemotes().length, readDishSettings());
      const planLimit = isHub && planModelSpends?.length
        ? estimateSessionPlanLimits(planModelSpends.map((m, i) => ({
          ...planModelSpendsWire![i],
          slots: m.slots,
        })), Math.max(1, userMessages || assistantMessages), undefined, now)
        : null;
      const reg = getRegisteredSession(sessionId);
      const contextUsage = getLiveContextUsage(sessionId);
      const info = catalog.parseSessionFile(source);
      res.json({
        sessionFile: source.file,
        sessionId: source.routeId,
        ...sessionIdentityFields(source.harnessId, source.nativeSessionId),
        runtime,
        cwd: reg?.cwd || info.cwd || null,
        model: reg?.model || info.model || null,
        thinkingLevel: reg?.thinkingLevel || null,
        userMessages, assistantMessages, toolCalls, toolResults, compactions,
        totalMessages: userMessages + assistantMessages + toolResults,
        tokens: { ...tokens, total: tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite },
        cost, costs, costUnavailable, reasoningTokens, hardCacheMisses,
        responseTiming, ttftTiming, genMs, genOutput, streamMs, streamOutput, providers, apis, fastCalls,
        ...(planLimit ? { planLimit } : {}),
        ...(planModelSpendsWire ? { planModelSpends: planModelSpendsWire } : {}),
        contextUsage: contextUsage || {
          tokens: info.contextTokens || null,
          contextWindow: info.contextWindow,
          percent: info.contextPercent ?? null,
        },
      });
    } catch (error) { sendAsyncError(req, res, error); }
  };

  const tree: ReadHandler = async (req, res) => {
    try {
      const identity = routeIdentity(req.params.id);
      if (!identity) { res.status(400).json({ error: 'Invalid session ID' }); return; }
      if (identity.harnessId === 'omp') {
        // Resolve before connecting: a definitive socket failure can prune registry state.
        const source = findSessionSource(req.params.id);
        let sess: LiveSession | null;
        try { sess = await getLiveSession(req.params.id); } catch {
          if (!source) { res.status(404).json({ error: 'Session not found' }); return; }
          res.status(409).json({ error: 'This Oh My Pi session has no reachable live bridge for tree reads.' }); return;
        }
        if (!sess) {
          if (!source) { res.status(404).json({ error: 'Session not found' }); return; }
          res.status(409).json({ error: 'Reading the tree of an inactive Oh My Pi session is not supported.' }); return;
        }
        if (!liveSessionSupports(sess, 'treeRead')) {
          res.status(409).json({ error: 'This Oh My Pi session does not advertise live tree reads.' }); return;
        }
        if (!(sess instanceof BridgeSession)) {
          res.status(409).json({ error: 'This Oh My Pi session has no live bridge connection for tree reads.' }); return;
        }
        try { res.json(await sess.readTree()); return; } catch (error) {
          const message = errorMessage(error);
          if (/unknown command/i.test(message)) {
            res.status(409).json({ error: 'The Oh My Pi session is running an older pi-dish bridge; reload or restart it to enable tree reads.' }); return;
          }
          if (/unavailable|does not expose/i.test(message)) {
            res.status(409).json({ error: message }); return;
          }
          throw error;
        }
      }
      if (identity.harnessId === 'prime') {
        // The daemon is the only authority on the live leaf; map its flat Pi
        // entries into the projected node shape the tree UI consumes.
        let sess: LiveSession | null = null;
        try { sess = await getLiveSession(req.params.id); } catch { sess = null; }
        if (!(sess instanceof PrimeDaemonSession)) {
          res.status(409).json({ error: 'Reading the tree of an inactive Prime Agent session is not supported.' }); return;
        }
        if (!liveSessionSupports(sess, 'treeRead')) {
          res.status(409).json({ error: 'This Prime Agent session does not support live tree reads.' }); return;
        }
        res.json(primeSessionTree(await sess.readTree()));
        return;
      }
      if (identity.harnessId === 'agy') {
        res.status(409).json({ error: 'Antigravity sessions have no pi-dish session tree; agy owns its transcript and ACP exposes no tree.' }); return;
      }
      if (identity.harnessId !== 'pi') {
        res.status(409).json({ error: 'Session tree reads are not supported for this harness.' }); return;
      }
      const source = findSessionSource(req.params.id);
      if (!source) { res.status(404).json({ error: 'Session not found' }); return; }
      res.json(await piSDK.getSessionTree(source.file));
    } catch (error) { res.status(500).json({ error: errorMessage(error) }); }
  };

  const exportHandler: ReadHandler = async (req, res) => {
    try {
      const source = findSessionSource(req.params.id);
      if (!source) {
        if (liveSessionHistoryPending(req.params.id)) {
          res.status(409).json({ error: 'Session has no persisted history yet' }); return;
        }
        res.status(404).json({ error: 'Session not found' }); return;
      }
      if (source.harnessId !== 'pi' && source.harnessId !== 'omp' && source.harnessId !== 'agy') {
        res.status(409).json({ error: 'HTML export is only supported for Pi, OMP, and Antigravity sessions.' }); return;
      }
      const outPath = path.join(os.tmpdir(), `pi-dish-export-${req.params.id.slice(-12)}.html`);
      const htmlPath = await exportSessionHtml(source, outPath);
      const downloadName = source.profileId === 'agy-brain-v1'
        ? `${source.nativeSessionId}.html`
        : path.basename(source.file, '.jsonl') + '.html';
      res.download(htmlPath, downloadName);
    } catch (error) { res.status(500).json({ error: errorMessage(error) }); }
  };

  return { image, media, messages, search, stats, tree, export: exportHandler, exportSessionHtml, getOmpShareSnapshot };
}
