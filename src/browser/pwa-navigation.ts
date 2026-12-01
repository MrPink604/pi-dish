const IN_APP_PAGE_RE = /^\/(?:page|forms|share)\//;
const MOBILE_OR_PWA_QUERIES = [
  '(display-mode: standalone)',
  '(display-mode: fullscreen)',
  '(display-mode: minimal-ui)',
  '(max-width: 768px)',
] as const;

export function isMobileOrStandalonePwa(win: Window | null | undefined): boolean {
  if (!win) return false;
  if ((win.navigator as { standalone?: boolean } | undefined)?.standalone === true) return true;
  if (typeof win.matchMedia !== 'function') return false;
  return MOBILE_OR_PWA_QUERIES.some(query => win.matchMedia(query).matches);
}

export function onMobileOrPwaChange(win: Window | null | undefined, onChange: () => void): () => void {
  if (!win || typeof win.matchMedia !== 'function') return () => {};
  const removers: Array<() => void> = [];
  for (const query of MOBILE_OR_PWA_QUERIES) {
    const mql = win.matchMedia(query);
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      removers.push(() => mql.removeEventListener('change', onChange));
    }
  }
  return () => { for (const remove of removers) remove(); };
}

/**
 * In a standalone PWA or mobile viewport, opening a same-origin `/page/...`,
 * `/forms/...`, or `/share/...` link via `target="_blank"` spawns an in-scope
 * context with no history, so Android Back exits the PWA. Keeping these routes
 * in the current browsing context preserves `/` in history while desktop keeps tabs.
 */
export function sameWindowArtifactUrl(win: Window | null | undefined, href: string | null | undefined): string | null {
  if (!win || !href || !isMobileOrStandalonePwa(win)) return null;
  try {
    const target = new URL(href, win.location.href);
    if (target.origin !== win.location.origin) return null;
    if (!IN_APP_PAGE_RE.test(target.pathname)) return null;
    return target.href;
  } catch {
    return null;
  }
}

/**
 * Returns to the previous history entry when one exists, or replaces the
 * current entry with `/` on a cold open — never pushing a new entry.
 */
export function exitToApp(win: Window): void {
  if (win.history.length > 1) {
    win.history.back();
    return;
  }
  // Resolve '/' against location.href so a document <base> tag does not alter the fallback target.
  let rootHref = '/';
  try { rootHref = new URL('/', win.location.href).href; } catch {}
  win.location.replace(rootHref);
}
