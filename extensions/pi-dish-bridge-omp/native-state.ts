import { observeSendUserMessage } from "../pi-dish-bridge/send-observer.js";
import type { ModelMentionCheck } from "../pi-dish-bridge/core.js";
import { field, isHostMethod, isObject, type HostObject, type HostMethod } from "../pi-dish-bridge/host.js";

export type OmpFastModeValue = "off" | "fast" | "ultrafast";

export type OmpNativeProjection = {
  todos: unknown[];
  planMode: unknown | null;
  prewalk: unknown | null;
  goal: unknown | null;
  advisor: { enabled: boolean; active: boolean; overview: unknown | null } | null;
  fastMode: {
    available: boolean;
    enabled: boolean;
    active: boolean;
    mode: OmpFastModeValue;
    ultrafastAvailable: boolean;
  } | null;
};

type HostSession = HostObject;
type Readers = {
  todos?: HostMethod;
  planMode?: HostMethod;
  prewalk?: HostMethod;
  goal?: HostMethod;
  advisorEnabled?: HostMethod;
  advisorActive?: HostMethod;
  advisorOverview?: HostMethod;
  fastModeEnabled?: HostMethod;
  fastModeActive?: HostMethod;
  ultrafastModeEnabled?: HostMethod;
};
type Subscriber = { owner: object; listener: (projection: OmpNativeProjection) => void; signature: string | null };
type ObserverState = {
  // Diagnostics for "capture never fired" reports: how many AgentSession
  // classes got patched and how many accessor calls ever published.
  patches: number;
  publishes: number;
  readers: Readers;
  // The patched prototype is shared by every AgentSession in the process,
  // including OMP's in-process subagents. Captures are keyed by the session's
  // SessionManager — the same object OMP hands the extension runner as
  // ctx.sessionManager — so a bridge only ever sees its own session.
  sessions: WeakMap<object, HostSession>;
  subscribers: Set<Subscriber>;
  // Wrappers dispatch through the shared state, so a reloaded module copy
  // takes over publication without re-wrapping the prototype.
  publish: (session: HostSession) => void;
};

const STATE_KEY = Symbol.for("pi-dish-bridge.omp-native-state");
const PATCHED_KEY = Symbol.for("pi-dish-bridge.omp-native-state-patched");
// Prototypes marked `true` carry the unscoped wrappers of module copies that
// predate ownership; they are re-patched on load.
const PATCH_VERSION = 2;
// The symbol registry deliberately survives OMP's extension module reload.
const sharedGlobal = globalThis as unknown as Record<PropertyKey, unknown>;
const cachedState = sharedGlobal[STATE_KEY];
const state: ObserverState = isObserverState(cachedState) ? cachedState : {
  patches: counter(cachedState, "patches"),
  publishes: counter(cachedState, "publishes"),
  // Readers captured by an older copy are the host originals; keep them so
  // re-patching can drop that copy's reader wrappers.
  readers: legacyReaders(cachedState),
  sessions: new WeakMap<object, HostSession>(),
  subscribers: new Set<Subscriber>(),
  publish,
};
state.publish = publish;
sharedGlobal[STATE_KEY] = state;

function isObserverState(value: unknown): value is ObserverState {
  return isObject(value) && value.sessions instanceof WeakMap && value.subscribers instanceof Set &&
    isObject(value.readers) && typeof value.patches === "number" && typeof value.publishes === "number";
}

function counter(value: unknown, key: string): number {
  return isObject(value) && typeof value[key] === "number" ? value[key] : 0;
}

function legacyReaders(value: unknown): Readers {
  if (!isObject(value) || !isObject(value.readers)) return {};
  const readers: Readers = {};
  for (const [key, reader] of Object.entries(value.readers)) {
    if (typeof reader === "function") readers[key as keyof Readers] = reader as HostMethod;
  }
  return readers;
}

function isHostConstructor(value: unknown): value is { prototype: HostSession } {
  return typeof value === "function" && "prototype" in value && !!value.prototype && typeof value.prototype === "object";
}

// OMP's u0o(): an OpenAI-compatible direct provider (not fireworks or
// github-copilot) speaking an OpenAI wire protocol with OpenAI identity.
function isOpenAiCompatible(model: Record<string, unknown>): boolean {
  const provider = typeof model.provider === "string" ? model.provider : "";
  if (provider === "fireworks" || provider === "github-copilot") return false;
  const api = typeof model.api === "string" ? model.api : "";
  if (api !== "openai-completions" && api !== "openai-responses" && api !== "openai-codex-responses") return false;
  const identity = isObject(model.identity) ? model.identity : null;
  return !!identity && identity.class === "openai";
}

/**
 * OMP's TWe("priority", model) gate behind /fast: whether the priority tier
 * (OpenAI service_tier=priority, Anthropic speed=fast, Google priority) can
 * engage for this model. Mirrors the 18.4 host; a drifting host still refuses
 * at setFastMode(), which surfaces as a failed toggle instead of a wrong icon.
 */
export function ompFastModeAvailable(model: unknown): boolean {
  if (!isObject(model)) return false;
  // Codex models advertise their tiers; a list that omits priority is a hard
  // no even though the provider family itself supports it.
  if (model.api === "openai-codex-responses" && Array.isArray(model.serviceTiers)
      && model.serviceTiers.length > 0 && !model.serviceTiers.includes("priority")) return false;
  const provider = typeof model.provider === "string" ? model.provider : "";
  if (provider === "anthropic" || provider === "openai" || provider === "openai-codex") return true;
  if (provider === "openrouter") {
    const identity = isObject(model.identity) ? model.identity : null;
    return !!identity && (identity.class === "openai" || identity.class === "gemini");
  }
  if (model.api === "anthropic-messages") return false;
  if (provider === "google" || provider === "google-vertex" || provider === "fireworks") return true;
  return isOpenAiCompatible(model);
}

/**
 * Whether OMP can send `service_tier="ultrafast"` for this model: direct
 * OpenAI API (unless a non-empty `serviceTiers` list omits it), or Codex /
 * OpenAI-compatible relays whose discovered `serviceTiers` lists `ultrafast`.
 */
export function ompUltrafastModeAvailable(model: unknown): boolean {
  if (!isObject(model)) return false;
  const provider = typeof model.provider === "string" ? model.provider : "";
  if (provider === "openai") {
    if (Array.isArray(model.serviceTiers) && model.serviceTiers.length > 0) {
      return model.serviceTiers.includes("ultrafast");
    }
    return true;
  }
  if (provider === "openai-codex" || model.api === "openai-codex-responses" || isOpenAiCompatible(model)) {
    return Array.isArray(model.serviceTiers) && model.serviceTiers.includes("ultrafast");
  }
  return false;
}

/** Fast-mode state read straight off a captured AgentSession; null when the host lacks the API. */
export function ompFastModeStateOf(session: HostSession | null): OmpNativeProjection["fastMode"] {
  if (!isObject(session) || typeof session.isFastModeEnabled !== "function") return null;
  let enabled: unknown;
  try { enabled = Reflect.apply(session.isFastModeEnabled as (this: HostSession) => unknown, session, []); } catch { return null; }
  if (typeof enabled !== "boolean") return null;
  let active = false;
  if (typeof session.isFastModeActive === "function") {
    try { active = Reflect.apply(session.isFastModeActive as (this: HostSession) => unknown, session, []) === true; } catch {}
  }
  let ultrafastEnabled = false;
  if (typeof session.isUltrafastModeEnabled === "function") {
    try { ultrafastEnabled = Reflect.apply(session.isUltrafastModeEnabled as (this: HostSession) => unknown, session, []) === true; } catch {}
  }
  const priorityAvailable = ompFastModeAvailable(session.model);
  const ultrafastAvailable = typeof session.setUltrafastMode === "function" && ompUltrafastModeAvailable(session.model);
  const mode: OmpFastModeValue = ultrafastEnabled ? "ultrafast" : enabled ? "fast" : "off";
  return {
    available: priorityAvailable || ultrafastAvailable,
    enabled: enabled || ultrafastEnabled,
    active,
    mode,
    ultrafastAvailable,
  };
}

export type OmpFastModeSetResult = { ok: boolean; state: OmpNativeProjection["fastMode"]; message?: string };

/** `provider/id` of a host model object, or null when it is not one. */
function modelSelector(model: unknown): string | null {
  if (!isObject(model)) return null;
  const provider = model.provider;
  const id = model.id;
  return typeof provider === "string" && provider && typeof id === "string" && id ? `${provider}/${id}` : null;
}

/**
 * The session's picker/mention scope as model objects; null when the host has
 * no allow-list (OMP then falls back to every credentialed model) or when the
 * session was never captured. `session.scopedModels` is the same list the
 * Alt+P picker cycles and ModelMentionRegistry.resolve() searches.
 */
export function ompScopedModels(sessionManager: unknown): unknown[] | null {
  const session = getOmpNativeSession(sessionManager);
  if (!session) return null;
  let scoped: unknown;
  try { scoped = session.scopedModels; } catch { return null; }
  if (!Array.isArray(scoped) || scoped.length === 0) return null;
  const models = scoped
    .map(entry => (isObject(entry) ? entry.model : undefined))
    .filter((model): model is HostObject => isObject(model));
  return models.length > 0 ? models : null;
}

/**
 * Which of `selectors` this OMP session can register as mention agents.
 * AgentSession.resolveModelMention() is the exact call prompt() uses while
 * expanding `^provider/model`, so its answer is authoritative — including the
 * scope check and `:effort` suffix handling — and an unresolved selector is a
 * token OMP would leave as literal text. Null when the session or the method
 * is unavailable (a discovery-loaded bridge, or a host older than mentions).
 */
export function ompMentionCheck(sessionManager: unknown, selectors: readonly string[]): ModelMentionCheck | null {
  const session = getOmpNativeSession(sessionManager);
  if (!session) return null;
  const resolve = session.resolveModelMention;
  if (!isHostMethod(resolve)) return null;
  const unresolved = selectors.filter(selector => {
    try { return !isObject(Reflect.apply(resolve, session, [selector])); } catch { return false; }
  });
  const scope = (ompScopedModels(sessionManager) ?? [])
    .map(modelSelector)
    .filter((selector): selector is string => selector !== null);
  return { scope, unresolved };
}

/** Set fast/ultrafast mode on the captured AgentSession (its setFastMode/setUltrafastMode). */
export function setOmpFastMode(sessionManager: unknown, target: boolean | OmpFastModeValue): OmpFastModeSetResult {
  const mode: OmpFastModeValue = target === true ? "fast" : target === false ? "off" : target;
  const session = getOmpNativeSession(sessionManager);
  const state = ompFastModeStateOf(session);
  if (!session || !state) {
    return { ok: false, state: null, message: "Fast mode is unavailable on this OMP session." };
  }
  if (mode === "ultrafast") {
    if (typeof session.setUltrafastMode !== "function") {
      return { ok: false, state, message: "Ultrafast mode needs an OMP with AgentSession.setUltrafastMode." };
    }
    if (!state.ultrafastAvailable) {
      return { ok: false, state, message: "Ultrafast mode is unavailable for the current model." };
    }
    let ok = false;
    try {
      ok = Reflect.apply(session.setUltrafastMode as (this: HostSession, fast: boolean) => unknown, session, [true]) === true;
    } catch {}
    return { ok, state: ompFastModeStateOf(session), message: ok ? undefined : "Ultrafast mode is unavailable for the current model." };
  }
  if (typeof session.setFastMode !== "function") {
    return { ok: false, state, message: "Fast mode needs an OMP with AgentSession.setFastMode." };
  }
  if (mode === "fast" && !ompFastModeAvailable(session.model)) {
    return { ok: false, state, message: "Fast mode is unavailable for the current model." };
  }
  let ok = false;
  try {
    ok = Reflect.apply(session.setFastMode as (this: HostSession, fast: boolean) => unknown, session, [mode === "fast"]) === true;
  } catch {}
  if (mode === "off" && typeof session.setUltrafastMode === "function") {
    const after = ompFastModeStateOf(session);
    if (after?.mode === "ultrafast") {
      try {
        ok = Reflect.apply(session.setUltrafastMode as (this: HostSession, fast: boolean) => unknown, session, [false]) === true || ok;
      } catch {}
    }
  }
  return { ok, state: ompFastModeStateOf(session), message: ok ? undefined : "Fast mode is unavailable for the current model." };
}

function readProjection(session: HostSession): OmpNativeProjection {
  const call = (reader: HostMethod | undefined, fallback: unknown): unknown => {
    if (!reader) return fallback;
    try { return Reflect.apply(reader, session, []); } catch { return fallback; }
  };
  // The stored methods are the originals, not the publication wrappers.
  // Calling them here therefore cannot re-enter publish(). Each accessor is
  // feature-detected on its own: an OMP too old for one still projects the rest.
  const todos = call(state.readers.todos, []);
  const advisorEnabled = call(state.readers.advisorEnabled, undefined);
  const fastEnabled = call(state.readers.fastModeEnabled, undefined);
  const ultrafastEnabled = call(state.readers.ultrafastModeEnabled, false) === true;
  const priorityAvailable = ompFastModeAvailable(session.model);
  const ultrafastAvailable = typeof session.setUltrafastMode === "function" && ompUltrafastModeAvailable(session.model);
  return {
    todos: Array.isArray(todos) ? todos : [],
    planMode: call(state.readers.planMode, null),
    prewalk: call(state.readers.prewalk, null),
    // getGoalModeState() returns undefined until a goal exists.
    goal: call(state.readers.goal, null) ?? null,
    advisor: typeof advisorEnabled === "boolean" ? {
      enabled: advisorEnabled,
      active: call(state.readers.advisorActive, false) === true,
      overview: call(state.readers.advisorOverview, null) ?? null,
    } : null,
    // isFastModeEnabled() predates isFastModeActive() by a wide margin; a
    // session whose host exposes neither (OMP < 17) projects no fast mode.
    fastMode: typeof fastEnabled === "boolean" ? {
      available: priorityAvailable || ultrafastAvailable,
      enabled: fastEnabled || ultrafastEnabled,
      active: call(state.readers.fastModeActive, false) === true,
      mode: ultrafastEnabled ? "ultrafast" : fastEnabled ? "fast" : "off",
      ultrafastAvailable,
    } : null,
  };
}

function publish(session: HostSession): void {
  state.publishes += 1;
  const owner = session.sessionManager;
  if (!isObject(owner)) return;
  state.sessions.set(owner, session);
  let projection: OmpNativeProjection | null = null;
  let signature = "";
  for (const subscriber of state.subscribers) {
    if (subscriber.owner !== owner) continue;
    if (!projection) {
      projection = readProjection(session);
      try { signature = JSON.stringify(projection); } catch { return; }
    }
    if (signature === subscriber.signature) continue;
    subscriber.signature = signature;
    try { subscriber.listener(projection); } catch {}
  }
}

function patchAgentSession(AgentSession: { prototype: HostSession }): void {
  const proto = AgentSession.prototype;
  const marker = proto[PATCHED_KEY];
  const legacy = marker === true;
  const current = marker === PATCH_VERSION;
  proto[PATCHED_KEY] = PATCH_VERSION;
  state.patches += 1;

  const capture = (name: string, readerKey?: keyof Readers) => {
    // Readers already present point at the unwrapped host methods and must not
    // be replaced with a wrapper (that would recurse through publish). A
    // current prototype may still need newly added readers, while its existing
    // setters need no wrap. A legacy prototype gets fresh reader wrappers
    // around the stored originals; its setter wrappers stay underneath the new
    // ones and publish only to legacy listeners.
    if (readerKey && state.readers[readerKey] && !legacy) return;
    if (!readerKey && current) return;
    const candidate = proto[name];
    if (!isHostMethod(candidate)) return;
    const original = (readerKey && state.readers[readerKey]) || candidate;
    if (readerKey) state.readers[readerKey] = original;
    proto[name] = function (this: HostSession, ...args: unknown[]) {
      const result = Reflect.apply(original, this, args);
      state.publish(this);
      return result;
    };
  };

  capture("getTodoPhases", "todos");
  capture("getPlanModeState", "planMode");
  capture("getPrewalkState", "prewalk");
  // OMP reads goal state on every status-line render and writes it on every
  // mode transition, so capturing both keeps the projection fresh without a
  // poller of our own.
  capture("getGoalModeState", "goal");
  // Advisor runtime status can change after model discovery without going
  // through a setter. OMP's status line reads this overview on render; wrap
  // the read as a publication trigger while readProjection calls the stored
  // original methods to avoid recursion.
  capture("isAdvisorEnabled", "advisorEnabled");
  capture("isAdvisorActive", "advisorActive");
  capture("getAdvisorStatusOverview", "advisorOverview");
  // Fast mode: OMP's status line reads the enabled/active accessors on every
  // render, and /fast or /ultrafast flips them through these writers — wrapping
  // both keeps the projection (and the registry's fastMode) current without a poller.
  capture("isFastModeEnabled", "fastModeEnabled");
  capture("isFastModeActive", "fastModeActive");
  capture("isUltrafastModeEnabled", "ultrafastModeEnabled");
  capture("setFastMode");
  capture("toggleFastMode");
  capture("setUltrafastMode");
  capture("toggleUltrafastMode");
  capture("setTodoPhases");
  capture("setPlanModeState");
  capture("setGoalModeState");
  capture("setAdvisorEnabled");
  capture("toggleAdvisorEnabled");
  capture("applyAdvisorConfigs");
  capture("subscribe");
  observeSendUserMessage(AgentSession);
}

// OMP's executable provides this package; fake lineage hosts do not, so the
// dynamic import stays inside try/catch. The specifier MUST stay a string
// literal: OMP's loader rewrites literal bare specifiers to bundled modules,
// while a variable one resolves on disk and silently disables the projection.
try {
  const host: unknown = await import("@oh-my-pi/pi-coding-agent");
  const AgentSession = field(host, "AgentSession");
  if (isHostConstructor(AgentSession)) patchAgentSession(AgentSession);
} catch {}

// Exported for pi-dish's fake OMP host, which cannot install OMP's package and
// so patches a stand-in AgentSession class with the same prototype shape.
export function patchOmpAgentSession(AgentSession: unknown): void {
  if (isHostConstructor(AgentSession)) patchAgentSession(AgentSession);
}

// The live AgentSession owning `sessionManager` (the bridge's
// ctx.sessionManager), stashed by its first patched-accessor call. /btw needs
// the instance (AgentSession.runEphemeralTurn) — the projection only exposes
// derived state. Null until OMP first calls one of the patched accessors on
// that session (subscribe at session start, or any status-line read), so
// callers must treat null as "no session yet", not an error.
export function getOmpNativeSession(sessionManager: unknown): HostSession | null {
  return isObject(sessionManager) ? state.sessions.get(sessionManager) ?? null : null;
}

export function getOmpNativeProjection(sessionManager: unknown): OmpNativeProjection | null {
  const session = getOmpNativeSession(sessionManager);
  return session ? readProjection(session) : null;
}

/** Fast-mode state for the bridge descriptor (registry, snapshot, commands). */
export function ompFastModeState(sessionManager: unknown): OmpNativeProjection["fastMode"] {
  return ompFastModeStateOf(getOmpNativeSession(sessionManager));
}

// Capture health for /btw-style consumers: a patched class that never
// published means the host built its session from a different AgentSession
// (or an import failure kept the patch from ever applying).
export function getOmpNativeCaptureStats(sessionManager: unknown): { patches: number; publishes: number; captured: boolean } {
  return { patches: state.patches, publishes: state.publishes, captured: getOmpNativeSession(sessionManager) !== null };
}

export function subscribeOmpNativeProjection(
  sessionManager: unknown,
  listener: (projection: OmpNativeProjection) => void,
): () => void {
  if (!isObject(sessionManager)) return () => {};
  const subscriber: Subscriber = { owner: sessionManager, listener, signature: null };
  state.subscribers.add(subscriber);
  return () => state.subscribers.delete(subscriber);
}
