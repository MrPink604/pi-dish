import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import type * as PiSDK from '@earendil-works/pi-coding-agent' with { 'resolution-mode': 'import' };
import type * as PiHtmlExport from '../../node_modules/@earendil-works/pi-coding-agent/dist/core/export-html/index.js' with { 'resolution-mode': 'import' };
import { AGY_BRAIN_PROFILE_ID, parseAgyBrainEntries } from './agy-brain';
import { extractTextBlocks, extractTextContent, getToolSummary } from './helper-content';
import { stripVaultAttachmentsContext } from './helper-refs';
import { collectActivePath, walkBranchTree } from './helper-tree';
import { exportOmpSessionHtml, stripVaultAttachmentsFromJsonl } from './omp-export';
import { getPiLaunchSpec } from './harness-launch-spec';
import { errorMessage } from './http-boundary';

export interface ModelPricing {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface PricingModel {
  provider: string;
  id: string;
  cost: ModelPricing;
}

export interface AvailableModel {
  id: string;
  name: string;
  provider: string;
  contextWindow: number;
  reasoning: boolean;
  pricing: ModelPricing | null;
  free: boolean;
}

export interface SessionCommand {
  name: string;
  description: string;
  source: 'builtin' | 'extension' | 'skill' | 'prompt';
  args?: string;
}

export interface SessionTreeNode {
  id: string;
  parentId: string | null;
  type: PiSDK.SessionEntry['type'];
  timestamp: string;
  depth: number;
  active: boolean;
  isLeaf: boolean;
  label: string | null;
  childCount: number;
  role?: string;
  text?: string;
  model?: string;
  stopReason?: string;
  errorMessage?: string;
  toolCalls?: { id: string; name: string; args: string }[];
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  tokensBefore?: number;
  modelId?: string;
  provider?: string;
  summary?: string;
}

export interface SessionTree {
  nodes: SessionTreeNode[];
  leafId: string | null;
  activePathIds: string[];
}

export interface SessionHtmlExportOptions {
  shareSnapshot?: unknown;
  /** Transcript bytes already read (a public share's verified descriptor); else read from sessionPath. */
  content?: string;
}

export interface BranchSessionOptions {
  summarize?: boolean;
  customInstructions?: string;
}

export interface BranchSessionResult {
  editorText: string | undefined;
  summarized: boolean;
}

// The pi package is ESM-only; require.resolve() on the bare specifier fails.
const PKG_ROOT = path.join(__dirname, '..', 'node_modules', '@earendil-works', 'pi-coding-agent');
const SDK_PATH = pathToFileURL(path.join(PKG_ROOT, 'dist', 'index.js')).href;
const CLI_PATH = path.join(PKG_ROOT, 'dist', 'cli.js');

let _sdk: typeof PiSDK | null = null;
let _runtime: PiSDK.ModelRuntime | null = null;
let _registry: PiSDK.ModelRegistry | null = null;

export async function getSDK(): Promise<typeof PiSDK> {
  if (!_sdk) {
    _sdk = await import(SDK_PATH) as typeof PiSDK;
  }
  return _sdk;
}

// Auth and model catalog share one runtime; ModelRegistry is a synchronous facade.
export async function getRuntime(): Promise<PiSDK.ModelRuntime> {
  if (!_runtime) {
    const sdk = await getSDK();
    _runtime = await sdk.ModelRuntime.create();
  }
  return _runtime;
}

export async function getRegistry(): Promise<PiSDK.ModelRegistry> {
  if (!_registry) {
    const sdk = await getSDK();
    _registry = new sdk.ModelRegistry(await getRuntime());
  }
  return _registry;
}

// Parse the HOST pi's `--list-models` (the vendored CLI lags host upgrades).
// Async so a stale cache never blocks the event loop; callers share one run.
let _listModelsInFlight: Promise<string> | null = null;

function runListModels(): Promise<string> {
  if (!_listModelsInFlight) {
    const run = (cmd: string, args: string[], env: NodeJS.ProcessEnv) => new Promise<string>((resolve, reject) => {
      execFile(cmd, args, { timeout: 10000, encoding: 'utf-8', env },
        (err, stdout, stderr) => (err ? reject(err) : resolve(stdout + (stderr || ''))));
    });
    const spec = getPiLaunchSpec();
    _listModelsInFlight = run(spec.argv[0], [...spec.argv.slice(1), '--list-models'],
      { ...process.env, ...spec.env })
      .catch(() => run(process.execPath, [CLI_PATH, '--list-models'], { ...process.env }))
      .finally(() => { _listModelsInFlight = null; });
  }
  return _listModelsInFlight;
}

export async function getAvailableModels(): Promise<AvailableModel[]> {
  try {
    const output = await runListModels();

    const costMap = await getCostMap();

    const lines = output.trim().split('\n');
    const result = [];
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].trim().split(/\s{2,}/);
      if (parts.length < 4) continue;
      const [provider, id, context, maxOut, ...rest] = parts;
      const isReasoning = rest[0] === 'yes'; // thinking column

      const pricing = sanitizePricing(costMap.get(provider + '/' + id));

      result.push({
        id,
        name: id,
        provider,
        contextWindow: parseContextSize(context),
        reasoning: isReasoning,
        pricing,
        free: !!pricing && pricing.input === 0 && pricing.output === 0,
      });
    }
    // An all-unparseable table falls back to the SDK registry rather than an empty list.
    if (!result.length) {
      console.warn('pi --list-models output was not parseable, using SDK registry fallback');
      return getAvailableModelsFallback();
    }
    return result;
  } catch (e) {
    console.error('Failed to get models from pi --list-models:', errorMessage(e));
    return getAvailableModelsFallback();
  }
}

function sanitizePricing(cost: unknown): ModelPricing | null {
  if (!cost || typeof cost !== 'object') return null;
  const pricing: Partial<ModelPricing> = {};
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) {
    const value: unknown = key in cost ? Reflect.get(cost, key) : undefined;
    if (typeof value === 'number' && Number.isFinite(value)) pricing[key] = value;
  }
  return typeof pricing.input === 'number' && typeof pricing.output === 'number'
    ? pricing as ModelPricing : null;
}

async function getCostMap() {
  const registry = await getRegistry();
  const allModels = registry.getAll();
  const map = new Map<string, ModelPricing>();
  for (const m of allModels) {
    if (m.cost) map.set(m.provider + '/' + m.id, m.cost);
  }
  return map;
}

/** Full rate card incl. unauthenticated providers: historical sessions still need removed providers' rates. */
export async function getPricingModels(): Promise<PricingModel[]> {
  const registry = await getRegistry();
  return registry.getAll().flatMap(model => {
    const cost = sanitizePricing(model.cost);
    return cost ? [{ provider: model.provider, id: model.id, cost }] : [];
  });
}

function parseContextSize(str: string): number {
  if (!str) return 0;
  const num = parseFloat(str);
  if (str.includes('M')) return Math.round(num * 1000000);
  if (str.includes('K')) return Math.round(num * 1000);
  return num;
}

async function getAvailableModelsFallback(): Promise<AvailableModel[]> {
  const runtime = await getRuntime();
  const registry = await getRegistry();
  const allModels = registry.getAll();

  const result = [];
  const providers = [...new Set(allModels.map(m => m.provider))].sort();

  for (const provider of providers) {
    if (!runtime.hasConfiguredAuth(provider)) continue;

    const models = allModels
      .filter(m => m.provider === provider)
      .map(m => ({
        id: m.id,
        name: m.name || m.id,
        provider: m.provider,
        contextWindow: m.contextWindow,
        reasoning: !!m.reasoning,
        pricing: sanitizePricing(m.cost),
        free: !!sanitizePricing(m.cost) && m.cost.input === 0 && m.cost.output === 0,
      }));

    result.push(...models);
  }

  return result;
}

export async function renameSession(sessionPath: string, newName: string): Promise<boolean> {
  const sdk = await getSDK();
  const sm = sdk.SessionManager.open(sessionPath);
  sm.appendSessionInfo(newName);
  return true;
}

export async function switchModel(sessionPath: string, provider: string, modelId: string): Promise<boolean> {
  const sdk = await getSDK();
  const sm = sdk.SessionManager.open(sessionPath);
  sm.appendModelChange(provider, modelId);
  return true;
}

// Only concurrent discovery is shared; resource edits must show on the next request.
const commandsInFlight = new Map<string, Promise<SessionCommand[]>>();

const BUILTIN_COMMANDS: SessionCommand[] = [
  { name: 'compact', description: 'Manually compact context, optional custom instructions', source: 'builtin', args: '[prompt]' },
  { name: 'model', description: 'Switch models', source: 'builtin' },
  { name: 'name', description: 'Set session display name', source: 'builtin', args: '<name>' },
  { name: 'tree', description: 'Jump to any point in the session and continue from there', source: 'builtin' },
  { name: 'fork', description: 'Create a new session from the current branch', source: 'builtin' },
  { name: 'new', description: 'Start a new session', source: 'builtin' },
  { name: 'resume', description: 'Pick from previous sessions', source: 'builtin' },
  { name: 'session', description: 'Show session info (path, tokens, cost)', source: 'builtin' },
  { name: 'settings', description: 'Thinking level, theme, message delivery', source: 'builtin' },
  { name: 'export', description: 'Export session to HTML file', source: 'builtin', args: '[file]' },
  { name: 'share', description: 'Upload as private GitHub gist with shareable HTML link', source: 'builtin' },
  { name: 'copy', description: 'Copy last assistant message to clipboard', source: 'builtin' },
  { name: 'reload', description: 'Reload extensions, skills, prompts, context files', source: 'builtin' },
  { name: 'login', description: 'OAuth authentication', source: 'builtin' },
  { name: 'logout', description: 'OAuth logout', source: 'builtin' },
  { name: 'scoped-models', description: 'Enable/disable models for Ctrl+P cycling', source: 'builtin' },
  { name: 'hotkeys', description: 'Show all keyboard shortcuts', source: 'builtin' },
  { name: 'quit', description: 'Quit pi', source: 'builtin' },
];

export async function getCommands(): Promise<SessionCommand[]> {
  const sdk = await getSDK();
  const cwd = process.cwd();
  const agentDir = sdk.getAgentDir();
  const key = JSON.stringify([cwd, agentDir, process.env]);
  const pending = commandsInFlight.get(key);
  if (pending) return pending;
  const discovery = (async () => {
    // A resource loader alone: an AgentSession would resolve credentials, build tools and leak a live session.
    const loader = new sdk.DefaultResourceLoader({ cwd, agentDir, noThemes: true, noContextFiles: true });
    await loader.reload();
    const commands: SessionCommand[] = [...BUILTIN_COMMANDS];
    for (const extension of loader.getExtensions().extensions) {
      for (const command of extension.commands.values()) {
        commands.push({ name: command.name, description: command.description || '', source: 'extension' });
      }
    }
    for (const skill of loader.getSkills().skills) {
      commands.push({ name: 'skill:' + skill.name, description: skill.description || '', source: 'skill' });
    }
    for (const prompt of loader.getPrompts().prompts) {
      commands.push({ name: prompt.name, description: prompt.description || '', source: 'prompt' });
    }
    return commands;
  })().finally(() => { commandsInFlight.delete(key); });
  commandsInFlight.set(key, discovery);
  return discovery;
}

export async function getSessionTree(sessionPath: string): Promise<SessionTree> {
  const sdk = await getSDK();
  const sm = sdk.SessionManager.open(sessionPath);
  const tree = sm.getTree();
  const leafId = sm.getLeafId();
  
  const entries = sm.getEntries();
  const byId = new Map<string, PiSDK.SessionEntry>();
  for (const e of entries) byId.set(e.id, e);
  const activePathIds = collectActivePath(leafId, id => byId.get(id)?.parentId);
  
  function flattenNode(node: PiSDK.SessionTreeNode, depth: number): SessionTreeNode {
    const entry = node.entry;
    const result: SessionTreeNode = {
      id: entry.id,
      parentId: entry.parentId || null,
      type: entry.type,
      timestamp: entry.timestamp,
      depth,
      active: activePathIds.has(entry.id),
      isLeaf: entry.id === leafId,
      label: node.label || null,
      childCount: node.children.length,
    };
    
    if (entry.type === 'message') {
      const msg = entry.message;
      result.role = msg.role;
      if (msg.role === 'user') {
        result.text = extractText(stripVaultAttachmentsContext(extractTextBlocks(msg.content)), 120);
      } else if (msg.role === 'assistant') {
        result.text = extractText(msg.content, 120);
        result.model = msg.model;
        result.stopReason = msg.stopReason;
        result.errorMessage = msg.errorMessage;
        if (Array.isArray(msg.content)) {
          result.toolCalls = msg.content
            .filter(b => b.type === 'toolCall')
            .map(b => ({ id: b.id, name: b.name, args: getToolSummary(b.name, b.arguments) }));
        }
      } else if (msg.role === 'toolResult') {
        result.toolName = msg.toolName;
        result.toolCallId = msg.toolCallId;
        result.isError = !!msg.isError;
      }
    } else if (entry.type === 'compaction') {
      result.tokensBefore = entry.tokensBefore;
    } else if (entry.type === 'model_change') {
      result.modelId = entry.modelId;
      result.provider = entry.provider;
    } else if (entry.type === 'branch_summary') {
      result.summary = (entry.summary || '').substring(0, 120);
    }
    
    return result;
  }
  
  function extractText(content: unknown, maxLen: number): string {
    return extractTextContent(content).replace(/[\n\t]/g, ' ').trim().substring(0, maxLen);
  }

  // Depth increases only at real branch points (like the TUI).
  const nodes: SessionTreeNode[] = [];
  walkBranchTree(tree, (node, depth) => {
    nodes.push(flattenNode(node, depth));
    return node.children;
  });
  
  return { nodes, leafId, activePathIds: [...activePathIds] };
}

function fileContainsText(filePath: string, needle: string, chunkSize = 64 * 1024): boolean {
  const target = Buffer.from(needle, 'utf8');
  const overlap = Math.max(0, target.length - 1);
  const buf = Buffer.allocUnsafe(chunkSize + overlap);
  const fd = fs.openSync(filePath, 'r');
  try {
    let carry = 0;
    for (;;) {
      const read = fs.readSync(fd, buf, carry, chunkSize, null);
      if (read <= 0) return false;
      const end = carry + read;
      if (buf.subarray(0, end).includes(target)) return true;
      carry = Math.min(overlap, end);
      if (carry > 0) buf.copy(buf, 0, end - carry, end);
    }
  } finally {
    fs.closeSync(fd);
  }
}

// Uses the owning harness's renderer: pi's exporter drops OMP-only entry types and metadata.
export async function exportSessionHtml(sessionPath: string, outputPath: string, profileId = 'pi-v3', { shareSnapshot, content }: SessionHtmlExportOptions = {}): Promise<string> {
  if (profileId === 'omp-v1') {
    return exportOmpSessionHtml(sessionPath, outputPath, { snapshot: shareSnapshot, content });
  }

  const sdk = await getSDK();
  const mod = await import(
    pathToFileURL(path.join(PKG_ROOT, 'dist', 'core', 'export-html', 'index.js')).href
  ) as typeof PiHtmlExport;
  if (profileId !== AGY_BRAIN_PROFILE_ID && content === undefined && !fileContainsText(sessionPath, '<vault-attachments>')) {
    return mod.exportSessionToHtml(sdk.SessionManager.open(sessionPath), undefined, { outputPath });
  }
  // Antigravity subagent/worker logs are brain step JSONL, not Pi-v3 JSONL on
  // disk; project them to a temporary Pi-v3 file so Pi's exporter can render them.
  // Supplied content is exported from a private copy of exactly those bytes.
  const raw = content ?? fs.readFileSync(sessionPath, 'utf8');
  const projected = stripVaultAttachmentsFromJsonl(
    profileId === AGY_BRAIN_PROFILE_ID
      ? parseAgyBrainEntries(raw, sessionPath).map(entry => JSON.stringify(entry)).join('\n') + '\n'
      : raw,
  );
  const tempPath = path.join(os.tmpdir(), `pi-dish-export-${crypto.randomUUID()}.jsonl`);
  fs.writeFileSync(tempPath, projected, { mode: 0o600 });
  try {
    const sm = sdk.SessionManager.open(tempPath);
    return await mod.exportSessionToHtml(sm, undefined, { outputPath });
  } finally {
    try { fs.unlinkSync(tempPath); } catch {}
  }
}

// The model that bills an inactive session's branch summary: last model_change,
// else the last assistant message's provider/model.
function findSessionModelRef(entries: readonly PiSDK.SessionEntry[]): { provider: string; id: string } | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type === 'model_change' && e.provider && e.modelId) {
      return { provider: e.provider, id: e.modelId };
    }
    if (e.type === 'message' && e.message?.role === 'assistant' && e.message.provider && e.message.model) {
      return { provider: e.message.provider, id: e.message.model };
    }
  }
  return null;
}

/**
 * The TUI's /tree for an *inactive* session (live ones use the bridge's
 * navigate_tree), mirroring AgentSession.navigateTree semantics.
 *
 * sm.branch() only moves an in-memory pointer; a reopened file derives its
 * leaf from the last entry, so the summary-less path appends a no-op label
 * entry purely to anchor the new leaf.
 */
export async function branchSession(sessionPath: string, entryId: string, options: BranchSessionOptions = {}): Promise<BranchSessionResult> {
  const sdk = await getSDK();
  const sm = sdk.SessionManager.open(sessionPath);
  const target = sm.getEntry(entryId);
  if (!target) throw new Error(`Entry ${entryId} not found`);

  let newLeafId: string | null = entryId;
  let editorText: string | undefined;
  if (target.type === 'custom_message') {
    newLeafId = target.parentId ?? null;
    editorText = extractTextContent(target.content) || undefined;
  } else if (target.type === 'message' && target.message?.role === 'user') {
    newLeafId = target.parentId ?? null;
    editorText = stripVaultAttachmentsContext(extractTextBlocks(target.message.content)) || undefined;
  }

  let summaryText: string | undefined;
  let summaryDetails: { readFiles: string[]; modifiedFiles: string[] } | undefined;
  if (options.summarize) {
    // From the old leaf to the new one, as navigateTree: a selected user or custom message leaves the context too.
    const { entries } = sdk.collectEntriesForBranchSummary(sm, sm.getLeafId(), newLeafId);
    if (entries.length) {
      const ref = findSessionModelRef(sm.getEntries());
      if (!ref) throw new Error('cannot summarize: no model recorded in this session');
      const registry = await getRegistry();
      const model = registry.find(ref.provider, ref.id);
      if (!model) throw new Error(`cannot summarize: model ${ref.provider}/${ref.id} not found in registry`);
      const auth = await registry.getApiKeyAndHeaders(model);
      if (!auth.ok || !auth.apiKey) {
        throw new Error(auth.ok ? `no API key for ${ref.provider}` : auth.error);
      }
      const result = await sdk.generateBranchSummary(entries, {
        model,
        apiKey: auth.apiKey,
        // SDK types say string-only, but nulls pass through and suppress provider default headers.
        headers: auth.headers as PiSDK.GenerateBranchSummaryOptions['headers'],
        env: auth.env,
        signal: new AbortController().signal,
        customInstructions: options.customInstructions || undefined,
      });
      if (result.error) throw new Error(result.error);
      summaryText = result.summary;
      summaryDetails = { readFiles: result.readFiles || [], modifiedFiles: result.modifiedFiles || [] };
    }
  }

  if (summaryText) {
    sm.branchWithSummary(newLeafId, summaryText, summaryDetails);
  } else if (newLeafId === null) {
    // Re-editing the first message: empty context, anchored by a root label.
    sm.resetLeaf();
    sm.appendLabelChange(entryId, sm.getLabel(entryId));
  } else {
    sm.branch(newLeafId);
    sm.appendLabelChange(newLeafId, sm.getLabel(newLeafId));
  }
  return { editorText, summarized: !!summaryText };
}
