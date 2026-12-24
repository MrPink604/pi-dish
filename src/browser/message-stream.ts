import { decodeRenderMessage } from './message-data';
import type { RenderMessage } from './message-data';
import { record } from '../core/helper-values';
import { applyDeltaPatches, decodeDeltaBaseMeta, decodeDeltaFrame, deltaBlocksIntegrity, extractDeltaBlocks, type StreamDeltaBlock } from '../core/stream-delta';
import { formatTime, formatTokens } from './helper-format';
import { sessionKey } from './helper-identity';
import type { HostEndpoint } from './api-client';
import type { SessionState, SelectionOwner } from './session-state';
import type { ExtensionSession } from './extension-dialogs';
import { classifyOriginError, type OriginFailure } from './origin-reachability';
import { withReviewModes } from './review-deck-data';
/** Stream event consumption does not confer the collaborators' other authority. */
export interface MessageStreamActivity {
  readonly turn: boolean;
  setCompacting(active: boolean): void;
  setTurn(active: boolean): void;
  endAbort(key: string): void;
}
export interface MessageStreamRenderer {
  user(message: RenderMessage, time: string): string;
  assistant(message: RenderMessage, time: string): string;
  upsertCustom(message: RenderMessage, options?: { streaming?: boolean }): void;
}
export interface MessageStreamRendering {
  queue(message: RenderMessage): void;
  cancel(): void;
}
export interface MessageStreamTools {
  append(value: unknown): void;
  update(value: unknown): void;
  finish(value: unknown): void;
  finishRunning(): void;
}
export interface MessageStreamDelivery {
  consume(key: string, content: unknown): boolean;
  render(value: unknown): void;
}
export interface MessageStreamExtensionUI {
  handle(value: unknown, session: ExtensionSession): void;
  resolve(id: unknown, session: ExtensionSession): void;
  reconcile(value: unknown, session: ExtensionSession): void;
  end(session: ExtensionSession): void;
}
export interface MessageStreamSideChat {
  /** Apply a snapshot emitted by this stream's session; foreign sessions ignore it. */
  apply(value: unknown, session: { id: string; host: string | null }): void;
}
function parseRecord(text: string): Record<string, unknown> { const value: unknown = JSON.parse(text); return record(value) ? value : {}; }
// Two missed 25s heartbeats plus scheduling slack. Check on wake, never poll.
const STALE_STREAM_MS = 60_000;
const MAX_DELTA_MISMATCHES = 2;
export function createMessageStream(options: {
  document: Document; sessionState: SessionState; endpoint: (host: string | null) => HostEndpoint; ticket: (host: HostEndpoint) => Promise<string>; source?: (url: string) => EventSource;
  /** Adds the private-session unlock query; EventSource cannot send its header. */
  withUnlock?: (url: string, base: string) => string;
  originFailure?: (failure: OriginFailure | null) => void;
  probeOrigin?: () => Promise<OriginFailure | null>;
  activity: MessageStreamActivity; renderer: MessageStreamRenderer; streaming: MessageStreamRendering;
  tools: MessageStreamTools; delivery: MessageStreamDelivery; extensionUI: MessageStreamExtensionUI; sideChat: MessageStreamSideChat;
  reviewUpdate?: (payload: unknown, session: ExtensionSession) => void;
  reviews?: (owner: SelectionOwner) => unknown;
  /** Reads the session's page cards: on every connect and on `page_cards`. */
  cards?: (owner: SelectionOwner) => unknown;
  /** The harness's predicted next prompt for the turn that just finished (`prompt_prediction`). */
  prediction?: (value: unknown, owner: SelectionOwner) => void;
  /** The stream closed or was lost: events it would have carried are missed until the next one connects. */
  disconnected?: () => void;
  status: (message: string, type?: string) => void; catchup: (owner: SelectionOwner, preserveLive?: boolean) => unknown; refresh: () => unknown; artifacts: (owner: SelectionOwner) => unknown;
  pinned: (container: HTMLElement) => boolean; follow: () => boolean; scroll: (container: HTMLElement) => void; jump: (container: HTMLElement) => void; highlight: (root: Element) => void;
  select: (id: string, options: { forceTranscriptReload: boolean; host: string | null }) => unknown;
  deleteCached: (key: string) => void; loadSessions: (query: undefined, options: { withPrevious: boolean }) => Promise<unknown>;
}) {
  const { document, sessionState, renderer, tools } = options;
  let source: EventSource | null = null, reconnect: ReturnType<typeof setTimeout> | null = null, connectionGeneration = 0, disposed = false;
  let current: { owner: SelectionOwner; base: string } | null = null, failures = 0, opened = false;
  let activeErrorStatus: string | null = null, statusObservedInDom = false;
  let lastActivityAt = -Infinity, resyncOnInit = false;
  let deltaDisabled = false, deltaMismatches = 0;
  function ownsConnection(owner: SelectionOwner, target: Readonly<HostEndpoint>, generation: number) {
    return !disposed && generation === connectionGeneration && sessionState.ownsSelection(owner) && options.endpoint(owner.host).base === target.base;
  }
  function setErrorStatus(message: string) {
    activeErrorStatus = message;
    options.status(message, 'error');
    const el = document.getElementById('status');
    statusObservedInDom = !!el && el.textContent === message;
  }
  function clearErrorStatus() {
    if (activeErrorStatus === null) return;
    const expected = activeErrorStatus;
    const observed = statusObservedInDom;
    activeErrorStatus = null;
    statusObservedInDom = false;
    if (observed) {
      const el = document.getElementById('status');
      if (el && el.textContent !== expected) return;
    }
    options.status('');
  }
  function disconnect() { connectionGeneration++; clearTimeout(reconnect ?? undefined); reconnect = null; source?.close(); source = null; options.disconnected?.(); }
  function stop() {
    disconnect();
    if (current?.base === '') options.originFailure?.(null);
    clearErrorStatus();
    current = null;
    failures = 0;
    opened = false;
    deltaDisabled = false;
    deltaMismatches = 0;
  }
  async function start(owner = sessionState.captureSelection(), resync = false) {
    if (disposed || !owner || !sessionState.ownsSelection(owner)) return;
    const target = Object.freeze({ ...options.endpoint(owner.host) });
    if (current?.base === target.base && sessionState.ownsSelection(current.owner)) {
      disconnect();
      failures = 0;
    } else stop();
    current = { owner, base: target.base };
    resyncOnInit = resync;
    lastActivityAt = Date.now();
    return connect(owner, target, connectionGeneration);
  }
  function resume() {
    if (disposed) return;
    // A parked retry still owns its session even if a list refresh is late.
    const owner = current?.owner ?? (sessionState.currentSession?.isActive ? sessionState.captureSelection() : null);
    if (!owner || !sessionState.ownsSelection(owner) || (current && current.base !== options.endpoint(owner.host).base)) return;
    const age = Date.now() - lastActivityAt;
    const openingOnWake = current && resyncOnInit && (!source || source.readyState === source.CONNECTING);
    if (age >= 0 && age < STALE_STREAM_MS && ((source && source.readyState === source.OPEN) || openingOnWake)) return;
    void start(owner, true);
  }
  function retry(owner: SelectionOwner, target: Readonly<HostEndpoint>, generation: number, message: string, failure: OriginFailure | null) {
    if (!ownsConnection(owner, target, generation)) return;
    source?.close();
    source = null;
    options.disconnected?.();
    lastActivityAt = -Infinity;
    resyncOnInit ||= opened;
    // Park without a timer while hidden; lifecycle signals drive recovery.
    if (document.hidden) {
      clearTimeout(reconnect ?? undefined);
      reconnect = null;
      // Preserve the quiet first retry for an established connection.
      return;
    }
    // Reconnect a previously open stream quietly once before flashing an error
    // in the header; initial connect failures surface immediately.
    const transient = opened && failures === 0;
    opened = false;
    if (!transient) setErrorStatus(message);
    failures++;
    if (target.base === '' && failures >= 2) {
      if (failure !== null) options.originFailure?.(failure);
      else if (options.probeOrigin) {
        void options.probeOrigin().then(probed => {
          if (ownsConnection(owner, target, generation) && (source === null || failures > 0)) {
            options.originFailure?.(probed);
          }
        });
      } else options.originFailure?.('network');
    }
    const delayMs = transient ? 1000 : Math.min(3000 * 2 ** (failures - 1), 30000);
    reconnect = setTimeout(() => {
      reconnect = null;
      if (!document.hidden && ownsConnection(owner, target, generation)) void connect(owner, target, generation);
    }, delayMs);
  }
  async function connect(owner: SelectionOwner, target: Readonly<HostEndpoint>, generation: number) {
    const basePath = withReviewModes(`${target.base}/api/sessions/${encodeURIComponent(owner.id)}/stream`);
    const path = deltaDisabled ? basePath : `${basePath}${basePath.includes('?') ? '&' : '?'}delta=1`;
    const url = options.withUnlock?.(path, target.base) ?? path;
    if (!target.token) { open(url, owner, target, generation); return; }
    try {
      const ticket = await options.ticket(target); if (!ownsConnection(owner, target, generation)) return;
      open(`${url}${url.includes('?') ? '&' : '?'}ticket=${encodeURIComponent(ticket)}`, owner, target, generation);
    } catch (error) { retry(owner, target, generation, 'Stream failed', classifyOriginError(error) ?? 'network'); }
  }
function open(url: string, owner: SelectionOwner, target: Readonly<HostEndpoint>, generation: number) {
  if (!ownsConnection(owner, target, generation)) return;
  const { id: sessionId, host: hostId } = owner;
  try {
    const evtSource = (options.source || (url => new EventSource(url)))(url);
    source = evtSource;
    const ownsStream = () => source === evtSource && ownsConnection(owner, target, generation);
    const addOwnedListener = (event: string, listener: (event: MessageEvent<string>) => void) => evtSource.addEventListener(event, event => {
      if (ownsStream() && event instanceof MessageEvent && typeof event.data === 'string') {
        lastActivityAt = Date.now();
        listener(event);
      }
    });
    evtSource.addEventListener('keepalive', () => { if (ownsStream()) lastActivityAt = Date.now(); });
    let switchSequence = 0;
    let turnCleanupDone = false;
    let serverConfirmedDelta = false, deltaResyncing = false, deltaBaseId = 0, deltaSeq = 0;
    let deltaBase: RenderMessage | null = null, deltaBlocks: StreamDeltaBlock[] | null = null;
    const resetDeltaState = () => { deltaBase = null; deltaBlocks = null; deltaBaseId = 0; deltaSeq = 0; };
    const resyncFromDeltaMismatch = () => {
      resetDeltaState();
      if (deltaDisabled || deltaResyncing || !ownsStream()) return;
      deltaResyncing = true;
      if (++deltaMismatches >= MAX_DELTA_MISMATCHES) deltaDisabled = true;
      void start(owner, true);
    };
    // OMP can redeliver completed messages. Custom messages key on the full
    // payload (evolved details must reach upsertCustom); user/assistant key on
    // role/timestamp/content so metadata-only repeats still dedup.
    const seenMessageEnds = new Set<string>();
    const messageEndKey = (m: RenderMessage) => JSON.stringify(m.role === 'custom'
      ? [m.role, m.timestamp ?? null, m.content ?? null, m.errorMessage ?? null, m.customType ?? null, m.details ?? null]
      : [m.role, m.timestamp ?? null, m.content ?? null]);

    evtSource.onopen = () => {
      if (!ownsStream()) return;
      opened = true;
      lastActivityAt = Date.now();
      failures = 0;
      if (target.base === '') options.originFailure?.(null);
      clearErrorStatus();
    };

    addOwnedListener('init', (e) => {
      try {
        const data = parseRecord(e.data);
        serverConfirmedDelta = !deltaDisabled && data.delta === 1;
        resetDeltaState();
        deltaResyncing = false;
        turnCleanupDone = !data.turnInProgress;
        // Stale dialogs for this session are pruned by the extension_ui_state
        // event that follows the connect replay — no per-init sweep needed.
        if (!data.turnInProgress) options.activity.endAbort(sessionKey(hostId, sessionId));
        // Set independently (auto-compaction runs inside a turn); compacting
        // first so the turn-off path doesn't wipe a live compaction's status.
        options.activity.setCompacting(!!data.compacting);
        options.activity.setTurn(!!data.turnInProgress);
        if (!data.turnInProgress || resyncOnInit) {
          resyncOnInit = false;
          options.catchup(owner, !!data.turnInProgress);
        }
        // Reconcile review decks on every connect/reconnect without polling.
        options.reviews?.(owner);
        options.cards?.(owner);
      } catch {}
    });

    addOwnedListener('stream_error', (e) => {
      activeErrorStatus = null;
      statusObservedInDom = false;
      try {
        const data = parseRecord(e.data || '{}');
        options.status(typeof data.error === 'string' && data.error || 'Stream error', 'error');
      } catch {
        options.status('Stream error', 'error');
      }
      stop();
    });

    addOwnedListener('turn_start', () => {
      seenMessageEnds.clear();
      resetDeltaState();
      turnCleanupDone = false;
      options.activity.setTurn(true);
    });

    const handleTurnEnd = () => {
      if (turnCleanupDone || !ownsStream()) return;
      turnCleanupDone = true;
      resetDeltaState();
      options.activity.endAbort(sessionKey(hostId, sessionId));
      options.activity.setTurn(false);
      options.streaming.cancel();
      tools.finishRunning();
      // Incremental: a full reload stalls long sessions.
      options.catchup(owner);
      options.refresh();
      options.artifacts(owner); // the agent may have published pages mid-turn
      options.status('');
    };
    addOwnedListener('turn_end', handleTurnEnd);
    // An aborted/errored turn can end with agent_end and no turn_end; the guard
    // avoids double catch-up.
    addOwnedListener('agent_end', handleTurnEnd);

    const queueAssistantUpdate = (message: RenderMessage) => {
      // A late update for an already-ended message must not resurrect a
      // streaming bubble (it would never be stripped) or re-arm turn state.
      if (seenMessageEnds.size && seenMessageEnds.has(messageEndKey(message))) return;
      if (turnCleanupDone) seenMessageEnds.clear();
      turnCleanupDone = false;
      if (!options.activity.turn) options.activity.setTurn(true);
      options.streaming.queue(message);
    };

    addOwnedListener('message_update', (e) => {
      try {
        const payload = parseRecord(e.data);
        const message = decodeRenderMessage(payload.message, { allowTaskCallLinks: false });
        if (message.role === 'custom') {
          renderer.upsertCustom(message, { streaming: true });
          return;
        }
        if (message.role !== 'assistant') return;
        const baseMeta = serverConfirmedDelta ? decodeDeltaBaseMeta(payload.delta) : null;
        const blocks = baseMeta ? extractDeltaBlocks(message) : null;
        const integrity = blocks ? deltaBlocksIntegrity(blocks) : null;
        if (baseMeta && blocks && integrity && integrity.len === baseMeta.len && integrity.hash === baseMeta.hash) {
          deltaBase = message; deltaBlocks = blocks; deltaBaseId = baseMeta.base; deltaSeq = 0;
        } else {
          resetDeltaState();
        }
        queueAssistantUpdate(message);
      } catch (err) {}
    });

    addOwnedListener('message_delta', (e) => {
      try {
        if (deltaDisabled) return;
        if (!serverConfirmedDelta || !deltaBase || !deltaBlocks || deltaBaseId <= 0) { resyncFromDeltaMismatch(); return; }
        const frame = decodeDeltaFrame(parseRecord(e.data));
        if (!frame || frame.base !== deltaBaseId || frame.seq !== deltaSeq + 1) { resyncFromDeltaMismatch(); return; }
        const nextBlocks = applyDeltaPatches(deltaBlocks, frame);
        if (!nextBlocks) { resyncFromDeltaMismatch(); return; }
        deltaBlocks = nextBlocks; deltaSeq = frame.seq;
        queueAssistantUpdate({
          ...deltaBase,
          content: nextBlocks.map(b => b.type === 'text' ? { type: 'text', text: b.text } : { type: 'thinking', thinking: b.text }),
        });
      } catch { resyncFromDeltaMismatch(); }
    });

    addOwnedListener('message_end', (e) => {
      try {
        const message = decodeRenderMessage(parseRecord(e.data).message, { allowTaskCallLinks: false });
        const container = document.getElementById('messages');
        if (!container) return;
        const messageKey = messageEndKey(message);
        if (seenMessageEnds.has(messageKey)) return;
        seenMessageEnds.add(messageKey);
        if (message.role === 'user') {
          // Skip pi's echo of the prompt this client already rendered optimistically.
          if (options.delivery.consume(sessionKey(hostId, sessionId), message.content)) {
            return;
          }
          // Mid-turn steer/follow-up or TUI prompt: inserted un-indexed; the turn_end
          // catch-up replaces un-indexed nodes with the indexed render.
          const wasPinned = options.pinned(container);
          const streaming = container.querySelector('.message.assistant[data-streaming="true"]');
          const tmp = document.createElement('template');
          tmp.innerHTML = renderer.user(message, formatTime(message.timestamp || Date.now()));
          const el = tmp.content.firstElementChild;
          if (!el) return;
          container.querySelector('.empty-state')?.remove();
          if (streaming) streaming.before(el);
          else container.appendChild(el);
          if (wasPinned || options.follow()) options.scroll(container); else options.jump(container);
          return;
        }
        if (message.role === 'custom') {
          renderer.upsertCustom(message);
          return;
        }
        if (message.role !== 'assistant') return;
        resetDeltaState();
        options.streaming.cancel();
        // Empty assistant shell before an interrupted-thinking marker: no ghost header.
        if (typeof message.content !== 'string' && message.content?.length === 0 && !message.errorMessage) {
          container.querySelectorAll('.message.assistant[data-streaming="true"]').forEach(el => el.remove());
          return;
        }
        // Stays un-indexed so the turn_end catch-up replaces it with the indexed
        // version without the text blinking out.
        const wasPinned = options.pinned(container);
        const streaming = container.querySelectorAll('.message.assistant[data-streaming="true"]');
        const tmp = document.createElement('template');
        tmp.innerHTML = renderer.assistant(message, formatTime(message.timestamp || Date.now()));
        const finalEl = tmp.content.firstElementChild;
        if (!finalEl) return;
        container.querySelector('.empty-state')?.remove();
        if (streaming.length) streaming[streaming.length - 1].before(finalEl);
        else container.appendChild(finalEl);
        streaming.forEach(el => el.remove());
        options.highlight(finalEl);
        if (wasPinned) options.scroll(container); else options.jump(container);
      } catch (err) {}
    });

    addOwnedListener('tool_execution_start', (e) => {
      try {
        const data = parseRecord(e.data);
        tools.append(data);
      } catch (err) { console.error('tool_execution_start error:', err); }
    });

    addOwnedListener('tool_execution_update', (e) => {
      try {
        const data = parseRecord(e.data);
        tools.update(data);
      } catch (err) { console.error('tool_execution_update error:', err); }
    });

    addOwnedListener('tool_execution_end', (e) => {
      try {
        const data = parseRecord(e.data);
        tools.finish(data);
      } catch (err) { console.error('tool_execution_end error:', err); }
    });

    addOwnedListener('extension_ui_request', (e) => {
      try { options.extensionUI.handle(JSON.parse(e.data), { id: sessionId, host: hostId }); } catch (err) { console.error('extension_ui_request error:', err); }
    });

    addOwnedListener('queue_update', (e) => {
      try { options.delivery.render(JSON.parse(e.data)); } catch {}
    });

    addOwnedListener('side_chat', (e) => {
      try { options.sideChat.apply(parseRecord(e.data).sideChat, { id: sessionId, host: hostId }); } catch {}
    });

    addOwnedListener('review_updated', (e) => {
      try { options.reviewUpdate?.(parseRecord(e.data), { id: sessionId, host: hostId }); } catch {}
    });

    addOwnedListener('page_cards', () => { options.cards?.(owner); });
    addOwnedListener('prompt_prediction', (e) => {
      try { options.prediction?.(parseRecord(e.data), owner); } catch {}
    });

    // Dialog answered elsewhere (TUI or another browser) — dismiss ours.
    addOwnedListener('extension_ui_resolved', (e) => {
      try { options.extensionUI.resolve(parseRecord(e.data).id, { id: sessionId, host: hostId }); } catch {}
    });
    // Authoritative pending-dialog list sent after the reconnect replay; prunes
    // only this session's stale dialogs.
    addOwnedListener('extension_ui_state', (e) => {
      try {
        options.extensionUI.reconcile(JSON.parse(e.data), { id: sessionId, host: hostId });
      } catch {}
    });

    addOwnedListener('compaction_start', () => {
      options.activity.setCompacting(true);
    });
    addOwnedListener('compaction_end', (e) => {
      options.activity.setCompacting(false);
      // A manual compaction has no turn_end/agent_end, so its end is where a
      // compaction-only abort gate clears.
      if (!options.activity.turn) options.activity.endAbort(sessionKey(hostId, sessionId));
      try {
        const data = parseRecord(e.data);
        if (data.errorMessage) {
          options.status('Compaction failed: ' + data.errorMessage, 'error');
          return;
        }
        if (data.aborted) {
          options.status('Compaction cancelled');
          return;
        }
        const r = record(data.result) ? data.result : null;
        // The bridge path knows tokensBefore but not the post-compaction size
        // (context tokens are unknown until the next LLM response).
        let msg = 'Compaction finished';
        if (r && typeof r.tokensBefore === 'number' && Number.isFinite(r.tokensBefore) && r.tokensBefore) {
          msg = typeof r.estimatedTokensAfter === 'number' && Number.isFinite(r.estimatedTokensAfter)
            ? `Compacted: ${formatTokens(r.tokensBefore)} → ~${formatTokens(r.estimatedTokensAfter)} tokens`
            : `Compacted (was ${formatTokens(r.tokensBefore)} tokens)`;
        }
        options.status(msg);
        options.refresh();
      } catch { options.status('Compaction finished'); }
    });
    // Tree navigation from any surface rewrote history: re-render from JSONL
    // (a duplicate reload after the UI's own branch POST is harmless).
    addOwnedListener('session_tree', () => {
      if (sessionState.currentSession && sessionState.currentSession.id === sessionId) {
        options.select(sessionId, { forceTranscriptReload: true, host: hostId });
      }
    });
    addOwnedListener('session_switch', (e) => {
      let data;
      try { data = JSON.parse(e.data); } catch { return; }
      const nextId = record(data) && typeof data.sessionId === 'string' ? data.sessionId : '';
      const switchOwner = ++switchSequence;
      if (!nextId || nextId === sessionId) return;
      resetDeltaState();
      // A different transcript: never restore a stale DOM stash for that id.
      options.deleteCached(sessionKey(hostId, nextId));
      void options.loadSessions(undefined, { withPrevious: true }).then(() => {
        if (!ownsStream() || switchOwner !== switchSequence || !sessionState.findSession(nextId, hostId)) return;
        options.select(nextId, { forceTranscriptReload: true, host: hostId });
      });
    });

    addOwnedListener('auto_retry_start', (e) => {
      try {
        const d = parseRecord(e.data);
        options.status(`Retrying (attempt ${d.attempt}/${d.maxAttempts})...`, 'working');
      } catch {}
    });
    addOwnedListener('auto_retry_end', (e) => {
      try {
        const d = parseRecord(e.data);
        if (d.success === false) options.status('Retry failed: ' + (d.finalError || 'unknown'), 'error');
      } catch {}
    });

    addOwnedListener('session_ended', () => {
      activeErrorStatus = null;
      statusObservedInDom = false;
      options.activity.endAbort(sessionKey(hostId, sessionId));
      options.activity.setCompacting(false);
      options.activity.setTurn(false);
      options.extensionUI.end({ id: sessionId, host: hostId });
      options.status('Session ended');
      options.refresh();
      stop();
    });

    evtSource.onerror = () => {
      // EventSource hides the HTTP response; probe /api/host before claiming lost auth.
      if (ownsStream()) retry(owner, target, generation, 'Stream disconnected', null);
    };
  } catch (err) {
    retry(owner, target, generation, 'Stream failed', classifyOriginError(err) ?? 'network');
  }
}

return { start, resume, stop, get source() { return source; }, dispose() { if (disposed) return; stop(); disposed = true; } };
}
