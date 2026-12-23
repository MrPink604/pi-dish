import { record } from '../core/helper-values';

/**
 * The one owner of the app's own history entries: the review inbox takeover,
 * the full-screen review view, the review lightbox and a full-screen page card. A surface holds a layer;
 * its entry carries `state[key] = token`. Keys and token shapes are shared with
 * older app.js builds across reloads, so they never change.
 *
 * `history.back()` is asynchronous: an entry pushed before an earlier
 * programmatic Back lands is popped instead. A layer's push and pop wait for
 * every pending programmatic Back, and the popstate those Backs cause never
 * reaches `onUserPopState` listeners.
 */
export type ViewLayerKey = 'piDishReviewInbox' | 'piDishReviewView' | 'piDishReviewLightbox' | 'piDishPageCard';
type Token = string | number;

export interface ViewLayer {
  /** The entry this layer pushed and still holds. */
  readonly token: Token | null;
  /** Pushes this layer's entry (at `url()`, else the current URL) once pending Backs land, if `wanted()` still holds and none is held. */
  push(wanted: () => boolean, url?: () => string): void;
  /** Rewrites the held entry's URL in place when it is the current one. */
  replace(url: string): void;
  /** A programmatic close: once pending Backs land, pops the held entry when it is the current one. */
  pop(): void;
  /** The held entry is already gone (the user went Back): forget it. */
  release(): void;
  /** Whether the current entry is the held one. */
  current(): boolean;
  /** Back or Forward onto an entry this layer pushed during this boot: hold it again. */
  adopt(): boolean;
}

export interface ViewHistory {
  layer(key: ViewLayerKey): ViewLayer;
  /** Listens for popstate the user caused; a programmatic Back landing is skipped. */
  onUserPopState(listener: (event: PopStateEvent) => void, options?: AddEventListenerOptions): void;
}

const KEYS: readonly ViewLayerKey[] = ['piDishReviewInbox', 'piDishReviewView', 'piDishReviewLightbox', 'piDishPageCard'];
/** A Back that never produces a popstate (nothing to go back to) must not hold pushes forever. */
const SETTLE_MS = 1000;
const histories = new WeakMap<Window, ViewHistory>();

/** The window's history owner, created on first use. */
export function viewHistory(win: Window): ViewHistory {
  let known = histories.get(win);
  if (!known) { known = createViewHistory(win); histories.set(win, known); }
  return known;
}

function createViewHistory(win: Window): ViewHistory {
  const bootId = Math.random().toString(36).slice(2);
  const landed = new WeakSet<Event>();
  const waiting: (() => void)[] = [];
  const layers = new Map<ViewLayerKey, ViewLayer>();
  let pending = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const state = (): Record<string, unknown> | null => { const value: unknown = win.history.state; return record(value) ? value : null; };
  function without(...keys: ViewLayerKey[]): Record<string, unknown> | null {
    const next = { ...state() };
    for (const key of keys) delete next[key];
    return Object.keys(next).length ? next : null;
  }
  function pushEntry(next: Record<string, unknown> | null, url = win.location.href): boolean {
    try { win.history.pushState(next, '', url); return true; } catch { return false; }
  }
  function settle(next: number): void {
    pending = next;
    clearTimeout(timer);
    if (pending) { timer = setTimeout(() => settle(0), SETTLE_MS); return; }
    while (!pending && waiting.length) waiting.shift()!();
  }
  function back(): void {
    settle(pending + 1);
    try { win.history.back(); } catch { settle(pending - 1); }
  }

  // Registered before any surface's listener, so a programmatic Back is marked before they run.
  win.addEventListener('popstate', event => {
    if (!pending) return;
    landed.add(event);
    settle(pending - 1);
  }, true);
  // A reload leaves the previous boot's tags behind: they no longer name an open surface.
  if (KEYS.some(key => state()?.[key] !== undefined)) {
    try { win.history.replaceState(without(...KEYS), '', win.location.href); } catch {}
  }

  function createLayer(key: ViewLayerKey): ViewLayer {
    const issued = new Set<Token>();
    let held: Token | null = null;
    let seq = 0;
    const tagged = () => state()?.[key];
    return {
      get token() { return held; },
      push(wanted, url) {
        const run = () => {
          if (held !== null || !wanted()) return;
          const token: Token = key === 'piDishReviewLightbox' ? ++seq : `${bootId}:${++seq}`;
          if (pushEntry({ ...state(), [key]: token }, url?.())) { held = token; issued.add(token); }
        };
        if (pending) waiting.push(run); else run();
      },
      replace(url) {
        if (held === null || tagged() !== held) return;
        try { win.history.replaceState(win.history.state, '', url); } catch {}
      },
      pop() {
        const token = held;
        held = null;
        if (token === null) return;
        // An entry above (the view's above the inbox's) copies this tag: check once its own Back has landed.
        const run = () => { if (tagged() === token) back(); };
        if (pending) waiting.push(run); else run();
      },
      release() { held = null; },
      current() { return held !== null && tagged() === held; },
      adopt() {
        const token = tagged();
        if ((typeof token !== 'string' && typeof token !== 'number') || !issued.has(token)) return false;
        held = token;
        return true;
      },
    };
  }

  return {
    layer(key) {
      let layer = layers.get(key);
      if (!layer) { layer = createLayer(key); layers.set(key, layer); }
      return layer;
    },
    onUserPopState(listener, options) {
      win.addEventListener('popstate', event => { if (!landed.has(event)) listener(event); }, options);
    },
  };
}
