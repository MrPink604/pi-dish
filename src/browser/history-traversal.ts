/**
 * Programmatic `history.back()` calls still on their way, shared by every
 * surface that owns a history entry (the review lightbox and the review inbox).
 * `back()` is asynchronous: a surface that pushes its entry before an earlier
 * Back lands has that entry popped instead. Surfaces push through `afterBacks`
 * and listen through `onUserPopState`, which skips programmatic Backs.
 */
interface Traversal { pending: number; readonly landed: WeakSet<Event>; readonly waiting: (() => void)[]; timer?: ReturnType<typeof setTimeout> }

/** A Back that never produces a popstate (nothing to go back to) must not hold pushes forever. */
const SETTLE_MS = 1000;
const traversals = new WeakMap<Window, Traversal>();

function settle(traversal: Traversal, pending: number): void {
  traversal.pending = pending;
  clearTimeout(traversal.timer);
  if (pending) { traversal.timer = setTimeout(() => settle(traversal, 0), SETTLE_MS); return; }
  for (const run of traversal.waiting.splice(0)) run();
}

function traversalOf(win: Window): Traversal {
  const known = traversals.get(win);
  if (known) return known;
  const traversal: Traversal = { pending: 0, landed: new WeakSet(), waiting: [] };
  // Registered before any surface's listener (`onUserPopState` resolves this first), so it marks the event in time.
  win.addEventListener('popstate', event => {
    if (!traversal.pending) return;
    traversal.landed.add(event);
    settle(traversal, traversal.pending - 1);
  }, true);
  traversals.set(win, traversal);
  return traversal;
}

/** Pops the current entry; the popstate it causes is reported by `landed`. */
export function traversalBack(win: Window): void {
  const traversal = traversalOf(win);
  settle(traversal, traversal.pending + 1);
  try { win.history.back(); } catch { settle(traversal, traversal.pending - 1); }
}

/** Runs `push` now, or once every pending programmatic Back has landed. */
export function afterBacks(win: Window, push: () => void): void {
  const traversal = traversalOf(win);
  if (traversal.pending) traversal.waiting.push(push); else push();
}

/** Listens for popstate the user caused; a programmatic Back landing is skipped. */
export function onUserPopState(win: Window, listener: (event: PopStateEvent) => void, options?: AddEventListenerOptions): void {
  const traversal = traversalOf(win);
  win.addEventListener('popstate', event => { if (!traversal.landed.has(event)) listener(event); }, options);
}
