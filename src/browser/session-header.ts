import { shortModelName } from './helper-usage';
import { harnessBadgeInnerHtml } from './sidebar-render';
import { cacheExpiryPresentation, contextClass, formatTokens } from './helper-format';
import { harnessBadgeInfo, sessionSupports } from './helper-identity';
import type { SessionState, SessionEntry } from './session-state';
export function createSessionHeader(options: {
  document: Document; sessionState: SessionState; multi: () => boolean; host: (id: string | null | undefined) => unknown;
  down: (id: string | null | undefined) => boolean; color: (id: string | null | undefined) => string; label: (id: string | null | undefined) => string;
  settings: (session: SessionEntry) => boolean; ensureHarness: (host: string | null) => void; controls: () => void;
}) {
const { document, sessionState } = options; let disposed = false;
/** The selected session's harness version notice (an extension UI status), shown as ⚠ on the chip. */
let versionNotice = '';
const element = (id: string) => document.getElementById(id)!;
function setModelChipLabel(btn: HTMLElement, model: string | null | undefined, suffix: string) {
  const full = model || '';
  btn.title = full ? `${full} — change model` : 'Change model';
  btn.textContent = full + suffix;
  // scrollWidth is 0 while the header is hidden; then the full ref stands
  // and the next header update (the view is visible by then) trims it.
  if (btn.clientWidth && btn.scrollWidth > btn.clientWidth) {
    const short = shortModelName(full);
    if (short !== full) btn.textContent = short + suffix;
  }
}

function updateCacheExpiry() {
  const cacheEl = element('sessionCache');
  const presentation = cacheExpiryPresentation(sessionState.currentSession?.cacheExpiry);
  cacheEl.style.display = presentation ? '' : 'none';
  cacheEl.textContent = presentation?.compact || '';
  cacheEl.title = presentation ? `Session stats — ${presentation.detail}` : 'Session stats';
  cacheEl.setAttribute('aria-label', presentation ? `Session stats — ${presentation.detail}` : 'Session stats');
  cacheEl.className = 'tool-btn tool-cache' + (presentation?.severity ? ` ${presentation.severity}` : '');
}

function updateSessionHeader() {
  if (disposed || !sessionState.currentSession) return;
  const current = sessionState.currentSession;

  element('sessionName').textContent = current.name || 'Unnamed';
  const hostEl = element('sessionHost');
  if (hostEl) {
    const showHost = options.multi() && !!options.host(current.host);
    hostEl.style.display = showHost ? '' : 'none';
    hostEl.className = 'badge host-badge' + (options.down(current.host) ? ' offline' : '');
    // Same color the sidebar gave this host; the dot is a ::before, so the
    // badge stays a textContent write.
    hostEl.style.setProperty('--host-color', showHost ? options.color(current.host) : '');
    hostEl.textContent = showHost ? options.label(current.host) : '';
  }
  const harnessEl = element('sessionHarness');
  const showHarness = (current.harnessId && current.harnessId !== 'pi') || versionNotice;
  harnessEl.style.display = showHarness ? '' : 'none';
  if (showHarness) {
    const info = harnessBadgeInfo(current.harnessId, current.harnessLabel);
    const title = current.harnessLabel || info.label;
    options.ensureHarness(current.host || null);
    // Clickable only where the host reports a settings view for this harness.
    const configurable = options.settings(current);
    harnessEl.className = `badge harness-badge harness-badge-${current.harnessId}`
      + (configurable ? ' clickable' : '');
    harnessEl.title = (configurable ? `${title} settings: agents and models` : `${title} harness`) + (versionNotice ? `\n⚠ ${versionNotice}` : '');
    harnessEl.setAttribute('aria-label', configurable ? `${title} settings` : `${title} harness`);
    if (configurable) harnessEl.setAttribute('role', 'button');
    else harnessEl.removeAttribute('role');
    // bots.syncHeader re-applies a bot chat's menu after this update.
    delete harnessEl.dataset.botMenu;
    for (const name of ['tabindex', 'aria-haspopup', 'aria-expanded']) harnessEl.removeAttribute(name);
    // Icon only in the header — the label span is CSS-hidden here, the name
    // lives in the tooltip. Sidebar rows show the full badge.
    harnessEl.innerHTML = harnessBadgeInnerHtml(info);
    if (versionNotice) {
      const warn = document.createElement('span');
      warn.className = 'harness-version-warn';
      warn.textContent = '⚠';
      warn.title = versionNotice;
      warn.setAttribute('role', 'img');
      warn.setAttribute('aria-label', versionNotice);
      harnessEl.append(warn);
    }
  } else {
    harnessEl.textContent = '';
  }
  // The mobile control panel's tree row still follows harness support.
  const privateEl = element('sessionPrivate');
  if (privateEl) {
    const isPrivate = !!current.private;
    privateEl.style.display = isPrivate ? '' : 'none';
    privateEl.textContent = isPrivate ? 'private' : '';
    privateEl.title = 'Private session — hidden until the PIN is entered; stored outside backed-up session folders';
    privateEl.setAttribute('aria-label', isPrivate ? 'Private session' : '');
  }
  const cpTree = element('cpTreeRow');
  if (cpTree) cpTree.style.display = sessionSupports(current, 'tree') ? '' : 'none';
  // Phone parity for the header badge: same modal from the control panel.
  const cpHarness = element('cpHarnessRow');
  if (cpHarness) cpHarness.style.display = options.settings(current) ? '' : 'none';
  element('btnExport').style.display = sessionSupports(current, 'export') ? '' : 'none';

  const nameEl = element('sessionName');
  const canRename = !!current.isActive && sessionSupports(current, 'rename');
  nameEl.classList.toggle('editable-name', canRename);
  nameEl.title = canRename ? 'Click to rename' : '';

  const modelBtn = element('sessionModel');
  const canSetModel = current.isActive && sessionSupports(current, 'setModel');
  setModelChipLabel(modelBtn, current.model, canSetModel ? ' ▾' : '');
  modelBtn.style.cursor = canSetModel ? 'pointer' : 'default';

  // One readout, in the composer field: percent only (its slot is fixed
  // width), with the token count in the tooltip.
  const contextPercent = current.contextPercent ?? 0;
  const ctxClass = contextClass(contextPercent);
  const contextEl = element('sessionContext');
  contextEl.textContent = `${contextPercent}%`;
  contextEl.className = 'tool-btn tool-ctx' + (ctxClass ? ` ${ctxClass}` : '');
  contextEl.title = current.contextTokens
    ? `Session stats — ${formatTokens(current.contextTokens)} tokens of context`
    : 'Session stats';
  updateFastMode();
  updateCacheExpiry();

  options.controls();

  const cwdChip = element('sessionCwdChip');
  if (cwdChip) {
    const cwd = current.cwd || '';
    cwdChip.style.display = cwd ? '' : 'none';
    cwdChip.textContent = cwd ? (cwd.split('/').filter(Boolean).pop() || cwd) : '';
    cwdChip.title = cwd ? `${cwd} — session stats` : 'Session stats';
  }
}

/** The composer's fast-mode bolt: filled when priority or ultrafast tier is engaged. */
function updateFastMode() {
  const current = sessionState.currentSession;
  const fastEl = element('sessionFast');
  if (!current || !fastEl) return;
  const fast = current.fastMode;
  // Eligibility lives in the state, not the capability: a model with no
  // fast tier keeps the bolt hidden instead of showing a dead toggle.
  const show = !!current.isActive && sessionSupports(current, 'fastMode') && !!fast?.available;
  const mode = show && fast ? fast.mode : 'off';
  const enabled = mode !== 'off';
  const ultra = mode === 'ultrafast';
  fastEl.style.display = show ? '' : 'none';
  fastEl.classList.toggle('on', enabled);
  fastEl.classList.toggle('ultra', ultra);
  fastEl.setAttribute('aria-pressed', enabled ? 'true' : 'false');
  const state = !enabled ? 'Fast mode off'
    : ultra
      ? (fast!.active ? 'Ultrafast mode on — ultrafast service tier' : 'Ultrafast mode on — tier not currently applied')
      : (fast!.active ? 'Fast mode on — priority service tier' : 'Fast mode on — tier not currently applied');
  const next = !enabled ? 'enable'
    : !ultra && fast?.ultrafastAvailable ? 'switch to ultrafast'
      : 'disable';
  fastEl.title = `${state} (click to ${next})`;
  fastEl.setAttribute('aria-label', fastEl.title);
}

const lifetime = new AbortController();
let cacheExpiryTimer: ReturnType<typeof setInterval> | undefined;
function syncCacheExpiryTimer() {
  clearInterval(cacheExpiryTimer);
  cacheExpiryTimer = undefined;
  if (disposed || document.hidden) return;
  cacheExpiryTimer = setInterval(() => { if (!disposed && !document.hidden) updateCacheExpiry(); }, 15_000);
}
document.addEventListener('visibilitychange', () => {
  if (disposed) return;
  if (document.hidden) { clearInterval(cacheExpiryTimer); cacheExpiryTimer = undefined; return; }
  updateCacheExpiry();
  syncCacheExpiryTimer();
}, { signal: lifetime.signal });
syncCacheExpiryTimer();
return { update: updateSessionHeader, label: setModelChipLabel,
  notice(text: string) { if (text === versionNotice) return; versionNotice = text; updateSessionHeader(); },
  dispose() { disposed = true; lifetime.abort(); clearInterval(cacheExpiryTimer); cacheExpiryTimer = undefined; } };
}
