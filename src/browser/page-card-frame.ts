/**
 * The document a page card's sandboxed frame runs: the agent's HTML behind a
 * policy and the small `pi` API. pi-dish builds it here, so no server, peer or
 * page can loosen it. The frame's sandbox gives it an opaque origin; the
 * policy keeps it off the network unless the user allowed that; the app's own
 * `frame-src` (installFramePolicy) stops it from navigating itself away.
 */
export const MAX_CARD_VALUE = 16 * 1024;
export const CARD_PING = 'pi-dish-card-ping';

const LOCKED_POLICY = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; "
  + "img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'; "
  + "require-trusted-types-for 'script'; trusted-types default";
const INTERNET_POLICY = "default-src https: data: blob:; script-src https: data: blob: 'unsafe-inline' 'unsafe-eval'; "
  + "style-src https: data: 'unsafe-inline'; connect-src https: wss: data: blob:; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";

/** `pi.send(value)`, the content height, Escape, and an answer to the app's ping (a page that navigated away has none). */
const BRIDGE = `(()=>{
const app=parent,post=m=>app.postMessage({piDishCard:1,...m},'*');
Object.defineProperty(window,'pi',{configurable:true,writable:true,value:Object.freeze({send(value){
const json=JSON.stringify(value),use=navigator.userActivation;
if(json===undefined)throw new TypeError('pi.send needs a JSON value');
if(json.length>${MAX_CARD_VALUE}){post({type:'send'});throw new RangeError('pi.send takes at most ${MAX_CARD_VALUE / 1024} KB of JSON')}
post({type:'send',json,touched:!use||use.hasBeenActive})}})});
addEventListener('message',e=>{if(e.source===app&&e.data==='${CARD_PING}')post({type:'here'})});
addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.isComposing&&!e.defaultPrevented)post({type:'escape'})});
addEventListener('DOMContentLoaded',()=>new ResizeObserver(()=>
post({type:'height',height:document.documentElement.getBoundingClientRect().height})).observe(document.documentElement));
})()`;

/**
 * Chrome (159) lets two things past the policy: WebRTC, and the GET that
 * `<link rel=prerender>` makes. The page therefore gets neither RTC
 * constructors nor any way to make a link or a nested frame (a fresh global
 * with its own RTC): not by tag name, constructor, a new document's root,
 * markup (the default Trusted Types policy, the only one the CSP allows) or a
 * javascript: URL's document. It runs first and keeps its own references, so
 * page code cannot patch it out. `trustedTypes` itself goes, so libraries use
 * the default policy instead of failing to make their own. All this is best
 * effort: a list of the ways known today, and without Trusted Types (older
 * Safari and Firefox) markup built at run time is not covered.
 */
const LOCK = String.raw`(()=>{
const {apply}=Reflect,{exec}=RegExp.prototype,{slice}=String.prototype,D=Document.prototype;
for(const k of Object.getOwnPropertyNames(window))if(/^(webkit)?RTC|^HTML(Link|(I|Fenced)?Frame|FrameSet|Object|Embed)Element$|^XSLTProcessor$/.test(k))delete window[k];
for(const o of[Element.prototype,CharacterData.prototype,ShadowRoot.prototype,D,Document])for(const k of Object.getOwnPropertyNames(o))
if(/^(?!inner|outer|get|insertAdjacent).*HTML(Unsafe)?$|^(write|writeln|open)$/.test(k))delete o[k];
const tag=/^(?:[^]*:)?(?:link|(?:i|fenced)?frame|frameset|object|embed)$/i,markup=/<(?=(?:[^\s<>\/]*:)?(?:link|(?:i|fenced)?frame|frameset|object|embed)[\s\/>]|!ENTITY)/i;
const guard=(o,k,i)=>{const make=o[k];o[k]=function(...a){a[i]=''+(a[i]??'');if(apply(exec,tag,[a[i]]))a[i]='x-blocked';return apply(make,this,a)}};
guard(D,'createElement',0);guard(D,'createElementNS',1);guard(DOMImplementation.prototype,'createDocument',1);
window.trustedTypes?.createPolicy('default',{createScriptURL:s=>s,createScript:(s,type,sink)=>sink==='Location href'?null:s,
createHTML(s){let out='',m;while(m=apply(exec,markup,[s])){out+=apply(slice,s,[0,m.index+1])+'x-';s=apply(slice,s,[m.index+1])}return out+s}});
delete window.trustedTypes;
})()`;

/** The frame's `srcdoc`. `<base>` comes before the policy that forbids the page another one: `#anchors` stay in the page. */
export function cardDocument(html: string, internet: boolean): string {
  const page = internet ? html : html.replace(/<(link|(?:i|fenced)?frame|frameset|object|embed)(?=[\s/>])/gi,
    (_match, tag: string) => tag.toLowerCase() === 'link' ? '<meta' : `<x-${tag}`);
  return '<!doctype html><meta charset="utf-8"><base href="about:srcdoc">'
    + `<meta http-equiv="Content-Security-Policy" content="${internet ? INTERNET_POLICY : LOCKED_POLICY}">`
    + `<meta http-equiv="x-dns-prefetch-control" content="off"><script>${internet ? '' : `${LOCK};`}${BRIDGE}</script>${page}`;
}

/**
 * Limits where any frame of the app may navigate: only the computer-use
 * viewer (its peers' under /hosts, whose documents the hub sandboxes). Without
 * it a card could load `https://elsewhere/?data`, or a published page, which
 * may use the network. Set from script, so it holds whatever HTML loaded this build.
 */
export function installFramePolicy(document: Document, origin: string): void {
  const meta = document.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  // CSP has no syntax for a literal IPv6 host: there the computer-use viewer stays out too.
  meta.content = `frame-src ${origin.includes('[') ? "'none'" : `${origin}/api/cu/spaces/viewer/ ${origin}/hosts/`}`;
  document.head.append(meta);
}

// Characters that could hide or reorder text on screen; JSON.stringify already escapes the C0 controls.
// U+FE0F stays: ordinary emoji carry it.
const HIDDEN_RE = /[\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0e\ufeff\uffa0\ufff9-\ufffb]|\udb40[\udc00-\udfff]/g;

/** The exact text shown to the user and sent: valid JSON with hidden characters escaped. Null when it is not JSON or too large. */
export function cardValueText(json: string): string | null {
  let value: unknown;
  try { value = JSON.parse(json); } catch { return null; }
  for (const indent of [2, 0]) {
    const text = JSON.stringify(value, null, indent)
      .replace(HIDDEN_RE, hidden => hidden.split('').map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''));
    if (new TextEncoder().encode(text).length <= MAX_CARD_VALUE) return text;
  }
  return null;
}
