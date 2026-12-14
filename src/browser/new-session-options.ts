import { escapeHtml } from '../core/helper-format';
import { AGY_THINKING_LEVEL_NAMES } from '../core/helper-models';
import { record } from '../core/helper-values';
import type { CatalogModel } from '../core/session-api';
import { errorMessage, responseError, type ApiRequest } from './api-client';
import { sameDirectoryHost } from './directory-catalog';
import type { DirectoryHost } from './directory-catalog';
import { catalogModelSelector, modelHiddenNote } from './model-catalog';
import { PERSISTENT_THINKING_HINT, PERSISTENT_THINKING_LABEL } from './thinking-selector';

export const NS_THINKING_LABELS: Readonly<Record<string, string>> = Object.freeze({
  off: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium',
  high: 'High', xhigh: 'Extra high', max: 'Maximum', persistent: PERSISTENT_THINKING_LABEL,
});
// Harnesses without a model catalog get the fixed ladder; persistent needs one.
const FIXED_THINKING_LEVELS = Object.keys(NS_THINKING_LABELS).filter(level => level !== 'persistent');
const thinkingLabel = (level: string) => Object.hasOwn(NS_THINKING_LABELS, level) ? NS_THINKING_LABELS[level] : level;

/** Per-harness launch preferences and their rendered thinking choices. */
export function createNewSessionPreferences(options: {
  thinking: HTMLSelectElement;
  hiddenNote: HTMLElement | null;
  thinkingNote: HTMLElement | null;
  rows: () => readonly Readonly<CatalogModel>[];
  read: (key: string) => string | null;
  write: (key: string, value: string) => void;
  rendered: () => void;
}) {
  let harness = 'pi', model = '', thinking = '', thinkingNote = '';
  function preference(kind: string): string {
    return options.read(`pi-dish-new-${kind}:${harness}`)
      || (harness === 'pi' ? options.read(`pi-dish-new-${kind}`) : '') || '';
  }
  function persist(kind: string, value: string): void {
    options.write(`pi-dish-new-${kind}:${harness}`, value);
    if (harness === 'pi') options.write(`pi-dish-new-${kind}`, value);
  }
  function restore(harnessId: string): void {
    harness = harnessId;
    model = preference('model');
    thinking = preference('thinking');
  }
  function syncThinking(): void {
    const selected = options.rows().find(row => catalogModelSelector(row) === model);
    let levels: readonly string[] = FIXED_THINKING_LEVELS;
    let disabled = selected?.reasoning === false;
    const unavailable = 'This model has no adjustable thinking level.';
    let note = disabled ? unavailable : '';
    if (harness === 'agy') {
      // The agy catalog lists ACP base models with their `thought_level`
      // ladder; without a model the union is what any session may pick. A
      // listed model without level variants (the Orchestrator models) has none.
      const catalogLevels = [...new Set(options.rows().flatMap(row => row.thinking || []))];
      levels = selected ? selected.thinking || []
        : catalogLevels.length ? catalogLevels : AGY_THINKING_LEVEL_NAMES;
      disabled = !!selected && levels.length === 0;
      note = !selected ? `Valid for Antigravity: ${levels.map(thinkingLabel).join(', ')}.`
        : disabled ? unavailable : '';
    } else if (harness === 'omp') {
      levels = selected?.thinking || [];
      disabled = !selected || levels.length === 0;
      note = !selected ? 'Choose a model first' : disabled ? unavailable : '';
    }
    options.thinking.innerHTML = '<option value="">(default)</option>' + levels.map(level =>
      `<option value="${escapeHtml(level)}">${escapeHtml(thinkingLabel(level))}</option>`).join('');
    if (!levels.includes(thinking)) { thinking = ''; persist('thinking', ''); }
    options.thinking.disabled = disabled;
    options.thinking.value = disabled ? '' : thinking;
    thinkingNote = note;
    showThinkingNote();
  }
  function showThinkingNote(): void {
    if (!options.thinkingNote) return;
    options.thinkingNote.textContent = thinkingNote
      || (options.thinking.value === 'persistent' ? PERSISTENT_THINKING_HINT : '');
  }
  function render(): void {
    const rows = options.rows(), enabled = rows.filter(row => row.enabled !== false);
    if (options.hiddenNote) options.hiddenNote.textContent = modelHiddenNote(rows.length - enabled.length);
    syncThinking();
    options.rendered();
  }
  return { restore, render, syncThinking,
    // A saved model the catalog no longer lists stays persisted but is never
    // submitted — submission reads selectedModel, not the raw preference.
    selectedModel() { return model && options.rows().some(row => row.enabled !== false && catalogModelSelector(row) === model) ? model : ''; },
    selectModel(value: string) { model = value || ''; persist('model', model); syncThinking(); },
    selectThinking(value: string) { thinking = value || ''; persist('thinking', thinking); showThinkingNote(); },
  };
}

export interface HarnessConfigPreview {
  readonly cwd: string;
  readonly defaultModel: string;
  readonly defaultThinkingLevel: string;
  readonly modelRoles: Readonly<Record<string, string>>;
}
export interface NewSessionConfigScope {
  readonly host: Readonly<DirectoryHost>;
  readonly harnessId: string;
  readonly cwd: string;
  readonly view: number;
}
export function decodeHarnessConfigPreview(value: unknown, cwd: string): HarnessConfigPreview {
  if (!record(value)) throw new Error('Invalid harness defaults');
  const roles = record(value.modelRoles) ? Object.fromEntries(Object.entries(value.modelRoles)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {};
  return { cwd, defaultModel: typeof value.defaultModel === 'string' ? value.defaultModel : '',
    defaultThinkingLevel: typeof value.defaultThinkingLevel === 'string' ? value.defaultThinkingLevel : '',
    modelRoles: roles };
}
/** Defaults and edit actions retain the takeover, endpoint, harness and cwd. */
export function createNewSessionConfigPreview(options: {
  wrap: HTMLElement;
  values: HTMLElement;
  roles: HTMLElement | null;
  buttons: readonly HTMLElement[];
  scope: () => NewSessionConfigScope | null;
  request: ApiRequest;
  roleSummary: (roles: Readonly<Record<string, string>>) => string;
}) {
  let sequence = 0;
  let config: HarnessConfigPreview | null = null;
  let owner: NewSessionConfigScope | null = null;
  function current(target: NewSessionConfigScope | null): boolean {
    const now = options.scope();
    return !!target && !!now && target.view === now.view && target.cwd === now.cwd
      && target.harnessId === now.harnessId && sameDirectoryHost(target.host, now.host);
  }
  function retire(): void {
    sequence++;
    config = null;
    owner = null;
    // Keep the readout geometry stable until the next actual load. A cwd
    // blur can happen between pointer-down and pointer-up on the spawn button.
  }
  async function load(cwd?: string): Promise<void> {
    retire();
    const now = options.scope();
    if (!now || now.harnessId !== 'omp') { options.wrap.style.display = 'none'; return; }
    const target = Object.freeze({ ...now, cwd: cwd ?? now.cwd, host: Object.freeze({ ...now.host }) });
    const version = sequence;
    const owns = () => version === sequence && current(target);
    options.wrap.style.display = '';
    options.values.textContent = 'Loading…';
    for (const button of options.buttons) button.style.display = 'none';
    if (options.roles) options.roles.textContent = '';
    try {
      const params = target.cwd ? `?cwd=${encodeURIComponent(target.cwd)}` : '';
      const response = await options.request(target.host, '/api/harnesses/omp/config' + params);
      if (!owns()) return;
      const data: unknown = await response.json();
      if (!owns()) return;
      if (!response.ok) throw new Error(responseError(response, data));
      config = decodeHarnessConfigPreview(data, target.cwd);
      owner = target;
      options.values.textContent = `Model: ${config.defaultModel || 'auto-select'} · Thinking: ${config.defaultThinkingLevel || 'host default'}`;
      if (options.roles) options.roles.textContent = 'Roles: ' + options.roleSummary(config.modelRoles);
      for (const button of options.buttons) button.style.display = '';
    } catch (error) {
      if (!owns()) return;
      config = null;
      owner = null;
      options.values.textContent = `Defaults unavailable: ${errorMessage(error)}`;
    }
  }
  return { load, retire, get config() { return current(owner) ? config : null; } };
}
