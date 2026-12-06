import { errorMessage, jsonResponse, readJson, sameCapturedHost, sendJson, type ApiRequest, type HostEndpoint } from './api-client';
import { escapeHtml } from '../core/helper-format';
import { finite, record } from '../core/helper-values';
import { sessionRefKey } from './helper-identity';
import { buildSessionFamilies, flattenSessionFamilies, resolveParentKey, sessionFamilyParentId } from './helper-sessions';
import type { SessionEntry } from './session-state';
import type { SessionFamily } from './shared-helper-types';
import { createAnchoredMenu } from './anchored-menu';

type BotPlace = { label: string; host: string | null; cwd: string };

export interface BotHost extends HostEndpoint {
  readonly hostId: string | null;
  readonly self?: boolean;
  readonly capabilities?: Readonly<Record<string, boolean | undefined>> | null;
}

type CapturedBotHost = Readonly<{ hostId: string | null; base: string; token: string | null }>;

export const BOT_COLLAPSE_PREFIX = 'bot:';
export const BOT_CLOSED_PREFIX = 'bot-closed:';
export function botCollapseKey(botId: string): string { return BOT_COLLAPSE_PREFIX + botId; }
export function botClosedKey(botId: string): string { return BOT_CLOSED_PREFIX + botId; }

const HOST_QUALIFIED_PARENT = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(.+)$/i;

/** A bot as the sidebar shows it; bots live on whichever host in the fleet runs the registry. */
export interface SidebarBot {
  readonly id: string; readonly parentId: string | null; readonly name: string; readonly status: string;
  readonly model: string; readonly thinking: string | null; readonly identity: string; readonly places: readonly BotPlace[];
  /** The bot's session route, as the session list names it. */
  readonly sessionId: string;
}

export function decodeBots(value: unknown): SidebarBot[] {
  const rows = record(value) && Array.isArray(value.bots) ? value.bots : [];
  return rows.flatMap((row: unknown): SidebarBot[] => record(row) && typeof row.id === 'string' && typeof row.name === 'string' ? [{
    id: row.id, parentId: typeof row.parentId === 'string' ? row.parentId : null, name: row.name, status: String(row.status ?? ''),
    model: String(row.model ?? ''), thinking: typeof row.thinking === 'string' ? row.thinking : null,
    identity: typeof row.identity === 'string' ? row.identity : '',
    places: Array.isArray(row.places) ? row.places.flatMap((place: unknown): BotPlace[] => record(place) && typeof place.cwd === 'string' ? [{
      label: String(place.label ?? ''), host: typeof place.host === 'string' ? place.host : null, cwd: place.cwd,
    }] : []) : [],
    sessionId: typeof row.sessionId === 'string' ? row.sessionId : row.id,
  }] : []);
}

/** Places as the form's lines, which `parsePlaces` reads back. */
export function formatPlaces(places: readonly BotPlace[]): string {
  return places.map(place => `${place.label}: ${place.host ? `${place.host}:` : ''}${place.cwd}`).join('\n');
}

/** Index valid non-cyclic bot parent edges; self-parents and cycles break cleanly into roots. */
function indexBotChildren(bots: readonly SidebarBot[]): Map<string | null, SidebarBot[]> {
  const byId = new Map(bots.map(bot => [bot.id, bot]));
  const parentOf = new Map<string, string | null>();
  for (const bot of bots) {
    const parent = bot.parentId && bot.parentId !== bot.id && byId.has(bot.parentId) ? bot.parentId : null;
    parentOf.set(bot.id, parent);
  }
  const state = new Map<string, 1 | 2>();
  const inCycle = new Set<string>();
  for (const bot of bots) {
    if (state.has(bot.id)) continue;
    const trail: string[] = [];
    const trailIndex = new Map<string, number>();
    let cur: string | null = bot.id;
    while (cur && !state.has(cur)) {
      state.set(cur, 1);
      trailIndex.set(cur, trail.length);
      trail.push(cur);
      cur = parentOf.get(cur) ?? null;
    }
    if (cur && state.get(cur) === 1) {
      const start = trailIndex.get(cur)!;
      for (let i = start; i < trail.length; i++) inCycle.add(trail[i]);
    }
    for (const step of trail) state.set(step, 2);
  }
  const children = new Map<string | null, SidebarBot[]>();
  for (const bot of bots) {
    const parent = inCycle.has(bot.id) ? null : (parentOf.get(bot.id) ?? null);
    const list = children.get(parent);
    if (list) list.push(bot);
    else children.set(parent, [bot]);
  }
  return children;
}

/** Bots in tree order, each with its depth; a bot whose parent is missing or cyclic is shown at the top. */
export function botTree(bots: readonly SidebarBot[]): { bot: SidebarBot; depth: number }[] {
  const children = indexBotChildren(bots);
  const out: { bot: SidebarBot; depth: number }[] = [];
  const visited = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    for (const bot of children.get(parent) ?? []) {
      if (visited.has(bot.id)) continue;
      visited.add(bot.id);
      out.push({ bot, depth });
      walk(bot.id, depth + 1);
    }
  };
  walk(null, 0);
  for (const bot of bots) {
    if (!visited.has(bot.id)) { visited.add(bot.id); out.push({ bot, depth: 0 }); }
  }
  return out;
}

export interface BotTreeNode {
  readonly bot: SidebarBot;
  readonly depth: number;
  readonly session: SessionEntry | null;
  readonly activeWorkers: readonly SessionFamily<SessionEntry>[];
  readonly closedWorkers: readonly SessionFamily<SessionEntry>[];
  readonly children: readonly BotTreeNode[];
  readonly activeWorkerCount: number;
  readonly closedWorkerCount: number;
  readonly subBotCount: number;
  readonly descendantCount: number;
  readonly allSessions: readonly SessionEntry[];
  readonly activity: number;
}

export interface BotSessionTree {
  readonly roots: readonly BotTreeNode[];
  /** Keys (`sessionRefKey`) of every bot session and worker session placed in this tree. */
  readonly claimed: ReadonlySet<string>;
  readonly botCount: number;
}

export interface BotRevealPath {
  readonly expandBots: readonly string[];
  readonly expandClosedBot: string | null;
  readonly expandFamilies: readonly string[];
}

function activityMs(session: SessionEntry): number {
  const value = new Date(session.lastActivity || 0).getTime();
  return finite(value) ? value : 0;
}

function familyHasLiveMember(family: SessionFamily<SessionEntry>): boolean {
  return flattenSessionFamilies([family]).some(session => session.isActive || session.subagentLive);
}

/**
 * Partition visible sessions into a bot hierarchy (up to 4 levels of bots,
 * each owning its local and cross-host worker sessions plus their descendant
 * sessions) and the remaining unclaimed sessions.
 */
export function buildBotSessionTree(
  bots: readonly SidebarBot[],
  sessions: readonly SessionEntry[],
  botsHostId?: string | null,
  bridgePool?: readonly SessionEntry[] | null,
): BotSessionTree {
  const liveBots = bots.filter(bot => bot.status !== 'retired');
  if (!liveBots.length) return { roots: [], claimed: new Set(), botCount: 0 };

  const botByRoute = new Map<string, SidebarBot>();
  for (const bot of liveBots) {
    botByRoute.set(bot.sessionId, bot);
    botByRoute.set(bot.id, bot);
  }

  let botHost: string | null = botsHostId || null;
  if (!botHost) {
    const matched = sessions.find(session => session.harnessId === 'bot' && botByRoute.has(session.id));
    botHost = matched?.host || null;
  }
  const botHostLower = botHost ? botHost.toLowerCase() : null;

  const botSessionById = new Map<string, SessionEntry>();
  const claimed = new Set<string>();
  const hostByLower = new Map<string, string>();
  const registerHost = (host?: string | null) => {
    if (host) {
      const lower = host.toLowerCase();
      if (!hostByLower.has(lower)) hostByLower.set(lower, host);
    }
  };
  for (const session of sessions) {
    registerHost(session.host);
    if (session.harnessId !== 'bot') continue;
    const owner = botByRoute.get(session.id);
    if (!owner) continue;
    const sessionHostLower = session.host ? session.host.toLowerCase() : null;
    if (botHostLower !== null && sessionHostLower !== null && sessionHostLower !== botHostLower) continue;
    if (!botSessionById.has(owner.id)) botSessionById.set(owner.id, session);
    claimed.add(sessionRefKey(session));
  }

  const parentBotOf = (session: SessionEntry): SidebarBot | null => {
    const parentId = session.parentId;
    if (!parentId) return null;
    const qualified = HOST_QUALIFIED_PARENT.exec(parentId);
    if (qualified) {
      if (botHostLower === null || qualified[1].toLowerCase() !== botHostLower) return null;
      return botByRoute.get(qualified[2]) ?? null;
    }
    const sessionHostLower = session.host ? session.host.toLowerCase() : null;
    if (sessionHostLower !== botHostLower) return null;
    return botByRoute.get(parentId) ?? null;
  };

  const sessionsByKey = new Map<string, SessionEntry>();
  const nonBotSessions: SessionEntry[] = [];
  for (const session of sessions) {
    const key = sessionRefKey(session);
    if (!sessionsByKey.has(key)) sessionsByKey.set(key, session);
    if (!claimed.has(key)) nonBotSessions.push(session);
  }

  const poolByKey = new Map<string, SessionEntry>();
  for (const session of bridgePool || []) {
    if (!session?.id) continue;
    registerHost(session.host);
    const key = sessionRefKey(session);
    if (!sessionsByKey.has(key) && !claimed.has(key) && !poolByKey.has(key)) poolByKey.set(key, session);
  }

  const workerSessionsByBot = new Map<string, SessionEntry[]>();
  const bridgePoolByBot = new Map<string, Map<string, SessionEntry>>();
  const bridgeRootsByBot = new Map<string, Set<string>>();
  const addWorker = (botId: string, session: SessionEntry) => {
    const key = sessionRefKey(session);
    claimed.add(key);
    const list = workerSessionsByBot.get(botId);
    if (list) list.push(session);
    else workerSessionsByBot.set(botId, [session]);
  };
  const addBridge = (botId: string, key: string, session: SessionEntry, isRoot: boolean) => {
    let map = bridgePoolByBot.get(botId);
    if (!map) { map = new Map(); bridgePoolByBot.set(botId, map); }
    map.set(key, session);
    if (isRoot) {
      let set = bridgeRootsByBot.get(botId);
      if (!set) { set = new Set(); bridgeRootsByBot.set(botId, set); }
      set.add(key);
    }
  };

  // Precompute parent links once and resolve bot ownership in a single O(N) memoized pass.
  const nonBotByKey = new Map<string, SessionEntry>();
  const parentKeyByKey = new Map<string, string | null>();
  for (const session of nonBotSessions) {
    const key = sessionRefKey(session);
    if (!nonBotByKey.has(key)) nonBotByKey.set(key, session);
    parentKeyByKey.set(key, resolveParentKey(session.host, sessionFamilyParentId(session), hostByLower));
  }
  for (const [key, session] of poolByKey) {
    parentKeyByKey.set(key, resolveParentKey(session.host, sessionFamilyParentId(session), hostByLower));
  }

  const ownerByKey = new Map<string, string | null>();
  const directPoolRootBot = new Map<string, string>();
  const resolveOwner = (startKey: string): string | null => {
    const cached = ownerByKey.get(startKey);
    if (cached !== undefined) return cached;
    const trail: string[] = [];
    const visiting = new Set<string>();
    let cur: string | null = startKey;
    let resolved: string | null = null;
    while (cur) {
      const known = ownerByKey.get(cur);
      if (known !== undefined) { resolved = known; break; }
      if (visiting.has(cur)) { resolved = null; break; }
      const entry = nonBotByKey.get(cur) ?? poolByKey.get(cur);
      if (!entry) { resolved = null; break; }
      visiting.add(cur);
      trail.push(cur);
      const directBot = parentBotOf(entry);
      if (directBot) {
        resolved = directBot.id;
        if (poolByKey.has(cur)) directPoolRootBot.set(cur, directBot.id);
        break;
      }
      cur = parentKeyByKey.get(cur) ?? null;
    }
    for (const step of trail) ownerByKey.set(step, resolved);
    return resolved;
  };

  for (const session of nonBotSessions) {
    const key = sessionRefKey(session);
    const botId = resolveOwner(key);
    if (!botId) continue;
    addWorker(botId, session);
    // Register only the closed pool ancestors actually needed to bridge this visible worker.
    let cur = parentKeyByKey.get(key) ?? null;
    const seen = new Set<string>([key]);
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      if (nonBotByKey.has(cur)) break;
      const pooled = poolByKey.get(cur);
      if (!pooled) break;
      if (bridgePoolByBot.get(botId)?.has(cur)) break;
      const isRoot = directPoolRootBot.get(cur) === botId;
      addBridge(botId, cur, pooled, isRoot);
      if (isRoot) break;
      cur = parentKeyByKey.get(cur) ?? null;
    }
  }

  const childrenByParent = indexBotChildren(liveBots);

  const visited = new Set<string>();
  const buildNode = (bot: SidebarBot, depth: number): BotTreeNode => {
    visited.add(bot.id);
    const session = botSessionById.get(bot.id) ?? null;
    const botBridges = bridgePoolByBot.get(bot.id);
    const families = buildSessionFamilies(workerSessionsByBot.get(bot.id) ?? [], {
      bridgePool: botBridges ? [...botBridges.values()] : undefined,
      bridgeRoots: bridgeRootsByBot.get(bot.id),
    });
    const activeWorkers: SessionFamily<SessionEntry>[] = [];
    const closedWorkers: SessionFamily<SessionEntry>[] = [];
    for (const family of families) {
      if (familyHasLiveMember(family)) activeWorkers.push(family);
      else closedWorkers.push(family);
    }
    const children = (childrenByParent.get(bot.id) ?? [])
      .filter(child => !visited.has(child.id))
      .map(child => buildNode(child, depth + 1));

    const activeWorkerSessions = flattenSessionFamilies(activeWorkers);
    const closedWorkerSessions = flattenSessionFamilies(closedWorkers);
    const activeWorkerCount = activeWorkerSessions.length;
    const closedWorkerCount = closedWorkerSessions.length;
    const subBotCount = children.reduce((sum, child) => sum + 1 + child.subBotCount, 0);
    const descendantCount = activeWorkerCount + closedWorkerCount
      + children.reduce((sum, child) => sum + 1 + child.descendantCount, 0);
    const allSessions = [
      ...(session ? [session] : []),
      ...activeWorkerSessions,
      ...closedWorkerSessions,
      ...children.flatMap(child => child.allSessions),
    ];
    let activity = session ? activityMs(session) : 0;
    for (const worker of activeWorkers) activity = Math.max(activity, worker.activity);
    for (const worker of closedWorkers) activity = Math.max(activity, worker.activity);
    for (const child of children) activity = Math.max(activity, child.activity);
    return {
      bot, depth, session, activeWorkers, closedWorkers, children,
      activeWorkerCount, closedWorkerCount, subBotCount, descendantCount, allSessions, activity,
    };
  };

  const roots = (childrenByParent.get(null) ?? []).map(bot => buildNode(bot, 0));
  for (const bot of liveBots) {
    if (!visited.has(bot.id)) roots.push(buildNode(bot, 0));
  }
  return { roots, claimed, botCount: liveBots.length };
}

function findInFamily(node: SessionFamily<SessionEntry>, targetKey: string, ancestors: readonly string[]): string[] | null {
  if (sessionRefKey(node.session) === targetKey) return [...ancestors];
  const next = [...ancestors, sessionRefKey(node.session)];
  for (const child of node.children) {
    const found = findInFamily(child, targetKey, next);
    if (found) return found;
  }
  return null;
}

/** Locate a bot or worker session in the bot tree and return the containers to expand to reveal it. */
export function findBotRevealPath(bots: readonly SidebarBot[], sessions: readonly SessionEntry[], targetKey: string,
  botsHostId?: string | null): BotRevealPath | null {
  const tree = buildBotSessionTree(bots, sessions, botsHostId);
  const walk = (node: BotTreeNode, ancestorBots: readonly string[]): BotRevealPath | null => {
    if (node.session && sessionRefKey(node.session) === targetKey) {
      return { expandBots: [...ancestorBots], expandClosedBot: null, expandFamilies: [] };
    }
    const withSelf = [...ancestorBots, node.bot.id];
    for (const worker of node.activeWorkers) {
      const families = findInFamily(worker, targetKey, []);
      if (families) return { expandBots: withSelf, expandClosedBot: null, expandFamilies: families };
    }
    for (const worker of node.closedWorkers) {
      const families = findInFamily(worker, targetKey, []);
      if (families) return { expandBots: withSelf, expandClosedBot: node.bot.id, expandFamilies: families };
    }
    for (const child of node.children) {
      const found = walk(child, withSelf);
      if (found) return found;
    }
    return null;
  };
  for (const root of tree.roots) {
    const found = walk(root, []);
    if (found) return found;
  }
  return null;
}

/** Turns `label: host:/path` or `label: ~/path` lines into places. */
export function parsePlaces(text: string): BotPlace[] {
  return text.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
    const colon = line.indexOf(':');
    if (colon < 1) throw new Error(`"${line}" needs a label: label: [host:]path`);
    const label = line.slice(0, colon).trim(), where = line.slice(colon + 1).trim();
    const hostColon = where.indexOf(':');
    const host = hostColon > 0 && !where.startsWith('/') && !where.startsWith('~') ? where.slice(0, hostColon) : null;
    const cwd = host ? where.slice(hostColon + 1) : where;
    if (!cwd) throw new Error(`"${line}" needs a path`);
    return { label, host, cwd };
  });
}

/**
 * The Bots group's data and actions: the registry list, the New bot form and the same form to edit a bot, retiring a
 * bot (tap twice), and the undo of a change a bot made, shown in its chat. Requests target whichever host in the fleet
 * advertises `capabilities.bots` (self when serving the hub, or the remote hub when viewing from a peer).
 */
export function createBots(options: {
  document: Document; request: ApiRequest; hosts: () => readonly BotHost[];
  render: () => void; refresh: () => Promise<unknown>;
  onLoaded?: () => void;
  select: (sessionId: string, hostId: string | null) => void; status: (message: string, type?: string) => void;
  currentSession: () => SessionEntry | null; selfHostId: () => string | null; beforeNotes: () => void;
}) {
  const { document } = options;
  const lifetime = new AbortController();
  let bots: SidebarBot[] = [], botsHostId: string | null = null, activeHost: CapturedBotHost | null = null;
  let armed: string | null = null, armedTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: { seq: number; endpoint: CapturedBotHost; promise: Promise<void> } | null = null;
  let loadSeq = 0, disposed = false;
  let notesRequest: AbortController | null = null;

  function capture(host: BotHost): CapturedBotHost {
    return Object.freeze({ hostId: host.hostId || null, base: host.base, token: host.token ?? null });
  }

  function resolveHost(): CapturedBotHost | null {
    const entry = options.hosts().find(host => host.capabilities?.bots === true);
    return entry ? capture(entry) : null;
  }

  function hostGoneOrDisabled(prior: CapturedBotHost): boolean {
    const match = options.hosts().find(host =>
      (prior.hostId !== null && host.hostId === prior.hostId) || host.base === prior.base);
    if (!match) return true;
    // Keep cached bots while a peer's capabilities are unknown (e.g. probe timeout); clear once bots are explicitly off.
    return !!match.capabilities && match.capabilities.bots !== true;
  }

  function disarm() { clearTimeout(armedTimer ?? undefined); armedTimer = null; armed = null; }

  function clear() {
    const changed = bots.length > 0 || botsHostId !== null || armed !== null;
    bots = [];
    botsHostId = null;
    activeHost = null;
    disarm();
    closeForm();
    closeNotes();
    if (!disposed && changed) options.render();
  }

  function load(): Promise<void> {
    if (disposed) return Promise.resolve();
    const target = resolveHost();
    if (!target) {
      loadSeq++;
      inFlight = null;
      if (activeHost && hostGoneOrDisabled(activeHost)) clear();
      return Promise.resolve();
    }
    if (activeHost && (activeHost.hostId !== target.hostId || activeHost.base !== target.base)) clear();
    if (inFlight && sameCapturedHost(inFlight.endpoint, target)) return inFlight.promise;
    const seq = ++loadSeq;
    const promise = (async () => {
      try {
        const response = await options.request(target, '/api/bots', { timeoutMs: 10000 });
        if (disposed || seq !== loadSeq || !sameCapturedHost(resolveHost(), target)) return;
        if (response.ok) {
          const next = decodeBots(await readJson(response));
          if (disposed || seq !== loadSeq || !sameCapturedHost(resolveHost(), target)) return;
          const hadBots = bots.length > 0 && activeHost !== null && activeHost.hostId === target.hostId && activeHost.base === target.base;
          const changed = botsHostId !== target.hostId || JSON.stringify(next) !== JSON.stringify(bots);
          activeHost = target;
          botsHostId = target.hostId;
          if (changed) {
            bots = next;
            if (!hadBots && next.length > 0) options.onLoaded?.();
            options.render();
          }
        } else if (response.status === 501 || response.status === 404) {
          clear();
        }
      } catch {} finally {
        if (inFlight?.seq === seq) inFlight = null;
      }
    })();
    inFlight = { seq, endpoint: target, promise };
    return promise;
  }

  /** Called when the effective host list changes: loads once a bots host appears or changes, clears if removed. */
  function sync(): Promise<void> {
    if (disposed) return Promise.resolve();
    const target = resolveHost();
    if (!target) {
      loadSeq++;
      inFlight = null;
      if (activeHost && hostGoneOrDisabled(activeHost)) clear();
      return Promise.resolve();
    }
    if (activeHost && sameCapturedHost(activeHost, target)) return Promise.resolve();
    if (inFlight && sameCapturedHost(inFlight.endpoint, target)) return inFlight.promise;
    return load();
  }

  async function retire(id: string) {
    const bot = bots.find(row => row.id === id);
    if (armed !== id) {
      disarm(); armed = id; armedTimer = setTimeout(() => { disarm(); options.render(); }, 3000); options.render(); return;
    }
    disarm(); options.render();
    const target = resolveHost();
    if (!target) {
      options.status('Retire failed: Bots host is unavailable', 'error');
      return;
    }
    try {
      await sendJson(options.request, target, `/api/bots/${encodeURIComponent(id)}/retire`, {});
      if (disposed) return;
      options.status(`Retired ${bot?.name ?? 'the bot'}`);
    } catch (error) {
      if (disposed) return;
      options.status(`Retire failed: ${errorMessage(error)}`, 'error');
    }
    await load(); await options.refresh();
  }

  async function undo(button: HTMLButtonElement) {
    const { botId, revision, fields } = button.dataset;
    if (!botId || !revision) return;
    const target = resolveHost();
    if (!target) {
      options.status('Undo failed: Bots host is unavailable', 'error');
      return;
    }
    button.disabled = true;
    try {
      await sendJson(options.request, target, `/api/bots/${encodeURIComponent(botId)}/restore`, {
        revision: Number(revision) - 1, fields: (fields || '').split(',').filter(Boolean),
      });
      if (disposed) return;
      button.textContent = 'Undone';
      await load();
    } catch (error) {
      if (disposed) return;
      button.disabled = false;
      options.status(`Undo failed: ${errorMessage(error)}`, 'error');
    }
  }

  function closeForm() { document.getElementById('botNewModal')?.remove(); }

  function chatBot(): SidebarBot | undefined {
    const session = options.currentSession();
    if (!session || !activeHost || session.harnessId !== 'bot') return;
    const self = options.selfHostId();
    if ((session.host || self) !== (activeHost.hostId || self)) return;
    return bots.find(bot => bot.sessionId === session.id && bot.status !== 'retired');
  }

  /** The ◆ chip of a bot chat: an Edit bot / Context notes menu (`.clickable` like a configurable harness chip). */
  const chatMenu = createAnchoredMenu(document, 'botChatMenu', 'context-menu bot-chat-menu', 'start');
  let menuBotId: string | null = null, menuState = '';
  /** The chip's title and label as the session header wrote them, restored when the bot menu leaves it. */
  let chipDefaults: { title: string; label: string | null } | null = null;
  /** The chat's run status as the header shows it; a change (turn start or end, an ask, compaction) leaves an open menu stale. */
  function headerState(): string {
    const s = options.currentSession();
    return s ? JSON.stringify([s.host, s.id, s.isActive, s.turnInProgress, s.askPending, s.compacting]) : '';
  }
  /** Closes the bot menu; focus held inside it returns to the chip. Reports whether it held focus. */
  function closeChatMenu(): boolean {
    if (!chatMenu.open) return false;
    const held = !!document.getElementById('botChatMenu')?.contains(document.activeElement);
    chatMenu.close();
    if (held) document.getElementById('sessionHarness')?.focus();
    return held;
  }
  function syncHeader() {
    const bot = chatBot();
    // A header redraw with the same data (every list poll) keeps the menu; a changed chat closes it.
    const refocus = chatMenu.open && (bot?.id !== menuBotId || headerState() !== menuState) && closeChatMenu();
    const notesRow = document.getElementById('cpBotNotesRow');
    if (notesRow) notesRow.style.display = bot ? '' : 'none';
    // The session header rewrites the chip and drops `data-bot-menu`; this
    // only re-applies or retires the bot menu between header updates.
    const chip = document.getElementById('sessionHarness');
    if (!chip || (!bot && !chip.dataset.botMenu)) return;
    chip.classList.toggle('clickable', !!bot);
    if (bot) {
      if (!chip.dataset.botMenu) chipDefaults = { title: chip.title, label: chip.getAttribute('aria-label') };
      chip.dataset.botMenu = '1'; chip.setAttribute('role', 'button'); chip.tabIndex = 0;
      chip.setAttribute('aria-haspopup', 'menu'); chip.setAttribute('aria-expanded', String(chatMenu.open));
      chip.title = `${bot.name}: edit bot, context notes`; chip.setAttribute('aria-label', `${bot.name} bot menu`);
      // The header redraw removed tabindex, so the chip could not take focus back until now.
      if (refocus) chip.focus();
    } else {
      delete chip.dataset.botMenu;
      for (const name of ['role', 'tabindex', 'aria-haspopup', 'aria-expanded']) chip.removeAttribute(name);
      if (chipDefaults) {
        chip.title = chipDefaults.title;
        if (chipDefaults.label === null) chip.removeAttribute('aria-label'); else chip.setAttribute('aria-label', chipDefaults.label);
      }
    }
  }

  function openChatMenu(anchor: HTMLElement) {
    const bot = chatBot();
    if (disposed || !bot) return;
    if (chatMenu.open) { chatMenu.close(); return; }
    const { el, signal, current } = chatMenu.show(anchor, [['edit', 'Edit bot'], ['notes', 'Context notes']].map(([act, label]) =>
      `<button type="button" class="context-menu-item" role="menuitem" data-act="${act}" aria-label="${label}"><span class="context-menu-label">${label}</span></button>`).join(''));
    menuBotId = bot.id; menuState = headerState();
    el.setAttribute('role', 'menu'); el.setAttribute('aria-label', `${bot.name} bot`);
    anchor.setAttribute('aria-expanded', 'true');
    signal.addEventListener('abort', () => anchor.setAttribute('aria-expanded', 'false'));
    el.addEventListener('click', event => {
      const act = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-act]')?.dataset.act : undefined;
      if (!act || !current()) return;
      chatMenu.close();
      if (act === 'edit') editChatBot(); else void openNotes();
    }, { signal });
    el.addEventListener('keydown', event => {
      if (!current()) return;
      const list = Array.from(el.querySelectorAll<HTMLElement>('[data-act]')), at = list.indexOf(document.activeElement as HTMLElement);
      // Escape goes through the app's shared handler, after microphone cancellation.
      if (event.key === 'Tab') closeChatMenu(); // focus is on the chip: native traversal continues from it
      else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        list[(at + (event.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length]?.focus();
      }
    }, { signal });
    el.querySelector<HTMLElement>('[data-act]')?.focus();
  }

  function editChatBot() {
    const bot = chatBot(), host = activeHost;
    if (bot && host && sameCapturedHost(resolveHost(), host)) openForm(bot);
  }

  function closeNotes() {
    if (!notesRequest) return;
    notesRequest.abort();
    notesRequest = null;
    document.querySelector('.main')?.classList.remove('bot-notes-open');
    for (const id of ['botNotesTitle', 'botNotesBody']) { const el = document.getElementById(id); if (el) el.textContent = ''; }
  }

  async function openNotes() {
    const bot = chatBot(), host = activeHost;
    const main = document.querySelector('.main'), title = document.getElementById('botNotesTitle'), body = document.getElementById('botNotesBody');
    if (!bot || !host || !main || !title || !body || !sameCapturedHost(resolveHost(), host)) return;
    options.beforeNotes();
    closeNotes();
    const controller = new AbortController();
    notesRequest = controller;
    title.textContent = `${bot.name} · Context notes`;
    body.textContent = 'Loading context notes…';
    body.scrollTop = 0;
    main.classList.add('bot-notes-open');
    document.getElementById('botNotesClose')?.focus();
    try {
      const response = await options.request(host, `/api/bots/${encodeURIComponent(bot.id)}/context-notes`, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      });
      const data = await jsonResponse(response);
      if (notesRequest !== controller) return;
      if (!record(data) || typeof data.notebook !== 'string') throw new Error('Unexpected response');
      body.textContent = data.notebook || 'No context notes saved yet.';
    } catch (error) {
      if (notesRequest === controller) body.textContent = `Could not load context notes: ${errorMessage(error)}`;
    }
  }

  /** The New bot form, or with `bot` the same form filled in to edit it: the user's own change, any field. */
  function openForm(bot?: SidebarBot) {
    const captured = resolveHost();
    if (!captured) return;
    closeForm();
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay'; overlay.id = 'botNewModal';
    // An edit cannot put a bot under itself or one of its own sub-bots; the server refuses that and the nesting limit.
    const inside = (row: SidebarBot) => {
      for (let at: SidebarBot | undefined = row; at; at = at.parentId ? bots.find(other => other.id === at!.parentId) : undefined) if (at.id === bot?.id) return true;
      return false;
    };
    const parents = bots.filter(row => row.status !== 'retired' && !inside(row));
    const thinking = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh']
      .map(level => `<option${bot?.thinking === level ? ' selected' : ''}>${level}</option>`).join('');
    overlay.innerHTML = `<form class="modal bot-form" id="botNewForm">
      <div class="modal-header"><h3>${bot ? `Edit ${escapeHtml(bot.name)}` : 'New bot'}</h3><button type="button" class="btn-icon" id="botCancelBtn" title="Cancel">✕</button></div>
      <div class="bot-form-body">
        <label>Name <input id="botName" required maxlength="80" autocomplete="off" value="${escapeHtml(bot?.name ?? '')}"></label>
        <label>Identity <textarea id="botIdentity" required rows="6" placeholder="You are … the standing contact for …">${escapeHtml(bot?.identity ?? '')}</textarea></label>
        <label>Model <input id="botModel" value="${escapeHtml(bot?.model ?? 'claude-code/claude-opus-5-5')}" autocomplete="off"></label>
        <label>Thinking <select id="botThinking"><option value="">default</option>${thinking}</select></label>
        <label>Parent <select id="botParent"><option value="">none (top level)</option>${parents.map(row => `<option value="${escapeHtml(row.id)}"${bot?.parentId === row.id ? ' selected' : ''}>${escapeHtml(row.name)}</option>`).join('')}</select></label>
        <label>Places <textarea id="botPlaces" rows="3" placeholder="notes: ~/notes&#10;services: tycho:/srv">${escapeHtml(bot ? formatPlaces(bot.places) : '')}</textarea></label>
        ${bot ? '<p class="bot-form-note">A new model restarts the bot. A new identity, places or thinking level take effect at its next context window. A new parent moves the bot with its sub-bots, and its room becomes its new family\'s.</p>' : ''}
        <div class="bot-form-error" id="botFormError" role="alert"></div>
      </div>
      <div class="modal-footer"><button type="submit" class="btn" id="botCreateBtn">${bot ? 'Save' : 'Create and start'}</button></div>
    </form>`;
    document.body.append(overlay);
    const form = overlay.querySelector<HTMLFormElement>('#botNewForm')!;
    const value = (id: string) => (overlay.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`#${id}`)?.value ?? '').trim();
    overlay.querySelector('#botCancelBtn')!.addEventListener('click', closeForm);
    overlay.addEventListener('click', event => { if (event.target === overlay) closeForm(); });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const error = overlay.querySelector<HTMLElement>('#botFormError')!, submit = overlay.querySelector<HTMLButtonElement>('#botCreateBtn')!;
      error.textContent = '';
      const current = resolveHost();
      if (!current || current.hostId !== captured.hostId || current.base !== captured.base) {
        error.textContent = 'Bots host changed; reopen the form.';
        return;
      }
      let body: Record<string, unknown>;
      try {
        body = { name: value('botName'), identity: value('botIdentity'), places: parsePlaces(value('botPlaces')) };
      } catch (problem) { error.textContent = errorMessage(problem); return; }
      if (value('botModel')) body.model = value('botModel');
      // An edit sets every field: "default" clears the thinking level, and "none" makes the bot top level.
      if (value('botThinking') || bot) body.thinking = value('botThinking') || null;
      if (value('botParent') || bot) body.parentId = value('botParent') || null;
      submit.disabled = true;
      try {
        const saved = await sendJson(options.request, current, bot ? `/api/bots/${encodeURIComponent(bot.id)}` : '/api/bots', body, bot ? 'PATCH' : 'POST');
        if (disposed) return;
        const row = decodeBots({ bots: [record(saved) ? saved.bot : null] })[0];
        closeForm();
        await load(); await options.refresh();
        if (disposed) return;
        if (bot) options.status(`Saved ${row?.name ?? bot.name}`);
        else if (row) {
          const created = bots.find(entry => entry.id === row.id) ?? row;
          options.select(created.sessionId, current.hostId);
        }
      } catch (problem) {
        if (disposed) return;
        error.textContent = errorMessage(problem); submit.disabled = false;
      }
    });
    overlay.querySelector<HTMLInputElement>('#botName')!.focus();
  }

  function mount() {
    // Capture: these buttons sit inside session rows, whose own click selects the session.
    document.addEventListener('click', event => {
      const target = event.target instanceof Element ? event.target : null;
      const button = target?.closest<HTMLButtonElement>('.bot-new-btn, .bot-edit-btn, .bot-retire-btn, .bot-change-undo');
      if (!button || disposed) return;
      event.preventDefault(); event.stopPropagation();
      if (button.classList.contains('bot-new-btn')) openForm();
      else if (button.classList.contains('bot-edit-btn')) {
        const bot = bots.find(row => row.id === button.dataset.botId);
        if (bot) openForm(bot);
      } else if (button.classList.contains('bot-retire-btn')) void retire(button.dataset.botId || '');
      else void undo(button);
    }, { capture: true, signal: lifetime.signal });
    // The ◆ chip is a span with role=button: Enter and Space press it like a button.
    document.addEventListener('keydown', event => {
      const chip = event.target instanceof HTMLElement && event.target.id === 'sessionHarness' ? event.target : null;
      if (!chip?.dataset.botMenu || disposed || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault(); chip.click();
    }, { signal: lifetime.signal });
    void sync();
  }

  function dispose() { disposed = true; loadSeq++; inFlight = null; disarm(); lifetime.abort(); closeForm(); closeNotes(); chatMenu.dispose(); }

  return { get list(): readonly SidebarBot[] { return bots; }, get hostId(): string | null { return botsHostId; }, get armed() { return armed; },
    load, sync, mount, dispose, syncHeader, openChatMenu, closeChatMenu, get chatMenuOpen() { return chatMenu.open; },
    openNotes, closeNotes, notesOpen: () => notesRequest !== null };
}
