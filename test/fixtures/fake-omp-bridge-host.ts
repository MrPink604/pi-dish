import * as fs from 'node:fs';
import * as path from 'node:path';
import { createBridge } from '../../extensions/pi-dish-bridge/core.js';
import { bridgeDescriptor, createHarnessBridge } from '../../extensions/pi-dish-bridge-omp/index.js';
import { patchOmpAgentSession } from '../../extensions/pi-dish-bridge-omp/native-state.js';
import { patchOmpExtensionUiController, useOmpFormParser } from '../../extensions/pi-dish-bridge-omp/host-dialogs.js';
import { isObject, type HostObject as HostRecord } from '../../extensions/pi-dish-bridge/host.js';

interface FixtureUI {
  askDialog(questions: unknown): Promise<unknown>;
  select?(title: string, options: readonly string[], dialogOptions?: unknown): Promise<unknown>;
  approve?(prompt: unknown, dialogOptions?: unknown): Promise<unknown>;
  formDialog?(html: string, dialogOptions?: unknown): Promise<unknown>;
}
interface FixtureContext {
  ui: FixtureUI;
  cwd: string;
  model: Readonly<{ provider: string; id: string }>;
  getSystemPrompt(): string;
  getContextUsage(): { tokens: number; contextWindow: number; percent: number };
  sessionManager: {
    getSessionFile(): string;
    getSessionId(): string;
  };
  modelRegistry: {
    getAvailable(): Promise<readonly unknown[]>;
    authStorage?: { listDisabledCredentials(provider?: string): Promise<unknown[]> };
  };
  abort(): void;
  isIdle?: () => boolean;
  hasPendingMessages?: () => boolean;
  getAsyncJobSnapshot?: () => unknown;
  compact?: (instructions?: string) => Promise<void>;
}
type HostHandler = (event: HostRecord, context: FixtureContext) => unknown | Promise<unknown>;

let customEntries = 0;
const handlers = new Map<string, HostHandler[]>();
const pi = {
  on(event: string, handler: HostHandler) {
    const list = handlers.get(event) || [];
    list.push(handler);
    handlers.set(event, list);
  },
  registerCommand() {},
  getCommands() { return []; },
  getActiveTools() { return ['read']; },
  getAllTools() {
    return [
      { name: 'read', description: 'Read a file', parameters: { type: 'object' } },
      { name: 'bash', description: 'Run a command', parameters: { type: 'object' } },
    ];
  },
  getThinkingLevel() { return 'minimal'; },
  setThinkingLevel() {},
  setSessionName() {},
  // OMP 18.18's ExtensionAPI.sendUserMessage(): fire the AgentSession call,
  // keep a rejection to the TUI (`.catch(showError)`) and return the call's
  // promise, which settles only when the turn ends.
  sendUserMessage(content: unknown, options: unknown) {
    const turn = nativeSession?.sendUserMessage(content, options);
    turn?.catch(() => {});
    return turn;
  },
  // OMP's SessionManager.appendCustomEntry() line shape.
  appendEntry(customType: string, data?: unknown) {
    fs.appendFileSync(sessionFile, JSON.stringify({ type: 'custom', customType, data, id: `custom-${++customEntries}`, timestamp: new Date().toISOString() }) + '\n');
  },
};

// OMP 19.4 gives each extension its own view, Object.create(sharedUI) with an
// own setWidget, and each handler a fresh Proxy over that view. Tools such as
// ask read the shared UI, so a wrapper only on the view never sees them.
const extensionViews = new WeakMap<FixtureUI, FixtureUI>();
function extensionView(shared: FixtureUI): FixtureUI {
  let view = extensionViews.get(shared);
  if (!view) {
    view = Object.create(shared, { setWidget: { value() {}, writable: true, enumerable: true, configurable: true } }) as FixtureUI;
    extensionViews.set(shared, view);
  }
  return view;
}

function createHandlerContext(ctx: FixtureContext): FixtureContext {
  const baseUI = extensionView(ctx.ui);
  const delegated = new Map<PropertyKey, unknown>();
  const handlerUI = new Proxy(baseUI, {
    get(target, property) {
      const cached = delegated.get(property);
      if (cached) return cached;
      const value = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      // Methods delegate to the view; assignment writes through to the view.
      const delegate = value.bind(target);
      delegated.set(property, delegate);
      return delegate;
    },
  });
  return { ...ctx, ui: handlerUI };
}

async function emit(event: string, data: HostRecord, ctx: FixtureContext): Promise<void> {
  for (const handler of handlers.get(event) || []) await handler(data, createHandlerContext(ctx));
}

const sessionFile = process.env.FAKE_OMP_SESSION_FILE!;
fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
fs.writeFileSync(sessionFile, JSON.stringify({ type: 'session', id: 'fake-omp', cwd: process.cwd() }) + '\n');

const nativeAskDialog = (): Promise<unknown> => {
  if (process.env.FAKE_OMP_ASK_THROW === '1') throw new Error('fake ask presentation failed');
  return new Promise<unknown>(() => {});
};
const ui: FixtureUI = { askDialog: nativeAskDialog };
const ctx: FixtureContext = {
  ui,
  cwd: process.cwd(),
  model: { provider: 'zai', id: 'glm-4.7-flash' },
  getSystemPrompt() { return 'effective fake OMP system prompt'; },
  getContextUsage() { return { tokens: 100, contextWindow: 200000, percent: 0.05 }; },
  sessionManager: {
    getSessionFile() { return sessionFile; },
    getSessionId() { return 'fake-omp'; },
  },
  modelRegistry: { async getAvailable() { return []; } },
  abort() {},
};

// OMP 18's credential tombstones (AuthStorage.listDisabledCredentials).
if (process.env.FAKE_OMP_DISABLED_CREDENTIALS) {
  const rows = JSON.parse(process.env.FAKE_OMP_DISABLED_CREDENTIALS) as { provider: string }[];
  ctx.modelRegistry.authStorage = {
    async listDisabledCredentials(provider) { return rows.filter(row => !provider || row.provider === provider); },
  };
}

if (process.env.FAKE_OMP_LIFECYCLE_FILE) {
  ctx.isIdle = () => true;
  ctx.hasPendingMessages = () => false;
  ctx.getAsyncJobSnapshot = () => JSON.parse(fs.readFileSync(process.env.FAKE_OMP_LIFECYCLE_FILE!, 'utf8'));
}

if (process.env.FAKE_OMP_HAS_COMPACT === '1') {
  ctx.compact = async (instructions?: string) => {
    fs.writeFileSync(process.env.FAKE_OMP_COMPACT_CALL!, JSON.stringify({ instructions }));
    // Interactive OMP catches compaction failures itself (TUI-only error) and
    // resolves without emitting any session_before_compact/session_compact.
    if (process.env.FAKE_OMP_COMPACT_SWALLOW === '1') return;
    await emit('session_before_compact', { reason: 'manual' }, ctx);
    setTimeout(() => {
      void emit('session_compact', {
        reason: 'manual',
        compactionEntry: { tokensBefore: 100 },
      }, ctx);
    }, 80);
  };
}

// The fake host cannot install OMP's package, so native-state's prototype
// patch is pointed at a stand-in carrying the same AgentSession methods the
// bridge observes in a real OMP process. State moves only through the setters
// OMP itself calls on a transition, so the capture wiring is what publishes.
class FakeOmpAgentSession {
  // OMP hands the extension runner (ctx.sessionManager) and its AgentSession
  // the same SessionManager; in-process subagents own separate ones.
  sessionManager: unknown;
  constructor(sessionManager: unknown) { this.sessionManager = sessionManager; }
  todos: unknown[] = [];
  planMode: unknown = null;
  goal: unknown = undefined;
  advisor: { enabled: boolean; active: boolean; advisors: Array<{ name: string; status: string }> } =
    { enabled: false, active: false, advisors: [] };
  // AgentSession's /fast surface (OMP ≥ 17.x): the model object carries the
  // fields the bridge's eligibility mirror reads.
  model: unknown = { api: 'anthropic-messages', provider: 'anthropic', id: 'claude-fake' };
  fastModeEnabled = false;
  ultrafastModeEnabled = false;
  fastModeActive = false;
  fastModeSettable = true;
  ultrafastModeSettable = true;
  // OMP's AgentSession.scopedModels/resolveModelMention() pair: the picker
  // allow-list that ^model mentions resolve against. Empty simulates a host
  // without enabledModels, where OMP searches every credentialed model.
  scopedModels: Array<{ model: { provider: string; id: string } }> =
    (process.env.FAKE_OMP_MODEL_SCOPE || '').split(',').filter(Boolean).map(selector => {
      const slash = selector.indexOf('/');
      return { model: { provider: selector.slice(0, slash), id: selector.slice(slash + 1) } };
    });
  resolveModelMention(selector: string) {
    const known = this.scopedModels.some(entry => `${entry.model.provider}/${entry.model.id}` === selector);
    return known ? { selector, name: selector } : undefined;
  }
  getTodoPhases() { return this.todos; }
  setTodoPhases(phases: unknown[]) { this.todos = phases; }
  getPlanModeState() { return this.planMode; }
  setPlanModeState(state: unknown) { this.planMode = state; }
  getGoalModeState() { return this.goal; }
  setGoalModeState(state: unknown) { this.goal = state; }
  isAdvisorEnabled() { return this.advisor.enabled; }
  isAdvisorActive() { return this.advisor.enabled && this.advisor.active; }
  getAdvisorStatusOverview() {
    return { configured: this.advisor.advisors.length > 0, advisors: this.advisor.advisors };
  }
  setAdvisorEnabled(enabled: boolean) { this.advisor.enabled = enabled; return this.isAdvisorActive(); }
  isFastModeEnabled() { return this.fastModeEnabled; }
  isFastModeActive() { return this.fastModeActive; }
  isUltrafastModeEnabled() { return this.ultrafastModeEnabled; }
  setFastMode(fast: boolean) {
    if (fast && !this.fastModeSettable) return false;
    this.fastModeEnabled = fast;
    this.ultrafastModeEnabled = false;
    this.fastModeActive = fast;
    return true;
  }
  setUltrafastMode(fast: boolean) {
    if (fast && !this.ultrafastModeSettable) return false;
    this.ultrafastModeEnabled = fast;
    this.fastModeEnabled = fast;
    this.fastModeActive = fast;
    return true;
  }
  subscribe() { return () => {}; }
  // /btw's backing API on the real AgentSession. The bridge mirrors OMP's
  // embedded btw-user template into promptText and replays the chat's earlier
  // turns as `history`. Calls are appended so a follow-up can be asserted
  // against the first turn; nothing here ever touches the session file.
  async runEphemeralTurn(opts: {
    promptText?: string;
    history?: unknown[];
    conversationKey?: string;
    onTextDelta?: (delta: string) => void;
    signal?: AbortSignal;
  } = {}) {
    const callFile = process.env.FAKE_OMP_BTW_CALL;
    if (callFile) {
      const prior: unknown[] = fs.existsSync(callFile) ? JSON.parse(fs.readFileSync(callFile, 'utf8')) : [];
      prior.push({
        promptText: opts.promptText ?? null,
        history: opts.history ?? [],
        conversationKey: opts.conversationKey ?? null,
      });
      fs.writeFileSync(callFile, JSON.stringify(prior));
    }
    // FAKE_OMP_BTW_DELAY_MS holds the turn open so a cancel can arrive first;
    // an abort rejects immediately instead of waiting out the delay.
    const delayMs = Number(process.env.FAKE_OMP_BTW_DELAY_MS || 0);
    if (delayMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const signal = opts.signal;
        if (signal?.aborted) {
          reject(Object.assign(new Error('ephemeral turn aborted'), { name: 'AbortError' }));
          return;
        }
        const onAbort = () => {
          clearTimeout(timer);
          reject(Object.assign(new Error('ephemeral turn aborted'), { name: 'AbortError' }));
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, delayMs);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    if (process.env.FAKE_OMP_BTW_ERROR) throw new Error(process.env.FAKE_OMP_BTW_ERROR);
    const text = process.env.FAKE_OMP_BTW_ANSWER || 'fake btw answer';
    const splitAt = Math.max(1, Math.ceil(text.length / 2));
    opts.onTextDelta?.(text.slice(0, splitAt));
    if (splitAt < text.length) opts.onTextDelta?.(text.slice(splitAt));
    return { replyText: text, assistantMessage: { role: 'assistant', content: [{ type: 'text', text }] } };
  }
  // FAKE_OMP_PROMPT_MODE: 'signed-out' refuses in pre-flight like OMP's
  // missing-credential check; 'admit' starts the agent and keeps the turn
  // running, so the call's promise never settles while the test runs.
  async sendUserMessage(_content: unknown, _options: unknown) {
    if (process.env.FAKE_OMP_SEND_LOG) {
      fs.appendFileSync(process.env.FAKE_OMP_SEND_LOG, JSON.stringify({ content: _content, options: _options ?? null }) + '\n');
    }
    if (process.env.FAKE_OMP_PROMPT_MODE === 'signed-out') {
      throw new Error('No API key found for anthropic.\nUse /login, set an API key environment variable, or create agent.db');
    }
    await emit('agent_start', {}, ctx);
    await new Promise<never>(() => {});
  }
}

const stepFile = process.env.FAKE_OMP_NATIVE_STEP_FILE || '';
let nativeSession: FakeOmpAgentSession | null = null;
let subagentSession: FakeOmpAgentSession | null = null;
// The bridge's getOmpNativeSession reads the native-state capture, which a
// patched-accessor call publishes — OMP's status line does this constantly;
// the fake calls subscribe() once instead. /btw tests need the capture even
// without the projection step driver.
if (stepFile || process.env.FAKE_OMP_HAS_BTW === '1' || process.env.FAKE_OMP_PROMPT_MODE || process.env.FAKE_OMP_MODEL_SCOPE) {
  patchOmpAgentSession(FakeOmpAgentSession);
  nativeSession = new FakeOmpAgentSession(ctx.sessionManager);
  nativeSession.subscribe();
  // An in-process subagent (OMP's task tool) shares the patched prototype
  // but not the session manager; its reads must not reach this bridge.
  subagentSession = new FakeOmpAgentSession({
    getSessionFile() { return path.join(sessionFile.replace(/\.jsonl$/, ''), 'Scout.jsonl'); },
    getSessionId() { return 'fake-omp-subagent'; },
  });
  subagentSession.subscribe();
}
if (stepFile) {
  let appliedSeq: unknown;
  setInterval(() => {
    if (!fs.existsSync(stepFile)) return;
    let step: unknown;
    try { step = JSON.parse(fs.readFileSync(stepFile, 'utf8')); } catch { return; }
    if (!isObject(step) || step.seq === appliedSeq) return;
    appliedSeq = step.seq;
    const session = nativeSession!;
    if (step.subagentRead === true) subagentSession!.getTodoPhases();
    if (Array.isArray(step.todos)) session.setTodoPhases(step.todos);
    if (typeof step.fastMode === 'boolean') session.setFastMode(step.fastMode);
    if (typeof step.ultrafastMode === 'boolean') session.setUltrafastMode(step.ultrafastMode);
    if (isObject(step.fastModeModel)) session.model = step.fastModeModel;
    if ('fastModeSettable' in step) session.fastModeSettable = step.fastModeSettable === true;
    if ('ultrafastModeSettable' in step) session.ultrafastModeSettable = step.ultrafastModeSettable === true;
    if ('goal' in step) session.setGoalModeState(step.goal ?? undefined);
    if (isObject(step.advisor)) {
      session.advisor.active = step.advisor.active === true;
      session.advisor.advisors = Array.isArray(step.advisor.advisors)
        ? step.advisor.advisors.flatMap((value: unknown) => isObject(value) && typeof value.name === 'string' && typeof value.status === 'string'
          ? [{ name: value.name, status: value.status }] : [])
        : [];
      if (step.advisor.readOnly) {
        session.advisor.enabled = step.advisor.enabled === true;
        session.getAdvisorStatusOverview();
      } else {
        session.setAdvisorEnabled(step.advisor.enabled === true);
      }
    }
    fs.writeFileSync(`${stepFile}.ack`, String(step.seq));
  }, 20);
}

const nativeProjection: unknown = process.env.FAKE_OMP_NATIVE_PROJECTION
  ? JSON.parse(process.env.FAKE_OMP_NATIVE_PROJECTION)
  : null;
const projectionListeners = new Set<(projection: unknown) => void>();
const bridgeFactory = nativeProjection
  ? createBridge({
      ...bridgeDescriptor,
      nativeProjection: {
        get: () => nativeProjection,
        subscribe(_sessionManager: unknown, listener: (projection: unknown) => void) {
          projectionListeners.add(listener);
          return () => projectionListeners.delete(listener);
        },
      },
    })
  : createHarnessBridge('fake-spawn-token');
bridgeFactory(pi);
await emit('session_start', {}, ctx);

if (process.env.FAKE_OMP_TURN_ERRORS === '1') {
  // OMP 18.18 never persists a classifier refusal; an ordinary error it does.
  const refusal = (errorMessage: string) => ({
    role: 'assistant', content: [], stopReason: 'error', stopDetails: { type: 'refusal', category: 'cyber' },
    errorMessage, provider: 'anthropic', model: 'claude-opus-5-5', timestamp: 1_790_000_000_000,
  });
  // The refusal walk recovers on a fallback model: not the run's outcome.
  await emit('message_end', { message: refusal('Refusal (cyber): recovered') }, ctx);
  await emit('agent_end', { messages: [], willContinue: true }, ctx);
  await emit('message_end', { message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }], stopReason: 'stop' } }, ctx);
  await emit('agent_end', { messages: [] }, ctx);
  await emit('message_end', { message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: '429 rate limited' } }, ctx);
  await emit('agent_end', { messages: [] }, ctx);
  await emit('message_end', { message: refusal('Refusal (cyber): final') }, ctx);
  await emit('agent_end', { messages: [] }, ctx);
}

if (process.env.FAKE_OMP_ASK_RESULT) {
  const fireAsk = async (): Promise<void> => {
    // Exercise several event-scoped UI proxies before the native tool reaches
    // the shared UI. A bridge must not add another wrapper for each proxy.
    for (let index = 0; index < 8; index++) {
      await emit('tool_execution_update', { toolCallId: `warmup-${index}`, toolName: 'read' }, ctx);
    }
    void Promise.resolve().then(() => ctx.ui.askDialog([
      {
        id: 'deploy',
        question: 'Deploy now?',
        header: 'Release',
        options: [
          { label: 'Yes', description: 'Ship the current build.' },
          { label: 'No', description: 'Keep it staged.' },
        ],
        recommended: 0,
      },
    ])).then((result: unknown) => {
      fs.writeFileSync(process.env.FAKE_OMP_ASK_RESULT!, JSON.stringify(result) ?? 'null');
    }, (error: unknown) => {
      fs.writeFileSync(process.env.FAKE_OMP_ASK_RESULT!, JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
      }));
    });
  };
  const askTrigger = process.env.FAKE_OMP_ASK_TRIGGER_FILE;
  if (askTrigger) {
    // Deferred ask: the driver writes the trigger only after its socket client
    // is connected, so the request can only arrive through the live broadcast
    // — the connect-time replay cannot satisfy it.
    const poll = setInterval(() => {
      if (!fs.existsSync(askTrigger)) return;
      clearInterval(poll);
      void fireAsk();
    }, 20);
  } else {
    void fireAsk();
  }
}

const hostDialogResult = process.env.FAKE_OMP_HOST_DIALOG_RESULT || '';
if (hostDialogResult) {
  // OMP's ExtensionUiController: ui.select and ui.approve delegate to it, and
  // interactive mode calls showCollabAwareSelector directly for cfg:// writes.
  // Each local dialog stays open until its signal dismisses it.
  const results: Record<string, unknown> = { dismissed: [] };
  const record = (key: string, value: unknown) => {
    results[key] = value;
    fs.writeFileSync(hostDialogResult, JSON.stringify(results));
  };
  const localDialog = (name: string, dialogOptions: unknown) => new Promise<undefined>(resolve => {
    const signal = isObject(dialogOptions) ? dialogOptions.signal : undefined;
    if (signal instanceof AbortSignal) signal.addEventListener('abort', () => {
      record('dismissed', [...results.dismissed as string[], name]);
      resolve(undefined);
    });
  });
  class FakeExtensionUiController {
    showCollabAwareSelector(title: string, _options: readonly string[], dialogOptions?: unknown) {
      return localDialog(title.split('\n')[0], dialogOptions);
    }
  }
  patchOmpExtensionUiController(FakeExtensionUiController);
  const controller = new FakeExtensionUiController();
  ui.select = (title, options, dialogOptions) => controller.showCollabAwareSelector(title, options, dialogOptions);
  ui.approve = (_prompt, dialogOptions) => localDialog('approval', dialogOptions);
  ui.formDialog = (_html, dialogOptions) => localDialog('form', dialogOptions);
  // Stands in for @oh-my-pi/pi-tui's parseHtmlForm, which only OMP's executable provides.
  useOmpFormParser({
    parseHtmlForm: (html: string) => ({
      sections: [{ title: [{ text: 'Session store' }], blocks: [
        { kind: 'text', spans: [{ text: html.includes('store') ? 'Where do sessions live?' : '' }], heading: false },
        { kind: 'field', field: { kind: 'choice', name: 'store', multi: false, select: false, other: true, label: [], required: false,
          options: [{ value: 'sqlite', label: [{ text: 'SQLite' }], checked: true, disabled: false }] } },
      ] }],
      fields: [],
      hidden: [['form_id', 'f1']],
    }),
  });
  await emit('tool_execution_update', { toolCallId: 'host-dialogs', toolName: 'read' }, ctx);
  void controller.showCollabAwareSelector(
    '⚙️ Your agent wants to change `task.agentModelOverrides` for this session.\n{} → {"scout":"opus"}',
    ['Always for this session', 'Approve', 'Deny'], { initialIndex: 1 },
  ).then(value => record('cfg', value ?? null));
  void ctx.ui.select?.('Pick a color', ['Red', 'Blue']).then(value => record('select', value ?? null));
  void ctx.ui.approve?.({ full: 'Run bash?\nrm -rf build', compact: 'Run bash?', session: 'Approve bash for this session' })
    .then(value => record('approval', value ?? null));
  void ctx.ui.formDialog?.('<form><p>store</p><input type="radio" name="store" value="sqlite" checked></form>')
    .then(value => record('form', value ?? null));
}

for (let attempt = 0; attempt < 100; attempt++) {
  await new Promise<void>(resolve => setTimeout(resolve, 20));
}
async function shutdown(): Promise<void> {
  await emit('session_shutdown', {}, ctx);
  if (process.env.FAKE_OMP_UI_RESTORE_RESULT) {
    fs.writeFileSync(process.env.FAKE_OMP_UI_RESTORE_RESULT, JSON.stringify(ctx.ui.askDialog === nativeAskDialog));
  }
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
console.log('READY');
setInterval(() => {}, 1000);
