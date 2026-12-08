import type { SessionEntry } from './session-state';
import type { HelperHost } from '../core/helper-types';
import type { SessionFamily, WorkspaceNode } from './shared-helper-types';
import type { PendingSessionSpawn } from './session-spawns';
import { escapeHtml } from '../core/helper-format';
import { countLabel, cacheExpiryPresentation, contextClass, formatTokens, formatRelativeTime, shortCwd } from './helper-format';
import { shortModelName } from './helper-usage';
import { sessionKey, sessionRefKey, sessionSupports, harnessBadgeInfo, hostDisplayLabel, sortHostSections, hostSectionKey } from './helper-identity';
import { buildSessionFamilies, flattenSessionFamilies, partitionPinnedFamilies, groupSessionsByDate, buildWorkspaceTree, collectTreeSessions } from './helper-sessions';
import { parseSessionQuery, positiveQueryTokens, highlightTokens, queryAsksForAutomation, isAutomationSession, applyHostTerms, evaluateSessionQuery, scoreSessionMatch } from '../core/helper-query';
import { hibernationSummary } from './hibernation';
import { botClosedKey, botCollapseKey, buildBotSessionTree, type BotSessionTree, type BotTreeNode, type SidebarBot } from './bots';
import type { CuSeatSessionContext, CuSessionListCue } from './cu-viewer-data';
export interface SidebarHost extends HelperHost { state: string; key: string; color: string; dot: string; hasCache: boolean }
export interface SidebarRenderOptions {
  active: readonly SessionEntry[]; previous: readonly SessionEntry[]; selected: SessionEntry | null;
  tab: string; view: string; query: string; queriedFor: string; scope: string; indexing: boolean;
  contextMetric: string; pending: readonly (readonly [string, PendingSessionSpawn])[]; selectedSpawn: string | null;
  expanded: ReadonlySet<string>; collapsed: ReadonlySet<string>; pinned: readonly string[]; roots: ReadonlyMap<string, string>;
  closeConfirm: string | null; closeBusy: string | null; multiHost: boolean; hosts: readonly SidebarHost[];
  /** The registry's bots, and the one whose retire button waits for its second tap. */
  bots: readonly SidebarBot[]; botRetireArmed: string | null;
  /** The host id where `bots` live (the bots-capable host); inferred from `hosts` when omitted. */
  botsHostId?: string | null;
  /** Legacy fallback when a caller assumes bots live on `self` and omits `botsHostId`. */
  selfHostId?: string | null;
  unread: (row: SessionEntry) => boolean; hostChip: (id?: string | null) => string;
  /** Session-scoped or host-level computer-use seat cue while the host's seat is held. */
  cuSeat?: (hostId?: string | null, context?: CuSeatSessionContext) => CuSessionListCue | null;
  /** Open reviews from hosts reporting `reviewInboxV1`, shown as child rows under their owning session or bot. */
  reviews?: readonly SidebarReview[];
  renderLimit?: number;
  hostRenderLimits?: ReadonlyMap<string, number>;
  revealKey?: string | null;
}
/** An open review as its owner's child row shows it; `openable` is false when this browser lacks a feature it requires. */
export interface SidebarReview {
  readonly hostId: string | null; readonly sessionId: string; readonly reviewId: string;
  readonly title: string; readonly blocked: boolean; readonly openable: boolean;
}
export interface SidebarProjection {
  readonly layout: string;
  readonly rows: readonly { key: string; html: string }[];
  readonly count: number;
  readonly mode?: string;
  readonly visibleHostIds?: readonly (string | null)[];
  readonly hasMore?: boolean;
  readonly html: string;
}
export const INITIAL_HOST_RENDER_LIMIT = 20;
export const sidebarMode = (tab: string, view: string, query: string, scope: string) => `${tab}\0${view}\0${query}\0${scope}`;
const MAX_VISUAL_INDENT_DEPTH = 3;
interface RowOptions {
  familyNode?: SessionFamily<SessionEntry>; familyRootKey?: string; familyDepth?: number; visualDepth?: number; familyPinned?: boolean;
  pinnedRow?: boolean; showCwd?: boolean; showHost?: boolean; bridge?: boolean; botActions?: string;
  botToggle?: string; forceLeaf?: boolean; statusOverride?: readonly SessionEntry[]; timeOverride?: number; pinnable?: boolean; nameChip?: string;
}
interface FamilyOptions { pinnedFamily?: boolean; showCwd?: boolean; forceLeaf?: boolean; baseDepth?: number; pinnable?: boolean }
export function harnessBadgeInnerHtml(info: ReturnType<typeof harnessBadgeInfo>) {
  const icon = info.icon
    ? `<img class="harness-badge-icon" src="${escapeHtml(info.icon)}" alt="">`
    : '<span class="harness-badge-icon harness-badge-icon-fallback" aria-hidden="true">◆</span>';
  return icon + `<span class="harness-badge-label">${escapeHtml(info.label)}</span>`;
}

export function renderHarnessBadge(harnessId?: string | null, harnessLabel?: string | null) {
  const id = harnessId || 'pi';
  const info = harnessBadgeInfo(id, harnessLabel);
  const title = harnessLabel || info.label;
  return `<span class="harness-badge harness-badge-${escapeHtml(id)}" title="${escapeHtml(title)} harness" aria-label="${escapeHtml(title)} harness">${harnessBadgeInnerHtml(info)}</span>`;
}

/** An unchanged fingerprint reuses the previous projection verbatim. */
export interface SidebarProjectionMemo {
  fingerprint?: readonly unknown[] | null;
  projection?: SidebarProjection | null;
}

export function renderSidebar(options: SidebarRenderOptions, memo?: SidebarProjectionMemo): SidebarProjection {
  if (!memo) return buildSidebar(options);
  const fingerprint = sidebarFingerprint(options);
  if (memo.projection && memo.fingerprint && sameFingerprint(memo.fingerprint, fingerprint)) return memo.projection;
  const projection = buildSidebar(options);
  memo.fingerprint = fingerprint;
  memo.projection = projection;
  return projection;
}

/** Clocks are bucketed at each label's switch boundary so polls inside a bucket hit the memo. */
function sidebarFingerprint(options: SidebarRenderOptions): readonly unknown[] {
  const now = Date.now();
  const parts: unknown[] = [
    options.tab, options.view, options.query, options.queriedFor, options.scope,
    options.indexing ? 1 : 0, options.contextMetric, options.multiHost ? 1 : 0,
    options.selected ? sessionRefKey(options.selected) : null,
    options.selectedSpawn, options.closeConfirm, options.closeBusy, options.botRetireArmed,
    options.botsHostId ?? null, options.selfHostId ?? null, options.renderLimit ?? Infinity, options.revealKey ?? null,
    JSON.stringify(options.bots), JSON.stringify(options.reviews ?? []), new Date(now).setHours(0, 0, 0, 0),
  ];
  parts.push(options.hostRenderLimits?.size ?? 0);
  if (options.hostRenderLimits?.size) for (const [key, limit] of [...options.hostRenderLimits.entries()].sort((a, b) => a[0].localeCompare(b[0]))) parts.push(key, limit);
  parts.push(options.pending.length);
  for (const [id, spawn] of options.pending) parts.push(id, spawn.cwd, spawn.harness, spawn.harnessLabel, spawn.target ? 1 : 0, spawn.host);
  parts.push(options.pinned.length);
  for (const key of options.pinned) parts.push(key);
  for (const set of [options.expanded, options.collapsed]) {
    parts.push(set.size);
    for (const key of set) parts.push(key);
  }
  parts.push(options.roots.size);
  for (const [key, value] of options.roots) parts.push(key, value);
  parts.push(options.hosts.length);
  const chipHosts = new Set<string | null>();
  for (const host of options.hosts) {
    parts.push(host.key, host.hostId, host.self ? 1 : 0, host.label, host.name, host.base, host.state, host.color, host.dot, host.hasCache ? 1 : 0);
    chipHosts.add(host.hostId || null);
  }
  for (const list of [options.active, options.previous]) for (const session of list) chipHosts.add(session.host || null);
  for (const [, spawn] of options.pending) chipHosts.add(spawn.host || null);
  // The chip's formatted output and host-level CU seat cue are render inputs.
  const cueHosts = new Set<string | null>();
  for (const host of chipHosts) {
    parts.push(host, options.hostChip(host));
    cueHosts.add(host || options.selfHostId || null);
  }
  if (options.cuSeat) {
    for (const host of cueHosts) {
      const cue = options.cuSeat(host);
      parts.push(host, cue ? `${cue.state}\0${cue.tone}\0${cue.label}\0${cue.title}` : '');
    }
  }
  const rowCueCache = new Map<string, string>();
  for (const list of [options.active, options.previous]) {
    parts.push(list.length);
    for (const session of list) {
      let rowCueKey = '';
      if (options.cuSeat) {
        const cueHost = session.host || options.selfHostId || null;
        const ownerId = session.cuOwnerId ?? null, lost = session.cuDesktopAccessLost === true, checking = session.cuDesktopChecking === true;
        const cacheKey = `${cueHost ?? ''}\0${ownerId ?? ''}\0${lost ? 1 : 0}\0${checking ? 1 : 0}`;
        rowCueKey = rowCueCache.get(cacheKey) ?? (() => {
          const cue = options.cuSeat!(cueHost, { cuOwnerId: ownerId, desktopAccessLost: lost, desktopChecking: checking, sessionScoped: true });
          const val = cue ? `${cue.state}\0${cue.tone}\0${cue.owner ?? ''}\0${cue.label}\0${cue.title}` : '';
          rowCueCache.set(cacheKey, val);
          return val;
        })();
      }
      parts.push(
        session.id, session.host, session.hostLabel, session.name, session.model,
        session.harnessId, session.harnessLabel, session.thinkingLevel,
        session.isActive ? 1 : 0, session.subagentLive ? 1 : 0, session.turnInProgress ? 1 : 0,
        session.askPending ? 1 : 0, session.compacting ? 1 : 0,
        sessionSupports(session, 'close') ? 1 : 0, session.closeMode,
        session.contextPercent, session.contextTokens, session.cwd, session.routine, session.routineId,
        session.private ? 1 : 0,
        session.cuOwnerId ?? '', session.cuDesktopAccessLost ? 1 : 0, session.cuDesktopChecking ? 1 : 0,
        rowCueKey,
        session.parentId, session.parentSource, session.familyParentId, session.searchScore,
        session.searchSnippet, session.lastActivity, relativeTimeFingerprint(session.lastActivity, now),
        cacheExpiryFingerprint(session.cacheExpiry, now), options.unread(session) ? 1 : 0,
        session.hibernation?.reason, relativeTimeFingerprint(session.hibernation?.hibernatedAt, now),
      );
    }
  }
  return parts;
}

function sameFingerprint(previous: readonly unknown[], next: readonly unknown[]): boolean {
  if (previous.length !== next.length) return false;
  for (let index = 0; index < previous.length; index++) if (!Object.is(previous[index], next[index])) return false;
  return true;
}

const parsedTimestampMs = new Map<string, number>();
function parseTimestampMs(ts: SessionEntry['lastActivity']): number {
  if (typeof ts === 'number') return ts;
  if (typeof ts !== 'string') return NaN;
  const cached = parsedTimestampMs.get(ts);
  if (cached !== undefined) return cached;
  const parsed = Date.parse(ts);
  if (parsedTimestampMs.size >= 4096) parsedTimestampMs.clear();
  parsedTimestampMs.set(ts, parsed);
  return parsed;
}

function relativeTimeFingerprint(ts: SessionEntry['lastActivity'], now: number): string {
  if (!ts) return '';
  const seconds = Math.floor(Math.max(0, now - parseTimestampMs(ts)) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `m${minutes}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `h${hours}`;
  const days = Math.floor(hours / 24);
  // Past a week the label is a fixed date.
  return days < 7 ? `d${days}` : 'dated';
}

function cacheExpiryFingerprint(expiry: SessionEntry['cacheExpiry'], now: number): string {
  if (!expiry) return '';
  const remaining = expiry.expiresAt - now;
  if (remaining <= 0) return `cold|${expiry.retention}`;
  return `${expiry.basis || ''}|${expiry.retention}|${Math.ceil(remaining / 60_000)}`;
}

function buildSidebar(options: SidebarRenderOptions): SidebarProjection {
  const canonical = (key: string) => options.roots.get(key) || key;
  const hostIsDown = (host: SidebarHost) => host.state === 'blocked' || host.state === 'backoff';
  const selectedKey = options.selected ? sessionRefKey(options.selected) : null;
  const parsedQuery = parseSessionQuery(options.query), queryTokens = positiveQueryTokens(parsedQuery);
  const pinnedRoots = new Set(options.pinned.map(canonical));
  const downHosts = new Set(options.hosts.filter(hostIsDown).map(host => host.hostId || null));
  const badges = new Map<string, string>(), hostChips = new Map<string | null, string>();
  const rows: { key: string; html: string }[] = [], occurrences = new Map<string, number>();
  const visibleHostSet = new Set<string | null>();
  // Owner keys normalise the self host and case on both sides, so a peer's rows and local rows match alike.
  const ownerKey = (hostId: string | null | undefined, sessionId: string) => `${(hostId || options.selfHostId || '').toLowerCase()}\0${sessionId}`;
  const reviewsByOwner = new Map<string, SidebarReview[]>();
  for (const review of options.reviews ?? []) {
    const key = ownerKey(review.hostId, review.sessionId);
    const list = reviewsByOwner.get(key);
    if (list) list.push(review); else reviewsByOwner.set(key, [review]);
  }
  function reviewChipHtml(count: number): string {
    return count ? `<span class="review-count-chip" title="${countLabel(count, 'review')} waiting">◆ ${count}</span>` : '';
  }
  /** Leaf rows (never `.session-item`), one level deeper than their owner. */
  function reviewRowsHtml(hostId: string | null | undefined, sessionId: string, depth: number): string {
    return (reviewsByOwner.get(ownerKey(hostId, sessionId)) ?? []).map(review => {
      const host = review.hostId || options.selfHostId || '';
      const badge = depth > MAX_VISUAL_INDENT_DEPTH ? `<span class="session-depth-badge" title="Nesting depth ${depth}">L${depth}</span>` : '';
      const note = review.openable ? '' : '<span class="sidebar-review-note">Reload pi-dish to open</span>';
      return `<div class="sidebar-review-row${review.blocked ? ' blocked' : ''}${review.openable ? '' : ' stale'}" role="button" tabindex="0"`
        + ` data-review-host="${escapeHtml(host)}" data-review-session="${escapeHtml(review.sessionId)}" data-review-id="${escapeHtml(review.reviewId)}"`
        + ` title="${escapeHtml(`Review waiting: ${review.title}`)}">${badge}<span class="sidebar-review-icon" aria-hidden="true">◆</span>`
        + `<span class="sidebar-review-title">${escapeHtml(review.title)}</span>${note}</div>`;
    }).join('');
  }
function renderSessionItem(session: SessionEntry, opts: RowOptions = {}) {
  const contextPercent = session.contextPercent ?? 0;
  const ctxClass = contextClass(contextPercent);
  const key = sessionRefKey(session);
  const activeClass = selectedKey === key ? 'active' : '';
  // Live subagents have no bridge (isActive false) but aren't history.
  const inactiveClass = session.isActive || session.subagentLive ? '' : 'inactive';
  const familyNode = opts.familyNode || null;
  const hasChildren = !!familyNode?.children?.length;
  const familyExpanded = hasChildren && options.expanded.has(key);
  const statusSessions = opts.statusOverride ?? (hasChildren && !familyExpanded
    ? flattenSessionFamilies(familyNode ? [familyNode] : []) : [session]);
  // One dot, best signal wins: asking > working > unread > live > live subagent.
  // Collapsed parents aggregate descendants so hidden children stay visible.
  let liveDot = '';
  if (statusSessions.some(s => s.askPending)) {
    liveDot = '<span class="session-item-status asking" title="Waiting for an answer to a question">?</span>';
  } else if (statusSessions.some(s => s.compacting || s.turnInProgress)) {
    liveDot = '<span class="session-item-status working" title="Session family working"></span>';
  } else if (statusSessions.some(options.unread)) {
    liveDot = '<span class="session-item-status unread" title="New activity in session family"></span>';
  } else if (options.tab === 'all' && statusSessions.some(s => s.isActive)) {
    liveDot = '<span class="live-dot" title="Active session family"></span>';
  } else if (statusSessions.some(s => s.subagentLive)) {
    // Static dot: the session is loaded in its parent, not necessarily mid-turn.
    liveDot = '<span class="live-dot" title="Subagent still loaded in its parent session"></span>';
  }
  const displayName = session.name || 'Unnamed';
  // Colour always comes from the percent; that's the warning.
  const ctxText = options.contextMetric === 'tokens' && session.contextTokens
    ? `${formatTokens(session.contextTokens)} tok`
    : `${contextPercent}%`;
  const ctxTitle = session.contextTokens
    ? `${contextPercent}% of context · ${formatTokens(session.contextTokens)} tokens`
    : `${contextPercent}% of context`;
  const cache = cacheExpiryPresentation(session.cacheExpiry);
  const cacheHtml = cache
    ? `<span class="session-item-cache${cache.severity ? ` ${cache.severity}` : ''}" title="${escapeHtml(cache.detail)}" aria-label="${escapeHtml(cache.detail)}">${escapeHtml(cache.compact)}</span>`
    : '';
  const timeAgo = formatRelativeTime(opts.timeOverride !== undefined ? opts.timeOverride : hasChildren ? familyNode!.activity : session.lastActivity);
  const canonicalRootKey = canonical(opts.familyRootKey || key);
  const isPinned = opts.familyPinned ?? pinnedRoots.has(canonicalRootKey);
  const canPin = opts.pinnable !== false && session.harnessId !== 'bot';
  const pinBtn = canPin
    ? `<button class="session-pin-btn${isPinned ? ' pinned' : ''}" title="${isPinned ? 'Unpin family' : 'Pin family to top'}">📌</button>`
    : '';
  const familyToggle = opts.botToggle !== undefined ? opts.botToggle
    : opts.bridge
      ? '<span class="session-family-leaf session-bridge-marker" aria-hidden="true">↳</span>'
      : hasChildren
        ? `<button class="session-family-toggle" data-family-id="${escapeHtml(session.id)}" aria-expanded="${familyExpanded}" aria-label="${familyExpanded ? 'Collapse' : 'Show'} ${familyNode!.size - 1} child session${familyNode!.size === 2 ? '' : 's'}" title="${familyExpanded ? 'Collapse' : 'Show'} ${familyNode!.size - 1} child session${familyNode!.size === 2 ? '' : 's'}"><span>${familyExpanded ? '▾' : '▸'}</span><small>${familyNode!.size - 1}</small></button>`
        : (((opts.familyDepth || 0) > 0 || opts.forceLeaf) ? '<span class="session-family-leaf" aria-hidden="true">↳</span>' : '');
  const visualDepth = opts.visualDepth ?? opts.familyDepth ?? 0;
  const depthBadge = visualDepth > MAX_VISUAL_INDENT_DEPTH
    ? `<span class="session-depth-badge" title="Nesting depth ${visualDepth}">L${visualDepth}</span>`
    : '';
  // Read confirm/busy from options so a poll re-render keeps an armed confirm.
  const closeArmed = options.closeConfirm === key;
  const closeBusy = options.closeBusy === key;
  const detachClient = session.closeMode === 'client-only';
  const closeTitle = detachClient ? 'Detach client'
    : session.closeMode === 'owned-agent' ? 'Stop this agent and its children (transcript stays resumable)'
      : 'Close session (transcript stays resumable)';
  const closeBtn = session.isActive && sessionSupports(session, 'close')
    ? `<button class="session-close-btn${closeArmed ? ' confirm' : ''}" title="${closeArmed ? 'Tap again: ' : ''}${closeTitle}">${closeBusy ? '…' : closeArmed ? (detachClient ? 'detach?' : 'close?') : '✕'}</button>`
    : '';
  const badgeKey = JSON.stringify([session.harnessId, session.harnessLabel]);
  let harnessBadge = badges.get(badgeKey);
  if (harnessBadge === undefined) { harnessBadge = renderHarnessBadge(session.harnessId, session.harnessLabel); badges.set(badgeKey, harnessBadge); }
  const routineChip = session.routine
    ? `<span class="routine-chip" title="Started by the &quot;${escapeHtml(session.routine)}&quot; routine">⏱ ${escapeHtml(session.routine)}</span>`
    : '';
  const hibernationChip = session.hibernation
    ? `<span class="hibernation-chip" title="${escapeHtml(hibernationSummary(session.hibernation))}">hibernated</span>`
    : '';
  // Private rows reach the list only once the PIN unlocked their host; this chip is the only on-row signal.
  const privateChip = session.private
    ? '<span class="private-chip" title="Private session — hidden until the PIN is entered; stored outside backed-up session folders">private</span>'
    : '';
  // Session-scoped or host-level computer-use seat cue while the host's seat is held.
  const cuSeat = options.cuSeat?.(session.host || options.selfHostId || null, {
    cuOwnerId: session.cuOwnerId ?? null,
    desktopAccessLost: session.cuDesktopAccessLost === true,
    desktopChecking: session.cuDesktopChecking === true,
    sessionScoped: true,
  }) ?? null;
  const cuSeatOwnerAttr = cuSeat?.owner ? ` data-owner="${escapeHtml(cuSeat.owner)}"` : '';
  const cuSeatChip = cuSeat
    ? `<span class="cu-seat-cue" data-state="${escapeHtml(cuSeat.state)}" data-holder="${escapeHtml(cuSeat.holderKind)}" data-tone="${escapeHtml(cuSeat.tone)}"${cuSeatOwnerAttr} title="${escapeHtml(cuSeat.title)}" aria-label="${escapeHtml(cuSeat.title)}">${escapeHtml(cuSeat.label)}</span>`
    : '';
  const bridgeChip = opts.bridge
    ? '<span class="session-bridge-chip" title="Closed intermediate parent kept visible to anchor active descendants">closed</span>'
    : '';
  // Pinned rows get a drag handle; out-of-group and cross-cwd child rows get a cwd hint.
  const dragHandle = opts.pinnedRow ? '<span class="session-drag-handle" title="Drag to reorder">⠿</span>' : '';
  const cwdHint = (opts.pinnedRow || opts.showCwd) ? `<span class="session-item-cwd">${escapeHtml(shortCwd(session.cwd || '~'))}</span>` : '';
  // Out-of-group and cross-host child rows name their host; in the tree the group header does.
  let hostChip = '';
  if (opts.showHost ?? (opts.pinnedRow || opts.showCwd)) {
    const host = session.host || null;
    if (!hostChips.has(host)) hostChips.set(host, options.hostChip(host));
    hostChip = hostChips.get(host)!;
  }
  const staleHost = downHosts.has(session.host || null) ? ' stale-host' : '';
  const bridgeClass = opts.bridge ? ' session-item-bridge' : '';
  // Snippet explains content-only matches; only positive plain terms are highlighted.
  const snippetLine = session.searchSnippet
    ? `<div class="session-item-snippet">${highlightTokens(session.searchSnippet, queryTokens)}</div>`
    : '';
  const thinkingChip = session.thinkingLevel
    ? `<span class="session-item-thinking" title="Thinking level: ${escapeHtml(session.thinkingLevel)}">${escapeHtml(session.thinkingLevel)}</span>`
    : '';

  const html = `
    <div class="session-item ${activeClass} ${inactiveClass}${closeBusy ? ' closing' : ''}${staleHost}${bridgeClass}" data-id="${escapeHtml(session.id)}"${session.host ? ` data-host="${escapeHtml(session.host)}"` : ''}>
      <div class="session-item-header">
        ${dragHandle}${familyToggle}${depthBadge}${liveDot}<span class="session-item-name" title="${escapeHtml(session.id)}">${escapeHtml(displayName)}</span>${opts.nameChip || ''}
        <span class="session-item-time">${timeAgo}</span>
        ${opts.botActions || ''}${pinBtn}${closeBtn}
      </div>
      <div class="session-item-meta">
        <span class="session-item-model" title="${escapeHtml(session.model || '')}">${escapeHtml(shortModelName(session.model))}</span>
        ${thinkingChip}
        ${cacheHtml}<span class="session-item-context ${ctxClass}" title="${escapeHtml(ctxTitle)}">${escapeHtml(ctxText)}</span>
      </div>
      <div class="session-item-tags${hostChip ? ' with-host' : ''}">
        ${hostChip}${harnessBadge}${bridgeChip}${routineChip}${hibernationChip}${privateChip}${cuSeatChip}${cwdHint}
      </div>
      ${snippetLine}
    </div>
  `;
  const occurrence = occurrences.get(key) || 0;
  occurrences.set(key, occurrence + 1);
  const rowKey = JSON.stringify([key, occurrence]);
  rows.push({ key: rowKey, html });
  visibleHostSet.add(session.host || options.selfHostId || null);
  return `<template data-sidebar-row="${escapeHtml(rowKey)}"></template>${reviewRowsHtml(session.host, session.id, visualDepth + 1)}`;
}

function renderSessionFamily(node: SessionFamily<SessionEntry>, opts: FamilyOptions = {}, depth = 0, rootId = node.session.id,
  rootKey = sessionRefKey(node.session), parentSession: SessionEntry | null = null): string {
  const expanded = node.children.length > 0 && (node.bridge ? true : options.expanded.has(sessionRefKey(node.session)));
  const visualDepth = (opts.baseDepth ?? 0) + depth;
  const diffHost = depth > 0 && (node.session.host || null) !== (parentSession?.host || null);
  const diffCwd = depth > 0 && (node.session.cwd || '~') !== (parentSession?.cwd || '~');
  const row = renderSessionItem(node.session, {
    familyNode: node,
    // Avoids findSession's linear scan per row.
    familyRootKey: rootKey,
    familyDepth: depth,
    visualDepth,
    familyPinned: !!opts.pinnedFamily,
    pinnedRow: !!opts.pinnedFamily && depth === 0,
    showCwd: depth === 0 ? !!opts.showCwd : diffCwd,
    showHost: depth === 0 ? (!!opts.showCwd || !!opts.pinnedFamily) : diffHost,
    bridge: !!node.bridge,
    forceLeaf: !!opts.forceLeaf && depth === 0,
    pinnable: opts.pinnable,
  });
  const childrenClass = visualDepth + 1 > MAX_VISUAL_INDENT_DEPTH
    ? 'session-family-children depth-capped'
    : 'session-family-children';
  const children = expanded
    ? `<div class="${childrenClass}">${node.children.map(child =>
        renderSessionFamily(child, opts, depth + 1, rootId, rootKey, node.session)).join('')}</div>`
    : '';
  const classes = depth === 0 ? 'session-family session-family-root' : 'session-family session-family-child';
  const familyAttr = depth === 0 ? ` data-family-id="${escapeHtml(rootId)}" data-family-key="${escapeHtml(rootKey)}"` : '';
  return `<div class="${classes}"${familyAttr}>${row}${children}</div>`;
}

function renderPendingSessionItem(spawnId: string, spawn: PendingSessionSpawn) {
  const cwd = spawn.cwd || '~';
  const label = spawn.harnessLabel || 'Pi';
  const harnessBadge = renderHarnessBadge(spawn.harness, label);
  return `
    <div class="session-item starting${options.selectedSpawn === spawnId ? ' active' : ''}" data-spawn-id="${escapeHtml(spawnId)}">
      <div class="session-item-header">
        <span class="session-item-status working" title="Starting session"></span>
        <span class="session-item-name">Starting ${escapeHtml(label)}…</span>${harnessBadge}
        <span class="session-item-time">now</span>
      </div>
      <div class="session-item-meta">
        ${options.hostChip(spawn.host)}<span class="session-item-cwd" title="${escapeHtml(cwd)}">${escapeHtml(shortCwd(cwd))}</span>
        <span>${spawn.target ? 'tmux' : 'headless'}</span>
      </div>
    </div>
  `;
}

/** One status dot for a collapsed stopped-bot placeholder; mirrors renderSessionItem's priority. */
function aggregatedStatusDot(sessions: readonly SessionEntry[]): string {
  if (sessions.some(s => s.askPending)) {
    return '<span class="session-item-status asking" title="Waiting for an answer to a question">?</span>';
  }
  if (sessions.some(s => s.compacting || s.turnInProgress)) {
    return '<span class="session-item-status working" title="Bot family working"></span>';
  }
  if (sessions.some(options.unread)) {
    return '<span class="session-item-status unread" title="New activity in bot family"></span>';
  }
  if (options.tab === 'all' && sessions.some(s => s.isActive)) {
    return '<span class="live-dot" title="Active worker or sub-bot"></span>';
  }
  if (sessions.some(s => s.subagentLive)) {
    return '<span class="live-dot" title="Subagent still loaded in a worker"></span>';
  }
  return '';
}

/** Collapsed group headers (hosts, workspaces, date buckets) surface the highest-priority signal. */
function groupHeaderStatusDot(sessions: readonly SessionEntry[]): string {
  if (sessions.some(s => s.askPending)) {
    return '<span class="session-item-status asking" title="Waiting for an answer to a question">?</span>';
  }
  if (sessions.some(s => s.turnInProgress || s.compacting)) {
    return '<span class="session-item-status working" title="Agent working"></span>';
  }
  if (sessions.some(options.unread)) {
    return '<span class="session-item-status unread" title="New activity"></span>';
  }
  return '';
}

/** The Bots group: each bot under its parent, with its workers and sub-bots collapsible beneath it. */
function renderBotsSegment(tree: BotSessionTree, botsHostId: string | null) {
  function renderBotBranch(node: BotTreeNode): string {
    const { bot, depth, session } = node;
    const reviewCount = reviewsByOwner.get(ownerKey(session ? session.host : botsHostId, bot.sessionId))?.length ?? 0;
    const hasChildren = node.descendantCount > 0;
    const isCollapsed = hasChildren && options.collapsed.has(botCollapseKey(bot.id));
    const armed = options.botRetireArmed === bot.id;
    const actions = `<button class="bot-edit-btn" data-bot-id="${escapeHtml(bot.id)}" title="Edit ${escapeHtml(bot.name)}: name, identity, model, thinking and places">edit</button>`
      + `<button class="bot-retire-btn${armed ? ' confirm' : ''}" data-bot-id="${escapeHtml(bot.id)}" title="${armed ? 'Tap again: ' : ''}Retire ${escapeHtml(bot.name)}: archive it, stop it, and move its sub-bots up">${armed ? 'retire?' : 'retire'}</button>`;

    const summaryParts: string[] = [];
    if (node.activeWorkerCount) summaryParts.push(countLabel(node.activeWorkerCount, 'worker'));
    if (node.closedWorkerCount) summaryParts.push(countLabel(node.closedWorkerCount, 'closed worker'));
    if (node.subBotCount) summaryParts.push(countLabel(node.subBotCount, 'sub-bot'));
    const toggleLabel = `${isCollapsed ? 'Show' : 'Collapse'} ${summaryParts.join(', ')}`;
    const toggleHtml = hasChildren
      ? `<button type="button" class="session-family-toggle bot-tree-toggle" data-bot-toggle="${escapeHtml(bot.id)}" aria-expanded="${!isCollapsed}" aria-label="${escapeHtml(toggleLabel)}" title="${escapeHtml(toggleLabel)}"><span>${isCollapsed ? '▸' : '▾'}</span><small>${node.descendantCount}</small></button>`
      : undefined;

    const botIndent = Math.min(depth, MAX_VISUAL_INDENT_DEPTH) * 14;
    const row = session
      ? renderSessionItem(session, {
          familyDepth: depth,
          visualDepth: depth,
          botActions: actions,
          botToggle: toggleHtml,
          statusOverride: isCollapsed ? node.allSessions : undefined,
          timeOverride: isCollapsed && node.activity > 0 ? node.activity : undefined,
          pinnable: false,
          nameChip: reviewChipHtml(reviewCount),
        })
      : `<div class="bot-item bot-stopped">${toggleHtml ?? (depth ? '<span class="session-family-leaf" aria-hidden="true">↳</span>' : '')}${depth > MAX_VISUAL_INDENT_DEPTH ? `<span class="session-depth-badge" title="Nesting depth ${depth}">L${depth}</span>` : ''}${isCollapsed ? aggregatedStatusDot(node.allSessions) : ''}<span class="bot-item-name">${escapeHtml(bot.name)}</span>${reviewChipHtml(reviewCount)}<span class="bot-item-state">not running</span>${actions}</div>`
        + reviewRowsHtml(botsHostId, bot.sessionId, depth + 1);

    let childrenHtml = '';
    if (hasChildren && !isCollapsed) {
      const workerDepth = depth + 1;
      const workerIndent = Math.min(workerDepth, MAX_VISUAL_INDENT_DEPTH) * 14;
      const activeHtml = node.activeWorkers.map(worker =>
        `<div class="bot-worker-node" style="padding-left:${workerIndent}px">${renderSessionFamily(worker, { showCwd: true, forceLeaf: true, baseDepth: workerDepth, pinnable: false })}</div>`
      ).join('');
      let closedHtml = '';
      if (node.closedWorkers.length) {
        const closedExpanded = options.expanded.has(botClosedKey(bot.id));
        const closedLabel = countLabel(node.closedWorkerCount, 'closed worker');
        closedHtml = `<div class="bot-closed-workers" data-bot-closed-group="${escapeHtml(bot.id)}" style="padding-left:${workerIndent}px">`
          + `<button type="button" class="bot-closed-toggle" data-bot-closed="${escapeHtml(bot.id)}" aria-expanded="${closedExpanded}" title="${closedExpanded ? 'Hide' : 'Show'} ${escapeHtml(closedLabel)}">`
          + `<span class="bot-closed-chevron">${closedExpanded ? '▾' : '▸'}</span>`
          + `<span class="bot-closed-label">${escapeHtml(closedLabel)}</span>`
          + `</button></div>`;
        if (closedExpanded) {
          closedHtml += `<div class="bot-closed-list">${node.closedWorkers.map(worker =>
            `<div class="bot-worker-node bot-worker-closed" style="padding-left:${workerIndent}px">${renderSessionFamily(worker, { showCwd: true, forceLeaf: true, baseDepth: workerDepth, pinnable: false })}</div>`
          ).join('')}</div>`;
        }
      }
      const subBotsHtml = node.children.map(renderBotBranch).join('');
      childrenHtml = `<div class="bot-children" data-bot-children="${escapeHtml(bot.id)}">${activeHtml}${closedHtml}${subBotsHtml}</div>`;
    }
    return `<div class="bot-branch" data-bot-branch="${escapeHtml(bot.id)}"><div class="bot-node" data-bot-id="${escapeHtml(bot.id)}" style="padding-left:${botIndent}px">${row}</div>${childrenHtml}</div>`;
  }
  // Its own classes: the workspace tree's headers collapse and count as path groups.
  const botReviews = options.bots.reduce((sum, bot) => bot.status === 'retired' ? sum
    : sum + (reviewsByOwner.get(ownerKey(botsHostId, bot.sessionId))?.length ?? 0), 0);
  return `<div class="bots-segment">
    <div class="bots-header">
      <span class="bots-label">Bots</span><span class="bots-count">${tree.botCount}</span>${reviewChipHtml(botReviews)}
      <button class="bot-new-btn" title="Create a bot">+ New bot</button>
    </div>
    ${tree.roots.map(renderBotBranch).join('')}
  </div>`;
}

function renderSessions() {
  hostSectionsShown = null; // only the workspace view builds host sections
  const renderLimit = options.tab === 'all' && typeof options.renderLimit === 'number' && Number.isFinite(options.renderLimit)
    ? Math.max(1, Math.floor(options.renderLimit)) : Infinity;
  const targetKey = options.revealKey || selectedKey;
  let hasMore = false;
  const { active, previous } = options;
  // Live subagents belong on the Active tab; the count badge still counts only controllable sessions.
  const showing = options.tab === 'active'
    ? [...active, ...previous.filter(session => session.subagentLive)]
    : [...active, ...previous];
  const pending = options.pending;

  // Routine runs flood history, so they're hidden unless the query/scope asks for
  // them; live ones stay. Hidden rows remain in `sessions` for selection and refs.
  const sq = options.scope;
  const scopeParsed = sq ? parseSessionQuery(sq) : null;
  const asksAutomation = queryAsksForAutomation(parsedQuery)
    || (scopeParsed ? queryAsksForAutomation(scopeParsed) : false);
  let visible = showing, automationHidden = 0;
  if (!asksAutomation) {
    visible = showing.filter((session) => {
      if (session.isActive || !isAutomationSession(session)) return true;
      automationHidden++;
      return false;
    });
  }
  // Once the server answered this query it is authoritative (it matches content;
  // the local pass is metadata-only). `host:` never reaches the server, so apply it here.
  const authoritative = !!options.query && options.queriedFor === options.query;
  // Not applyLocalFilter: it would sort, and we re-sort after scopes anyway.
  const queried = authoritative ? applyHostTerms(visible, options.query)
    : options.query ? visible.filter(session => evaluateSessionQuery(parsedQuery, session)) : visible;
  // Scopes are metadata/date-only so they behave identically on both tabs.
  const filtered = scopeParsed ? queried.filter(s => evaluateSessionQuery(scopeParsed, s)) : queried;
  const scopesHidden = queried.length - filtered.length;

  let html = '';
  if (options.tab === 'all' && options.indexing) {
    html += '<div class="indexing-note">Indexing sessions…</div>';
  }
  if (pending.length) {
    html += `<div class="session-segment starting-segment">
      <div class="workspace-group-header starting-header">
        <span class="workspace-group-label">Starting</span>
        <span class="workspace-group-count">${pending.length}</span>
      </div>
      ${pending.map(([id, spawn]) => renderPendingSessionItem(id, spawn)).join('')}
    </div>`;
  }
  // Bots have their own group, nested under their parents with their workers, ahead of the sessions; a search ranks them with the rest.
  const botsHostId = options.botsHostId
    ?? options.hosts.find(host => host.capabilities?.bots === true)?.hostId
    ?? options.selfHostId
    ?? options.hosts.find(host => host.self)?.hostId
    ?? null;
  const bridgePool = options.tab === 'active' && !options.query
    ? previous.filter(session => !session.isActive && !session.subagentLive
      && (asksAutomation || !isAutomationSession(session))
      && (!scopeParsed || evaluateSessionQuery(scopeParsed, session)))
    : undefined;
  const botSessionTree = options.query ? null : buildBotSessionTree(options.bots, filtered, botsHostId, bridgePool);
  const sessionsShown = botSessionTree?.botCount
    ? filtered.filter(session => !botSessionTree.claimed.has(sessionRefKey(session)))
    : filtered;
  if (botSessionTree?.botCount) html += renderBotsSegment(botSessionTree, botsHostId);
  if (sessionsShown.length === 0 && pending.length === 0) {
    if (!botSessionTree?.botCount || options.query || options.scope) {
      // With a query, `active` is server-filtered: empty means "no matches".
      const self = options.hosts.find(host => host.self);
      const msg = self?.state === 'backoff' || self?.state === 'blocked'
        ? 'Couldn’t load sessions. Retrying…'
        : options.tab === 'active'
          ? (active.length === 0 && !options.query ? 'No active sessions<br><span style="font-size:11px">Click "+ New Session" or resume one from All</span>' : 'No matches')
          : (visible.length === 0 && !options.query ? 'No sessions found' : 'No matches');
      html += `<div class="empty-session"><p style="color: var(--text-muted); font-size: 13px; padding: 16px; text-align: center;">${msg}</p></div>`;
    }
  } else if (options.query) {
    // Search results are one flat ranked list; server searchScore (which counts
    // transcript hits) wins where present, recency breaks ties.
    const ranked = filtered
      .map(session => {
        const localScore = authoritative ? 0 : scoreSessionMatch(parsedQuery, session);
        return { session, localScore, score: session.searchScore ?? (authoritative ? scoreSessionMatch(parsedQuery, session) : localScore),
          activity: new Date(session.lastActivity || 0).getTime() };
      })
      // Equal server scores fall back to the local ordering during debounce.
      .sort((a, b) => b.score - a.score || b.activity - a.activity || b.localScore - a.localScore);
    let visibleRanked = ranked;
    if (Number.isFinite(renderLimit) && ranked.length > renderLimit) {
      let left = renderLimit;
      visibleRanked = ranked.filter(({ session }) => {
        if (session.isActive || session.subagentLive || (targetKey && sessionRefKey(session) === targetKey)) return true;
        if (left > 0) { left--; return true; }
        hasMore = true;
        return false;
      });
    }
    html += `<div class="session-segment ranked-segment">
      ${visibleRanked.map(({ session }) => renderSessionItem(session, { showCwd: true })).join('')}
    </div>`;
  } else {
    const unclaimedBridgePool = bridgePool && botSessionTree?.botCount
      ? bridgePool.filter(session => !botSessionTree.claimed.has(sessionRefKey(session)))
      : bridgePool;
    const families = buildSessionFamilies(sessionsShown, { bridgePool: unclaimedBridgePool });
    const [pinnedFamilies, restFamilies] = partitionPinnedFamilies(families, options.pinned);
    if (pinnedFamilies.length > 0) {
      html += `<div class="session-segment pinned-segment">
        <div class="workspace-group-header pinned-header">
          <span class="workspace-group-label">📌 Pinned</span>
          <span class="workspace-group-count">${pinnedFamilies.length}</span>
        </div>
        ${pinnedFamilies.map(family => renderSessionFamily(family, { pinnedFamily: true, showCwd: true })).join('')}
      </div>`;
    }
    const priority = new Set<SessionFamily<SessionEntry>>();
    if (Number.isFinite(renderLimit)) {
      for (const family of restFamilies) {
        if (familyIsLive(family) || (targetKey && familyContainsKey(family, targetKey))) priority.add(family);
      }
    }
    if (options.view === 'recent') {
      // A family sits in its newest member's bucket so it isn't split.
      const budget = createBudget(renderLimit, priority);
      for (const bucket of groupSessionsByDate(restFamilies)) {
        const isCollapsed = options.collapsed.has('date:' + bucket.key);
        const hasPriority = bucket.sessions.some(family => priority.has(family));
        if (isCollapsed) {
          if (!consumeCollapsedUnit(budget, hasPriority)) continue;
          html += renderDateBucket(bucket, []);
          continue;
        }
        const shown = takeBudgetedFamilies(bucket.sessions, budget);
        if (shown.length) html += renderDateBucket(bucket, shown);
      }
      if (budget.truncated) hasMore = true;
    } else {
      const trees = renderWorkspaceTrees(restFamilies, renderLimit, priority);
      html += trees.html;
      if (trees.hasMore) hasMore = true;
    }
  }
  if (hasMore) html += '<div class="sidebar-scroll-sentinel" aria-hidden="true"></div>';
  // Down hosts with no cached rows would otherwise vanish silently.
  html += hostOfflineNotesHtml();
  // Keep automation-hidden rows discoverable.
  if (automationHidden > 0) {
    html += `<div class="scope-hidden-note">${countLabel(automationHidden, 'automation run')} hidden (is:automation shows them)</div>`;
  }
  if (scopesHidden > 0) {
    html += `<div class="scope-hidden-note">${scopesHidden} hidden by scopes</div>`;
  }

  const visibleHostIds = [...visibleHostSet];
  const mode = sidebarMode(options.tab, options.view, options.query, options.scope);
  return { layout: html, rows, count: active.length + pending.length, mode, visibleHostIds, hasMore,
    // String consumers get complete markup; the DOM controller only parses changed rows.
    get html() { let index = 0; return html.replace(/<template data-sidebar-row="[^"]*"><\/template>/g, () => rows[index++].html); } };
}

const FAMILY_BUDGET_UNIT = 4;
interface RenderBudget { remainingUnits: number; truncated: boolean; priority: ReadonlySet<SessionFamily<SessionEntry>>; renderedSessions: number }
function createBudget(limit: number, priority: ReadonlySet<SessionFamily<SessionEntry>>): RenderBudget {
  return { remainingUnits: Number.isFinite(limit) ? limit * FAMILY_BUDGET_UNIT : Infinity, truncated: false, priority, renderedSessions: 0 };
}
function consumeCollapsedUnit(budget: RenderBudget, hasPriority: boolean): boolean {
  if (budget.remainingUnits <= 0 && !hasPriority) { budget.truncated = true; return false; }
  if (Number.isFinite(budget.remainingUnits)) budget.remainingUnits = Math.max(0, budget.remainingUnits - 1);
  return true;
}
function takeBudgetedFamilies(families: readonly SessionFamily<SessionEntry>[], budget: RenderBudget): readonly SessionFamily<SessionEntry>[] {
  if (!Number.isFinite(budget.remainingUnits)) {
    for (const family of families) budget.renderedSessions += family.size;
    return families;
  }
  const shown: SessionFamily<SessionEntry>[] = [];
  for (const family of families) {
    if (budget.priority.has(family)) {
      shown.push(family);
      budget.renderedSessions += family.size;
    } else if (budget.remainingUnits >= FAMILY_BUDGET_UNIT) {
      budget.remainingUnits -= FAMILY_BUDGET_UNIT;
      shown.push(family);
      budget.renderedSessions += family.size;
    } else {
      budget.truncated = true;
    }
  }
  return shown;
}
function familyIsLive(node: SessionFamily<SessionEntry>): boolean {
  return !!(node.session.isActive || node.session.subagentLive) || node.children.some(familyIsLive);
}
function familyContainsKey(node: SessionFamily<SessionEntry>, key: string): boolean {
  return sessionRefKey(node.session) === key || node.children.some(child => familyContainsKey(child, key));
}
function collectPriorityNodes(nodes: readonly WorkspaceNode<SessionFamily<SessionEntry>>[], priority: ReadonlySet<SessionFamily<SessionEntry>>) {
  const out = new Set<WorkspaceNode<SessionFamily<SessionEntry>>>();
  if (!priority.size) return out;
  const mark = (node: WorkspaceNode<SessionFamily<SessionEntry>>): boolean => {
    let found = !!node.sessions?.some(family => priority.has(family));
    for (const child of node.children) if (mark(child)) found = true;
    if (found) out.add(node);
    return found;
  };
  for (const node of nodes) mark(node);
  return out;
}

/** Multi-host keys are host-qualified; single-host keys stay bare so existing collapse state stays valid. */
function workspaceGroupKey(hostId: string | null, path: string) {
  return options.multiHost && hostId ? sessionKey(hostId, path) : path;
}

// Hosts with their own section; offline notes skip them so nothing is announced twice.
let hostSectionsShown: Set<string> | null = null;

/** Group session families by their root session's workspace, keeping newest-descendant recency; collapsing never reorders. */
function groupFamiliesByWorkspace(families: readonly SessionFamily<SessionEntry>[]) {
  const groups = new Map<string, SessionFamily<SessionEntry>[]>();
  for (const family of families) {
    const key = family.session.cwd || '~';
    let group = groups.get(key);
    if (!group) { group = []; groups.set(key, group); }
    group.push(family);
  }
  for (const [, list] of groups) {
    list.sort((a, b) => b.activity - a.activity || a.order - b.order);
  }
  return [...groups.entries()].sort((a, b) => b[1][0].activity - a[1][0].activity);
}

function renderTreeSlice(families: readonly SessionFamily<SessionEntry>[], hostId: string | null, limit: number, priority: ReadonlySet<SessionFamily<SessionEntry>>) {
  const tree = buildWorkspaceTree(groupFamiliesByWorkspace(families));
  const priorityNodes = collectPriorityNodes(tree, priority), budget = createBudget(limit, priority);
  return { html: tree.map(node => renderWorkspaceNode(node, hostId, budget, priorityNodes)).filter(Boolean).join(''), budget };
}

/** Multi-host: one section per host, self first then by label (not recency, so headings stay put). */
function renderWorkspaceTrees(families: readonly SessionFamily<SessionEntry>[], renderLimit: number, priority: ReadonlySet<SessionFamily<SessionEntry>>) {
  if (!options.multiHost) {
    const slice = renderTreeSlice(families, null, renderLimit, priority);
    return { html: slice.html, hasMore: slice.budget.truncated };
  }
  hostSectionsShown = new Set();
  const entries = sortHostSections(options.hosts).flatMap(host => {
    const hostId = host.hostId || null, mine = families.filter(family => (family.session.host || null) === hostId), down = hostIsDown(host);
    if (!mine.length && !down) return [];
    hostSectionsShown!.add(host.key);
    const key = hostSectionKey(host.key);
    return [{ host, hostId, mine, down, key, isCollapsed: options.collapsed.has(key) }];
  });
  const lastOpenKey = entries.filter(entry => !entry.isCollapsed && entry.mine.length > 0).at(-1)?.host.key ?? null;
  let nonLastRendered = 0, html = '', hasMore = false;
  for (const { host, hostId, mine, down, key, isCollapsed } of entries) {
    const mineSessions = flattenSessionFamilies(mine);
    let body = '';
    if (!isCollapsed) {
      if (mine.length) {
        const isLastOpen = host.key === lastOpenKey;
        const hostLimit = !Number.isFinite(renderLimit) ? Infinity
          : isLastOpen ? Math.max(INITIAL_HOST_RENDER_LIMIT, renderLimit - nonLastRendered)
            : (options.hostRenderLimits?.get(host.key) ?? Math.min(renderLimit, INITIAL_HOST_RENDER_LIMIT));
        const slice = renderTreeSlice(mine, hostId, hostLimit, priority);
        body = slice.html;
        if (isLastOpen) { if (slice.budget.truncated) hasMore = true; }
        else {
          nonLastRendered += Number.isFinite(hostLimit) ? Math.min(mine.length, hostLimit) : mine.length;
          if (slice.budget.truncated) {
            body += `<button type="button" class="sidebar-load-more-host" data-host-more="${escapeHtml(host.key)}">Show more (${countLabel(Math.max(1, mineSessions.length - slice.budget.renderedSessions), 'older session')})</button>`;
          }
        }
      } else {
        body = `<div class="host-section-empty">${escapeHtml(host.state === 'blocked'
          ? 'Enter this host’s token in Settings.' : 'Nothing cached from this host yet.')}</div>`;
      }
    }
    // A collapsed section must not hide activity.
    const headerDot = isCollapsed && mineSessions.length ? groupHeaderStatusDot(mineSessions) : '';
    const stateNote = down
      ? `<span class="host-section-state">${host.state === 'blocked' ? 'needs a token' : 'unreachable'}</span>`
      : '';
    html += `<div class="host-section${isCollapsed ? ' collapsed' : ''}${down ? ' offline' : ''}" style="--host-color:${escapeHtml(host.color)}">
      <div class="host-section-header" data-host-section="${escapeHtml(key)}" title="${escapeHtml(hostDisplayLabel(host) + (down ? ' — showing last known sessions' : ''))}">
        <span class="host-section-chevron">${isCollapsed ? '▸' : '▾'}</span>
        ${host.dot}
        <span class="host-section-name">${escapeHtml(hostDisplayLabel(host))}</span>
        ${stateNote}${headerDot}<span class="host-section-count">${mineSessions.length}</span>
      </div>
      ${isCollapsed ? '' : `<div class="host-section-body">${body}</div>`}
    </div>`;
  }
  return { html, hasMore };
}

/** Down hosts without a workspace section heading get one quiet line each. */
function hostOfflineNotesHtml() {
  if (!options.multiHost) return '';
  return options.hosts.filter(host => {
    if (!hostIsDown(host)) return false;
    if (hostSectionsShown && hostSectionsShown.has(host.key)) return false;
    return !host.hasCache;
  }).map(host => `<div class="host-offline-note">${escapeHtml(hostDisplayLabel(host))} — ${
    host.state === 'blocked' ? 'needs a token (Settings)' : 'unreachable'}</div>`).join('');
}

/** Collapsing hides the subtree, so the header surfaces the best descendant signal. */
function renderWorkspaceNode(
  node: WorkspaceNode<SessionFamily<SessionEntry>>,
  hostId: string | null,
  budget: RenderBudget,
  priorityNodes: ReadonlySet<WorkspaceNode<SessionFamily<SessionEntry>>>,
): string {
  const groupKey = workspaceGroupKey(hostId, node.path);
  const isCollapsed = options.collapsed.has(groupKey);
  const hasPriority = priorityNodes.has(node);
  if (isCollapsed) {
    if (!consumeCollapsedUnit(budget, hasPriority)) return '';
  } else if (budget.remainingUnits < FAMILY_BUDGET_UNIT && !hasPriority) {
    budget.truncated = true;
    return '';
  }
  let body = '';
  if (!isCollapsed) {
    if (node.children.length) {
      const renderedChildren = node.children.map(child => renderWorkspaceNode(child, hostId, budget, priorityNodes)).filter(Boolean).join('');
      if (renderedChildren) body = `<div class="workspace-children">${renderedChildren}</div>`;
    }
    if (node.sessions?.length) {
      const shown = takeBudgetedFamilies(node.sessions, budget);
      if (shown.length) body += shown.map(family => renderSessionFamily(family)).join('');
    }
    if (!body) { budget.truncated = true; return ''; }
  }
  const allSessions = flattenSessionFamilies(collectTreeSessions(node));
  const headerDot = isCollapsed ? groupHeaderStatusDot(allSessions) : '';
  return `<div class="session-segment${isCollapsed ? ' collapsed' : ''}">
    <div class="workspace-group-header" data-cwd="${escapeHtml(groupKey)}">
      <span class="workspace-group-chevron">${isCollapsed ? '▸' : '▾'}</span>
      <span class="workspace-group-label" title="${escapeHtml(node.path)}">${escapeHtml(node.label)}</span>
      ${headerDot}<span class="workspace-group-count">${allSessions.length}</span>
      <button class="workspace-new-btn" data-path="${escapeHtml(node.path)}"${hostId ? ` data-host="${escapeHtml(hostId)}"` : ''} title="New session in ${escapeHtml(node.path)}">+</button>
    </div>
    ${body}
  </div>`;
}

/** Date buckets key collapse state as 'date:<key>' so it can't collide with workspace paths. */
function renderDateBucket(
  bucket: { key: string; label: string; sessions: readonly SessionFamily<SessionEntry>[] },
  shownSessions: readonly SessionFamily<SessionEntry>[] = bucket.sessions,
) {
  const key = 'date:' + bucket.key;
  const isCollapsed = options.collapsed.has(key);
  const bucketMembers = flattenSessionFamilies(bucket.sessions);
  const headerDot = isCollapsed ? groupHeaderStatusDot(bucketMembers) : '';
  const body = isCollapsed ? '' : shownSessions.map(family => renderSessionFamily(family, { showCwd: true })).join('');
  return `<div class="session-segment${isCollapsed ? ' collapsed' : ''}">
    <div class="workspace-group-header" data-cwd="${escapeHtml(key)}">
      <span class="workspace-group-chevron">${isCollapsed ? '▸' : '▾'}</span>
      <span class="workspace-group-label">${escapeHtml(bucket.label)}</span>
      ${headerDot}<span class="workspace-group-count">${bucketMembers.length}</span>
    </div>
    ${body}
  </div>`;
}


return renderSessions();
}
