import { createSessionApi, errorMessage, jsonResponse, readJson, responseError, type ApiRequest, type HostEndpoint } from './api-client';
import type { HostConnectionEvent } from './host-connections';
import type { HelperHost } from '../core/helper-types';
import type { SessionState } from './session-state';
import type { CatalogModel } from '../core/session-api';
import type { HarnessRow } from './harness-discovery';
import type { CwdAutocompleteOptions, createCwdAutocomplete } from './cwd-autocomplete';
import type { Routine, RoutineForm, RoutineInvocation } from './routines-data';
import { decodeRoutine, decodeRoutineList, decodeRoutineInvocations } from './routines-data';
import { modelSelectOptionsHtml as selectOptions, modelHiddenNote } from './model-catalog';
import { NS_THINKING_LABELS } from './new-session-options';
import { escapeHtml, truncate } from '../core/helper-format';
import { countLabel, formatRelativeTime, shortCwd, formatDuration } from './helper-format';
import { sessionKey, hostDisplayLabel, hostSupportsCapability } from './helper-identity';
import { createFanoutRenderQueue } from './helper-usage';
import { record } from '../core/helper-values';
export type RoutineHost = Readonly<HostEndpoint & HelperHost & { hostId: string | null }>;
export function createRoutinesView(options: {
  root: HTMLElement; request: ApiRequest; storage: Pick<Storage, 'getItem'>; sessionState: SessionState;
  hosts: () => readonly RoutineHost[]; effectiveHosts: () => readonly RoutineHost[]; host: (id: string | null) => RoutineHost | null;
  fleetReady: () => Promise<unknown>; config: () => Record<string, unknown>; multiHost: () => boolean;
  hostChip: (id: string | null) => string; closeOtherViews: () => void;
  connection: (host: RoutineHost, event: HostConnectionEvent) => void;
  autocomplete: (options: Pick<CwdAutocompleteOptions, 'input' | 'dropdown' | 'known' | 'onPick' | 'onBlur'> & { hostId: () => string | null }) => ReturnType<typeof createCwdAutocomplete>;
  copy: (text: string) => Promise<unknown>; status: (message: string) => void; confirm: (message: string) => boolean;
  loadPrevious: () => Promise<unknown>; selectSession: (id: string, options: { host: string | null }) => Promise<unknown>;
}) {
  const document = options.root.ownerDocument, window = document.defaultView!, location = window.location;
  const localStorage = options.storage, sessionState = options.sessionState;
  // Endpoint snapshots keep the answering host/base, while credentials may rotate.
  const apiFetch: ApiRequest = (host, path, init) => {
    if (host && typeof host === 'object' && 'hostId' in host && (typeof host.hostId === 'string' || host.hostId === null)) {
      const current = options.host(host.hostId);
      if (!current || current.base !== host.base) return Promise.reject(new Error('Routine host changed; select the routine again.'));
      return options.request({ ...host, token: current.token }, path, init);
    }
    return options.request(host, path, init);
  };
  const sessionApi = createSessionApi(apiFetch);
  const isMultiHost = options.multiHost, hostChipHtml = options.hostChip;
  const copyTextToClipboard = options.copy, setStatus = options.status, confirm = options.confirm;
  const createCwdAutocomplete = options.autocomplete;
  const modelSelectOptionsHtml = (models: readonly CatalogModel[]) => selectOptions(models, escapeHtml);
  const field = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;
  let disposed = false;
  const lifetime = new AbortController();
  let viewGeneration = 0, formGeneration = 0, harnessRequest = 0, modelRequest = 0;
  let listEvents = new AbortController(), formEvents = new AbortController(), versionEvents = new AbortController(), invocationEvents = new AbortController();
  let listQueue: ReturnType<typeof createFanoutRenderQueue> | null = null;
  let invocationToken: symbol | null = null, mutationToken: symbol | null = null;
  function sameHost(id: string | null, endpoint: Readonly<HostEndpoint>) {
    const current = options.host(id); return !!current && current.hostId === id && current.base === endpoint.base;
  }
  interface FormOwner { view: number; form: number; key: string | null; creating: boolean; id: string | null; endpoint: RoutineHost }
  function captureForm(): FormOwner | null {
    const current = options.host(routineFormHostId()); if (!current) return null;
    const id = current.hostId;
    return { view: viewGeneration, form: formGeneration, key: routineSelKey, creating: routineCreating, id, endpoint: Object.freeze({ ...current, ...(routineSelected?.host === id ? routineSelected.endpoint : {}) }) };
  }
  function ownsForm(owner: FormOwner | null): owner is FormOwner {
    return !!owner && isRoutinesViewOpen() && owner.view === viewGeneration && owner.form === formGeneration && owner.key === routineSelKey && owner.creating === routineCreating && owner.id === options.host(routineFormHostId())?.hostId && sameHost(owner.id, owner.endpoint);
  }
  function retireForm(): void {
    formGeneration++; harnessRequest++; modelRequest++;
    formEvents.abort(); versionEvents.abort(); invocationEvents.abort();
    disposeRoutineCwdAutocomplete(); invocationToken = null; mutationToken = null; routineBusy = false;
    clearTimeout(routineDeleteArmTimer); routineDeleteArmed = false;
  }
  let routinesList: Routine[] = [];
  let routinesHostErrors: string[] = [];
  let routinesHostPending: string[] = [];
  let routinesSeq = 0;
  let routinesListError = '';
  let routineSelKey: string | null = null;
  let routineSelectedHostId: string | null = null;
  let routineSelected: Routine | null = null;
  let routineCreating = false;
  let routineFormBaseline: string | null = null;
  let routineFormError = '';
  let routineDeleteArmed = false;
  let routineBusy = false;
  let routineInvocations: RoutineInvocation[] = [];
  let routineInvocationsNextBefore: number | null = null;

  let routineInvocationsTimer: ReturnType<typeof setInterval> | null = null;
  let routineVersionFilter: number | null = null;
  let routineVersionShown: number | null = null;
  let routineNotice = '';
  /** Keyed by (host, harness, cwd): a routine's catalog is not the session header's. */
  const routineModelCatalogs = new Map<string, readonly CatalogModel[]>();
  const routineHarnessCatalogs = new Map<string, readonly HarnessRow[]>();
  let routineModelSeq = 0;
  let routineCwdAutocomplete: ReturnType<typeof createCwdAutocomplete> | null = null;
  function disposeRoutineCwdAutocomplete() {
    routineCwdAutocomplete?.dispose();
    routineCwdAutocomplete = null;
  }
  let routineCreateHostId: string | null = null;

  const ROUTINE_CRON_PRESETS = [
    ['', 'No schedule (manual only)'],
    ['0 * * * *', 'Every hour'],
    ['0 9 * * *', 'Daily at 09:00'],
    ['0 9 * * 1-5', 'Weekdays at 09:00'],
    ['0 9 * * 1', 'Weekly, Monday 09:00'],
  ];
  const ROUTINE_ON_BUSY = [
    ['skip', 'Skip the run'],
    ['steer', 'Steer the running turn'],
    ['followUp', 'Queue as a follow-up'],
  ];
  const ROUTINE_THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

  /** Hosts that advertise `routines`; an absent capability means unsupported. */
  function routinesCapableHosts() {
    return options.hosts().filter(host => hostSupportsCapability(host, 'routines', options.config()));
  }

  function anyHostSupportsRoutines() {
    return options.effectiveHosts().some(host => hostSupportsCapability(host, 'routines', options.config()));
  }

  function updateRoutinesButton() {
    if (disposed) return;
    const btn = document.getElementById('btnRoutines');
    if (!btn) return;
    const supported = anyHostSupportsRoutines();
    btn.style.display = supported ? '' : 'none';
    if (!supported && isRoutinesViewOpen()) closeRoutinesView();
  }

  function isRoutinesViewOpen() {
    return !disposed && options.root.classList.contains('routines-open');
  }

  function openRoutinesView() {
    if (disposed) return;
    options.closeOtherViews();
    if (isRoutinesViewOpen()) return;
    viewGeneration++;
    options.root.classList.add('routines-open');
    if (!routineSelected && !routineCreating) backToRoutinesList();
    const retained = readRoutineForm();
    if (retained) wireRoutineForm(retained); else renderRoutineDetail();
    loadRoutinesView();
    if (routineSelected) {
      renderRoutineInvocations();
      loadRoutineInvocations({ reset: true });
      startRoutineInvocationPoll();
    }
  }

  function closeRoutinesView() {
    if (disposed) return;
    viewGeneration++; routinesSeq++; listEvents.abort(); listQueue?.dispose(); listQueue = null; retireForm();
    options.root.classList.remove('routines-open');
    stopRoutineInvocationPoll();
  }

  function refreshRoutinesView() {
    if (!isRoutinesViewOpen()) return;
    loadRoutinesView();
    if (routineSelected) loadRoutineInvocations({ reset: true });
  }

  /** Mobile back-out: Escape leaves the detail before it leaves the takeover. */
  function routinesViewEscape() {
    const view = document.getElementById('routinesView');
    if (view && view.classList.contains('detail-open') && window.matchMedia('(max-width: 768px)').matches) {
      backToRoutinesList();
      return true;
    }
    closeRoutinesView();
    return true;
  }

  function backToRoutinesList() {
    if (!isRoutinesViewOpen()) return;
    routineCwdAutocomplete?.hide();
    document.getElementById('routinesView')?.classList.remove('detail-open');
  }

  async function loadRoutinesView() {
    if (!isRoutinesViewOpen()) return;
    listQueue?.dispose(); listQueue = null;
    const seq = ++routinesSeq;
    const stale = () => seq !== routinesSeq || !isRoutinesViewOpen();
    const listEl = document.getElementById('routinesList');
    if (listEl && !listEl.childElementCount) listEl.innerHTML = '<div class="usage-state">Loading routines…</div>';
    await options.fleetReady();
    if (stale()) return;

    const hosts = routinesCapableHosts().map(host => Object.freeze({ ...host }));
    if (!hosts.length) {
      routinesList = [];
      routinesListError = 'No reachable host offers routines.';
      renderRoutinesList();
      return;
    }
    const status = hosts.map(() => 'pending');
    const entries: Routine[][] = new Array(hosts.length);
    const reasons: unknown[] = new Array(hosts.length);
    const render = () => {
      if (stale() || !status.some((s, i) => s === 'ok' && entries[i])) return;
      routinesHostErrors = hosts.filter((_, i) => status[i] === 'error').map(hostDisplayLabel);
      routinesHostPending = hosts.filter((_, i) => status[i] === 'pending').map(hostDisplayLabel);
      routinesListError = '';
      routinesList = entries.flat().filter(Boolean);
      renderRoutinesList();
    };
    const queueRender = listQueue = createFanoutRenderQueue(status, render);
    await Promise.allSettled(hosts.map(async (host, i) => {
      try {
        const res = await apiFetch(host, '/api/routines', { timeoutMs: 20000 });
        if (res.status === 401) { if (sameHost(host.hostId, host)) options.connection(host, 'blocked'); throw new Error('needs a token'); }
        if (!res.ok) throw new Error(responseError(res, await readJson(res)));
        const data: unknown = await res.json();
        if (!sameHost(host.hostId, host)) throw new Error('host connection changed');
        entries[i] = decodeRoutineList(data, { ...host, label: hostDisplayLabel(host) });
        status[i] = 'ok';
        options.connection(host, 'success');
      } catch (e) {
        status[i] = 'error';
        reasons[i] = e;
        if (!host.self && sameHost(host.hostId, host)) options.connection(host, { type: 'failure', error: e });
      }
      queueRender();
    }));
    if (stale()) return;
    if (!status.some(s => s === 'ok')) {
      routinesList = [];
      routinesListError = errorMessage(reasons.find(Boolean) || new Error('no hosts answered'));
      renderRoutinesList();
    }
  }

  function routineStatusClass(status: string) {
    if (status === 'starting' || status === 'running') return 'working';
    if (status === 'completed') return 'ok';
    if (status === 'errored' || status === 'interrupted') return 'bad';
    return 'muted';
  }

  function formatRoutineCountdown(ts: number | null | undefined) {
    if (!ts) return '';
    const diff = new Date(ts).getTime() - Date.now();
    if (!Number.isFinite(diff)) return '';
    if (diff <= 0) return 'due now';
    const m = Math.round(diff / 60000);
    if (m < 60) return `in ${Math.max(1, m)}m`;
    const h = Math.round(m / 60);
    if (h < 48) return `in ${h}h`;
    return `in ${Math.round(h / 24)}d`;
  }

  function routineScheduleLine(routine: Routine) {
    const cron = routine.schedule?.cron;
    if (!cron) return '<span class="rt-sched muted">manual only</span>';
    if (!routine.enabled) return `<span class="rt-sched paused"><code>${escapeHtml(cron)}</code> · paused</span>`;
    const next = formatRoutineCountdown(routine.stats.nextRunAt);
    return `<span class="rt-sched"><code>${escapeHtml(cron)}</code>${next ? ` · ${escapeHtml(next)}` : ''}</span>`;
  }

  function renderRoutinesList() {
    if (!isRoutinesViewOpen()) return;
    listEvents.abort(); listEvents = new AbortController();
    const view = viewGeneration;
    const el = document.getElementById('routinesList');
    if (!el) return;
    const notices = [
      routinesHostErrors.length ? `<div class="usage-notice">Not listed: ${escapeHtml(routinesHostErrors.join(', '))} did not answer.</div>` : '',
      routinesHostPending.length ? `<div class="usage-notice">Still loading ${escapeHtml(routinesHostPending.join(', '))}…</div>` : '',
    ].join('');

    const sorted = routinesList.slice().sort((a, b) =>
      (b.stats.lastInvocation?.startedAt || 0) - (a.stats.lastInvocation?.startedAt || 0) || a.name.localeCompare(b.name));

    const rows = sorted.map(r => {
      const key = sessionKey(r.host, r.id);
      const last = r.stats.lastInvocation;
      const dot = `<span class="rt-dot ${last ? routineStatusClass(last.status) : 'none'}" title="${escapeHtml(last ? last.status : 'never run')}"></span>`;
      const lastLine = last
        ? `${dot}${escapeHtml(last.status)} · ${escapeHtml(formatRelativeTime(last.startedAt))}`
        : `${dot}never run`;
      const count = r.stats.invocations;
      return `<div class="rt-row${routineSelKey === key ? ' selected' : ''}" data-routine="${escapeHtml(r.id)}" data-host="${escapeHtml(r.host || '')}">
        <div class="rt-row-top">
          <span class="rt-name">${escapeHtml(r.name || r.id)}</span>
          ${hostChipHtml(r.host)}
        </div>
        <div class="rt-row-sched">${routineScheduleLine(r)}</div>
        <div class="rt-row-meta">${r.bot
          ? `to bot ${escapeHtml(r.botName || r.bot)}${r.botRetired ? ' (retired)' : ''}`
          : `${escapeHtml(r.mode === 'continue' ? 'continue' : 'one-shot')} · on busy ${escapeHtml(r.onBusy)}`}</div>
        <div class="rt-row-last">${lastLine}<span class="rt-count">${countLabel(count, 'run')}</span></div>
      </div>`;
    }).join('');

    el.innerHTML = `
      <div class="rt-list-head">
        <button class="btn-small" id="rtNewBtn" data-rt-action="new">+ New routine</button>
      </div>
      ${notices}
      ${routinesListError ? `<div class="usage-state">${escapeHtml(routinesListError)}</div>` : ''}
      ${rows || (routinesListError ? '' : '<div class="usage-state">No routines yet.</div>')}`;

    el.querySelector('[data-rt-action="new"]')?.addEventListener('click', () => { if (isRoutinesViewOpen() && view === viewGeneration) startRoutineCreate(); }, { signal: listEvents.signal });
    el.querySelectorAll<HTMLElement>('.rt-row').forEach(row => {
      const id = row.dataset.routine || '', host = row.dataset.host || null;
      const resolved = options.host(host), endpoint = resolved ? Object.freeze({ ...resolved }) : null;
      row.addEventListener('click', () => { if (isRoutinesViewOpen() && view === viewGeneration && endpoint && !!options.host(host)) void selectRoutine(host, id); }, { signal: listEvents.signal });
    });
  }

  function resetRoutineDetail(): void {
    routineFormError = '';
    routineNotice = '';
    routineDeleteArmed = false;
    routineVersionFilter = null;
    routineVersionShown = null;
    routineInvocations = [];
    routineInvocationsNextBefore = null;
    stopRoutineInvocationPoll();
  }

  function routineFormDirty() {
    if (!routineFormBaseline) return false;
    const now = readRoutineForm();
    return now && JSON.stringify(now) !== routineFormBaseline;
  }

  function confirmLeaveRoutineForm() {
    if (!routineFormDirty()) return true;
    return confirm('This routine has unsaved changes. Discard them?');
  }

  async function selectRoutine(host: string | null, id: string) {
    if (!isRoutinesViewOpen()) return;
    const resolved = options.host(host); if (!resolved) return;
    host = resolved.hostId;
    const key = sessionKey(host, id);
    if (routineSelKey === key && routineSelected && sameHost(host, routineSelected.endpoint)) {
      document.getElementById('routinesView')?.classList.add('detail-open');
      return;
    }
    if (!confirmLeaveRoutineForm()) return;
    retireForm();
    routineSelKey = key; routineSelectedHostId = host;
    routineCreating = false;
    routineSelected = null;
    routineFormBaseline = null;
    resetRoutineDetail();
    renderRoutinesList();
    document.getElementById('routinesView')?.classList.add('detail-open');
    const owner = captureForm(); if (!ownsForm(owner)) return;
    const detail = document.getElementById('routinesDetail');
    if (detail) detail.innerHTML = '<div class="usage-state">Loading routine…</div>';
    try {
      const res = await apiFetch(owner.endpoint, `/api/routines/${encodeURIComponent(id)}`);
      if (!res.ok) throw new Error(responseError(res, await readJson(res)));
      const data: unknown = await res.json();
      if (!ownsForm(owner)) return;
      routineSelected = decodeRoutine(data, owner.endpoint);
      renderRoutineDetail();
      loadRoutineInvocations({ reset: true });
      startRoutineInvocationPoll();
    } catch (e) {
      if (!ownsForm(owner)) return;
      if (detail) detail.innerHTML = `<div class="usage-state">Could not load routine: ${escapeHtml(errorMessage(e))}</div>`;
    }
  }

  function startRoutineCreate() {
    if (!isRoutinesViewOpen()) return;
    if (!confirmLeaveRoutineForm()) return;
    const hosts = routinesCapableHosts();
    const host = hosts.find(h => h.self) || hosts[0];
    if (!host) return; retireForm();
    routineSelKey = null;
    routineSelected = null;
    routineCreating = true;
    resetRoutineDetail();
    routineCreateHostId = host.hostId ?? null;
    renderRoutinesList();
    document.getElementById('routinesView')?.classList.add('detail-open');
    renderRoutineDetail();
  }

  function routineFormHostId() {
    return routineCreating ? routineCreateHostId : (routineSelected?.host ?? routineSelectedHostId);
  }

  /** Derived from session lists, not /api/cwds (another host's cache), so a peer's routine never suggests this machine's paths. */
  function routineKnownCwds() {
    const hostId = routineFormHostId();
    const seen = new Set<string>();
    const out = [];
    for (const s of [...sessionState.sessions.active, ...sessionState.sessions.previous]) {
      if (isMultiHost() && (s.host || null) !== hostId) continue;
      if (!s.cwd || seen.has(s.cwd)) continue;
      seen.add(s.cwd);
      out.push({ path: s.cwd, short: shortCwd(s.cwd) });
    }
    return out;
  }

  async function loadRoutineHarnesses(hostId: string | null): Promise<readonly HarnessRow[]> {
    const resolved = options.host(hostId); if (!resolved) return [];
    const endpoint = Object.freeze({ ...resolved });
    const key = JSON.stringify([hostId, endpoint.base, endpoint.token || '']);
    if (routineHarnessCatalogs.has(key)) return routineHarnessCatalogs.get(key)!;
    let list: readonly HarnessRow[] = [{ id: 'pi', label: 'Pi', available: true }];
    try {
      const res = await apiFetch(endpoint, '/api/harnesses');
      if (res.ok) {
        const data: unknown = await res.json();
        if (record(data) && Array.isArray(data.harnesses) && data.harnesses.length) list = data.harnesses.flatMap((row: unknown) => record(row) && typeof row.id === 'string' ? [{ id: row.id, label: typeof row.label === 'string' ? row.label : row.id, available: row.available !== false }] : []);
      }
    } catch {}
    if (!disposed && sameHost(hostId, endpoint)) routineHarnessCatalogs.set(key, list);
    return list;
  }

  async function loadRoutineModels(hostId: string | null, harnessId: string, cwd: string): Promise<readonly CatalogModel[]> {
    const resolved = options.host(hostId); if (!resolved) return [];
    const endpoint = Object.freeze({ ...resolved });
    const key = JSON.stringify([hostId, endpoint.base, endpoint.token || '', harnessId, cwd]);
    if (routineModelCatalogs.has(key)) return routineModelCatalogs.get(key)!;
    const seq = ++routineModelSeq;
    let models: CatalogModel[] = [];
    try {
      models = await sessionApi.models(endpoint, { harnessId, cwd });
    } catch {}
    if (disposed || seq !== routineModelSeq || !sameHost(hostId, endpoint)) return models;
    routineModelCatalogs.set(key, models);
    return models;
  }

  function readRoutineForm(): RoutineForm | null {
    const detail = document.getElementById('routinesDetail');
    if (!detail || !detail.querySelector('#rtName')) return null;
    const val = (id: string) => (field<HTMLInputElement>(id)?.value ?? '').trim();
    const minInterval = parseInt(field<HTMLInputElement>('rtMinInterval')?.value || '', 10);
    // A bot routine has no session fields on screen: they stay what the routine holds.
    const bot = routineCreating ? null : routineSelected?.bot ? routineSelected : null;
    return {
      name: val('rtName'),
      description: val('rtDescription'),
      harness: bot ? bot.harness : val('rtHarness') || 'pi',
      cwd: bot ? bot.cwd : val('rtCwd'),
      model: bot ? bot.model : val('rtModel'),
      thinking: bot ? bot.thinking : val('rtThinking'),
      cron: val('rtCron'),
      enabled: !!field<HTMLInputElement>('rtEnabled')?.checked,
      mode: bot ? bot.mode : detail.querySelector<HTMLInputElement>('input[name="rtMode"]:checked')?.value === 'continue' ? 'continue' : 'oneShot',
      onBusy: bot ? bot.onBusy : val('rtOnBusy') === 'steer' ? 'steer' : val('rtOnBusy') === 'followUp' ? 'followUp' : 'skip',
      minIntervalSec: Number.isFinite(minInterval) && minInterval > 0 ? minInterval : 0,
      prompt: field<HTMLTextAreaElement>('rtPrompt')?.value ?? '',
    };
  }

  function routineFormDefaults(): RoutineForm {
    if (routineSelected) {
      return {
        name: routineSelected.name || '',
        description: routineSelected.description || '',
        harness: routineSelected.harness || 'pi',
        cwd: routineSelected.cwd || '',
        model: routineSelected.model || '',
        thinking: routineSelected.thinking || '',
        cron: routineSelected.schedule?.cron || '',
        enabled: routineSelected.enabled !== false,
        mode: routineSelected.mode === 'continue' ? 'continue' : 'oneShot',
        onBusy: routineSelected.onBusy || 'skip',
        minIntervalSec: routineSelected.minIntervalSec || 0,
        prompt: routineSelected.prompt || '',
      };
    }
    return {
      name: '', description: '', harness: 'pi',
      cwd: localStorage.getItem('pi-dish-cwd') || '',
      model: '', thinking: '', cron: '', enabled: true,
      mode: 'oneShot', onBusy: 'skip', minIntervalSec: 0, prompt: '',
    };
  }

  function renderRoutineDetail(values?: RoutineForm, baseline?: string) {
    if (!isRoutinesViewOpen()) return;
    retireForm();
    const el = document.getElementById('routinesDetail');
    if (!el) return;
    if (!routineSelected && !routineCreating) {
      el.innerHTML = '<div class="usage-state">Select a routine, or create one.</div>';
      return;
    }
    const v = values || routineFormDefaults();
    const hosts = routinesCapableHosts();
    const hostRow = (routineCreating && hosts.length > 1)
      ? `<label class="rt-field">
           <span class="ns-label">Host</span>
           <select class="ns-select" id="rtHost">${hosts.map(h =>
             `<option value="${escapeHtml(h.hostId || '')}"${(h.hostId || null) === routineCreateHostId ? ' selected' : ''}>${escapeHtml(hostDisplayLabel(h))}</option>`).join('')}</select>
         </label>`
      : '';

    const presets = ROUTINE_CRON_PRESETS.map(([value, label]) =>
      `<option value="${escapeHtml(value)}"${value === v.cron ? ' selected' : ''}>${escapeHtml(label)}</option>`).join('');
    const onBusy = ROUTINE_ON_BUSY.map(([value, label]) =>
      `<option value="${escapeHtml(value)}"${value === v.onBusy ? ' selected' : ''}>${escapeHtml(label)}</option>`).join('');
    const thinking = ['<option value="">(default)</option>'].concat(ROUTINE_THINKING_LEVELS.map(level =>
      `<option value="${level}"${level === v.thinking ? ' selected' : ''}>${escapeHtml(NS_THINKING_LABELS[level] || level)}</option>`)).join('');
    // A bot routine's run goes into its bot's chat: it has a destination instead of a session to start.
    const bot = routineCreating ? null : routineSelected?.bot ? routineSelected : null;
    const destination = bot
      ? `<label class="rt-field">
           <span class="ns-label">Destination</span>
           <span class="rt-destination" id="rtDestination">Bot ${escapeHtml(bot.botName || bot.bot)}${bot.botRetired ? ' (retired: the routine no longer runs)' : ''}</span>
           <span class="ns-hidden-note">Each run is a message in the bot\u2019s chat, marked with this routine\u2019s name; it answers there.</span>
         </label>`
      : `<label class="rt-field">
            <span class="ns-label">Agent</span>
            <select class="ns-select" id="rtHarness"><option value="${escapeHtml(v.harness)}">${escapeHtml(v.harness)}</option></select>
          </label>`;
    const sessionFields = bot ? '' : `
        <label class="rt-field">
          <span class="ns-label">Working directory</span>
          <div class="cwd-input-wrap">
            <input type="text" class="cwd-input" id="rtCwd" value="${escapeHtml(v.cwd)}" placeholder="~" spellcheck="false" autocomplete="off">
            <div class="cwd-dropdown" id="rtCwdDropdown"></div>
          </div>
        </label>

        <div class="rt-field-row">
          <label class="rt-field">
            <span class="ns-label">Model</span>
            <select class="ns-select" id="rtModel"><option value="">(default)</option>${v.model ? `<option value="${escapeHtml(v.model)}" selected>${escapeHtml(v.model)}</option>` : ''}</select>
            <span class="ns-hidden-note" id="rtModelNote"></span>
          </label>
          <label class="rt-field">
            <span class="ns-label">Thinking level</span>
            <select class="ns-select" id="rtThinking">${thinking}</select>
          </label>
        </div>`;

    el.innerHTML = `
      <div class="rt-detail-head">
        <button class="rt-back" data-rt-action="back">‹ Routines</button>
        <h2 class="rt-detail-title">${escapeHtml(routineCreating ? 'New routine' : (routineSelected?.name || routineSelected?.id || ''))}</h2>
        ${routineCreating ? '' : hostChipHtml(routineSelected?.host || null)}
        ${routineCreating ? '' : `<span class="rt-version-badge">v${routineSelected?.promptVersion || 1}</span>`}
      </div>

      <div class="rt-form">
        ${hostRow}
        <div class="rt-field-row">
          <label class="rt-field">
            <span class="ns-label">Name</span>
            <input type="text" class="cwd-input" id="rtName" value="${escapeHtml(v.name)}"
              placeholder="nightly-review" spellcheck="false" autocomplete="off">
          </label>
          ${destination}
        </div>

        <label class="rt-field">
          <span class="ns-label">Description <span class="ns-label-optional">(optional)</span></span>
          <input type="text" class="cwd-input" id="rtDescription" value="${escapeHtml(v.description)}"
            placeholder="What this routine is for" autocomplete="off">
        </label>
${sessionFields}

        <div class="rt-field-row">
          <label class="rt-field">
            <span class="ns-label">Schedule (cron, local time)</span>
            <input type="text" class="cwd-input" id="rtCron" value="${escapeHtml(v.cron)}"
              placeholder="0 9 * * 1-5" spellcheck="false" autocomplete="off">
          </label>
          <label class="rt-field">
            <span class="ns-label">Preset</span>
            <select class="ns-select" id="rtCronPreset">${presets}<option value="__custom" ${ROUTINE_CRON_PRESETS.some(([p]) => p === v.cron) ? '' : 'selected'}>Custom…</option></select>
          </label>
        </div>
        <label class="rt-check">
          <input type="checkbox" id="rtEnabled"${v.enabled ? ' checked' : ''}>
          <span>Schedule armed <small>— unchecking pauses the cadence; Run now and the invoke route keep working</small></span>
        </label>

        ${bot ? '' : `<div class="rt-field">
          <span class="ns-label">Mode</span>
          <label class="rt-radio"><input type="radio" name="rtMode" value="oneShot"${v.mode === 'oneShot' ? ' checked' : ''}>
            <span>One-shot <small>— every run spawns a fresh session and closes it when the turn ends</small></span></label>
          <label class="rt-radio"><input type="radio" name="rtMode" value="continue"${v.mode === 'continue' ? ' checked' : ''}>
            <span>Continue <small>— reuse this routine's last session (resuming it if needed); never auto-closed</small></span></label>
        </div>`}

        <div class="rt-field-row">
          ${bot ? '' : `<label class="rt-field">
            <span class="ns-label">When the routine is busy</span>
            <select class="ns-select" id="rtOnBusy">${onBusy}</select>
            <span class="ns-hidden-note">Scheduled ticks always skip; this applies to invokes.</span>
          </label>`}
          <label class="rt-field">
            <span class="ns-label">Minimum interval (seconds)</span>
            <input type="number" class="cwd-input" id="rtMinInterval" min="0" step="1" value="${escapeHtml(String(v.minIntervalSec))}">
            <span class="ns-hidden-note">Invokes closer together than this are rejected with 429.</span>
          </label>
        </div>

        <label class="rt-field">
          <span class="ns-label">Prompt</span>
          <textarea class="rt-prompt" id="rtPrompt" rows="12" spellcheck="false" placeholder="What this routine asks the agent to do">${escapeHtml(v.prompt)}</textarea>
          <span class="ns-hidden-note">Saving a changed prompt appends a new version. <code>#refs</code> resolve like they do in the composer; an invoke's <code>input</code> is appended as an <code>&lt;invocation-input&gt;</code> block.</span>
        </label>

        <div class="rt-actions">
          <span class="rt-error" id="rtError">${escapeHtml(routineFormError)}</span>
          <span class="rt-notice" id="rtNotice">${escapeHtml(routineNotice)}</span>
          ${routineCreating ? '' : `<button class="btn-small btn-danger" id="rtDeleteBtn" data-rt-action="delete">${routineDeleteArmed ? 'Delete?' : 'Delete'}</button>`}
          ${routineCreating ? '' : '<button class="btn" id="rtRunBtn" data-rt-action="run">Run now</button>'}
          <button class="btn btn-primary" id="rtSaveBtn" data-rt-action="save">${routineCreating ? 'Create routine' : 'Save'}</button>
        </div>
      </div>

      ${routineCreating ? '' : renderRoutineInvokeBox()}
      ${routineCreating ? '' : renderRoutineVersions()}
      ${routineCreating ? '' : '<div class="rt-invocations" id="rtInvocations"></div>'}`;

    routineFormBaseline = baseline === undefined ? JSON.stringify(v) : baseline;
    wireRoutineForm(v);
    if (!routineCreating) renderRoutineInvocations();
  }

  function wireRoutineForm(values: RoutineForm) {
    if (!isRoutinesViewOpen()) return;
    formEvents.abort(); formEvents = new AbortController(); disposeRoutineCwdAutocomplete();
    const owner = captureForm(), listener = { signal: formEvents.signal };
    const el = document.getElementById('routinesDetail');
    if (!el) return;
    const view = viewGeneration, form = formGeneration;
    el.querySelector('[data-rt-action="back"]')?.addEventListener('click', () => {
      if (isRoutinesViewOpen() && view === viewGeneration && form === formGeneration) backToRoutinesList();
    }, listener);
    if (!ownsForm(owner)) {
      const error = field('rtError'); if (error) error.textContent = 'Routine host changed or was removed. Return to Routines and select it again.';
      for (const button of el.querySelectorAll<HTMLButtonElement>('[data-rt-action]:not([data-rt-action="back"])')) button.disabled = true;
      return;
    }

    const hostSel = el.querySelector<HTMLSelectElement>('#rtHost');
    if (hostSel) hostSel.addEventListener('change', () => {
      if (!ownsForm(owner)) return;
      routineCwdAutocomplete?.hide();
      routineCreateHostId = hostSel.value || null;
      // Everything under the picker is host-scoped — harnesses, catalogs, dirs.
      const harness = el.querySelector<HTMLSelectElement>('#rtHarness')?.value || values.harness;
      const current = readRoutineForm();
      retireForm(); if (current) wireRoutineForm({ ...current, harness });
    }, listener);

    const harnessSel = el.querySelector<HTMLSelectElement>('#rtHarness');
    if (harnessSel) harnessSel.addEventListener('change', () => { if (ownsForm(owner)) { harnessRequest++; void refreshRoutineModelOptions(''); } }, listener);
    field<HTMLSelectElement>('rtModel')?.addEventListener('change', () => { if (ownsForm(owner)) modelRequest++; }, listener);

    const cwdInput = el.querySelector<HTMLInputElement>('#rtCwd');
    cwdInput?.addEventListener('input', () => { if (ownsForm(owner)) modelRequest++; }, listener);
    const cwdDropdown = el.querySelector<HTMLElement>('#rtCwdDropdown');
    if (cwdInput && cwdDropdown) {
      routineCwdAutocomplete = createCwdAutocomplete({
        input: cwdInput,
        dropdown: cwdDropdown,
        hostId: () => routineFormHostId(),
        known: () => routineKnownCwds(),
        onPick: () => { if (ownsForm(owner)) void refreshRoutineModelOptions(); },
        onBlur: () => { if (ownsForm(owner)) void refreshRoutineModelOptions(); },
      });
    }

    const preset = el.querySelector<HTMLSelectElement>('#rtCronPreset');
    const cron = el.querySelector<HTMLInputElement>('#rtCron');
    if (preset && cron) {
      preset.addEventListener('change', () => {
        if (!ownsForm(owner) || preset.value === '__custom') return;
        cron.value = preset.value;
      }, listener);
      // Typing a custom expression must not leave a stale preset label claiming it.
      cron.addEventListener('input', () => {
        if (!ownsForm(owner)) return;
        const match = ROUTINE_CRON_PRESETS.some(([p]) => p === cron.value.trim());
        preset.value = match ? cron.value.trim() : '__custom';
      }, listener);
    }

    const actions: Record<string, () => unknown> = { back: backToRoutinesList, save: saveRoutine, run: runRoutineNow, delete: deleteRoutine, copy: copyRoutineCurl };
    for (const button of el.querySelectorAll<HTMLElement>('[data-rt-action]:not([data-rt-action="back"])')) {
      const action = actions[button.dataset.rtAction || ''];
      if (action) button.addEventListener('click', () => { if (ownsForm(owner)) action(); }, listener);
    }
    for (const [id, label] of [['rtSaveBtn', routineCreating ? 'Create routine' : 'Save'], ['rtRunBtn', 'Run now'], ['rtDeleteBtn', 'Delete']]) { const button = field<HTMLButtonElement>(id); if (button) { button.disabled = false; button.textContent = label; } }
    mountVersions();
    refreshRoutineHarnessOptions(values.harness).then(ready => { if (ready && ownsForm(owner)) return refreshRoutineModelOptions(values.model); });
  }

  async function refreshRoutineHarnessOptions(preferred?: string) {
    const sel = field<HTMLSelectElement>('rtHarness');
    if (!sel) return false;
    const owner = captureForm(), request = ++harnessRequest;
    const hostId = routineFormHostId();
    const list = await loadRoutineHarnesses(hostId);
    if (!ownsForm(owner) || request !== harnessRequest || field<HTMLSelectElement>('rtHarness') !== sel) return false;
    const available = list.filter(h => h && h.available !== false);
    const want = preferred || sel.value || 'pi';
    sel.innerHTML = available.map(h =>
      `<option value="${escapeHtml(h.id)}">${escapeHtml(h.label || h.id)}</option>`).join('')
      || `<option value="${escapeHtml(want)}">${escapeHtml(want)}</option>`;
    // Keep a harness this host no longer reports rather than rewriting the record on save.
    if (!available.some(h => h.id === want)) {
      sel.insertAdjacentHTML('afterbegin', `<option value="${escapeHtml(want)}">${escapeHtml(want)}</option>`);
    }
    sel.value = want; return true;
  }

  async function refreshRoutineModelOptions(preferred?: string) {
    const sel = field<HTMLSelectElement>('rtModel');
    if (!sel) return;
    const owner = captureForm(), request = ++modelRequest;
    const want = preferred !== undefined ? preferred : sel.value;
    const hostId = routineFormHostId();
    const harnessId = field<HTMLSelectElement>('rtHarness')?.value || 'pi';
    const cwd = (field<HTMLInputElement>('rtCwd')?.value || '').trim();
    const models = await loadRoutineModels(hostId, harnessId, cwd);
    if (!ownsForm(owner) || request !== modelRequest || field<HTMLSelectElement>('rtModel') !== sel || (field<HTMLSelectElement>('rtHarness')?.value || 'pi') !== harnessId || (field<HTMLInputElement>('rtCwd')?.value || '').trim() !== cwd) return;
    const { html, enabled, hidden } = modelSelectOptionsHtml(models);
    sel.innerHTML = html;
    // A saved ref the catalog does not list stays selectable: the record is authoritative.
    if (want && !enabled.some(m => (m.selector || `${m.provider}/${m.id}`) === want)) {
      sel.insertAdjacentHTML('beforeend', `<option value="${escapeHtml(want)}">${escapeHtml(want)}</option>`);
    }
    sel.value = want || '';
    const note = document.getElementById('rtModelNote');
    if (note) note.textContent = modelHiddenNote(hidden);
  }

  /** Absolute so the curl works from anywhere, keeping a peer's /hosts/<name> proxy prefix. */
  function routineInvokeUrl(routine: Routine) {
    const base = routine.endpoint.base || '';
    const path = `/api/routines/${encodeURIComponent(routine.id)}/invoke`;
    try { return new URL(base + path, location.origin).href; } catch { return base + path; }
  }

  function routineInvokeCurl(routine: Routine) {
    const authed = !!routine.endpoint.token;
    return [
      `curl -X POST '${routineInvokeUrl(routine)}' \\`,
      "  -H 'Content-Type: application/json' \\",
      ...(authed ? ['  -H "Authorization: Bearer $PI_DISH_TOKEN" \\'] : []),
      `  -d '{"source":"my-script","input":{"note":"anything JSON"}}'`,
    ].join('\n');
  }

  function renderRoutineInvokeBox() {
    if (!routineSelected) return '';
    const curl = routineInvokeCurl(routineSelected);
    return `<details class="rt-box" open>
      <summary>Invoke from a script</summary>
      <pre class="rt-curl" id="rtCurl">${escapeHtml(curl)}</pre>
      <div class="rt-box-actions">
        <button class="btn-small" data-rt-action="copy">Copy</button>
        <span class="ns-hidden-note">The optional <code>input</code> JSON is appended to the prompt as an <code>&lt;invocation-input&gt;</code> block. Add <code>?wait=1</code> to block until the run leaves <code>starting</code>.</span>
      </div>
    </details>`;
  }

  function copyRoutineCurl() {
    if (!isRoutinesViewOpen() || !routineSelected) return;
    copyTextToClipboard(routineInvokeCurl(routineSelected));
    setStatus('Invoke command copied');
  }

  function renderRoutineVersions() {
    const versions = (routineSelected?.versions || []).slice().reverse();
    if (!versions.length) return '';
    const rows = versions.map(entry => {
      const active = routineVersionFilter === entry.version;
      const shown = routineVersionShown === entry.version;
      return `<div class="rt-version${active ? ' filtered' : ''}">
        <div class="rt-version-row" data-version="${entry.version}">
          <span class="rt-version-num">v${entry.version}</span>
          <span class="rt-version-when" title="${escapeHtml(new Date(entry.savedAt).toLocaleString())}">${escapeHtml(formatRelativeTime(entry.savedAt))}</span>
          ${entry.version === (routineSelected?.promptVersion || 1) ? '<span class="rt-version-current">current</span>' : ''}
          <span class="rt-version-hint">${active ? 'filtering runs' : 'click to filter runs'}</span>
          <button class="btn-small rt-version-view" data-view="${entry.version}">${shown ? 'hide' : 'view'}</button>
          <button class="btn-small rt-version-restore" data-restore="${entry.version}">restore</button>
        </div>
        ${shown ? `<pre class="rt-version-text">${escapeHtml(entry.prompt || '')}</pre>` : ''}
      </div>`;
    }).join('');
    return `<details class="rt-box" id="rtVersions"${routineVersionFilter || routineVersionShown ? ' open' : ''}>
      <summary>Prompt versions (${versions.length})</summary>
      ${rows}
      <div class="ns-hidden-note">Restoring only writes the text back into the editor — saving it then creates a <em>new</em> version.</div>
    </details>`;
  }

  function mountVersions() {
    versionEvents.abort(); versionEvents = new AbortController();
    const root = document.getElementById('rtVersions'), owner = captureForm();
    if (!root) return;
    root.addEventListener('click', e => {
      if (!ownsForm(owner) || document.getElementById('rtVersions') !== root || !(e.target instanceof Element)) return;
    const view = e.target.closest<HTMLElement>('.rt-version-view');
    if (view) {
      const version = Number(view.dataset.view);
      routineVersionShown = routineVersionShown === version ? null : version;
      rerenderRoutineVersions();
      return;
    }
    const restore = e.target.closest<HTMLElement>('.rt-version-restore');
    if (restore) {
      const version = Number(restore.dataset.restore);
      const entry = (routineSelected?.versions || []).find(v => v.version === version);
      const textarea = field<HTMLTextAreaElement>('rtPrompt');
      if (entry && textarea) {
        textarea.value = entry.prompt || '';
        routineNotice = `Restored v${version} into the editor — save to make it the new version.`;
        const notice = document.getElementById('rtNotice');
        if (notice) notice.textContent = routineNotice;
      }
      return;
    }
    const row = e.target.closest<HTMLElement>('.rt-version-row');
    if (row && document.getElementById('rtVersions')?.contains(row)) {
      const version = Number(row.dataset.version);
      routineVersionFilter = routineVersionFilter === version ? null : version;
      rerenderRoutineVersions();
      renderRoutineInvocations();
    }
  }, { signal: versionEvents.signal });
  }

  function rerenderRoutineVersions() {
    const existing = document.getElementById('rtVersions');
    if (!existing) return;
    existing.outerHTML = renderRoutineVersions(); mountVersions();
  }

  function stopRoutineInvocationPoll() {
    if (routineInvocationsTimer !== null) clearInterval(routineInvocationsTimer);
    routineInvocationsTimer = null;
  }

  function startRoutineInvocationPoll() {
    stopRoutineInvocationPoll();
    if (!isRoutinesViewOpen() || document.hidden) return;
    routineInvocationsTimer = setInterval(() => {
      if (!isRoutinesViewOpen() || !routineSelected || !options.host(routineSelected.host)) { stopRoutineInvocationPoll(); return; }
      if (document.hidden) return;
      loadRoutineInvocations({ reset: true, quiet: true });
    }, 10000);
  }
  document.addEventListener('visibilitychange', () => {
    if (disposed || !isRoutinesViewOpen() || !routineSelected) return;
    if (document.hidden) { stopRoutineInvocationPoll(); return; }
    if (!options.host(routineSelected.host)) return;
    void loadRoutineInvocations({ reset: true, quiet: true });
    startRoutineInvocationPoll();
  }, { signal: lifetime.signal });

  async function loadRoutineInvocations({ reset = false, quiet = false } = {}) {
    if (!isRoutinesViewOpen() || !routineSelected || invocationToken) return;
    const owner = captureForm(); if (!ownsForm(owner)) return;
    const token = invocationToken = Symbol();
    const selected = routineSelected;
    const key = routineSelKey;
    const before = reset ? null : routineInvocationsNextBefore;
    try {
      const params = new URLSearchParams({ limit: '50' });
      if (before) params.set('before', String(before));
      const res = await apiFetch(owner.endpoint,
        `/api/routines/${encodeURIComponent(selected.id)}/invocations?${params}`, { timeoutMs: 20000 });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: unknown = await res.json();
      if (!ownsForm(owner) || invocationToken !== token) return;
      const decoded = decodeRoutineInvocations(data), list = decoded.invocations;
      routineInvocations = reset ? list : routineInvocations.concat(list);
      routineInvocationsNextBefore = decoded.nextBefore;
      renderRoutineInvocations();
      // Patch the list row from the page instead of re-fanning out every 10s.
      if (reset) {
        const row = routinesList.find(r => sessionKey(r.host, r.id) === key);
        if (row) {
          row.stats.lastInvocation = list[0] || null;
          renderRoutinesList();
        }
      }
    } catch (e) {
      if (!quiet && ownsForm(owner) && invocationToken === token) {
        const el = document.getElementById('rtInvocations');
        if (el) el.innerHTML = `<div class="usage-state">Could not load runs: ${escapeHtml(errorMessage(e))}</div>`;
      }
    } finally {
      if (invocationToken === token) invocationToken = null;
    }
  }

  function routineInvocationDetail(inv: RoutineInvocation) {
    const parts = [];
    if (inv.skipReason) parts.push(`skipped: ${inv.skipReason}`);
    if (inv.error) parts.push(inv.error);
    if (inv.closeError) parts.push(`close: ${inv.closeError}`);
    if (!parts.length && inv.summary) parts.push(inv.summary);
    return parts.join(' · ');
  }

  /** Runs of one routine share a day, so a leading timestamp ref would not distinguish them. */
  function routineSessionLabel(sessionId: string) {
    const known = sessionState.findSession(sessionId, routineSelected?.host || null);
    if (known && known.name) return truncate(known.name, 28, '…');
    return /^\d{4}-\d\d-\d\d/.test(sessionId) ? sessionId.slice(-8) : sessionId.slice(0, 8);
  }

  function renderRoutineInvocations() {
    if (!isRoutinesViewOpen()) return;
    invocationEvents.abort(); invocationEvents = new AbortController();
    const owner = captureForm();
    const el = document.getElementById('rtInvocations');
    if (!el) return;
    const filtered = routineVersionFilter
      ? routineInvocations.filter(inv => inv.version === routineVersionFilter)
      : routineInvocations;

    const rows = filtered.map(inv => {
      const trigger = inv.trigger + (inv.source ? ` (${inv.source})` : '');
      const started = inv.startedAt
        ? `<span title="${escapeHtml(new Date(inv.startedAt).toLocaleString())}">${escapeHtml(formatRelativeTime(inv.startedAt))}</span>`
        : '—';
      const duration = inv.durationMs === null ? '—' : formatDuration(inv.durationMs);
      const session = inv.sessionId
        ? `<a class="rt-session-link" data-session="${escapeHtml(inv.sessionId)}" data-host="${escapeHtml(routineSelected?.host || '')}" title="${escapeHtml(inv.sessionId)}">${escapeHtml(routineSessionLabel(inv.sessionId))}</a>`
        : '—';
      const detail = routineInvocationDetail(inv);
      return `<tr data-invocation="${escapeHtml(inv.id)}">
        <td class="rt-num">v${escapeHtml(String(inv.version ?? ''))}</td>
        <td>${escapeHtml(trigger)}</td>
        <td>${escapeHtml(inv.delivery || '')}</td>
        <td><span class="rt-dot ${routineStatusClass(inv.status)}"></span>${escapeHtml(inv.status)}</td>
        <td>${started}</td>
        <td class="rt-num">${escapeHtml(duration)}</td>
        <td>${session}</td>
        <td class="rt-detail-cell" title="${escapeHtml(detail)}">${escapeHtml(detail)}</td>
      </tr>`;
    }).join('');

    el.innerHTML = `
      <div class="rt-invocations-head">
        <h3>Runs${routineVersionFilter ? ` <span class="rt-filter-chip">v${routineVersionFilter} only <button class="rt-filter-clear" data-rt-action="clear">✕</button></span>` : ''}</h3>
      </div>
      ${filtered.length ? `<div class="rt-table-wrap"><table class="rt-table">
        <thead><tr><th>Ver</th><th>Trigger</th><th>Delivery</th><th>Status</th><th>Started</th><th>Duration</th><th>Session</th><th>Detail</th></tr></thead>
        <tbody>${rows}</tbody></table></div>`
        : '<div class="usage-state">No runs yet.</div>'}
      ${routineInvocationsNextBefore ? '<button class="btn-small rt-load-more" data-rt-action="more">Load more</button>' : ''}`;

    const listener = { signal: invocationEvents.signal };
    el.querySelector('[data-rt-action="clear"]')?.addEventListener('click', () => { if (ownsForm(owner)) clearRoutineVersionFilter(); }, listener);
    el.querySelector('[data-rt-action="more"]')?.addEventListener('click', () => { if (ownsForm(owner)) void loadRoutineInvocations(); }, listener);
    el.querySelectorAll<HTMLElement>('.rt-session-link').forEach(link => {
      const id = link.dataset.session || '', host = link.dataset.host || null;
      link.addEventListener('click', () => { if (ownsForm(owner)) void openRoutineSession(id, host); }, listener);
    });
  }

  function clearRoutineVersionFilter() {
    routineVersionFilter = null;
    rerenderRoutineVersions();
    renderRoutineInvocations();
  }

  /** The sidebar lists may be Active-only, so load previous sessions before selecting. */
  async function openRoutineSession(sessionId: string, host: string | null) {
    if (!isRoutinesViewOpen() || !sessionId) return;
    const resolved = options.host(host); if (!resolved) return;
    const selection = sessionState.captureSelection(), endpoint = Object.freeze({ ...resolved });
    closeRoutinesView(); const view = viewGeneration;
    if (!sessionState.findSession(sessionId, host)) await options.loadPrevious();
    if (disposed || view !== viewGeneration || isRoutinesViewOpen() || !sameHost(host, endpoint) || (selection ? !sessionState.ownsSelection(selection) : sessionState.currentSession !== null)) return;
    await options.selectSession(sessionId, { host });
  }

  /** A bot routine sends only what it has: its session fields are refused by the server. */
  function routineFormBody(values: RoutineForm, bot: boolean) {
    const common = {
      name: values.name,
      description: values.description,
      prompt: values.prompt,
      schedule: values.cron ? { cron: values.cron } : null,
      enabled: values.enabled,
      minIntervalSec: values.minIntervalSec,
    };
    if (bot) return common;
    return {
      ...common,
      harness: values.harness,
      cwd: values.cwd,
      // Null clears the field on a partial PUT; undefined would be dropped by JSON.stringify.
      model: values.model || null,
      thinking: values.thinking || null,
      mode: values.mode,
      onBusy: values.onBusy,
    };
  }

  function setRoutineFormError(message: string) {
    if (!isRoutinesViewOpen()) return;
    routineFormError = message || '';
    const el = document.getElementById('rtError');
    if (el) el.textContent = routineFormError;
  }

  function setRoutineNotice(message: string) {
    if (!isRoutinesViewOpen()) return;
    routineNotice = message || '';
    const el = document.getElementById('rtNotice');
    if (el) el.textContent = routineNotice;
  }

  interface Mutation { owner: FormOwner; token: symbol; button: HTMLButtonElement | null; label: string }
  function beginMutation(buttonId: string, busyLabel: string, idleLabel: string): Mutation | null {
    if (!isRoutinesViewOpen() || routineBusy) return null;
    const owner = captureForm();
    if (!ownsForm(owner)) return null;
    const button = field<HTMLButtonElement>(buttonId);
    const token = mutationToken = Symbol();
    routineBusy = true;
    if (button) { button.disabled = true; button.textContent = busyLabel; }
    return { owner, token, button, label: idleLabel };
  }
  function endMutation(mutation: Mutation): void {
    if (!ownsForm(mutation.owner) || mutationToken !== mutation.token) return;
    mutationToken = null;
    routineBusy = false;
    if (mutation.button) { mutation.button.disabled = false; mutation.button.textContent = mutation.label; }
  }

  async function saveRoutine() {
    const values = readRoutineForm();
    if (!values) return;
    const creating = routineCreating, selected = routineSelected;
    if (!routineCreating && !selected) return;
    const mutation = beginMutation('rtSaveBtn', 'Saving…', creating ? 'Create routine' : 'Save');
    if (!mutation) return;
    const { owner, token } = mutation;
    setRoutineFormError(''); setRoutineNotice('');
    try {
      const path = creating ? '/api/routines' : `/api/routines/${encodeURIComponent(selected!.id)}`;
      const res = await apiFetch(owner.endpoint, path, {
        method: creating ? 'POST' : 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(routineFormBody(values, !creating && !!selected?.bot)),
      });
      const data = await jsonResponse(res);
      if (!ownsForm(owner) || mutationToken !== token) return;
      const saved = decodeRoutine(data, owner.endpoint);
      const edited = readRoutineForm();
      routineCreating = false;
      routineSelected = saved;
      routineSelKey = sessionKey(owner.id, saved.id);
      routineVersionShown = null;
      renderRoutineDetail(edited && JSON.stringify(edited) !== JSON.stringify(values) ? edited : undefined, JSON.stringify(values));
      setRoutineNotice(creating ? 'Routine created.' : `Saved (v${saved.promptVersion || 1}).`);
      void loadRoutinesView();
      if (creating) {
        routineInvocations = [];
        routineInvocationsNextBefore = null;
        startRoutineInvocationPoll();
      }
      loadRoutineInvocations({ reset: true });
    } catch (e) {
      if (ownsForm(owner) && mutationToken === token) setRoutineFormError(errorMessage(e));
    } finally {
      endMutation(mutation);
    }
  }

  async function runRoutineNow() {
    const selected = routineSelected;
    if (!selected) return;
    const mutation = beginMutation('rtRunBtn', 'Starting…', 'Run now');
    if (!mutation) return;
    const { owner, token } = mutation;
    setRoutineFormError(''); setRoutineNotice('');
    try {
      const res = await apiFetch(owner.endpoint,
        `/api/routines/${encodeURIComponent(selected.id)}/invoke`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ source: 'pi-dish-ui' }),
        });
      const data = await readJson(res);
      if (!res.ok) {
        // 409 busy / 429 rate-limited carry their own useful shapes.
        const extra = res.status === 429 && record(data) && typeof data.retryAfterSec === 'number' ? ` (retry in ${data.retryAfterSec}s)` : '';
        throw new Error(responseError(res, data) + extra);
      }
      if (!ownsForm(owner) || mutationToken !== token) return;
      setRoutineNotice('Run started.');
      await loadRoutineInvocations({ reset: true });
      if (ownsForm(owner)) void loadRoutinesView();
    } catch (e) {
      if (ownsForm(owner) && mutationToken === token) setRoutineFormError(errorMessage(e));
    } finally {
      endMutation(mutation);
    }
  }

  let routineDeleteArmTimer: ReturnType<typeof setTimeout> | undefined;

  async function deleteRoutine() {
    const selected = routineSelected;
    if (!selected) return;
    if (!isRoutinesViewOpen() || routineBusy) return;
    const armedBy = captureForm();
    if (!ownsForm(armedBy)) return;
    if (!routineDeleteArmed) {
      // Two-tap arm, like the sidebar's row-level close.
      routineDeleteArmed = true;
      const arm = field<HTMLButtonElement>('rtDeleteBtn');
      if (arm) arm.textContent = 'Delete?';
      clearTimeout(routineDeleteArmTimer);
      routineDeleteArmTimer = setTimeout(() => {
        if (!ownsForm(armedBy)) return;
        routineDeleteArmed = false;
        const live = field<HTMLButtonElement>('rtDeleteBtn');
        if (live) live.textContent = 'Delete';
      }, 3000);
      return;
    }
    clearTimeout(routineDeleteArmTimer);
    routineDeleteArmed = false;
    const mutation = beginMutation('rtDeleteBtn', 'Deleting…', 'Delete');
    if (!mutation) return;
    const { token } = mutation;
    try {
      await jsonResponse(await apiFetch(mutation.owner.endpoint, `/api/routines/${encodeURIComponent(selected.id)}`, { method: 'DELETE' }));
      if (!ownsForm(mutation.owner) || mutationToken !== token) return;
      stopRoutineInvocationPoll();
      routineSelected = null;
      routineSelKey = null;
      routineFormBaseline = null;
      routineInvocations = [];
      backToRoutinesList();
      renderRoutineDetail();
      await loadRoutinesView();
    } catch (e) {
      if (!ownsForm(mutation.owner) || mutationToken !== token) return;
      setRoutineFormError(errorMessage(e));
    } finally {
      endMutation(mutation);
    }
  }

  return { open: openRoutinesView, close: closeRoutinesView, isOpen: isRoutinesViewOpen, refresh: refreshRoutinesView, escape: routinesViewEscape,
    back: backToRoutinesList, select: selectRoutine, create: startRoutineCreate, updateButton: updateRoutinesButton,
    save: saveRoutine, run: runRoutineNow, delete: deleteRoutine, get invocations() { return routineInvocations as readonly RoutineInvocation[]; },
    dispose() { lifetime.abort(); closeRoutinesView(); disposed = true; routineModelCatalogs.clear(); routineHarnessCatalogs.clear(); },
  };
}
