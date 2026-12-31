// Generated from src/core/session-catalog-runtime.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.canonicalSessionPath = canonicalSessionPath;
exports.lightweightSessionInfo = lightweightSessionInfo;
exports.historicalAdvice = historicalAdvice;
exports.visitSearchRows = visitSearchRows;
exports.createCatalogRuntime = createCatalogRuntime;
const fs = require("fs");
const path = require("path");
const promises_1 = require("node:timers/promises");
const bridge_session_1 = require("./bridge-session");
const rpc_session_1 = require("./rpc-session");
const harnesses_1 = require("./harnesses");
const session_capabilities_1 = require("./session-capabilities");
const prime_daemon_1 = require("./prime-daemon");
const tmux = require("./tmux");
const sessionIndex = require("./session-index");
const session_source_1 = require("./session-source");
const session_discovery_1 = require("./session-discovery");
const private_sessions_1 = require("./private-sessions");
const helper_query_js_1 = require("./helper-query.js");
const helper_refs_js_1 = require("./helper-refs.js");
const session_api_1 = require("./session-api");
const session_catalog_1 = require("./session-catalog");
const sessionProvenance = require("./session-provenance");
const routinesStore = require("./routines");
const session_ownership_1 = require("./session-ownership");
const helper_values_1 = require("./helper-values");
const session_key_1 = require("./session-key");
const agy_brain_1 = require("./agy-brain");
const MODEL_CONTEXT_WINDOWS = {
    // Claude 1M-context models (must come before the 200k family prefixes)
    'claude-opus-4-6': 1000000, 'claude-opus-4-7': 1000000, 'claude-sonnet-4-6': 1000000,
    'claude-opus-4': 200000, 'claude-sonnet-4': 200000, 'claude-haiku-4': 200000,
    'claude-3.5': 200000, 'claude-3': 200000,
    'gpt-4o': 128000, 'gpt-4-turbo': 128000, 'gpt-4': 8192,
    'o1': 200000, 'o3': 200000,
    'gemini-2': 1000000, 'gemini-1.5': 1000000,
    // Antigravity's Gemini ids (agy reports usage_update size 1048576 for each).
    'gemini-4': 1048576, 'gemini-3': 1048576, 'gemini-pro-orchestrator': 1048576,
    'default': 200000,
};
const DEFAULT_CONTEXT_WINDOW = MODEL_CONTEXT_WINDOWS.default;
// Longest prefix first so specific entries (claude-opus-4-7) beat generic ones
// (claude-opus-4). includes() matches Bedrock cross-region ids.
const CONTEXT_WINDOW_FALLBACKS = Object.entries(MODEL_CONTEXT_WINDOWS)
    .filter(([prefix]) => prefix !== 'default')
    .sort((a, b) => b[0].length - a[0].length);
const PRIME_ROSTER_STALE_MS = 1500;
const SUBSESSION_ROW_CAP = 64;
const BRIDGE_ATTEMPT_CAP = 32;
const BRIDGE_INDEX_TTL_MS = 60_000;
const BRIDGE_MISS_MAX = 512;
/** Upper bound on reusing one corpus walk; `sharedCorpus` drops it sooner on any change it can see. */
const CORPUS_TTL_MS = 5000;
/** A store directory written this close to a walk could change again within the same mtime tick. */
const CORPUS_RACY_MS = 20;
function canonicalSessionPath(file) {
    if (!file)
        return null;
    try {
        return fs.realpathSync.native(file);
    }
    catch {
        return path.resolve(file);
    }
}
/** Cheap header+stat metadata for a deferred candidate while full indexing is queued. */
function lightweightSessionInfo(source) {
    let lastActivity = new Date(0);
    try {
        lastActivity = fs.statSync(source.file).mtime;
    }
    catch { }
    const header = (0, session_discovery_1.readSessionHeader)(source.file, source.profileId);
    return {
        model: 'unknown',
        name: (0, session_catalog_1.subsessionLabel)(source) || source.nativeSessionId.slice(0, 8),
        messageCount: 0,
        contextTokens: 0,
        lastActivity,
        cwd: typeof header?.cwd === 'string' && header.cwd ? header.cwd : null,
        sessionId: source.nativeSessionId,
        parentSession: source.parentSession || (typeof header?.parentSession === 'string' && header.parentSession ? header.parentSession : null),
        cacheExpiry: null,
    };
}
function historicalAdvice(source, liveChild = false) {
    const noResume = liveChild || source.profileId === agy_brain_1.AGY_BRAIN_PROFILE_ID;
    return {
        capabilities: {
            ...(0, session_capabilities_1.sessionCapabilities)(source.harnessId, {}, { active: false }),
            ...(noResume ? { resume: false } : {}),
        },
        closeMode: (0, harnesses_1.getHarness)(source.harnessId).closeMode,
        conflicted: false, liveInstanceCount: 0,
    };
}
// A single cold row needs a synchronous range read and JSON decode. Yield
// between rows on elapsed time, since text size varies by orders of magnitude.
const SEARCH_SLICE_MS = 8;
async function visitSearchRows(rows, visit) {
    let deadline = performance.now() + SEARCH_SLICE_MS;
    for (const row of rows) {
        visit(row);
        // Include the last row: the next group or snippet pass gets a fresh slice.
        if (performance.now() >= deadline) {
            await (0, promises_1.setImmediate)();
            deadline = performance.now() + SEARCH_SLICE_MS;
        }
    }
}
function createCatalogRuntime(ports) {
    const { ownership } = ports;
    const { getRPCSession, getLiveSession, liveSubsessionCandidates, sessionSources } = ownership;
    let modelsCache = null;
    let modelsCacheTime = 0;
    const contextWindowMemo = new Map();
    let corpus = null;
    /** Set while `corpus` may be reused; null after a walk that failed or raced a store change. */
    let corpusReuse = null;
    let lastBridgeScanAt = 0;
    const bridgeMisses = new Map();
    function getContextWindow(modelId) {
        if (!modelId)
            return DEFAULT_CONTEXT_WINDOW;
        const memoized = contextWindowMemo.get(modelId);
        if (memoized != null)
            return memoized;
        let window;
        if (modelsCache) {
            const longest = (models) => models.reduce((best, model) => (!best || model.id.length > best.id.length ? model : best), undefined);
            const match = modelsCache.find(model => model.id === modelId)
                || longest(modelsCache.filter(model => modelId.includes(model.id)))
                || longest(modelsCache.filter(model => model.id.startsWith(modelId + '-')));
            if (match?.contextWindow)
                window = match.contextWindow;
        }
        if (!window) {
            for (const [prefix, size] of CONTEXT_WINDOW_FALLBACKS) {
                if (modelId.includes(prefix)) {
                    window = size;
                    break;
                }
            }
        }
        window = window || DEFAULT_CONTEXT_WINDOW;
        contextWindowMemo.set(modelId, window);
        return window;
    }
    function setModelsCache(models) {
        modelsCache = models;
        modelsCacheTime = Date.now();
        contextWindowMemo.clear();
    }
    function getModelsCache() {
        return { models: modelsCache, time: modelsCacheTime };
    }
    let primeRosterReadAt = 0;
    let primeRosterSocket = null;
    function primeRosterIsStale(daemon) {
        return daemon.socketPath !== primeRosterSocket || Date.now() - primeRosterReadAt > PRIME_ROSTER_STALE_MS;
    }
    function loadPrimeRoster() {
        const daemon = (0, prime_daemon_1.getPrimeDaemon)();
        if (primeRosterIsStale(daemon)) {
            primeRosterReadAt = Date.now();
            primeRosterSocket = daemon.socketPath;
            daemon.refresh().catch(() => { });
        }
        return daemon.list();
    }
    async function refreshPrimeRoster() {
        const daemon = (0, prime_daemon_1.getPrimeDaemon)();
        if (!primeRosterIsStale(daemon))
            return;
        primeRosterReadAt = Date.now();
        primeRosterSocket = daemon.socketPath;
        try {
            await daemon.refresh();
        }
        catch { }
    }
    function observedSource(harnessId, nativeSessionId, file) {
        if (typeof file !== 'string' || !fs.existsSync(file))
            return { source: null, info: null };
        const source = (0, session_source_1.sourceForIdentity)(harnessId, nativeSessionId, file);
        try {
            return { source, info: sessionIndex.getSessionInfo(source) };
        }
        catch {
            return { source, info: null };
        }
    }
    function collectActiveObservations(registered = (0, bridge_session_1.listRegisteredSessions)()) {
        const active = [];
        const seen = new Set();
        const groups = new Map();
        for (const reg of registered) {
            const identity = (0, session_ownership_1.registryIdentity)(reg);
            if (!identity || !(0, harnesses_1.getHarness)(identity.harnessId))
                continue;
            const routeId = (0, session_ownership_1.routeSessionId)(identity.harnessId, identity.nativeSessionId);
            const group = groups.get(routeId) || [];
            group.push(reg);
            groups.set(routeId, group);
        }
        for (const [routeId, instances] of groups) {
            const conflicted = instances.length !== 1;
            const reg = instances.slice().sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0];
            const identity = (0, session_ownership_1.registryIdentity)(reg);
            const ownedSpawn = tmux.getSpawn(routeId);
            const closeMode = (0, harnesses_1.getHarness)(identity.harnessId).closeMode;
            const restartAllowed = (0, session_ownership_1.spawnAllowsRestart)(ownedSpawn, reg, closeMode);
            const { source, info } = observedSource(identity.harnessId, identity.nativeSessionId, reg.sessionFile);
            active.push((0, session_catalog_1.registeredSessionObservation)(reg, {
                ...identity, source, info,
                advice: {
                    capabilities: (0, session_capabilities_1.sessionCapabilities)(identity.harnessId, (0, helper_values_1.record)(reg.capabilities) ? reg.capabilities : {}, {
                        active: true, conflicted,
                        closeAllowed: (0, session_ownership_1.spawnAllowsManagedClose)(ownedSpawn, reg, closeMode),
                        restartAllowed: !!getRPCSession(routeId)?.alive || restartAllowed,
                    }),
                    closeMode, conflicted, liveInstanceCount: instances.length,
                },
            }));
            seen.add(routeId);
        }
        for (const rpc of (0, rpc_session_1.getAllRPCSessions)()) {
            if (!rpc.alive || seen.has(rpc.id))
                continue;
            const { source, info } = observedSource('pi', rpc.id, rpc.sessionFile || rpc.state?.sessionFile);
            active.push((0, session_catalog_1.rpcSessionObservation)(rpc, {
                nativeSessionId: rpc.id, source, info,
                advice: {
                    capabilities: (0, session_capabilities_1.sessionCapabilities)('pi', {}, { active: true, restartAllowed: true }),
                    closeMode: (0, harnesses_1.getHarness)('pi').closeMode, conflicted: false, liveInstanceCount: 1,
                },
            }));
            seen.add(rpc.id);
        }
        // Prime roots exist only in the daemon roster, so their lifecycle
        // listeners are attached here.
        for (const prime of loadPrimeRoster()) {
            const routeId = (0, session_ownership_1.routeSessionId)('prime', prime.nativeSessionId);
            if (seen.has(routeId))
                continue;
            ports.onPrimeSession?.(prime);
            const { source, info } = observedSource('prime', prime.nativeSessionId, prime.sessionFile);
            const authority = (0, session_ownership_1.primeLaunchAuthorityForRoute)(routeId);
            active.push((0, session_catalog_1.primeSessionObservation)(prime, {
                nativeSessionId: prime.nativeSessionId, source, info,
                advice: {
                    capabilities: (0, session_capabilities_1.sessionCapabilities)('prime', session_capabilities_1.PRIME_DAEMON_CAPABILITIES, {
                        active: true, conflicted: false,
                        closeAllowed: authority.closeAllowed, restartAllowed: authority.restartAllowed,
                    }),
                    closeMode: (0, harnesses_1.getHarness)('prime').closeMode, conflicted: false, liveInstanceCount: 1,
                },
            }));
            seen.add(routeId);
        }
        return active;
    }
    const options = {
        harnesses: new Map((0, harnesses_1.listHarnesses)().map(descriptor => [descriptor.id, descriptor])),
        contextWindowForModel: getContextWindow,
        canonicalPath: canonicalSessionPath,
        directoryExists: directory => fs.existsSync(directory),
    };
    // Active-only composition: no historical corpus or live-child traversal.
    function getActiveSessions(registered = (0, bridge_session_1.listRegisteredSessions)()) {
        return (0, session_catalog_1.composeSessionCatalog)({
            active: collectActiveObservations(registered), history: [],
            launchParents: new Map(), routines: new Map(), activeOnly: true,
            indexing: false, discoveryTruncated: false, discoverySkipped: 0,
        }, options).active;
    }
    function enumerateSessionCandidates(excludeIds = new Set()) {
        return (0, session_discovery_1.discoverHarnessSessions)().candidates.filter(candidate => !excludeIds.has((0, session_ownership_1.routeSessionId)(candidate.harnessId, candidate.nativeSessionId)));
    }
    function matchSessionQuery(session, parsed) {
        if ((0, helper_query_js_1.evaluateSessionQuery)(parsed, session))
            return {};
        const contentTokens = (0, helper_query_js_1.positiveQueryTokens)(parsed);
        if (contentTokens.length && session.sessionFile) {
            const historyText = sessionIndex.getSearchText((0, session_source_1.sourceForIdentity)(session.harnessId, session.nativeSessionId, session.sessionFile));
            if ((0, helper_query_js_1.evaluateSessionQuery)(parsed, session, historyText)) {
                return { snippet: (0, helper_query_js_1.buildSnippet)(historyText, contentTokens), text: historyText };
            }
        }
        return null;
    }
    // Relevance order, recency only breaking ties; queries without a positive
    // plain term keep the incoming order.
    async function filterSessionsByQuery(list, query) {
        const parsed = (0, helper_query_js_1.parseSessionQuery)(query);
        if (!parsed.terms.length && parsed.since === null && parsed.before === null)
            return list;
        const rank = (0, helper_query_js_1.positiveQueryTokens)(parsed).length > 0;
        const out = [];
        await visitSearchRows(list, session => {
            const match = matchSessionQuery(session, parsed);
            if (!match)
                return;
            if (!rank) {
                out.push(session);
                return;
            }
            const text = match.text ?? (session.sessionFile ? sessionIndex.getSearchText((0, session_source_1.sourceForIdentity)(session.harnessId, session.nativeSessionId, session.sessionFile)) : null);
            const entry = { ...session, searchScore: (0, helper_query_js_1.scoreSessionMatch)(parsed, session, text) };
            if (match.snippet)
                entry.searchSnippet = match.snippet;
            out.push(entry);
        });
        if (rank) {
            out.sort((a, b) => b.searchScore - a.searchScore
                || new Date(b.lastActivity || 0).getTime() - new Date(a.lastActivity || 0).getTime());
        }
        return out;
    }
    function resolveRefInCatalog(catalog, ref, exactOnly = false) {
        return (0, helper_refs_js_1.resolveSessionRefAmong)(catalog.list, ref, { exactOnly });
    }
    /** The live set and the modification time of every store and workspace directory: what a reused walk must match. */
    function corpusState(active, liveChildren) {
        const parts = [...active.map(o => `${o.id}\0${o.claimedFile}`), ...liveChildren.map(child => child.routeId)].sort();
        let newest = 0;
        const stamp = (dir) => {
            let mtime = 0;
            try {
                mtime = fs.statSync(dir).mtimeMs;
            }
            catch { }
            newest = Math.max(newest, mtime);
            parts.push(`${dir}\0${mtime}`);
        };
        for (const descriptor of (0, harnesses_1.listHarnesses)()) {
            for (const { root, singleWorkspace } of (0, private_sessions_1.sessionRootsFor)(descriptor)) {
                stamp(root);
                if (singleWorkspace || descriptor.layout === 'flat')
                    continue;
                let entries = [];
                try {
                    entries = fs.readdirSync(root, { withFileTypes: true });
                }
                catch { }
                for (const entry of entries)
                    if (entry.isDirectory())
                        stamp(path.join(root, entry.name));
            }
        }
        return { state: parts.join('\n'), newest };
    }
    /**
     * The corpus walk, shared by catalogs built within `CORPUS_TTL_MS`. A session started, closed or switched, and a
     * transcript added to or removed from a workspace, change `corpusState` and force a new walk; a rename or an
     * append is seen by the index scan every catalog still runs. Only a subagent file of a session that is not live
     * can appear up to the lifetime late.
     */
    function sharedCorpus(active, liveChildren, mayBePrivate) {
        // Read before the walk, so a change during it is seen by the next caller.
        const { state, newest } = corpusState(active, liveChildren);
        const startedAt = Date.now();
        if (corpus && corpusReuse?.state === state && startedAt - corpusReuse.builtAt < CORPUS_TTL_MS)
            return corpus;
        corpusReuse = null;
        const discovery = (0, session_discovery_1.discoverHarnessSessions)(undefined, { mayBePrivate });
        sessionSources.refresh(discovery);
        const canonical = new Map();
        const byId = new Map(discovery.candidates.map(candidate => [candidate.routeId, candidate]));
        corpus = {
            discovery, byId, ids: new Set([...byId.keys(), ...active.map(observation => observation.id)]),
            canonicalPath: file => {
                if (!file)
                    return null;
                let resolved = canonical.get(file);
                if (resolved === undefined)
                    canonical.set(file, resolved = canonicalSessionPath(file));
                return resolved;
            },
        };
        lastBridgeScanAt = Date.now();
        bridgeMisses.clear();
        if (newest < startedAt - CORPUS_RACY_MS)
            corpusReuse = { state, builtAt: lastBridgeScanAt };
        return corpus;
    }
    function resolveExactSession(id, includePrivate) {
        // A session known at the last walk had its parents by then, so a parent missing from it does not exist.
        if (!corpus?.ids.has(id))
            return null;
        const { byId, discovery } = corpus;
        const active = collectActiveObservations();
        const launches = sessionProvenance.readLaunches();
        const launchParents = (0, session_catalog_1.decodeLaunchParents)(launches);
        const history = [];
        const addHistory = (source) => {
            const info = sessionIndex.getSessionInfo(source);
            history.push({ source, info, liveChild: false, advice: historicalAdvice(source) });
            return info;
        };
        try {
            let target;
            const live = active.find(observation => observation.id === id);
            if (live) {
                target = { file: live.claimedFile, parentSession: live.info?.parentSession || live.source?.parentSession || null };
            }
            else {
                const source = byId.get(id);
                // A header-derived identity needs the whole corpus to rule out a second file claiming it (session-source.ts).
                if (source?.identitySource !== 'basename')
                    return null;
                target = { file: source.file, parentSession: addHistory(source).parentSession || source.parentSession };
            }
            if (target.file && target.parentSession) {
                const parentFile = path.resolve(path.dirname(target.file), target.parentSession);
                if (!active.some(observation => observation.claimedFile === parentFile)) {
                    const parent = discovery.candidates.find(candidate => candidate.file === parentFile);
                    if (!parent)
                        return null;
                    addHistory(parent);
                }
            }
            const launchParent = byId.get(launchParents.get(id) ?? '');
            if (launchParent && !active.some(observation => observation.id === launchParent.routeId))
                addHistory(launchParent);
        }
        catch {
            return null;
        } // A transcript is gone: the full build decides what is left.
        const catalog = (0, session_catalog_1.composeSessionCatalog)({
            active, history, activeOnly: false, indexing: false,
            discoveryTruncated: discovery.truncated, discoverySkipped: discovery.skipped,
            hidePrivate: !includePrivate, mayBePrivate: (0, private_sessions_1.privacySnapshot)(options.harnesses.values()),
            launchParents, launchSourceBases: (0, session_catalog_1.decodeLaunchSourceBases)(launches),
            routines: (0, session_catalog_1.decodeRoutineAnnotations)(routinesStore.invocationsBySessionId()),
        }, options);
        const session = catalog.byId.get(id);
        if (!session)
            return null;
        const peerIds = discovery.truncated ? null : [
            ...discovery.candidates.filter(candidate => includePrivate || !candidate.private).map(candidate => candidate.routeId),
            ...catalog.active.map(row => row.id),
        ];
        return { session, peerIds };
    }
    function buildSessionCatalog({ activeOnly = false, includePrivate = false } = {}) {
        const registered = (0, bridge_session_1.listRegisteredSessions)();
        const mayBePrivate = (0, private_sessions_1.privacySnapshot)(options.harnesses.values());
        const active = collectActiveObservations(registered);
        const liveChildren = liveSubsessionCandidates(active.map(observation => ({
            id: observation.id, harnessId: observation.harnessId, sessionFile: observation.claimedFile,
        })));
        const launches = sessionProvenance.readLaunches();
        const launchParents = (0, session_catalog_1.decodeLaunchParents)(launches);
        const launchSourceBases = (0, session_catalog_1.decodeLaunchSourceBases)(launches);
        const history = [];
        const deferred = [];
        let indexing = false, discoveryTruncated = false, discoverySkipped = 0;
        let canonicalPath = options.canonicalPath;
        if (activeOnly) {
            const visibleIds = new Set([
                ...active.map(observation => observation.id),
                ...liveChildren.map(source => source.routeId),
            ]);
            const cappedLive = liveChildren.slice(0, SUBSESSION_ROW_CAP);
            const liveScan = cappedLive.length ? sessionIndex.scanSessions(cappedLive, { prune: false }) : null;
            if (liveScan?.indexing)
                indexing = true;
            for (const source of cappedLive) {
                const info = liveScan?.infos.get(source.file) ?? lightweightSessionInfo(source);
                history.push({ source, info, liveChild: true, advice: historicalAdvice(source, true) });
            }
            // Include closed intermediate parents between two live sessions (or below a
            // cross-host ancestor) from one shared history index, capping attempts (misses included).
            const bridgeIds = [];
            const bridgeIdSet = new Set();
            for (const id of visibleIds) {
                if (bridgeIds.length >= BRIDGE_ATTEMPT_CAP)
                    break;
                const chain = [];
                const visited = new Set([id]);
                let cursor = launchParents.get(id) || null;
                while (cursor && chain.length < 16 && !visited.has(cursor)) {
                    visited.add(cursor);
                    if (visibleIds.has(cursor) || (0, session_key_1.parseHostQualifiedCaller)(cursor)) {
                        for (const step of chain) {
                            if (bridgeIds.length >= BRIDGE_ATTEMPT_CAP)
                                break;
                            if (!bridgeIdSet.has(step)) {
                                bridgeIdSet.add(step);
                                bridgeIds.push(step);
                            }
                        }
                        break;
                    }
                    chain.push(cursor);
                    cursor = launchParents.get(cursor) || null;
                }
            }
            if (bridgeIds.length) {
                const now = Date.now();
                const isFreshMiss = (id) => {
                    const missedAt = bridgeMisses.get(id);
                    return missedAt !== undefined && now - missedAt < BRIDGE_INDEX_TTL_MS;
                };
                const hasUnseen = bridgeIds.some(id => !corpus?.byId.has(id) && !isFreshMiss(id));
                let scannedBridgeIndex = false;
                if ((!corpus || hasUnseen) && (lastBridgeScanAt === 0 || now - lastBridgeScanAt >= BRIDGE_INDEX_TTL_MS)) {
                    try {
                        sharedCorpus(active, liveChildren, mayBePrivate);
                        scannedBridgeIndex = true;
                    }
                    catch { }
                    lastBridgeScanAt = now;
                }
                const recordMiss = (id) => {
                    if (bridgeMisses.size >= BRIDGE_MISS_MAX)
                        bridgeMisses.clear();
                    bridgeMisses.set(id, now);
                };
                for (const bridgeId of bridgeIds) {
                    if (isFreshMiss(bridgeId))
                        continue;
                    const candidate = corpus?.byId.get(bridgeId);
                    if (!candidate) {
                        // Only record a miss when we actually ran a discovery scan for this index;
                        // otherwise a bridge created during the TTL cooldown would be suppressed for another full TTL.
                        if (scannedBridgeIndex)
                            recordMiss(bridgeId);
                        continue;
                    }
                    try {
                        history.push({ source: candidate, info: sessionIndex.getSessionInfo(candidate), liveChild: false, bridge: true, advice: historicalAdvice(candidate, false) });
                    }
                    catch {
                        corpus?.byId.delete(bridgeId);
                        recordMiss(bridgeId);
                    }
                }
            }
            if (!indexing && (active.some(o => o.source && sessionIndex.isReindexing(o.source.file))
                || history.some(h => sessionIndex.isReindexing(h.source.file))))
                indexing = true;
        }
        else {
            try {
                const shared = sharedCorpus(active, liveChildren, mayBePrivate);
                const { discovery } = shared;
                canonicalPath = shared.canonicalPath;
                discoveryTruncated = discovery.truncated;
                discoverySkipped = discovery.skipped;
                const activeIds = new Set(active.map(observation => observation.id));
                const candidates = discovery.candidates.filter(source => !activeIds.has(source.routeId));
                const liveIds = new Set(liveChildren.map(source => source.routeId));
                const scan = sessionIndex.scanSessions(candidates);
                indexing = scan.indexing;
                for (const source of candidates) {
                    const liveChild = liveIds.has(source.routeId);
                    const info = scan.infos.get(source.file);
                    if (!info) {
                        if (liveChild || sessionIndex.isReindexDeferred(source.file)) {
                            history.push({ source, info: lightweightSessionInfo(source), liveChild, advice: historicalAdvice(source, liveChild) });
                        }
                        else if (fs.existsSync(source.file)) { // A reused walk may name a subagent deleted since.
                            deferred.push(source);
                        }
                        continue;
                    }
                    history.push({ source, info, liveChild, advice: historicalAdvice(source, liveChild) });
                }
            }
            catch (error) {
                console.error('Error scanning sessions:', error);
            }
        }
        return (0, session_catalog_1.composeSessionCatalog)({
            active, history, deferred, activeOnly, indexing, discoveryTruncated, discoverySkipped, hidePrivate: !includePrivate, mayBePrivate,
            launchParents,
            launchSourceBases,
            routines: (0, session_catalog_1.decodeRoutineAnnotations)(routinesStore.invocationsBySessionId()),
        }, { ...options, canonicalPath });
    }
    function parseSessionFile(source) {
        return (0, session_catalog_1.withSessionContext)(sessionIndex.getSessionInfo(source), getContextWindow);
    }
    async function getSessionModels(sessionId) {
        if (!sessionId)
            return null;
        try {
            const sess = await getLiveSession(sessionId);
            if (sess && (0, session_ownership_1.liveSessionSupports)(sess, 'models')) {
                const data = await sess.getAvailableModels();
                return (0, session_api_1.normalizeModels)(((0, helper_values_1.record)(data) && data.models) || data);
            }
        }
        catch (e) {
            console.warn(`Failed to get session models for ${sessionId}:`, e instanceof Error ? e.message : e);
        }
        return null;
    }
    return {
        options,
        buildSessionCatalog,
        resolveExactSession,
        getActiveSessions,
        enumerateSessionCandidates,
        filterSessionsByQuery,
        resolveRefInCatalog,
        parseSessionFile,
        getSessionModels,
        refreshPrimeRoster,
        getContextWindow,
        getModelsCache,
        setModelsCache,
    };
}
