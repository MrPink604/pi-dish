import type { RequestHandler } from 'express';
import type { IncomingMessage } from 'http';
import { requestBody, errorMessage } from './http-boundary';
import { readDishSettings, writeDishSettings } from './dish-store';
import { asRecord } from './wire-protocol';
import * as harnessSettings from './harness-feature-settings';
import * as stt from './stt';
import { recoveryMode } from './recovery-runner';
import { MAX_MESSAGE_HOLD_WINDOW_MS, messageHoldWindowMs } from './message-hold';
import { hibernationMode } from './session-hibernation';
import { listHarnesses } from './harnesses';
import { harnessCommandAvailable, runHarnessJsonCommand } from './harness-feature-commands';
import { readAgyPlanTier } from './acp-session';
import { normalizeAgyUsageReports } from './acp-transcript';
import type { CatalogRuntime } from './session-catalog-runtime';
import type { SessionSource } from './session-source';
import type { SessionOwnership } from './session-ownership';
import { createUsageSummaryHandler } from './usage-feature-handler';
import { cacheLifetimeReport } from './cache-lifetime';
import { createSkillFeatureHandlers } from './skill-feature-handlers';
import { createModelFeatureHandlers } from './model-feature-handlers';
import * as hostIdentity from './host-identity';
import * as remoteHosts from './remote-hosts';
import { discoverHarnessSessions } from './session-discovery';
import * as sessionIndex from './session-index';
import {
  canonicalPlanProvider, computePlanLimits, createPlanLimitsPoller, DEFAULT_ACCOUNT, DEFAULT_POLL_INTERVAL_MS,
  extractUsageLimitsSamples, flushPlanLimits, getPlanLimitResets, getStoredPlanLimitSamples, isPlanLimitsHub,
  parseUtcSlotMs, projectUsageReport, recordPlanLimitSamples, resetPlanLimitLearning, sanitizeHostPlanLimitSlice, SLOT_RETENTION_MS,
} from './plan-limits';
import { REVIEW_CLIENT_HEADER, REVIEW_CLIENT_VALUE } from './reviews';
import type {
  HostModelSlotSpend, HostPlanLimitSlice, HostSessionSlotSpend, PlanProvider, UnattributedHost, UsageSlotBucket,
} from './plan-limits';

export type FeatureHandler = RequestHandler<Record<string, string>, unknown, unknown, Record<string, unknown>, Record<string, unknown>>;

export interface FeaturePorts {
  catalog: CatalogRuntime;
  ownership: SessionOwnership;
  findSessionSource(id: string, options?: { exact?: boolean }): SessionSource | null;
  applicationRoot: string;
  piSettingsFile: string;
  /** The request carries a private-session unlock token. */
  privateUnlocked(req: IncomingMessage): boolean;
}

export interface FeatureHandlers {
  harnesses: FeatureHandler;
  harnessConfig: FeatureHandler;
  updateModelRoles: FeatureHandler;
  harnessAgents: FeatureHandler;
  updateHarnessAgents: FeatureHandler;
  listHarnessSettings: FeatureHandler;
  updateHarnessSettings: FeatureHandler;
  transcribe: FeatureHandler;
  settings: FeatureHandler;
  updateSettings: FeatureHandler;
  usageLimits: FeatureHandler;
  planLimits: FeatureHandler;
  planLimitsHostSlice: FeatureHandler;
  planLimitsReset: FeatureHandler;
  planLimitsPoller: { start(): void; stop(): void; tick(): Promise<boolean> };
  cacheLifetimes: FeatureHandler;
  usageSummary: FeatureHandler;
  skills: FeatureHandler;
  skillActivations: FeatureHandler;
  skillCoverage: FeatureHandler;
  models: FeatureHandler;
  updateEnabledModels: FeatureHandler;
  commands: FeatureHandler;
}

interface SavedFilter { name: string; query: string }

function sanitizeSavedFilters(value: unknown): SavedFilter[] | null {
  if (!Array.isArray(value) || value.length > 50) return null;
  const out: SavedFilter[] = [];
  const seen = new Set<string>();
  for (const item of value as unknown[]) {
    const f = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    const name = typeof f.name === 'string' ? f.name.trim() : '';
    const query = typeof f.query === 'string' ? f.query.trim() : '';
    if (!name || !query || name.length > 60 || query.length > 500 || seen.has(name)) return null;
    seen.add(name);
    out.push({ name, query });
  }
  return out;
}

// Allowlist, never redaction: secrets cannot enter the client projection.
function settingsForClient(settings: Record<string, unknown>) {
  return {
    monthlyBudgetUsd: settings.monthlyBudgetUsd ?? null,
    savedFilters: sanitizeSavedFilters(settings.savedFilters) || [],
    recoveryMode: recoveryMode(settings.recoveryMode),
    messageHoldWindowMs: messageHoldWindowMs(settings),
    hibernation: hibernationMode(settings.hibernation),
  };
}

function normalizeUsageLimit(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const limit = asRecord(value);
  const amount = asRecord(limit.amount);
  const window = asRecord(limit.window);
  const usedFraction = Number(amount.usedFraction);
  if (typeof limit.label !== 'string' || !Number.isFinite(usedFraction)) return null;
  const resetsAt = Number(window.resetsAt);
  const durationMs = Number(window.durationMs);
  return {
    id: typeof limit.id === 'string' ? limit.id : null,
    label: limit.label.slice(0, 120),
    windowLabel: typeof window.label === 'string' ? window.label.slice(0, 60) : null,
    resetsAt: Number.isFinite(resetsAt) ? resetsAt : null,
    ...(Number.isFinite(durationMs) ? { durationMs } : {}),
    usedFraction,
    unit: typeof amount.unit === 'string' ? amount.unit.slice(0, 30) : null,
    status: typeof limit.status === 'string' ? limit.status.slice(0, 30) : null,
  };
}

// Usage-limit reset credits ("resets available"): only unused grants, with
// the display fields — upstream ids/programs/limit maps stay off the wire.
function normalizeResetCredits(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const raw = asRecord(value);
  const credits = (Array.isArray(raw.credits) ? raw.credits as unknown[] : []).flatMap(item => {
    const credit = asRecord(item);
    if (credit.status !== undefined && credit.status !== 'available') return [];
    const expiresAt = Date.parse(String(credit.expiresAt));
    const remainingCount = Number(credit.remainingCount);
    return [{
      title: typeof credit.title === 'string' ? credit.title.slice(0, 160) : null,
      expiresAt: Number.isFinite(expiresAt) ? expiresAt : null,
      remainingCount: Number.isInteger(remainingCount) && remainingCount > 0 ? remainingCount : 1,
    }];
  });
  const availableCount = Number(raw.availableCount);
  if (!credits.length && !(availableCount > 0)) return null;
  return { availableCount: Number.isInteger(availableCount) && availableCount >= 0 ? availableCount : null, credits };
}

const REMOTE_SLICE_TIMEOUT_MS = 5_000;
const MAX_REMOTE_SLICE_BYTES = 4 * 1024 * 1024;

function fetchRemoteHostSlice(remote: remoteHosts.Remote): Promise<{ slice: HostPlanLimitSlice | null; reason?: UnattributedHost['reason'] }> {
  return new Promise(resolve => {
    let settled = false;
    let req: import('node:http').ClientRequest | null = null;
    const finish = (result: { slice: HostPlanLimitSlice | null; reason?: UnattributedHost['reason'] }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (req) { try { req.destroy(); } catch {} }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ slice: null, reason: 'offline' }), REMOTE_SLICE_TIMEOUT_MS);
    timer.unref?.();
    void (async () => {
      try {
        req = await remoteHosts.request(remote, {
          method: 'GET', path: '/api/plan-limits/host-slice', headers: { accept: 'application/json' },
        });
      } catch {
        return finish({ slice: null, reason: 'offline' });
      }
      if (settled) { req.on('error', () => {}); req.destroy(); return; }
      req.on('error', () => finish({ slice: null, reason: 'offline' }));
      req.on('response', res => {
        if (res.statusCode === 404 || res.statusCode === 405 || res.statusCode === 501) {
          res.resume();
          return finish({ slice: null, reason: 'unsupported' });
        }
        if (res.statusCode !== 200) {
          res.resume();
          return finish({ slice: null, reason: 'offline' });
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          body += chunk;
          if (body.length > MAX_REMOTE_SLICE_BYTES) { res.destroy(); finish({ slice: null, reason: 'offline' }); }
        });
        res.on('error', () => finish({ slice: null, reason: 'offline' }));
        res.on('end', () => {
          try {
            const parsed: unknown = JSON.parse(body);
            const slice = sanitizeHostPlanLimitSlice(parsed, { hostId: remote.name, hostLabel: remote.name });
            if (!slice) return finish({ slice: null, reason: 'unsupported' });
            finish({ slice });
          } catch {
            finish({ slice: null, reason: 'offline' });
          }
        });
      });
      req.end();
    })();
  });
}

export function createFeatureHandlers(ports: FeaturePorts): FeatureHandlers {
  // Shared per-harness in-flight map between GET /api/usage-limits and the background poller so only one CLI runs per harness at a time.
  const usageHarnessInFlight = new Map<string, Promise<unknown>>();

  function runUsageHarness(d: ReturnType<typeof listHarnesses>[number]): Promise<unknown> {
    const existing = usageHarnessInFlight.get(d.id);
    if (existing) return existing;
    const run = (async () => {
      try {
        const parsed = await runHarnessJsonCommand(d, d.argv.usage!, { timeoutMs: 20_000, killGraceMs: 2_000 });
        if (d.id === 'agy') {
          const reports = normalizeAgyUsageReports(parsed, { planType: readAgyPlanTier(), fetchedAt: Date.now() });
          for (const report of reports) projectUsageReport(report);
          return { harness: d.id, label: d.label, reports };
        }
        if (parsed === null || parsed === undefined) throw new TypeError(`Cannot read properties of ${parsed} (reading 'reports')`);
        const rawReports = asRecord(parsed).reports;
        // Even redacted upstream reports can contain account IDs/emails.
        const reports = (Array.isArray(rawReports) ? rawReports as unknown[] : []).map(value => {
          const report = asRecord(value);
          const metadata = asRecord(report.metadata);
          return {
            provider: String(report.provider || 'unknown').slice(0, 60),
            fetchedAt: Number.isFinite(Number(report.fetchedAt)) ? Number(report.fetchedAt) : null,
            planType: typeof metadata.planType === 'string' ? metadata.planType.slice(0, 40) : null,
            limits: (Array.isArray(report.limits) ? report.limits as unknown[] : []).map(normalizeUsageLimit).filter(limit => limit !== null),
            resetCredits: normalizeResetCredits(report.resetCredits),
          };
        }).filter(report => report.limits.length);
        for (const report of reports) projectUsageReport(report);
        // Credentialed accounts omp could not fetch usage for; only the provider name reaches the wire.
        const rawWithout = asRecord(parsed).accountsWithoutUsage;
        const accountsWithoutUsage = [...new Set((Array.isArray(rawWithout) ? rawWithout as unknown[] : [])
          .map(value => asRecord(value).provider).filter((p): p is string => typeof p === 'string' && p !== '').map(p => p.slice(0, 60)))];
        return { harness: d.id, label: d.label, reports, ...(accountsWithoutUsage.length ? { accountsWithoutUsage } : {}) };
      } catch (e) {
        return { harness: d.id, label: d.label, error: asRecord(e).message };
      }
    })().finally(() => { usageHarnessInFlight.delete(d.id); });
    usageHarnessInFlight.set(d.id, run);
    return run;
  }

  async function runUsageLimitsHarnesses(filter?: (harnessId: string) => boolean): Promise<unknown[]> {
    const harnesses = listHarnesses().filter(d => d.argv.usage && harnessCommandAvailable(d) && (!filter || filter(d.id)));
    return Promise.all(harnesses.map(runUsageHarness));
  }

  /** True when no awake remote is offline or lacking plan-limits support; sleeping deploy:true satellites never wake or fail this check. */
  async function awakeRemotesOnline(): Promise<boolean> {
    const remotes = remoteHosts.listRemotes();
    if (!remotes.length) return true;
    const checks = await Promise.all(remotes.map(async remote => {
      if (!remoteHosts.isAwake(remote)) return true;
      const cached = remoteHosts.reachability(remote);
      const probe = cached ?? await remoteHosts.probe(remote).catch(() => ({ reachable: false as const }));
      return probe.reachable && probe.descriptor?.capabilities?.planLimits === true;
    }));
    return checks.every(Boolean);
  }

  const usageLimits: FeatureHandler = async (_req, res) => {
    try {
      const [results, allOnline] = await Promise.all([
        runUsageLimitsHarnesses(),
        awakeRemotesOnline(),
      ]);
      const weeklySamples = extractUsageLimitsSamples(results, { online: allOnline });
      if (weeklySamples.length) {
        recordPlanLimitSamples(weeklySamples);
        flushPlanLimits();
      }
      res.json({ generatedAt: Date.now(), harnesses: results });
    } catch (e) {
      res.status(500).json({ error: errorMessage(e) });
    }
  };

  function buildLocalPlanLimitSlice(showPrivate: boolean): HostPlanLimitSlice {
    const now = Date.now();
    const cutoff = now - SLOT_RETENTION_MS;
    const discovery = discoverHarnessSessions();
    const scan = sessionIndex.scanSessions(discovery.candidates);
    const sessions: HostSessionSlotSpend[] = [];
    const privateModels = new Map<string, { provider: PlanProvider; model: string; slots: Record<string, UsageSlotBucket> }>();
    for (const c of discovery.candidates) {
      const info = scan.infos.get(c.file);
      if (!info?.usage?.models) continue;
      const models: HostModelSlotSpend[] = [];
      for (const bucket of Object.values(info.usage.models)) {
        const provider = canonicalPlanProvider(bucket.provider);
        if (!provider || !bucket.slots) continue;
        const recent: Record<string, UsageSlotBucket> = {};
        let hasAny = false;
        for (const [slotKey, slot] of Object.entries(bucket.slots)) {
          const ms = parseUtcSlotMs(slotKey);
          if (!Number.isFinite(ms) || ms < cutoff) continue;
          recent[slotKey] = slot;
          hasAny = true;
        }
        if (!hasAny) continue;
        if (c.private && !showPrivate) {
          const mKey = `${provider}/${bucket.model}`;
          let agg = privateModels.get(mKey);
          if (!agg) { agg = { provider, model: bucket.model, slots: {} }; privateModels.set(mKey, agg); }
          for (const [slotKey, slot] of Object.entries(recent)) {
            const cur = agg.slots[slotKey] ||= { cost: 0, calls: 0 };
            cur.cost += slot.cost;
            cur.calls += slot.calls;
            if (slot.rolloverCost) cur.rolloverCost = (cur.rolloverCost || 0) + slot.rolloverCost;
            if (slot.rolloverCalls) cur.rolloverCalls = (cur.rolloverCalls || 0) + slot.rolloverCalls;
            if (slot.fastCost) cur.fastCost = (cur.fastCost || 0) + slot.fastCost;
            if (slot.ultrafastCost) cur.ultrafastCost = (cur.ultrafastCost || 0) + slot.ultrafastCost;
            if (slot.unpricedCalls) cur.unpricedCalls = (cur.unpricedCalls || 0) + slot.unpricedCalls;
          }
        } else {
          models.push({ provider, model: bucket.model, slots: recent });
        }
      }
      if (models.length) {
        sessions.push({
          id: c.routeId,
          name: info.name || c.nativeSessionId,
          harnessId: c.harnessId,
          isBot: c.harnessId === 'bot',
          models,
        });
      }
    }
    if (privateModels.size) {
      sessions.push({
        id: '__private__',
        name: 'Private sessions',
        harnessId: 'private',
        isBot: false,
        isPrivateAggregate: true,
        models: [...privateModels.values()],
      });
    }
    const working = ports.catalog.getActiveSessions().some(s => s.turnInProgress === true || s.compacting === true);
    return {
      hostId: hostIdentity.getHostId(),
      hostLabel: hostIdentity.getHostLabel(readDishSettings()),
      generatedAt: now,
      working,
      indexing: scan.indexing,
      sessions,
    };
  }

  async function collectAwakeRemoteSlices(): Promise<{
    slices: HostPlanLimitSlice[];
    unattributedHosts: UnattributedHost[];
    allOnline: boolean;
  }> {
    const remotes = remoteHosts.listRemotes();
    const slices: HostPlanLimitSlice[] = [];
    const unattributedHosts: UnattributedHost[] = [];
    await Promise.all(remotes.map(async remote => {
      // Never dial a sleeping deploy:true SSH satellite (phone/laptop) from plan-limits.
      if (!remoteHosts.isAwake(remote)) {
        unattributedHosts.push({ hostId: remote.name, label: remote.name, reason: 'sleeping' });
        return;
      }
      const result = await fetchRemoteHostSlice(remote);
      if (result.slice) {
        if (result.slice.working) remoteHosts.noteRemoteWorking(remote);
        slices.push(result.slice);
      } else {
        unattributedHosts.push({ hostId: remote.name, label: remote.name, reason: result.reason ?? 'offline' });
      }
    }));
    unattributedHosts.sort((a, b) => a.label.localeCompare(b.label));
    // Sleeping deploy:true satellites are idle by definition and never poison calibration online-ness.
    const allOnline = !unattributedHosts.some(h => h.reason === 'offline' || h.reason === 'unsupported');
    return { slices, unattributedHosts, allOnline };
  }

  const planLimitsHostSlice: FeatureHandler = (req, res) => {
    try {
      res.json(buildLocalPlanLimitSlice(ports.privateUnlocked(req)));
    } catch (e) {
      res.status(500).json({ error: errorMessage(e) });
    }
  };

  const planLimits: FeatureHandler = async (req, res) => {
    try {
      const ownSlice = buildLocalPlanLimitSlice(ports.privateUnlocked(req));
      const remote = await collectAwakeRemoteSlices();
      const calibrate = isPlanLimitsHub(remoteHosts.listRemotes().length, readDishSettings());
      const report = computePlanLimits({
        slices: [ownSlice, ...remote.slices],
        samples: getStoredPlanLimitSamples(),
        unattributedHosts: remote.unattributedHosts,
        calibrate,
        cacheRates: calibrate,
        persistRates: false,
        resets: getPlanLimitResets(),
      });
      res.json(report);
    } catch (e) {
      res.status(500).json({ error: errorMessage(e) });
    }
  };

  // Restart learning for one account group (account + provider), or one of its weekly limits, from now. The samples
  // stay on disk; only the fit ignores ticks before the marker. Only the hub learns, so only the hub resets.
  const planLimitsReset: FeatureHandler = (req, res) => {
    try {
      res.setHeader('Cache-Control', 'private, no-store');
      if (req.headers[REVIEW_CLIENT_HEADER] !== REVIEW_CLIENT_VALUE) {
        res.status(403).json({ error: 'X-Pi-Dish-Client: 1 header is required' }); return;
      }
      if (!isPlanLimitsHub(remoteHosts.listRemotes().length, readDishSettings())) {
        res.status(409).json({ error: 'this host does not learn plan-limit estimates; reset on the hub' }); return;
      }
      const body = requestBody(req);
      const provider = canonicalPlanProvider(body.accountGroup);
      if (!provider) {
        res.status(400).json({ error: 'accountGroup must be one of anthropic, openai-codex, google-antigravity' }); return;
      }
      const samples = getStoredPlanLimitSamples();
      const account = body.account === undefined ? DEFAULT_ACCOUNT : body.account;
      if (typeof account !== 'string' || (account !== DEFAULT_ACCOUNT && !samples.some(s => s.account === account && s.provider === provider))) {
        res.status(400).json({ error: 'unknown account for this accountGroup' }); return;
      }
      const limitId = body.limitId == null ? null : body.limitId;
      if (limitId !== null && (typeof limitId !== 'string'
        || !samples.some(s => s.account === account && s.provider === provider && s.limitId === limitId))) {
        res.status(400).json({ error: `unknown limitId for ${provider}` }); return;
      }
      res.json({ ok: true, reset: resetPlanLimitLearning({ account, provider, limitId }) });
    } catch (e) {
      res.status(500).json({ error: errorMessage(e) });
    }
  };

  const pollEnvMs = Number(process.env.PI_DISH_PLAN_LIMITS_POLL_MS);
  const pollIntervalMs = Number.isFinite(pollEnvMs) && pollEnvMs >= 1000 ? pollEnvMs : DEFAULT_POLL_INTERVAL_MS;
  const planLimitsPoller = createPlanLimitsPoller({
    intervalMs: pollIntervalMs,
    enabled: () => isPlanLimitsHub(remoteHosts.listRemotes().length, readDishSettings()),
    hasLocalWorking: () => ports.catalog.getActiveSessions().some(s => s.turnInProgress === true || s.compacting === true),
    hasRemoteWorking: () => remoteHosts.hasRecentRemoteWork(pollIntervalMs + 60_000),
    collectRemoteSlices: async () => {
      const remote = await collectAwakeRemoteSlices();
      return { slices: remote.slices, allOnline: remote.allOnline };
    },
    buildLocalSlice: () => buildLocalPlanLimitSlice(false),
    pollUsageHarnesses: async staleProviders => {
      const filter = (harnessId: string) => {
        if (harnessId === 'agy') return staleProviders.has('google-antigravity');
        if (harnessId === 'omp') return staleProviders.has('anthropic') || staleProviders.has('openai-codex');
        return false;
      };
      const results = await runUsageLimitsHarnesses(filter);
      return extractUsageLimitsSamples(results);
    },
    log: message => console.error(`[plan-limits] ${message}`),
  });
  // Learned provider cache TTLs: this host's own probe window and fits. The
  // store is populated by the session indexer; reading it never reindexes.
  const cacheLifetimes: FeatureHandler = (_req, res) => {
    res.json({ generatedAt: Date.now(), identities: cacheLifetimeReport() });
  };
  const settings: FeatureHandler = (_req, res) => res.json(settingsForClient(readDishSettings()));
  const updateSettings: FeatureHandler = (req, res) => {
    const body = requestBody(req);
    const settings = readDishSettings();
    if ('monthlyBudgetUsd' in body) {
      const value = body.monthlyBudgetUsd;
      if (value !== null && (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1_000_000)) return res.status(400).json({ error: 'monthlyBudgetUsd must be null or a positive number at most 1000000' });
      if (value === null) delete settings.monthlyBudgetUsd; else settings.monthlyBudgetUsd = value;
    }
    if ('savedFilters' in body) {
      const filters = sanitizeSavedFilters(body.savedFilters);
      if (!filters) return res.status(400).json({ error: 'savedFilters must be up to 50 { name, query } entries with unique non-empty names (≤60 chars) and queries (≤500 chars)' });
      if (filters.length === 0) delete settings.savedFilters; else settings.savedFilters = filters;
    }
    if ('recoveryMode' in body) {
      if (body.recoveryMode !== 'off' && body.recoveryMode !== 'restore' && body.recoveryMode !== 'continue') {
        return res.status(400).json({ error: 'recoveryMode must be off, restore, or continue' });
      }
      settings.recoveryMode = body.recoveryMode;
    }
    if ('messageHoldWindowMs' in body) {
      const value = body.messageHoldWindowMs;
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > MAX_MESSAGE_HOLD_WINDOW_MS) {
        return res.status(400).json({ error: 'messageHoldWindowMs must be an integer between 0 and 86400000' });
      }
      settings.messageHoldWindowMs = value;
    }
    if ('hibernation' in body) {
      if (body.hibernation !== 'pressure' && body.hibernation !== 'off') {
        return res.status(400).json({ error: 'hibernation must be pressure or off' });
      }
      settings.hibernation = body.hibernation;
    }
    try {
      writeDishSettings(settings);
      res.json(settingsForClient(settings));
    } catch (e) {
      res.status(500).json({ error: errorMessage(e) });
    }
  };
  const transcribe: FeatureHandler = async (req, res) => {
    const config = stt.resolveSttConfig(readDishSettings());
    if (!config) return res.status(503).json({ error: 'Speech-to-text is not configured on this host' });
    // Type before body: the local raw parser claims audio/* and video/webm only.
    const contentType = req.headers['content-type'] || '';
    if (!stt.sttFilename(contentType)) {
      return res.status(415).json({ error: `unsupported audio type ${stt.baseMimeType(contentType) || 'unknown'}` });
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'audio body required' });
    try {
      const { text } = await stt.transcribe(config, { bytes: req.body, contentType });
      res.json({ text });
    } catch (e) {
      const error = e && typeof e === 'object' ? e as Record<string, unknown> : {};
      res.status(typeof error.status === 'number' && error.status ? error.status : 502).json({ error: error.message });
    }
  };
  return {
    usageSummary: createUsageSummaryHandler(ports.privateUnlocked),
    ...createSkillFeatureHandlers(ports),
    ...createModelFeatureHandlers(ports),
    usageLimits,
    planLimits,
    planLimitsHostSlice,
    planLimitsReset,
    planLimitsPoller,
    cacheLifetimes,
    settings,
    updateSettings,
    harnesses: harnessSettings.harnesses,
    harnessConfig: harnessSettings.harnessConfig,
    updateModelRoles: harnessSettings.updateModelRoles,
    harnessAgents: harnessSettings.harnessAgents,
    updateHarnessAgents: harnessSettings.updateHarnessAgents,
    listHarnessSettings: harnessSettings.listHarnessSettings,
    updateHarnessSettings: harnessSettings.updateHarnessSettings,
    transcribe,
  };
}
