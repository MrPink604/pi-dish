/**
 * A fixed `.context-menu` popover under a control. An outside click closes it;
 * scrolling carries it with its anchor, and it closes once the anchor leaves the
 * viewport or the DOM. One element per menu, created on first use. `end` aligns
 * its right edge with the anchor's (header-right buttons), `start` its left edge.
 */
export function createAnchoredMenu(document: Document, id: string, className: string, align: 'start' | 'end' = 'end') {
  let menu: HTMLElement | null = null, token: symbol | null = null, events = new AbortController();
  function close() { token = null; events.abort(); if (menu) { menu.style.display = 'none'; menu.replaceChildren(); } }
  function place(el: HTMLElement, anchor: HTMLElement) {
    const view = document.defaultView; if (!view) return;
    const rect = anchor.getBoundingClientRect();
    el.style.left = '0px'; el.style.top = '0px';
    const width = el.offsetWidth, height = el.offsetHeight;
    const left = align === 'start' ? rect.left : rect.right - width;
    el.style.left = `${Math.max(8, Math.min(left, view.innerWidth - width - 8))}px`;
    el.style.top = `${rect.bottom + 4 + height > view.innerHeight - 8 ? Math.max(8, rect.top - height - 4) : rect.bottom + 4}px`;
  }
  function show(anchor: HTMLElement, html: string) {
    close();
    if (!menu) { menu = document.createElement('div'); menu.id = id; menu.className = className; document.body.append(menu); }
    const el = menu, owner = Symbol(id); token = owner; events = new AbortController();
    const { signal } = events, current = () => token === owner && !signal.aborted;
    el.innerHTML = html; el.style.display = 'block'; place(el, anchor);
    // Registered after the opening click finishes propagating.
    setTimeout(() => {
      if (current()) document.addEventListener('click', event => { if (current() && event.target instanceof Node && !el.contains(event.target)) close(); }, { signal });
    }, 0);
    // Scrolling (including the on-screen keyboard's, when a field inside takes
    // focus) carries the menu with its anchor.
    const follow = () => {
      if (!current()) return;
      const rect = anchor.getBoundingClientRect(), view = document.defaultView;
      if (!anchor.isConnected || !view || rect.bottom < 0 || rect.top > view.innerHeight) close(); else place(el, anchor);
    };
    document.addEventListener('scroll', event => { if (!(event.target instanceof Node && el.contains(event.target))) follow(); }, { capture: true, signal });
    document.defaultView?.addEventListener('resize', follow, { signal });
    return { el, signal, current };
  }
  return { show, close, place, get open() { return token !== null; }, dispose() { close(); menu?.remove(); menu = null; } };
}
