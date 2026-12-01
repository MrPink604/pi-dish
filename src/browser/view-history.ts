import { record } from '../core/helper-values';

/**
 * The one owner of the app's own history entries: the review inbox takeover,
 * the deck a tapped inbox row covers it with, and the review lightbox. A surface
 * holds a layer; its entry carries `state[key] = token`. Keys and token shapes
 * are shared with older app.js builds across reloads, so they never change.
 *
 * `history.back()` is asynchronous: an entry pushed before an earlier
 * programmatic Back lands is popped instead. A layer's push waits for every
 * pending programmatic Back, and the popstate those Backs cause never reaches
 * `onUserPopState` listeners.
 */
export type ViewLayerKey = 'piDishReviewInbox' | 'piDishReviewLightbox';
type Token = string | number;

export interface ViewLayer {
  /** The entry this layer pushed and still holds. */
  readonly token: Token | null;
  /** Pushes this layer's entry once pending Backs land, if `wanted()` still holds and none is held. */
  push(wanted: () => boolean): void;
  /** A programmatic close: pops the held entry when it is the current one. */
  pop(): void;
  /** The held entry is already gone (the user went Back): forget it. */
  release(): void;
  /** Pushes an untagged entry above the held one and forgets it: Back returns to it, and `adopt` takes it again. */
  cover(): void;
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

const KEYS: readonly ViewLayerKey[] = ['piDishReviewInbox', 'piDishReviewLightbox'];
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
  function pushEntry(next: Record<string, unknown> | null): boolean {
    try { win.history.pushState(next, '', win.location.href); return true; } catch { return false; }
  }
  function settle(next: number): void {
    pending = next;
    clearTimeout(timer);
    if (pending) { timer = setTimeout(() => settle(0), SETTLE_MS); return; }
    for (const run of waiting.splice(0)) run();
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
      push(wanted) {
        const run = () => {
          if (held !== null || !wanted()) return;
          const token: Token = key === 'piDishReviewInbox' ? `${bootId}:${++seq}` : ++seq;
          if (pushEntry({ ...state(), [key]: token })) { held = token; issued.add(token); }
        };
        if (pending) waiting.push(run); else run();
      },
      pop() {
        const token = held;
        held = null;
        if (token !== null && tagged() === token) back();
      },
      release() { held = null; },
      cover() {
        if (held !== null && tagged() === held) pushEntry(without(key));
        held = null;
      },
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
