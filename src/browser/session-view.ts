import { escapeHtml } from '../core/helper-format';
import { sessionRefKey } from './helper-identity';
import { hibernationSummary } from './hibernation';
import type { SessionState, SessionEntry, SelectionOwner } from './session-state';
import type { HostEndpoint } from './api-client';
import { pendingComposerKey, type PendingSessionSpawn } from './session-spawns';
import { requiredElement } from './dom';
/** Operations selection may consume; collaborators retain their other authority. */
export interface SessionViewDrafts {
  stash(): void;
  clear(): void;
  waiting(value: boolean): void;
  restore(id?: string | null): void;
}
export interface SessionViewActivity {
  setCompacting(active: boolean): void;
  setTurn(active: boolean): void;
}
export interface SessionViewTranscript {
  retire(): void;
  stash(): void;
  reset(): void;
  deleteCached(key: string): void;
  load(owner?: SelectionOwner | null): Promise<void>;
}
export interface SessionViewStream {
  stop(): void;
  start(owner?: SelectionOwner | null, resync?: boolean, options?: { freshLoad?: boolean }): Promise<void>;
}
export interface SessionViewResume {
  reset(): void;
  load(session: SessionEntry | null): Promise<void>;
  dispose(): void;
}
export interface SessionViewReviews {
  clear(): void;
  load(owner?: SelectionOwner | null): unknown;
}
export interface SessionSelectOptions { forceTranscriptReload?: boolean; host?: string | null; keepBounceView?: boolean }
export function createSessionView(options: {
  document: Document; sessionState: SessionState; storage: Pick<Storage, 'setItem'>; endpoint: (host: string | null) => HostEndpoint;
  drafts: SessionViewDrafts; activity: SessionViewActivity; transcript: SessionViewTranscript;
  stream: SessionViewStream; resume: SessionViewResume; reviews?: SessionViewReviews; spawn: (id: string) => PendingSessionSpawn | null | undefined;
  closeViews: (keepBounce: boolean) => void; resetSearch: () => void; cancelStreaming: () => void; stopFollowing: () => void;
  closeTerminal: () => void; clearExtension: () => void; clearRelations: () => void; closeControls: () => void; hideAutocomplete: () => void;
  retireModels: () => void; retireCommands: () => void; queue: (value: null) => void; resetSideChat: () => void; resetArtifacts: () => void;
  controls: () => void; mood: (description: string, face: string) => void; status: (message: string, type?: string) => void;
  render: () => void; cancelRecording: () => void; hideNote: () => void; reveal: (id: string, host?: string | null) => void;
  seen: (session: SessionEntry) => void; artifacts: (owner: SelectionOwner) => unknown; header: () => void; relations: (owner: SelectionOwner) => unknown;
  models: (id: string, harness?: string) => unknown; commands: (id: string) => unknown;
}) {
  const { document, sessionState } = options; const element = requiredElement(document, 'session view');
  let currentSessionSpawnId: string | null = null, disposed = false;

// Ordered retirement phases: advance/stash draft, stash DOM, retire transports,
// reset activity. Activation stays at its existing seams between these phases.
function beginSelectionRetirement() {
  sessionState.advanceSelection();
  // Clear transient marks before caching already-finalized transcript nodes.
  options.resetSearch();
  options.transcript.retire();
  options.drafts.stash();
}

function stashRetiringTranscript(keepBounce: boolean) {
  options.cancelStreaming();
  // Dictation must never land in the replacement composer's draft.
  options.cancelRecording();
  options.hideNote();
  options.closeViews(keepBounce);
  options.transcript.stash();
}

function retireSessionResources() {
  options.stream.stop();
  options.stopFollowing();
  options.closeTerminal();
  options.clearExtension();
  options.clearRelations();
  options.reviews?.clear();
}

function resetSelectionActivity(current: SessionEntry | null) {
  options.queue(null);
  options.resetSideChat();
  options.activity.setCompacting(!!current?.isActive && !!current.compacting);
  options.activity.setTurn(!!current?.isActive && !!current.turnInProgress);
  options.resetArtifacts();
}

// currentSession stays null so nothing can target the operation id; only the composer uses the provisional key.
function showPendingSessionView(spawnId: string) {
  if (disposed) return; const spawn = options.spawn(spawnId);
  if (!spawn) return;
  const harnessLabel = spawn.harnessLabel || 'Pi';
  beginSelectionRetirement();
  stashRetiringTranscript(false);
  sessionState.setCurrentSession(null);
  currentSessionSpawnId = spawnId;

  retireSessionResources();
  options.closeControls();
  options.hideAutocomplete();
  options.retireModels();
  options.retireCommands();

  element('emptyState').style.display = 'none';
  element('sessionView').style.display = 'flex';
  document.querySelector<HTMLElement>('.input-area')!.style.display = '';
  element('resumeBar').style.display = 'none';
  document.querySelector<HTMLElement>('.session-actions')!.style.display = 'none';

  resetSelectionActivity(null);

  const nameEl = element('sessionName');
  nameEl.textContent = 'Starting session…';
  nameEl.classList.remove('editable-name');
  nameEl.title = '';
  const modelBtn = element('sessionModel');
  modelBtn.textContent = `${harnessLabel} starting`;
  modelBtn.style.cursor = 'default';
  const ctxReset = element('sessionContext');
  ctxReset.textContent = '0%';
  ctxReset.className = 'tool-btn tool-ctx';
  const cacheReset = element('sessionCache');
  cacheReset.style.display = 'none';
  cacheReset.textContent = '';
  options.controls();

  options.transcript.reset();
  options.mood('', '');
  const targetLabel = spawn.target ? 'tmux' : 'the headless session';
  element('messages').innerHTML = `<div class="empty-state pending-session-state" style="padding: 48px;">
    <p>Starting ${escapeHtml(harnessLabel)} in ${targetLabel}…</p>
    <small>You can write your prompt while it starts.</small>
  </div>`;

  options.drafts.restore(pendingComposerKey(spawnId));
  options.drafts.waiting(true);
  options.status(`${harnessLabel} is starting — your draft will be ready when it connects`, 'working');
  options.render();
  element('promptInput').focus();
}

function showPendingSessionFailure(spawnId: string, message: string, spawn?: Pick<PendingSessionSpawn, 'harnessLabel'>) {
  if (disposed || currentSessionSpawnId !== spawnId) return;
  const harnessLabel = spawn?.harnessLabel || 'Agent';
  element('sessionName').textContent = 'Session failed to start';
  element('messages').innerHTML = `<div class="empty-state pending-session-state" style="padding: 48px;">
    <p>${escapeHtml(harnessLabel)} could not start.</p>
    <small>${escapeHtml(message)}</small>
  </div>`;
  const input = element<HTMLTextAreaElement>('promptInput');
  input.placeholder = 'Your draft is preserved here so you can copy it';
  const btn = element<HTMLButtonElement>('btnSend');
  btn.disabled = true;
  btn.title = message;
}

async function selectSession(id: string, { forceTranscriptReload = false, host = null, keepBounceView = false }: SessionSelectOptions = {}) {
  // Validate before teardown: a stale id must leave the current view intact, not a blank pane.
  if (disposed || !sessionState.findSession(id, host)) return;
  beginSelectionRetirement();
  currentSessionSpawnId = null;
  options.drafts.waiting(false);
  stashRetiringTranscript(keepBounceView);
  const current = sessionState.setCurrentSession(id, host); if (!current) return;
  const owner = sessionState.captureSelection(); if (!owner) return;
  const endpoint = Object.freeze({ ...options.endpoint(owner.host) });
  const owns = () => !disposed && sessionState.ownsSelection(owner) && options.endpoint(owner.host).base === endpoint.base;
  if (forceTranscriptReload) options.transcript.deleteCached(sessionRefKey(current));
  options.reveal(id, current.host);
  retireSessionResources();
  options.storage.setItem('pi-dish-session', sessionRefKey(current));
  options.seen(current);
  
  element('emptyState').style.display = 'none';
  element('sessionView').style.display = 'flex';
  
  const inputArea = document.querySelector<HTMLElement>('.input-area')!;
  const resumeBar = element('resumeBar');
  const sessionActions = document.querySelector<HTMLElement>('.session-actions')!;
  
  options.closeControls();

  if (current.isActive) {
    if (inputArea) inputArea.style.display = '';
    if (resumeBar) resumeBar.style.display = 'none';
    options.resume.reset();
    options.drafts.restore();
  } else {
    // A hibernated session keeps its composer: the prompt endpoint resumes it.
    const hibernation = current.hibernation;
    if (hibernation) options.drafts.restore(); else options.drafts.clear();
    if (inputArea) inputArea.style.display = hibernation ? '' : 'none';
    // Resuming a live subagent would put a second harness on a file its parent keeps appending to.
    const resumable = current.capabilities?.resume !== false;
    if (resumeBar) {
      resumeBar.style.display = '';
      const cwdSpan = resumeBar.querySelector('.resume-cwd');
      if (cwdSpan) cwdSpan.textContent = current.cwd || '~';
      const label = resumeBar.querySelector('.resume-label');
      if (label) {
        label.textContent = hibernation ? hibernationSummary(hibernation)
          : resumable ? 'Read-only — session is inactive'
            : 'Read-only — a live session owns this transcript';
      }
      const resumeBtn = resumeBar.querySelector<HTMLElement>('#resumeSessionBtn');
      if (resumeBtn) resumeBtn.style.display = resumable ? '' : 'none';
    }
    if (resumable) options.resume.load(current);
    else options.resume.reset();
  }
  if (sessionActions) sessionActions.style.display = current.isActive ? '' : 'none';

  // Seed from the new session without clearing a still-active turn's timing.
  resetSelectionActivity(current);
  options.render();
  options.header();
  if (current.isActive) {
    // Fire-and-forget so the transcript isn't stalled on them.
    options.models(id, current.harnessId);
    options.commands(id); // refresh autocomplete with this session's commands
  }
  await options.transcript.load(owner);
  if (!owns()) return;
  // The lineage handler scans the catalog synchronously server-side; hydrate first.
  options.artifacts(owner);
  options.relations(owner);
  options.reviews?.load(owner);
  
  if (sessionState.currentSession?.isActive) {
    options.stream.start(owner, false, { freshLoad: true });
  } else {
    options.stream.stop();
  }
}

return { select: selectSession, pending: showPendingSessionView, failure: showPendingSessionFailure, get spawnId() { return currentSessionSpawnId; }, dispose() { if (disposed) return; disposed = true; options.stream.stop(); options.transcript.retire(); options.resume.dispose(); } };
}
