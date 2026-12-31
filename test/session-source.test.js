// Generated test/tool from test/session-source.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const test = require("node:test");
const test_types_js_1 = require("./test-types.js");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { registry } = require('../lib/harnesses');
const { encodeSessionKey } = require('../lib/session-key');
const { discoverHarnessSessions, readSessionHeader } = require('../lib/session-discovery');
const { createSessionSourceResolver, sourceForIdentity } = require('../lib/session-source');
const { validateRecoveryRecord, OwnershipRefusal } = require('../lib/session-ownership');
const { bootId } = require('../lib/session-recovery');
function fixture(t, overrides = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dish-source-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const roots = Object.fromEntries(['pi', 'omp', 'prime'].map(id => [id, path.join(dir, id)]));
    const resolver = createSessionSourceResolver({ roots, ...overrides });
    t.after(() => resolver.clear());
    const write = (file, id) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ type: 'session', id, cwd: '/workspace' }) + '\n');
        return file;
    };
    const resolve = (route, options = {}) => resolver.resolve({ route, live: [], ...options });
    const resolved = (route, options = {}) => (0, test_types_js_1.present)(resolve(route, options));
    return { dir, roots, resolver, write, resolve, resolved,
        discover: () => discoverHarnessSessions(Object.values(registry), { roots }),
    };
}
test('source identity preserves profile and pending claimed paths without path inference', t => {
    const { dir } = fixture(t);
    const file = path.join(dir, 'not-yet-created.jsonl');
    const source = sourceForIdentity('omp', (0, test_types_js_1.nativeId)('native'), file);
    assert.equal(source.file, file);
    assert.equal(source.profileId, 'omp-v1');
    assert.equal(source.nativeSessionId, 'native');
    assert.equal(source.routeId, encodeSessionKey('omp', (0, test_types_js_1.nativeId)('native')));
    assert.equal(source.parentSession, null);
    assert.equal(sourceForIdentity('pi', (0, test_types_js_1.nativeId)('native'), file).routeId, 'native');
    assert.equal(sourceForIdentity('pi', (0, test_types_js_1.nativeId)('native'), file).sessionKey, encodeSessionKey('pi', (0, test_types_js_1.nativeId)('native')));
});
test('registered sources precede Pi RPC, then history, and live-only lookup never scans history', t => {
    const { dir, roots, write, resolve, resolved } = fixture(t);
    const history = write(path.join(roots.pi, 'ws', 'native.jsonl'), 'native');
    const registered = write(path.join(dir, 'registered.jsonl'), 'native');
    const rpc = write(path.join(dir, 'rpc.jsonl'), 'native');
    const live = [
        { kind: 'rpc', harnessId: 'pi', nativeSessionId: (0, test_types_js_1.nativeId)('native'), file: rpc },
        { kind: 'registered', harnessId: 'pi', nativeSessionId: (0, test_types_js_1.nativeId)('native'), file: registered },
    ];
    assert.equal(resolved('native', { live }).file, registered);
    fs.rmSync(registered);
    assert.equal(resolved('native', { live }).file, rpc);
    fs.rmSync(rpc);
    assert.equal(resolved('native', { live }).file, history);
    const originalOpen = fs.opendirSync;
    let opens = 0;
    fs.opendirSync = (...args) => { opens += 1; return originalOpen(...args); };
    try {
        assert.equal(resolve('native', { live, discover: false }), null);
        assert.equal(resolve('missing', { discover: false }), null);
    }
    finally {
        fs.opendirSync = originalOpen;
    }
    assert.equal(opens, 0, 'live-only reads must not discover history');
    const ompFile = write(path.join(dir, 'omp-rpc.jsonl'), 'native');
    assert.equal(resolve(encodeSessionKey('omp', (0, test_types_js_1.nativeId)('native')), {
        discover: false, live: [{ kind: 'rpc', harnessId: 'omp', nativeSessionId: (0, test_types_js_1.nativeId)('native'), file: ompFile }],
    }), null, 'RPC fallback belongs only to Pi');
});
test('a Prime daemon observation resolves the live roster file before any scan', t => {
    const { dir, roots, write, resolve, resolved } = fixture(t);
    const history = write(path.join(roots.prime, 'native.jsonl'), 'native');
    const live = write(path.join(dir, 'prime-live.jsonl'), 'native');
    const primeObservation = { kind: 'prime-daemon', harnessId: 'prime', nativeSessionId: (0, test_types_js_1.nativeId)('native'), file: live };
    const route = encodeSessionKey('prime', (0, test_types_js_1.nativeId)('native'));
    assert.equal(resolved(route, { live: [primeObservation] }).file, live, 'the roster file beats discovery');
    assert.equal(resolved(route, { live: [{ ...primeObservation, file: null }] }).file, history, 'a roster row without a file falls back to the transcript store');
    const originalOpen = fs.opendirSync;
    let opens = 0;
    fs.opendirSync = (...args) => { opens += 1; return originalOpen(...args); };
    try {
        assert.equal(resolve(route, { live: [primeObservation], discover: false })?.file, live);
    }
    finally {
        fs.opendirSync = originalOpen;
    }
    assert.equal(opens, 0, 'a live Prime observation never triggers discovery');
    assert.equal(resolve(encodeSessionKey('omp', (0, test_types_js_1.nativeId)('native')), { live: [primeObservation], discover: false }), null, 'a Prime roster row cannot resolve another harness route');
});
test('same-native harness collisions and encoded Pi aliases retain exact lookup after a partial cache hit', t => {
    const { roots, write, resolve, resolved, resolver, discover } = fixture(t);
    const pi = write(path.join(roots.pi, 'ws', 'prefix-native-suffix.jsonl'), 'ignored');
    const omp = write(path.join(roots.omp, 'ws', 'native.jsonl'), 'native');
    const prime = write(path.join(roots.prime, 'native.jsonl'), 'native');
    assert.equal(resolved('native').file, pi);
    assert.equal(resolve('native', { exact: true }), null);
    assert.equal(resolve(encodeSessionKey('pi', (0, test_types_js_1.nativeId)('native'))), null);
    assert.equal(resolved(encodeSessionKey('omp', (0, test_types_js_1.nativeId)('native'))).file, omp);
    assert.equal(resolved(encodeSessionKey('prime', (0, test_types_js_1.nativeId)('native'))).file, prime);
    assert.equal(resolve(encodeSessionKey('omp', (0, test_types_js_1.nativeId)('ativ'))), null);
    resolver.refresh(discover());
    assert.equal(resolve(encodeSessionKey('pi', (0, test_types_js_1.nativeId)('native'))), null);
    assert.equal(resolve('~sk1_invalid'), null);
});
test('cached named OMP children revalidate changed and ambiguous header identity on route access', t => {
    const { roots, write, resolve, resolved, resolver, discover } = fixture(t);
    const parent = write(path.join(roots.omp, 'ws', 'parent.jsonl'), 'parent');
    const child = write(path.join(roots.omp, 'ws', 'parent', 'Explore.jsonl'), 'child');
    const route = encodeSessionKey('omp', (0, test_types_js_1.nativeId)('child'));
    assert.equal(resolved(route).file, child);
    resolver.refresh(discover());
    write(path.join(roots.omp, 'ws', 'parent', 'Copy.jsonl'), 'child');
    assert.equal(resolve(route), null, 'a route warmed by the list must refuse a newly copied named child');
    assert.equal(resolve(route, { exact: true }), null, 'every cached alias is retired');
    fs.rmSync(path.join(roots.omp, 'ws', 'parent', 'Copy.jsonl'));
    assert.equal(resolved(route).file, child);
    write(child, 'different-child');
    assert.equal(resolve(route), null, 'an existing file cannot retain a changed header identity');
    assert.equal(resolved(encodeSessionKey('omp', (0, test_types_js_1.nativeId)('different-child'))).file, child);
    fs.rmSync(parent);
    assert.equal(resolve(encodeSessionKey('omp', (0, test_types_js_1.nativeId)('different-child'))), null, 'losing the structural parent also retires the nested source');
});
test('generic sources revalidate ambiguity and prefer a traditional basename collision', t => {
    const { roots, write, resolve, resolved } = fixture(t);
    const first = write(path.join(roots.pi, 'ws', 'one', 'session.jsonl'), 'child');
    assert.equal(resolved('child').file, first);
    const duplicate = write(path.join(roots.pi, 'ws', 'two', 'session.jsonl'), 'child');
    assert.equal(resolve('child'), null);
    fs.rmSync(duplicate);
    assert.equal(resolved('child').file, first);
    const traditional = write(path.join(roots.pi, 'ws', 'child.jsonl'), 'unrelated-header');
    assert.equal(resolved('child').file, traditional);
});
test('refresh replaces lookup aliases even for truncated discovery and deleted files are rediscovered', t => {
    const { roots, write, resolve, resolved, resolver, discover } = fixture(t);
    const old = write(path.join(roots.pi, 'z-workspace', 'native.jsonl'), 'native');
    assert.equal(resolved('ative').file, old);
    const preferred = write(path.join(roots.pi, 'a-workspace', 'native.jsonl'), 'native');
    const discovery = discover();
    resolver.refresh({ ...discovery, truncated: true });
    assert.equal(resolved('ative').file, preferred, 'refresh also retires substring lookup aliases');
    assert.equal(resolved('native', { exact: true }).file, preferred);
    fs.rmSync(preferred);
    assert.equal(resolved('native').file, old, 'vanished cached files permit rediscovery');
    fs.rmSync(old);
    assert.equal(resolve('native'), null);
    write(old, 'native');
    assert.equal(resolved('native').file, old, 'missing files are never negatively cached');
});
test('invalidation retires all route and profile observations of a replaced file', t => {
    const { roots, write, resolve, resolved, resolver } = fixture(t);
    const file = write(path.join(roots.pi, 'ws', 'one', 'session.jsonl'), 'first');
    assert.equal(resolved('first').file, file);
    assert.equal(resolved(encodeSessionKey('pi', (0, test_types_js_1.nativeId)('first'))).file, file);
    assert.equal((0, test_types_js_1.present)(readSessionHeader(file, 'omp-v1')).id, 'first');
    const stat = fs.statSync(file);
    write(file, 'other'); // Same size and restored mtime deliberately exercise explicit invalidation.
    fs.utimesSync(file, stat.atime, stat.mtime);
    resolver.invalidate(file);
    assert.equal(resolve('first'), null);
    assert.equal(resolve(encodeSessionKey('pi', (0, test_types_js_1.nativeId)('first'))), null);
    assert.equal((0, test_types_js_1.present)(readSessionHeader(file, 'omp-v1')).id, 'other');
    assert.equal(resolved('other').file, file);
});
test('a stale header alias answers with a fresh lookup, so consecutive lookups agree (pd-wq2a)', t => {
    const privateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dish-source-stale-'));
    t.after(() => fs.rmSync(privateDir, { recursive: true, force: true }));
    const { roots, write, resolve } = fixture(t, { privateRoots: { pi: privateDir } });
    // A public header-derived id contains the private basename id, so the
    // partial lookup caches the public generic file first.
    const publicFile = write(path.join(roots.pi, 'ws', 'one', 'session.jsonl'), 'stale-q-public');
    const privateFile = write(path.join(privateDir, 'stale-q.jsonl'), 'stale-q');
    assert.equal(resolve('stale-q')?.file, publicFile);
    // A copied header makes the cached winner ambiguous: its revalidation fails.
    write(path.join(roots.pi, 'ws', 'two', 'session.jsonl'), 'stale-q-public');
    const first = resolve('stale-q');
    const second = resolve('stale-q');
    assert.equal(first?.file, privateFile, 'the failed revalidation falls through to a fresh lookup, not a miss');
    assert.equal(second?.file, first?.file, 'a repeated partial lookup resolves the same source');
    assert.equal(resolve('stale-q', { exact: true })?.file, privateFile);
});
test('route invalidation retires canonical and partial aliases while retaining unrelated routes and headers', t => {
    const { roots, write, resolved, resolver } = fixture(t);
    const old = write(path.join(roots.pi, 'z-workspace', 'native.jsonl'), 'native');
    const unrelated = write(path.join(roots.prime, 'native.jsonl'), 'native');
    const header = write(path.join(roots.pi, 'ws', 'run', 'session.jsonl'), 'cached-header');
    const piRoute = encodeSessionKey('pi', (0, test_types_js_1.nativeId)('native'));
    const primeRoute = encodeSessionKey('prime', (0, test_types_js_1.nativeId)('native'));
    assert.equal(resolved('native').file, old);
    assert.equal(resolved('native', { exact: true }).file, old);
    assert.equal(resolved(piRoute).file, old);
    assert.equal(resolved('ativ').file, old);
    assert.equal(resolved(primeRoute).file, unrelated);
    assert.equal((0, test_types_js_1.present)(readSessionHeader(header)).id, 'cached-header');
    assert.equal((0, test_types_js_1.present)(readSessionHeader(header, 'omp-v1')).id, 'cached-header');
    const preferred = write(path.join(roots.pi, 'a-workspace', 'native.jsonl'), 'native');
    const originalOpen = fs.openSync;
    const originalOpenDir = fs.opendirSync;
    let fileOpens = 0, directoryOpens = 0;
    fs.openSync = (...args) => { fileOpens += 1; return originalOpen(...args); };
    fs.opendirSync = (...args) => { directoryOpens += 1; return originalOpenDir(...args); };
    try {
        resolver.invalidateRoute(piRoute);
        assert.equal(resolved(primeRoute).file, unrelated, 'same-native sessions on another harness stay cached');
        assert.equal((0, test_types_js_1.present)(readSessionHeader(header)).id, 'cached-header');
        assert.equal((0, test_types_js_1.present)(readSessionHeader(header, 'omp-v1')).id, 'cached-header');
        assert.equal(fileOpens, 0, 'route changes retain stat-validated headers across profiles');
        assert.equal(directoryOpens, 0, 'invalidation and unrelated cached routes require no discovery');
        assert.equal(resolved('native').file, preferred);
        assert.equal(resolved('native', { exact: true }).file, preferred);
        assert.equal(resolved(piRoute).file, preferred);
        assert.equal(resolved('ativ').file, preferred, 'substring aliases are retired by their resolved canonical identity');
        assert.equal(fileOpens, 0, 'rediscovery also reuses the unrelated cached header');
    }
    finally {
        fs.openSync = originalOpen;
        fs.opendirSync = originalOpenDir;
    }
});
test('cold lookup resolves flat private-root files for pi and omp', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dish-source-private-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const privateRoots = { pi: path.join(dir, 'pi'), omp: path.join(dir, 'omp') };
    const resolver = createSessionSourceResolver({
        roots: Object.fromEntries(['pi', 'omp', 'prime'].map(id => [id, path.join(dir, 'unused-' + id)])),
        privateRoots,
    });
    t.after(() => resolver.clear());
    const write = (file, id) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ type: 'session', id, cwd: '/workspace' }) + '\n');
        return file;
    };
    const piFile = write(path.join(privateRoots.pi, '2026-01-01_private-pi.jsonl'), 'private-pi');
    const ompFile = write(path.join(privateRoots.omp, '2026-01-01_private-omp.jsonl'), 'private-omp');
    // Basename identity is what the private walk assigns to flat files.
    assert.equal((0, test_types_js_1.present)(resolver.resolve({ route: '2026-01-01_private-pi', live: [] })).file, piFile);
    assert.equal((0, test_types_js_1.present)(resolver.resolve({
        route: encodeSessionKey('omp', (0, test_types_js_1.nativeId)('2026-01-01_private-omp')), live: [],
    })).file, ompFile);
    assert.equal(resolver.resolve({ route: '2026-01-01_private-missing', live: [] }), null);
});
test('recovery validation accepts a private-root transcript and refuses an outside file', { skip: bootId() === null }, t => {
    const realHome = process.env.HOME;
    const realStateHome = process.env.XDG_STATE_HOME;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dish-recovery-private-'));
    t.after(() => {
        process.env.HOME = realHome;
        if (realStateHome === undefined)
            delete process.env.XDG_STATE_HOME;
        else
            process.env.XDG_STATE_HOME = realStateHome;
        fs.rmSync(home, { recursive: true, force: true });
    });
    process.env.HOME = home;
    delete process.env.XDG_STATE_HOME;
    const privateRoot = path.join(home, '.local', 'state', 'pi-dish', 'private-sessions', 'pi');
    const cwd = path.join(home, 'work');
    fs.mkdirSync(privateRoot, { recursive: true });
    fs.mkdirSync(cwd);
    const id = 'private-recovery';
    const file = path.join(privateRoot, `${id}.jsonl`);
    fs.writeFileSync(file, JSON.stringify({ type: 'session', id, cwd }) + '\n');
    const checkpoint = () => {
        const stat = fs.statSync(file);
        return { size: stat.size, mtimeMs: stat.mtimeMs };
    };
    const record = {
        version: 1, harnessId: 'pi', nativeSessionId: id, sessionFile: file, cwd,
        name: null, model: null, thinkingLevel: null, pid: 999999, startTime: '1', instanceId: 'fixture',
        activity: 'idle', runId: null, shutdown: false, bootId: bootId(), checkpoint: checkpoint(),
        observationId: 'observation', updatedAt: new Date().toISOString(),
    };
    assert.equal(validateRecoveryRecord(record).file, file, 'a private-root transcript is a valid recovery source');
    // The scan meets the saved transcript, then stops before the second file.
    fs.writeFileSync(path.join(privateRoot, 'second.jsonl'), JSON.stringify({ type: 'session', id: 'second', cwd }) + '\n');
    const dir = fs.opendirSync(privateRoot);
    const met = path.join(privateRoot, (0, test_types_js_1.present)(dir.readSync()).name);
    dir.closeSync();
    const stat = fs.statSync(met);
    const saved = {
        ...record, sessionFile: met, nativeSessionId: path.basename(met, '.jsonl'),
        checkpoint: { size: stat.size, mtimeMs: stat.mtimeMs },
    };
    try {
        process.env.PI_DISH_SESSION_DISCOVERY_MAX_ENTRIES = '2';
        assert.equal(validateRecoveryRecord(saved).file, met, 'a complete scan accepts it');
        process.env.PI_DISH_SESSION_DISCOVERY_MAX_ENTRIES = '1';
        assert.throws(() => validateRecoveryRecord(saved), OwnershipRefusal, 'a truncated scan proves no identity, even when it found the transcript');
    }
    finally {
        delete process.env.PI_DISH_SESSION_DISCOVERY_MAX_ENTRIES;
    }
    const outside = path.join(home, 'outside.jsonl');
    fs.writeFileSync(outside, fs.readFileSync(file));
    assert.throws(() => validateRecoveryRecord({ ...record, sessionFile: outside }), OwnershipRefusal, 'an outside file is refused even with a valid header and checkpoint');
});
