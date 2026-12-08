import type { MarkedRuntime, HighlightRuntime, MarkdownToken } from './rich-text-vendors';
import type { KatexRenderer } from '../core/helper-types';
import { resolveVersionedAssetUrl, type createBrowserAssets } from './browser-assets';
import type { createDiagrams } from './diagrams';
import { escapeHtml } from '../core/helper-format';
import { createMathExtensions } from '../core/helper-markdown';
import { sanitizeMarkdownUrl, diagramKindForFence, looksLikeFilePath, findPathTokens, ARTIFACT_PATH_RE } from './helper-markdown';
import type { SessionState } from './session-state';
import { findInlineAgentRefs, matchCodeAgentRef, mayContainHostAgentRef, renderAgentRefChip, type AgentRefSession } from './agent-ref';
import type { StreamingBlockState, StreamingFrame } from './streaming-render';
import { record } from '../core/helper-values';
import { createTableControls } from './table-controls';
import { createVideoControls, type VideoEnhanceContext } from './video-player';

declare const katex: KatexRenderer | undefined;
const MATH_PENDING_CLASS = 'math-pending', MATH_SOURCE_ATTR = 'data-math-source';
// Counted by the placeholder renderer, never by matching text that mentions the attribute.
let pendingMathRenders = 0;

/**
 * KaTeX stand-in used until the real bundle loads: it keeps the token's exact
 * TeX (escaped) and the display mode the shared renderer chose, so hydration
 * reproduces `katex.renderToString` exactly — and stays inert if it never loads.
 */
const pendingKatex: KatexRenderer = {
  renderToString(source, options) {
    pendingMathRenders++;
    const display = Boolean(options.displayMode);
    return `<span class="${MATH_PENDING_CLASS}" ${MATH_SOURCE_ATTR}="${escapeHtml(source)}" data-math-display="${display}">${escapeHtml(display ? `$$${source}$$` : `$${source}$`)}</span>`;
  },
};

function mathRuntime(): KatexRenderer | null { return typeof katex === 'undefined' ? null : katex; }

/**
 * Top-level block types that may be finalized at all; an unknown/extension
 * token type always stops the committed prefix.
 */
const STABLE_BLOCK_TYPES: Record<string, true> = {
  heading: true, paragraph: true, space: true, code: true, blockquote: true, table: true, hr: true, html: true, blockMath: true, list: true,
};
/**
 * Types that definitively end a list across a blank line; a paragraph or list
 * can still merge into it (an unfinished marker only needs a `.`).
 */
const LIST_TERMINATORS: Record<string, true> = { heading: true, code: true, html: true, hr: true, table: true };

/**
 * Length of the finalized block prefix: ends at a blank line after a block that
 * cannot continue past it, on a line start, with only finalizable token types.
 */
function stablePrefixEnd(source: string, tokens: readonly MarkdownToken[]) {
  const ends: number[] = [], nextContent: (string | null)[] = new Array(tokens.length).fill(null);
  let total = 0, seen: string | null = null;
  for (let i = tokens.length - 1; i >= 0; i--) { nextContent[i] = seen; if (tokens[i].type !== 'space') seen = tokens[i].type; }
  for (const token of tokens) { total += token.raw.length; ends.push(total); }
  let end = 0, previous: string | null = null;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type !== 'space') {
      if (STABLE_BLOCK_TYPES[token.type] !== true) break;
      previous = token.type;
      continue;
    }
    const terminator = nextContent[i];
    if (previous === 'list' && (terminator === null || LIST_TERMINATORS[terminator] !== true)) break;
    if (previous === 'blockquote' && terminator === 'blockquote') break;
    if (source[ends[i] - 1] === '\n') end = ends[i];
  }
  return end;
}
export function createRichText(options: { document: Document; marked: MarkedRuntime | null; highlight: () => HighlightRuntime | null;
  assets: ReturnType<typeof createBrowserAssets>; diagrams: ReturnType<typeof createDiagrams>; sessionState: SessionState;
  assetUrl?: (host: string | null | undefined, path: string) => string;
  retainedRoots?: () => readonly ParentNode[];
  matchRef: (ref: string) => AgentRefSession | null | undefined;
  isKnownHost?: (hostPart: string) => boolean;
  contextHost?: () => string | null;
  hydrateRefs?: (root: ParentNode) => void;
  copy: (text: string) => Promise<unknown>; status: (message: string, type?: string) => void;
}) {
  const { document, sessionState } = options;
  const events = new AbortController(), copyTimers = new Set<ReturnType<typeof setTimeout>>();
  let copies = new WeakMap<HTMLElement, symbol>();
  document.addEventListener('click', event => {
    if (disposed || !(event.target instanceof Element)) return;
    const copy = event.target.closest<HTMLElement>('.code-copy-btn');
    if (copy) {
      const owner = sessionState.captureSelection(), token = Symbol(); copies.set(copy, token);
      const current = () => !disposed && copy.isConnected && copies.get(copy) === token && (owner ? sessionState.ownsSelection(owner) : !sessionState.currentSession);
      const source = copy.closest('.code-block')?.querySelector('pre code')?.textContent || '';
      void options.copy(source).then(() => {
        if (!current()) return; copy.textContent = '✓';
        const timer = setTimeout(() => { copyTimers.delete(timer); if (current()) copy.textContent = '⧉'; }, 1200); copyTimers.add(timer);
      }, () => { if (current()) options.status('Copy failed (clipboard blocked)', 'error'); });
      return;
    }
    const block = event.target.closest<HTMLElement>('.diagram-block'); if (!block) return;
    if (event.target.closest('.diagram-source-btn')) options.diagrams.toggleSource(block);
    else if (event.target.closest('.diagram-zoom-btn')) options.diagrams.openLightbox(block);
  }, { signal: events.signal });
  let disposed = false, mathAssetsPromise: Promise<void> | null = null, highlightAssetsPromise: Promise<HighlightRuntime> | null = null;
  const tables = createTableControls({ document });
  const videos = createVideoControls({ document, sessionState, assetUrl: options.assetUrl });
  options.marked?.use({
    breaks: true,
    gfm: true,
    // Marked's GFM tokenizer accepts both ~text~ and ~~text~~ as deletion.
    // Models commonly use a single tilde literally (paths, approximation,
    // shell syntax), so require the explicit double-tilde form instead.
    tokenizer: {
      del(src) {
        const cap = /^(~~)(?=[^\s~])([\s\S]*?[^\s~])\1(?=[^~]|$)/.exec(src);
        if (!cap) return;
        return {
          type: 'del',
          raw: cap[0],
          text: cap[2],
          tokens: this.lexer.inlineTokens(cap[2]),
        };
      },
    },
    renderer: {
      // Raw HTML stays inert, except a bare inline <br>: GFM table cells cannot
      // hold newlines, so models break cell lines with it.
      html(html, block) {
        const text = typeof html === 'string' ? html : record(html) && typeof html.text === 'string' ? html.text : '';
        return !block && /^<br\s*\/?>$/i.test(text) ? '<br>' : escapeHtml(text);
      },
    },
    walkTokens(token) {
      if (token.type === 'link' || token.type === 'image') token.href = sanitizeMarkdownUrl(token.href);
    },
    // Without the KaTeX bundle the renderer emits inert source-carrying
    // placeholders, so text paints immediately and hydration swaps in KaTeX later.
    extensions: createMathExtensions(() => mathRuntime() || pendingKatex),
  });
function formatMarkdown(text: string) {
  if (!text) return '';
  if (options.marked) {
    try {
      const renders = pendingMathRenders;
      const html = options.marked.parse(text);
      // Only load KaTeX when a math token was actually parsed.
      if (pendingMathRenders !== renders && !mathRuntime()) void loadMathAssets().catch(() => {});
      return linkSessionRefs(safeParsedUrls(html));
    } catch(e) {}
  }
  let html = escapeHtml(text);
  html = html.replace(/```(\w*)\n([\s\S]*?)```/g, (_match, lang, code) => `<pre><code class="language-${lang}">${code.trim()}</code></pre>`);
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\n/g, '<br>');
  return linkSessionRefs(html);
}

const SAFE_URL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** `file:///abs/path#L12` as the file viewer's `path:line`; null for any other file: URL. */
function fileUriPath(href: string): string | null {
  const match = /^file:\/\/(\/[^#?]+)(?:#L(\d+)(?:-L?\d+)?)?$/i.exec(href);
  if (!match) return null;
  let decoded = match[1];
  try { decoded = decodeURIComponent(decoded); } catch {}
  return match[2] ? `${decoded}:${match[2]}` : decoded;
}

// The token check above sees the Markdown source; the browser decodes character
// references in the written attribute (`&#106;avascript:`), so the URL that counts
// is the one it parsed. Anything that is not http(s), mailto or relative goes inert;
// a file: reference stays only as metadata the session-scoped file viewer reads
// (a file link's data-file-path, an image's data-file-src), never as a URL.
function safeParsedUrls(html: string) {
  if (!/\s(?:href|src)=/i.test(html)) return html;
  const template = document.createElement('template'); template.innerHTML = html;
  for (const el of Array.from(template.content.querySelectorAll<HTMLElement>('[href], [src]'))) {
    for (const name of ['href', 'src']) {
      const value = el.getAttribute(name);
      if (value === null) continue;
      let protocol = '';
      try { protocol = new URL(value, document.baseURI).protocol; } catch {}
      if (SAFE_URL_PROTOCOLS.has(protocol)) continue;
      el.removeAttribute(name);
      const filePath = protocol === 'file:' ? fileUriPath(value.trim()) : null;
      if (filePath && el.tagName === 'A' && name === 'href') {
        el.classList.add('file-link');
        el.title = 'Open file';
        el.dataset.filePath = filePath;
      } else if (protocol === 'file:' && el.tagName === 'IMG' && name === 'src') {
        el.dataset.fileSrc = value;
      } else if (name === 'href') {
        el.setAttribute('href', '#');
      }
    }
  }
  return template.innerHTML;
}

// Resolve while rendering, not on click: retained DOM keeps the destination's
// host even after selection changes. Fences, existing links and math stay inert.
function linkSessionRefs(html: string) {
  if (!html.includes('#') && !html.includes('<code>') && !html.includes('~sk1_') && !mayContainHostAgentRef(html, options.isKnownHost)) return html;
  const template = document.createElement('template'); template.innerHTML = html;
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT, {
    acceptNode: node => node.parentElement?.closest('pre, a, button, .agent-ref, .katex, .math-block, .math-pending')
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const nodes: Text[] = []; while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  const contextHost = options.contextHost?.() ?? sessionState.currentSession?.host ?? null;
  const refOpts = { matchRef: options.matchRef, isKnownHost: options.isKnownHost };

  function chipNode(ref: string, session: AgentRefSession | null, label: string, preserveLabel: boolean): HTMLElement | null {
    const htmlChunk = renderAgentRefChip({
      ref,
      session,
      label: preserveLabel ? label : undefined,
      preserveLabel,
      extraClass: 'session-ref-link',
      contextHost,
      titlePrefix: preserveLabel ? 'Open session' : undefined,
    });
    if (!htmlChunk) return null;
    const wrap = document.createElement('template');
    wrap.innerHTML = htmlChunk;
    return wrap.content.firstElementChild as HTMLElement | null;
  }

  for (const node of nodes) {
    const codeParent = node.parentElement?.closest('code');
    if (codeParent) {
      const matched = matchCodeAgentRef(node.data, refOpts);
      if (!matched) continue;
      const chip = chipNode(matched.ref, matched.session, matched.token, matched.preserveLabel);
      if (!chip) continue;
      if (matched.replaceCode && codeParent === node.parentElement && codeParent.childNodes.length === 1) {
        codeParent.replaceWith(chip);
      } else {
        const start = node.data.indexOf(matched.token);
        node.replaceWith(node.data.slice(0, start), chip, node.data.slice(start + matched.token.length));
      }
      continue;
    }
    const found = findInlineAgentRefs(node.data, refOpts);
    if (!found.length) continue;
    const fragment = document.createDocumentFragment();
    let position = 0;
    for (const match of found) {
      const chip = chipNode(match.ref, match.session, match.token, match.preserveLabel);
      if (!chip) continue;
      fragment.append(node.data.slice(position, match.start), chip);
      position = match.end;
    }
    if (position) { fragment.append(node.data.slice(position)); node.replaceWith(fragment); }
  }
  return template.innerHTML;
}

// Post-render pass over final markdown only (streaming skips it to stay cheap, and
// half a diagram is not parseable); must stay idempotent. The wrapper div keeps
// the copy button pinned while the <pre> scrolls horizontally.
function applyHighlight(el?: ParentNode | null, videoContext?: VideoEnhanceContext) {
  const root = el || document.getElementById('messages');
  if (disposed || !root) return;
  const pendingHighlight: { code: HTMLElement; source: string }[] = [];
  root.querySelectorAll<HTMLElement>('.markdown-body pre code, pre.tool-code code').forEach(code => {
    const pre = code.closest('pre');
    if (pre && !pre.parentElement?.classList.contains('code-block')) {
      const wrap = document.createElement('div');
      wrap.className = 'code-block';
      const btn = document.createElement('button');
      btn.className = 'code-copy-btn';
      btn.title = 'Copy code';
      btn.textContent = '⧉';
      pre.replaceWith(wrap);
      wrap.append(btn, pre);
    }
    const kind = diagramKindForFence(fenceLanguage(code), code.textContent);
    if (kind) {
      options.diagrams.prepare(pre?.parentElement || null, kind);
      // hljs's common bundle has no mermaid grammar (auto-detection would be
      // noise); SVG source is XML, which it does highlight.
      if (kind === 'mermaid') code.dataset.highlighted = 'diagram';
    }
    if (code.dataset.highlighted) return;
    const hljs = options.highlight();
    if (!hljs) {
      pendingHighlight.push({ code, source: code.textContent || '' });
      return;
    }
    try { hljs.highlightElement(code); } catch (e) {}
  });
  if (pendingHighlight.length) {
    loadHighlightAssets().then(hljs => {
      if (disposed) return;
      for (const { code, source } of pendingHighlight) {
        if (code.dataset.highlighted || code.textContent !== source) continue;
        try { hljs.highlightElement(code); } catch (e) {}
      }
    }).catch(() => {});
  }
  // A root can hold math parsed while the bundle was still in flight (a
  // restored cached fragment, a final render racing the asset load).
  hydrateMath(root);
  options.diagrams.render(root);
  linkifyFilePaths(root);
  options.hydrateRefs?.(root);
  videos.enhance(root, videoContext);
  tables.enhance(root);
}

function fenceLanguage(code: HTMLElement) {
  const cls = [...code.classList].find((c) => c.startsWith('language-'));
  return cls ? cls.slice('language-'.length) : '';
}

// Idempotent: linked elements are skipped and each .markdown-body's prose is
// walked once (data-linkified). Published artifact paths become real links on
// this origin, not file links.
function linkifyFilePaths(root: ParentNode) {
  const artifactLink = (href: string, label: Node | string) => {
    const link = document.createElement('a');
    link.className = 'published-link';
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener';
    link.append(label);
    return link;
  };
  root.querySelectorAll<HTMLElement>('.markdown-body code, .tool-call-summary, .live-tool-summary').forEach(el => {
    if (el.closest('pre, .video-player') || el.classList.contains('file-link') || el.children.length) return;
    const text = (el.textContent || '').trim();
    if (el.tagName === 'CODE' && el.parentNode && !el.closest('a') && ARTIFACT_PATH_RE.test(text)) {
      // The span moves inside its link; reinsert at its old position.
      const parent = el.parentNode, next = el.nextSibling;
      parent.insertBefore(artifactLink(text, el), next);
    } else if (looksLikeFilePath(text)) {
      el.classList.add('file-link');
      el.title = 'Open file';
    }
  });

  // Bare-file-path and file:// hrefs would navigate to a 404 or be blocked:
  // strip the href and let the delegated click open the file viewer (data-file-path).
  root.querySelectorAll<HTMLAnchorElement>('.markdown-body a[href]').forEach(link => {
    if (link.closest('.video-player') || link.classList.contains('file-link') || link.classList.contains('published-link')) return;
    const href = (link.getAttribute('href') || '').trim();
    if (ARTIFACT_PATH_RE.test(href)) {
      link.classList.add('published-link');
      link.target = '_blank';
      link.rel = 'noopener';
      return;
    }
    const fileUriTarget = fileUriPath(href);
    let targetPath: string | null = null;
    if (fileUriTarget) {
      targetPath = fileUriTarget;
    } else if (looksLikeFilePath(href)) {
      targetPath = href;
    }
    if (!targetPath) return;
    link.classList.add('file-link');
    link.title = 'Open file';
    link.dataset.filePath = targetPath;
    link.removeAttribute('href');
  });

  root.querySelectorAll<HTMLElement>('.markdown-body:not([data-linkified])').forEach(body => {
    body.dataset.linkified = '1';
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        // .diagram-render holds an SVG: a <span> spliced into an SVG <text>
        // renders nothing, so a linkified label would silently vanish.
        return n.parentElement && !n.parentElement.closest('code, a, pre, .file-link, .session-ref-link, .agent-ref, .katex, .math-block, .math-pending, .diagram-render, .video-player')
          ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      },
    });
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    for (const node of nodes) {
      const tokens = findPathTokens(node.data);
      if (!tokens.length) continue;
      const frag = document.createDocumentFragment();
      let pos = 0;
      for (const t of tokens) {
        frag.append(node.data.slice(pos, t.start));
        if (t.artifact) {
          frag.append(artifactLink(t.token, t.token));
        } else {
          const span = document.createElement('span');
          span.className = 'file-link';
          span.title = 'Open file';
          span.textContent = t.token;
          frag.append(span);
        }
        pos = t.end;
      }
      frag.append(node.data.slice(pos));
      node.replaceWith(frag);
    }
  });
}

  /**
   * Only the uncommitted tail is lexed each frame. `'replace'` is the conservative
   * full re-render for first/rewritten/retreating frames, or when CRLF/tab
   * normalization or a reference definition could change committed source.
   */
  function streamMarkdown(previous: StreamingBlockState | null, text: string): StreamingFrame | null {
    if (!options.marked) return null;
    const appendOnly = previous !== null && previous.stableEnd <= text.length && text.startsWith(previous.text);
    const commitFrom = appendOnly && previous ? previous.stableEnd : 0;
    const scan = text.slice(commitFrom);
    let tokens: readonly MarkdownToken[];
    try { tokens = options.marked.lexer(scan); } catch { return null; }
    let covered = 0; for (const token of tokens) covered += token.raw.length;
    const stableEnd = covered === scan.length ? commitFrom + stablePrefixEnd(scan, tokens) : 0;
    if (appendOnly && previous && previous.stableEnd <= stableEnd) {
      return { mode: 'grow', stableEnd, stableHtml: formatMarkdown(text.slice(previous.stableEnd, stableEnd)), tailHtml: formatMarkdown(text.slice(stableEnd)) };
    }
    return { mode: 'replace', stableEnd, stableHtml: formatMarkdown(text.slice(0, stableEnd)), tailHtml: formatMarkdown(text.slice(stableEnd)) };
  }

  /** Swap inert math placeholders for real KaTeX output; idempotent. */
  function hydrateMath(root: ParentNode) {
    const runtime = mathRuntime(); if (disposed || !runtime) return;
    for (const el of root.querySelectorAll<HTMLElement>('.' + MATH_PENDING_CLASS)) {
      const source = el.getAttribute(MATH_SOURCE_ATTR) || '';
      let html: string; try { html = runtime.renderToString(source, { displayMode: el.getAttribute('data-math-display') === 'true', throwOnError: false }); } catch { continue; }
      const template = document.createElement('template'); template.innerHTML = html;
      el.replaceWith(template.content);
    }
  }

  /** Retained transcript fragments are detached from the document, so the
   *  asset-completion pass reaches them through their cache roots too. */
  function hydrateMathRoots() {
    hydrateMath(document);
    for (const root of options.retainedRoots?.() || []) hydrateMath(root);
  }

  /** Load KaTeX on demand and hydrate every pending placeholder once it lands.
   *  A transcript with no math never asks for it. */
  function loadMathAssets() {
    if (disposed) return Promise.reject(new Error('Rich text disposed'));
    return mathAssetsPromise ||= Promise.all([
      options.assets.load('link', { rel: 'stylesheet', href: resolveVersionedAssetUrl(document, 'pi-dish-asset-katex-css', 'vendor/katex.min.css') }),
      options.assets.load('script', { src: resolveVersionedAssetUrl(document, 'pi-dish-asset-katex-js', 'vendor/katex.min.js') }),
    ]).then(() => { if (!disposed) hydrateMathRoots(); })
      .catch(error => { mathAssetsPromise = null; throw error; });
  }
  function loadHighlightAssets() {
    if (disposed) return Promise.reject(new Error('Rich text disposed'));
    return highlightAssetsPromise ||= Promise.all([
      options.assets.load('link', { rel: 'stylesheet', href: resolveVersionedAssetUrl(document, 'pi-dish-asset-hljs-theme', 'vendor/hljs-theme.min.css') }),
      options.assets.load('script', { src: resolveVersionedAssetUrl(document, 'pi-dish-asset-highlight', 'vendor/highlight.js') }),
    ]).then(() => { const runtime = options.highlight(); if (!runtime) throw new Error('Syntax highlighter did not load'); return runtime; })
      .catch(error => { highlightAssetsPromise = null; throw error; });
  }
  return { format: formatMarkdown, stream: streamMarkdown, highlight: applyHighlight, video: videos.render, dispose() { disposed = true; events.abort(); tables.dispose(); videos.dispose(); copies = new WeakMap(); for (const timer of copyTimers) clearTimeout(timer); copyTimers.clear(); } };
}
