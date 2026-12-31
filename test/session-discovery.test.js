// Generated test/tool from test/session-discovery.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const test = require("node:test");
const test_types_js_1 = require("./test-types.js");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { discoverSessionCandidates, discoverSubsessionCandidates, findSessionCandidate, readSessionHeader, discoverHarnessSessions, createNestedSubsessionResolver, resolveNestedSubsessionRouteId, } = require('../lib/session-discovery');
const { registry } = require('../lib/harnesses');
const { encodeSessionKey } = require('../lib/session-key');
const { pathMayBePrivate } = require('../lib/private-sessions');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-discovery-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
function write(file, header) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(header) + '\n');
}
test('discovers traditional and nested generic Pi sessions with compatible identities', () => {
    const sessions = path.join(root, 'sessions-a');
    const workspace = path.join(sessions, '--workspace--');
    write(path.join(workspace, '2026-01-01_parent.jsonl'), { type: 'session', id: 'core-parent', cwd: '/workspace' });
    write(path.join(workspace, '2026-01-01_parent', 'scope', 'run-0', 'session.jsonl'), {
        type: 'session', id: 'core-child', cwd: '/workspace', parentSession: path.join(workspace, '2026-01-01_parent.jsonl'),
    });
    write(path.join(workspace, 'bad', 'session.jsonl'), { type: 'message', id: 'not-a-header' });
    write(path.join(workspace, 'scope', 'events.jsonl'), { type: 'session', id: 'not-a-session-artifact' });
    const result = discoverSessionCandidates(sessions);
    assert.deepEqual(result.candidates.map((c) => c.nativeSessionId), ['2026-01-01_parent', 'core-child']);
    assert.equal(result.truncated, false);
    const child = (0, test_types_js_1.present)(result.candidates.find((c) => c.nativeSessionId === 'core-child'));
    assert.equal(child.depth, 3);
    assert.equal(child.routeId, 'core-child');
    assert.equal(child.sessionKey, encodeSessionKey('pi', (0, test_types_js_1.nativeId)('core-child')));
    assert.equal((0, test_types_js_1.present)(readSessionHeader(child.file)).parentSession, path.join(workspace, '2026-01-01_parent.jsonl'));
    assert.equal((0, test_types_js_1.present)(findSessionCandidate(sessions, 'core-child', { allowPartial: false }).candidate).file, child.file);
});
test('discovers OMP sibling-directory subsessions without loosening Pi discovery', () => {
    const sessions = path.join(root, 'sessions-omp-subagents');
    const workspace = path.join(sessions, 'workspace');
    const parent = path.join(workspace, 'root-session.jsonl');
    const child = path.join(workspace, 'root-session', 'Explore.jsonl');
    const grandchild = path.join(workspace, 'root-session', 'Explore', 'Helper.jsonl');
    write(parent, { type: 'session', id: 'root-session', cwd: '/workspace' });
    write(child, { type: 'session', id: 'omp-child-id', cwd: '/workspace' });
    write(grandchild, { type: 'session', id: 'omp-grandchild-id', cwd: '/workspace' });
    write(path.join(workspace, 'artifacts', 'events.jsonl'), {
        type: 'session', id: 'not-under-a-session', cwd: '/workspace',
    });
    const omp = discoverSessionCandidates(sessions, { descriptor: registry.omp });
    assert.deepEqual(omp.candidates.map((candidate) => candidate.nativeSessionId), [
        'root-session', 'omp-child-id', 'omp-grandchild-id',
    ]);
    assert.equal((0, test_types_js_1.present)(omp.candidates.find((candidate) => candidate.nativeSessionId === 'omp-child-id')).parentSession, parent);
    assert.equal((0, test_types_js_1.present)(omp.candidates.find((candidate) => candidate.nativeSessionId === 'omp-grandchild-id')).parentSession, child);
    assert.equal(omp.candidates.some((candidate) => candidate.nativeSessionId === 'not-under-a-session'), false);
    const pi = discoverSessionCandidates(sessions, { descriptor: registry.pi });
    assert.deepEqual(pi.candidates.map((candidate) => candidate.nativeSessionId), ['root-session'], 'arbitrarily named nested JSONLs remain excluded from Pi');
});
test('private roots are walked as one workspace, flagged private, and keep OMP parent edges', () => {
    const normal = path.join(root, 'private-walk-normal');
    const normalOmp = path.join(root, 'private-walk-normal-omp');
    const privatePi = path.join(root, 'private-walk-pi');
    const privateOmp = path.join(root, 'private-walk-omp');
    write(path.join(normal, 'workspace', 'ordinary.jsonl'), { type: 'session', id: 'ordinary', cwd: '/workspace' });
    const piFile = path.join(privatePi, '2026-01-01_private-pi.jsonl');
    write(piFile, { type: 'session', id: 'private-pi', cwd: '/workspace' });
    const ompParent = path.join(privateOmp, '2026-01-01_private-parent.jsonl');
    const ompChild = path.join(privateOmp, '2026-01-01_private-parent', 'Explore.jsonl');
    write(ompParent, { type: 'session', id: 'private-parent', cwd: '/workspace' });
    write(ompChild, { type: 'session', id: 'private-child', cwd: '/workspace' });
    const result = discoverHarnessSessions([registry.pi, registry.omp], {
        roots: { pi: normal, omp: normalOmp }, privateRoots: { pi: privatePi, omp: privateOmp },
    });
    const byFile = new Map(result.candidates.map(candidate => [candidate.file, candidate]));
    const ordinary = (0, test_types_js_1.present)(byFile.get(path.join(normal, 'workspace', 'ordinary.jsonl')));
    assert.equal(ordinary.private, undefined, 'the ordinary root never gains the flag');
    assert.equal(ordinary.identitySource, 'basename');
    const flatPi = (0, test_types_js_1.present)(byFile.get(piFile));
    assert.equal(flatPi.private, true);
    assert.equal(flatPi.nativeSessionId, '2026-01-01_private-pi', 'flat private files use basename identity');
    assert.equal(flatPi.identitySource, 'basename');
    const flatOmp = (0, test_types_js_1.present)(byFile.get(ompParent));
    assert.equal(flatOmp.private, true);
    assert.equal(flatOmp.nativeSessionId, '2026-01-01_private-parent');
    const child = (0, test_types_js_1.present)(byFile.get(ompChild));
    assert.equal(child.private, true);
    assert.equal(child.nativeSessionId, 'private-child', 'nested private subagents use their header identity');
    assert.equal(child.parentSession, ompParent, 'the sibling-directory parent edge survives the private walk');
});
test('a nested candidate inside another harness private root is flagged private', () => {
    const previous = process.env.XDG_STATE_HOME;
    const state = path.join(root, 'cross-root-state');
    process.env.XDG_STATE_HOME = state;
    try {
        const parent = path.join(state, 'pi-dish', 'private-sessions', 'pi', '2026-01-01_cross.jsonl');
        write(parent, { type: 'session', id: 'cross', cwd: '/workspace' });
        write(path.join(parent.slice(0, -'.jsonl'.length), 'Worker.jsonl'), { type: 'session', id: 'cross-child', cwd: '/workspace' });
        const children = discoverSubsessionCandidates(parent, { descriptor: registry.omp });
        assert.deepEqual(children.map(child => [child.nativeSessionId, child.private]), [['cross-child', true]]);
    }
    finally {
        if (previous === undefined)
            delete process.env.XDG_STATE_HOME;
        else
            process.env.XDG_STATE_HOME = previous;
    }
});
test('privacy follows a symlink before `..`, as the open does, and re-resolves a retargeted root', () => {
    const previous = process.env.XDG_STATE_HOME;
    const state = path.join(root, 'dotdot-state'), first = path.join(root, 'dotdot-first'), second = path.join(root, 'dotdot-second');
    const outside = path.join(root, 'dotdot-outside');
    process.env.XDG_STATE_HOME = state;
    try {
        const piRoot = path.join(state, 'pi-dish', 'private-sessions', 'pi');
        fs.mkdirSync(path.join(piRoot, 'deep'), { recursive: true });
        fs.mkdirSync(outside, { recursive: true });
        fs.symlinkSync(path.join(piRoot, 'deep'), path.join(outside, 'link'));
        fs.writeFileSync(path.join(piRoot, 'held.jsonl'), '');
        // Lexically `outside/held.jsonl`; the kernel enters the root through the link first.
        const viaLink = `${path.join(outside, 'link')}${path.sep}..${path.sep}`;
        assert.equal(pathMayBePrivate(`${viaLink}held.jsonl`, [registry.pi]), true);
        assert.equal(pathMayBePrivate(`${viaLink}fresh.jsonl`, [registry.pi]), true, 'a file not written yet');
        assert.equal(pathMayBePrivate(`${path.join(outside, 'gone')}${path.sep}..${path.sep}x.jsonl`, [registry.pi]), true, 'a `..` past a missing directory cannot be placed');
        assert.equal(pathMayBePrivate(path.join(outside, 'plain.jsonl'), [registry.pi]), false);
        // The root is a link: each check resolves it again, so a retarget is seen at once.
        process.env.XDG_STATE_HOME = path.join(root, 'dotdot-linked-state');
        for (const target of [first, second])
            fs.mkdirSync(path.join(target, 'pi-dish', 'private-sessions', 'pi'), { recursive: true });
        fs.symlinkSync(first, process.env.XDG_STATE_HOME);
        const inFirst = path.join(first, 'pi-dish', 'private-sessions', 'pi', 'a.jsonl');
        const inSecond = path.join(second, 'pi-dish', 'private-sessions', 'pi', 'a.jsonl');
        assert.deepEqual([pathMayBePrivate(inFirst, [registry.pi]), pathMayBePrivate(inSecond, [registry.pi])], [true, false]);
        fs.rmSync(process.env.XDG_STATE_HOME);
        fs.symlinkSync(second, process.env.XDG_STATE_HOME);
        assert.deepEqual([pathMayBePrivate(inFirst, [registry.pi]), pathMayBePrivate(inSecond, [registry.pi])], [false, true]);
    }
    finally {
        if (previous === undefined)
            delete process.env.XDG_STATE_HOME;
        else
            process.env.XDG_STATE_HOME = previous;
    }
});
test('discovery revalidates shared parent headers and same-size replaced child identities', () => {
    const sessions = path.join(root, 'sessions-parent-revalidation');
    const parent = path.join(sessions, 'workspace', 'parent.jsonl');
    const child = path.join(sessions, 'workspace', 'parent', 'agent.jsonl');
    write(parent, { type: 'session', id: 'parent' });
    write(child, { type: 'session', id: 'child-a' });
    const stamp = new Date('2026-01-01T00:00:00Z');
    fs.utimesSync(child, stamp, stamp);
    const scan = () => discoverSessionCandidates(sessions, { descriptor: registry.omp }).candidates.map(candidate => candidate.nativeSessionId);
    assert.ok(scan().includes((0, test_types_js_1.nativeId)('child-a')));
    write(child + '.new', { type: 'session', id: 'child-b' });
    fs.utimesSync(child + '.new', stamp, stamp);
    fs.renameSync(child + '.new', child);
    assert.ok(scan().includes((0, test_types_js_1.nativeId)('child-b')));
    assert.ok(!scan().includes((0, test_types_js_1.nativeId)('child-a')));
    write(parent, { type: 'message', id: 'parent' });
    assert.deepEqual(scan(), ['parent'], 'a no-longer-valid parent cannot keep children discoverable');
});
test('discovers Prime RLM subagents under session-artifacts, recursively', () => {
    const agentDir = path.join(root, 'prime-agent');
    const sessions = path.join(agentDir, 'sessions');
    const artifacts = path.join(agentDir, 'session-artifacts');
    const rootFile = path.join(sessions, 'prime-root-id.jsonl');
    const childFile = path.join(artifacts, 'prime-root-id', 'sub-a1b2c3d4', 'prime-child-id.jsonl');
    const grandchildFile = path.join(artifacts, 'prime-root-id', 'session-artifacts', 'prime-child-id', 'sub-e5f6a7b8', 'prime-grandchild-id.jsonl');
    const orphanFile = path.join(artifacts, 'prime-root-id', 'sub-ff00ff00', 'prime-orphan-id.jsonl');
    write(rootFile, { type: 'session', id: 'prime-root-id', cwd: '/workspace' });
    write(childFile, { type: 'session', id: 'prime-child-id', cwd: '/workspace', parentSession: rootFile, rlmDepth: 1 });
    write(grandchildFile, { type: 'session', id: 'prime-grandchild-id', cwd: '/workspace', parentSession: childFile, rlmDepth: 2 });
    // Pre-ledger children had no header edge; the first-generation path names
    // the root parent instead.
    write(orphanFile, { type: 'session', id: 'prime-orphan-id', cwd: '/workspace', rlmDepth: 1 });
    // Bookkeeping artifacts share the tree but are not sessions.
    write(path.join(artifacts, 'prime-root-id', 'semantic-edges.jsonl'), { type: 'edge', from: 'a', to: 'b' });
    write(path.join(artifacts, 'prime-root-id', 'rlm-subagents.jsonl'), { type: 'rlm_subagent', sessionFile: childFile });
    const prime = discoverSessionCandidates(sessions, { descriptor: registry.prime });
    assert.deepEqual(prime.candidates.map((candidate) => candidate.nativeSessionId).sort(), [
        'prime-child-id', 'prime-grandchild-id', 'prime-orphan-id', 'prime-root-id',
    ]);
    const byId = new Map(prime.candidates.map((candidate) => [candidate.nativeSessionId, candidate]));
    assert.equal((0, test_types_js_1.present)(byId.get('prime-child-id')).parentSession, rootFile);
    assert.equal((0, test_types_js_1.present)(byId.get('prime-grandchild-id')).parentSession, childFile);
    assert.equal((0, test_types_js_1.present)(byId.get('prime-orphan-id')).parentSession, rootFile, 'first-generation path fallback names the root parent');
    assert.equal((0, test_types_js_1.present)(byId.get('prime-child-id')).sessionKey, encodeSessionKey('prime', (0, test_types_js_1.nativeId)('prime-child-id')));
    // The live-parent probe reaches the same subtree from the parent file alone.
    const probe = discoverSubsessionCandidates(rootFile, { descriptor: registry.prime });
    assert.deepEqual(probe.map((candidate) => candidate.nativeSessionId).sort(), ['prime-child-id', 'prime-grandchild-id', 'prime-orphan-id']);
    // Other harnesses never treat the artifacts tree as sessions.
    const pi = discoverSessionCandidates(sessions, { descriptor: registry.pi });
    assert.deepEqual(pi.candidates, [], 'pi discovery ignores a prime artifacts tree');
    assert.deepEqual(discoverSubsessionCandidates(rootFile, { descriptor: registry.omp }), [], 'OMP subsession probing does not apply to the prime artifacts shape');
});
test('bounded discovery skips over-depth directories, symlinks, and reports caps', () => {
    const sessions = path.join(root, 'sessions-b');
    const workspace = path.join(sessions, '--workspace--');
    write(path.join(workspace, 'one.jsonl'), { type: 'session', id: 'one' });
    write(path.join(workspace, 'a', 'b', 'session.jsonl'), { type: 'session', id: 'deep' });
    const outside = path.join(root, 'outside');
    write(path.join(outside, 'session.jsonl'), { type: 'session', id: 'linked' });
    fs.mkdirSync(workspace, { recursive: true });
    try {
        fs.symlinkSync(outside, path.join(workspace, 'linked'), 'dir');
    }
    catch { }
    const shallow = discoverSessionCandidates(sessions, { maxDepth: 1 });
    assert.deepEqual(shallow.candidates.map((c) => c.nativeSessionId), ['one']);
    const capped = discoverSessionCandidates(sessions, { maxFiles: 1 });
    assert.equal(capped.candidates.length, 1);
    assert.equal(capped.truncated, true);
    const entryCapped = discoverSessionCandidates(sessions, { maxEntries: 1 });
    assert.equal(entryCapped.truncated, true);
    assert.equal(capped.candidates.some((c) => c.nativeSessionId === 'linked'), false);
});
/** Runs `scan` with the operator's entry limit set to `limit`. */
function withEntryLimit(limit, scan) {
    process.env.PI_DISH_SESSION_DISCOVERY_MAX_ENTRIES = String(limit);
    try {
        return scan();
    }
    finally {
        delete process.env.PI_DISH_SESSION_DISCOVERY_MAX_ENTRIES;
    }
}
test('only directories walked and JSONL files considered spend the entry limit', () => {
    const junk = (dir) => {
        fs.mkdirSync(dir, { recursive: true });
        for (let i = 0; i < 40; i += 1)
            fs.writeFileSync(path.join(dir, `${i}.bash.log`), 'output');
    };
    const header = (id) => ({ type: 'session', id, cwd: '/w' });
    const omp = path.join(root, 'limit-omp');
    const session = path.join(omp, 'ws', 'parent');
    junk(omp);
    junk(path.join(omp, 'ws'));
    junk(session);
    junk(path.join(session, 'Explore'));
    write(`${session}.jsonl`, header('parent'));
    write(path.join(session, 'changes.jsonl'), { type: 'change' });
    write(path.join(session, 'Explore.jsonl'), header('child'));
    write(path.join(session, 'Explore', 'Helper.jsonl'), header('grandchild'));
    write(path.join(session, 'scope', 'run-0', 'session.jsonl'), header('generic'));
    const prime = path.join(root, 'limit-prime', 'sessions');
    const sub = path.join(root, 'limit-prime', 'session-artifacts', 'parent', 'sub-a');
    junk(prime);
    junk(sub);
    fs.mkdirSync(path.join(prime, 'never-opened'));
    write(path.join(prime, 'parent.jsonl'), header('parent'));
    write(path.join(sub, 'child.jsonl'), header('child'));
    const agy = path.join(root, 'limit-agy');
    junk(agy);
    write(path.join(agy, 'mirror.jsonl'), header('mirror'));
    for (const id of ['mirror', 'other', 'third'])
        write(path.join(agy, `${id}.acp.jsonl`), header(id));
    for (const [dir, descriptor, spent, ids] of [
        // ws, parent/, Explore/, scope/, run-0/ and five JSONL files.
        [omp, registry.omp, 10, ['child', 'generic', 'grandchild', 'parent']],
        // parent/, sub-a/ and two JSONL files.
        [prime, registry.prime, 4, ['child', 'parent']],
        [agy, registry.agy, 1, ['mirror']],
    ]) {
        const scan = () => discoverSessionCandidates(dir, { descriptor });
        const full = withEntryLimit(spent, scan);
        assert.deepEqual(full.candidates.map((c) => c.nativeSessionId).sort(), ids);
        assert.equal(full.truncated, false, `${descriptor.id}: other files do not spend the limit`);
        assert.equal(withEntryLimit(spent - 1, scan).truncated, true, `${descriptor.id}: one entry over the limit is reported`);
    }
});
test('non-session files spread over several directories still stop the walk and are reported', t => {
    const sessions = path.join(root, 'sessions-junk');
    for (let i = 0; i < 4; i += 1)
        fs.mkdirSync(path.join(sessions, `ws${i}`), { recursive: true });
    const log = path.join(root, 'junk.log');
    fs.writeFileSync(log, '');
    const entry = (0, test_types_js_1.present)(fs.readdirSync(root, { withFileTypes: true }).find(dirent => dirent.name === 'junk.log'));
    const opendir = fs.opendirSync;
    let reads = 0;
    t.mock.method(fs, 'opendirSync', (dir) => {
        const real = opendir(dir);
        // No directory reaches the bound alone; together they hold 1.6 million names.
        let left = 400_000;
        if (path.dirname(dir) === sessions)
            real.readSync = () => {
                if (left === 0)
                    return null;
                left -= 1;
                reads += 1;
                return entry;
            };
        return real;
    });
    assert.equal(discoverSessionCandidates(sessions).truncated, true);
    assert.ok(reads > 100_000 && reads <= 1_000_001, `stopped after ${reads} names`);
    reads = 0;
    assert.equal(withEntryLimit(1_200_000, () => discoverSessionCandidates(sessions)).truncated, true);
    assert.ok(reads > 1_100_000, 'a raised entry limit reads at least that many names');
});
test('generic header cache reuses positive and negative results', () => {
    const sessions = path.join(root, 'sessions-cache');
    const workspace = path.join(sessions, '--workspace--');
    write(path.join(workspace, 'a', 'session.jsonl'), { type: 'session', id: 'cached-good' });
    write(path.join(workspace, 'b', 'session.jsonl'), { type: 'message', id: 'cached-negative' });
    const oversized = path.join(workspace, 'c', 'session.jsonl');
    fs.mkdirSync(path.dirname(oversized), { recursive: true });
    fs.writeFileSync(oversized, JSON.stringify({ type: 'session', id: 'x'.repeat(20 * 1024) }) + '\n');
    discoverSessionCandidates(sessions);
    const originalOpen = fs.openSync;
    let opens = 0;
    fs.openSync = (...args) => { opens += 1; return originalOpen(...args); };
    try {
        discoverSessionCandidates(sessions);
    }
    finally {
        fs.openSync = originalOpen;
    }
    assert.equal(opens, 0, 'unchanged generic headers are not reopened on the next scan');
});
test('generic session header ids are path-safe and duplicate ids are not routable', () => {
    const sessions = path.join(root, 'sessions-c');
    const workspace = path.join(sessions, '--workspace--');
    write(path.join(workspace, 'z', 'session.jsonl'), { type: 'session', id: '../escape' });
    write(path.join(workspace, 'b', 'session.jsonl'), { type: 'session', id: 'same' });
    write(path.join(workspace, 'a', 'session.jsonl'), { type: 'session', id: 'same' });
    const result = discoverSessionCandidates(sessions);
    assert.equal(result.candidates.length, 0, 'unsafe and ambiguous native identities are omitted');
    assert.equal(findSessionCandidate(sessions, 'same', { allowPartial: false }).candidate, null);
});
test('invalid basename identities are skipped and warned once without aborting discovery', () => {
    const sessions = path.join(root, 'sessions-invalid-basename');
    const workspace = path.join(sessions, '--workspace--');
    write(path.join(workspace, 'valid-session.jsonl'), { type: 'session', cwd: '/workspace' });
    write(path.join(workspace, '2026-01-01T00-00-00+00-00_deadbeef.jsonl'), { type: 'session', cwd: '/workspace' });
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = message => warnings.push(message);
    try {
        const first = discoverSessionCandidates(sessions);
        assert.deepEqual(first.candidates.map((c) => c.nativeSessionId), ['valid-session']);
        assert.equal(first.skipped, 1);
        assert.equal(first.truncated, false);
        assert.equal(discoverSessionCandidates(sessions).skipped, 1, 'each scan reports its skipped count');
    }
    finally {
        console.warn = originalWarn;
    }
    assert.equal(warnings.length, 1, 'a repeatedly scanned alien file does not spam logs');
    assert.match(String((0, test_types_js_1.present)(warnings[0])), /skipping invalid pi identity/);
});
test('subsession discovery mirrors the corpus walk within one session subtree', () => {
    // The Active tab's live-subagent rows come from this walk, so it has to
    // agree with the corpus walk on identity, symlinks and ambiguity — a row it
    // emits that route lookup then refuses would 404 on click.
    const sessions = path.join(root, 'sessions-subsessions');
    const workspace = path.join(sessions, 'workspace');
    const parent = path.join(workspace, 'root-session.jsonl');
    write(parent, { type: 'session', id: 'root-session', cwd: '/workspace' });
    write(path.join(workspace, 'root-session', 'Explore.jsonl'), { type: 'session', id: 'sub-explore', cwd: '/workspace' });
    write(path.join(workspace, 'root-session', 'Explore', 'Helper.jsonl'), { type: 'session', id: 'sub-helper', cwd: '/workspace' });
    write(path.join(workspace, 'root-session', 'notes.txt.jsonl'), { type: 'message', id: 'not-a-header' });
    write(path.join(workspace, 'other-session.jsonl'), { type: 'session', id: 'other-session', cwd: '/workspace' });
    const found = discoverSubsessionCandidates(parent, { descriptor: registry.omp });
    assert.deepEqual(found.map((candidate) => candidate.nativeSessionId).sort(), ['sub-explore', 'sub-helper'], 'only the parent’s own subtree, and only real session headers');
    assert.equal(found.every((candidate) => candidate.harnessId === 'omp'
        && candidate.routeId === encodeSessionKey('omp', (0, test_types_js_1.nativeId)(candidate.nativeSessionId))), true);
    assert.equal((0, test_types_js_1.present)(found.find((candidate) => candidate.nativeSessionId === 'sub-explore')).parentSession, parent);
    assert.deepEqual(discoverSubsessionCandidates(parent, { descriptor: registry.pi }), [], 'a harness without nested subsessions has none');
    // A copied/restored tree: two files claim one header id, so neither routes.
    write(path.join(workspace, 'root-session', 'Copy.jsonl'), { type: 'session', id: 'sub-explore', cwd: '/workspace' });
    assert.deepEqual(discoverSubsessionCandidates(parent, { descriptor: registry.omp }).map((c) => c.nativeSessionId), ['sub-helper'], 'ambiguous header ids are omitted rather than routed arbitrarily');
    fs.rmSync(path.join(workspace, 'root-session', 'Copy.jsonl'));
    // A symlinked agent directory would enumerate files outside the root.
    const outside = path.join(root, 'subsession-outside');
    write(path.join(outside, 'Sneaky.jsonl'), { type: 'session', id: 'sub-outside', cwd: '/workspace' });
    write(path.join(workspace, 'root-session', 'Linked.jsonl'), { type: 'session', id: 'sub-linked', cwd: '/workspace' });
    let linked = false;
    try {
        fs.symlinkSync(outside, path.join(workspace, 'root-session', 'Linked'), 'dir');
        linked = true;
    }
    catch { }
    const afterLink = discoverSubsessionCandidates(parent, { descriptor: registry.omp }).map((c) => c.nativeSessionId);
    assert.equal(afterLink.includes((0, test_types_js_1.nativeId)('sub-linked')), true, 'the file itself is still a session');
    if (linked)
        assert.equal(afterLink.includes((0, test_types_js_1.nativeId)('sub-outside')), false, 'symlinked agent directories are not followed');
    assert.equal(discoverSubsessionCandidates(parent, { descriptor: registry.omp, maxFiles: 1 }).length, 1);
    assert.deepEqual(discoverSubsessionCandidates(parent, { descriptor: registry.omp, maxDepth: 1 }).map((c) => c.nativeSessionId).sort(), ['sub-explore', 'sub-linked'], 'depth bounds the subtree walk');
});
test('profile overrides and native-id exclusions retain descriptor-owned identity validation', () => {
    const sessions = path.join(root, 'sessions-profile-options');
    const file = path.join(sessions, 'workspace', 'run', 'session.jsonl');
    write(file, { type: 'session', id: 'native' });
    const options = { descriptor: registry.omp, profileId: 'custom-profile', profileVersion: 0 };
    const candidate = (0, test_types_js_1.present)(discoverSessionCandidates(sessions, options).candidates[0]);
    assert.equal(candidate.nativeSessionId, 'native');
    assert.equal(candidate.profileId, 'custom-profile');
    assert.equal(candidate.profileVersion, 0);
    assert.equal(candidate.routeId, encodeSessionKey('omp', (0, test_types_js_1.nativeId)('native')));
    const exclusionSets = [[(0, test_types_js_1.nativeId)('native')], new Set([(0, test_types_js_1.nativeId)('native')])];
    for (const excludeIds of exclusionSets) {
        assert.deepEqual(discoverSessionCandidates(sessions, { ...options, excludeIds }).candidates, []);
    }
    fs.writeFileSync(file, [
        { type: 'title', title: 'OMP-only header framing' },
        { type: 'session', id: 'later-native' },
    ].map(value => JSON.stringify(value)).join('\n') + '\n');
    assert.equal((0, test_types_js_1.present)(discoverSessionCandidates(sessions, options).candidates[0]).nativeSessionId, 'later-native');
    assert.deepEqual(discoverSessionCandidates(sessions, {
        descriptor: registry.pi, profileId: 'omp-v1',
    }).candidates, [], 'a parser output profile override cannot loosen the descriptor header identity policy');
});
test('resolveNestedSubsessionRouteId verifies authoritative route-to-file mapping, rejects collisions, and reuses snapshots', () => {
    const sessions = path.join(root, 'sessions-task-resolve');
    const workspace = path.join(sessions, 'workspace');
    const parent = path.join(workspace, 'parent-omp.jsonl');
    const subA = path.join(workspace, 'parent-omp', 'AshaPass.jsonl');
    const subB = path.join(workspace, 'parent-omp', 'OpusBrowser.SweepA.jsonl');
    const subBadHeader = path.join(workspace, 'parent-omp', 'NotASession.jsonl');
    const subChanges = path.join(workspace, 'parent-omp', 'changes.jsonl');
    const outside = path.join(root, 'outside-subagent.jsonl');
    const idA = '2026-11-25T01-00-00-000Z_01a2aaaa-0000-7000-8000-000000000001';
    const idB = '2026-11-25T01-01-00-000Z_01a2bbbb-0000-7000-8000-000000000002';
    const idBaseCollide = '2026-11-25T01-02-00-000Z_01a2cccc-0000-7000-8000-000000000003';
    const idDupHeader = '2026-11-25T01-03-00-000Z_01a2dddd-0000-7000-8000-000000000004';
    const idLiveConflict = '2026-11-25T01-04-00-000Z_01a2eeee-0000-7000-8000-000000000005';
    write(parent, { type: 'session', version: 3, id: 'parent-omp', cwd: '/workspace' });
    fs.mkdirSync(path.dirname(subA), { recursive: true });
    fs.writeFileSync(subA, [
        { type: 'title', title: 'AshaPass review' },
        { type: 'session', version: 3, id: idA, cwd: '/workspace' },
    ].map(line => JSON.stringify(line)).join('\n') + '\n');
    write(subB, { type: 'session', version: 3, id: idB, cwd: '/workspace' });
    write(subBadHeader, { type: 'message', id: 'no-session-header' });
    write(subChanges, { type: 'session', version: 3, id: 'changes-ignored' });
    write(outside, { type: 'session', version: 3, id: 'outside-secret' });
    // Collision fixtures:
    // 1) Top-level basename file collides with nested subagent header ID (basename wins in discovery).
    write(path.join(workspace, `${idBaseCollide}.jsonl`), { type: 'session', version: 3, id: 'unrelated-top', cwd: '/workspace' });
    write(path.join(workspace, 'parent-omp', 'BaseCollide.jsonl'), { type: 'session', version: 3, id: idBaseCollide, cwd: '/workspace' });
    // 2) Duplicate header ID across two nested files (discovery omits both as ambiguous).
    write(path.join(workspace, 'parent-omp', 'DupOne.jsonl'), { type: 'session', version: 3, id: idDupHeader, cwd: '/workspace' });
    write(path.join(workspace, 'parent-omp', 'DupTwo.jsonl'), { type: 'session', version: 3, id: idDupHeader, cwd: '/workspace' });
    // 3) Valid nested file whose native ID is claimed live by a different file.
    write(path.join(workspace, 'parent-omp', 'LiveClaimed.jsonl'), { type: 'session', version: 3, id: idLiveConflict, cwd: '/workspace' });
    const expectedA = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(idA));
    const expectedB = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(idB));
    assert.equal(resolveNestedSubsessionRouteId(parent, 'AshaPass', { harnessId: 'omp', rootDir: sessions }), expectedA);
    assert.equal(resolveNestedSubsessionRouteId(parent, 'OpusBrowser.SweepA', { descriptor: registry.omp, rootDir: sessions }), expectedB);
    // Collisions and live conflicts MUST emit null rather than linking to the wrong file.
    assert.equal(resolveNestedSubsessionRouteId(parent, 'BaseCollide', { harnessId: 'omp', rootDir: sessions }), null, 'top-level basename collision refuses link');
    assert.equal(resolveNestedSubsessionRouteId(parent, 'DupOne', { harnessId: 'omp', rootDir: sessions }), null, 'duplicate header id refuses link');
    assert.equal(resolveNestedSubsessionRouteId(parent, 'DupTwo', { harnessId: 'omp', rootDir: sessions }), null, 'duplicate header id refuses link');
    assert.equal(resolveNestedSubsessionRouteId(parent, 'LiveClaimed', {
        harnessId: 'omp', rootDir: sessions,
        live: [{ kind: 'registered', harnessId: 'omp', nativeSessionId: (0, test_types_js_1.nativeId)(idLiveConflict), file: path.join(workspace, 'other-live.jsonl') }],
    }), null, 'colliding live claim refuses link');
    // Ordinary vs private root collision: ordinary root wins so private subagent must not emit a link.
    const privRoot = path.join(root, 'sessions-task-priv');
    const privParent = path.join(privRoot, 'priv-parent.jsonl');
    write(privParent, { type: 'session', version: 3, id: 'priv-parent', cwd: '/workspace' });
    write(path.join(privRoot, 'priv-parent', 'PrivCollide.jsonl'), { type: 'session', version: 3, id: idBaseCollide, cwd: '/workspace' });
    assert.equal(resolveNestedSubsessionRouteId(privParent, 'PrivCollide', {
        descriptor: registry.omp, roots: { omp: sessions }, privateRoots: { omp: privRoot },
    }), null, 'ordinary-root collision refuses private subagent link');
    // Snapshot reuse: resolving multiple chips + misses uses ONE discovery walk, never scanning per chip.
    const resolver = createNestedSubsessionResolver({ descriptor: registry.omp, rootDir: sessions, snapshotTtlMs: 0 });
    const frameResolve = resolver.forParentFrame(parent);
    const origOpendir = fs.opendirSync;
    let rootOpens = 0;
    fs.opendirSync = ((p, ...rest) => {
        if (String(p) === sessions)
            rootOpens += 1;
        return origOpendir(p, ...rest);
    });
    try {
        assert.equal(frameResolve('AshaPass'), expectedA);
        assert.equal(frameResolve('OpusBrowser.SweepA'), expectedB);
        assert.equal(frameResolve('BaseCollide'), null);
        assert.equal(frameResolve('DupOne'), null);
        assert.equal(frameResolve('MissingAgent'), null);
        assert.equal(frameResolve('AshaPass'), expectedA);
    }
    finally {
        fs.opendirSync = origOpendir;
    }
    assert.equal(rootOpens, 1, 'multiple chips reuse one discovery snapshot');
    // Truncated discovery fails closed on both direct resolution and reusable resolver.
    assert.equal(resolveNestedSubsessionRouteId(parent, 'AshaPass', {
        harnessId: 'omp',
        rootDir: sessions,
        snapshot: { harnessId: 'omp', byRoute: new Map([[expectedA, subA]]), truncated: true },
    }), null, 'truncated snapshot refuses task link');
    const prevMaxFiles = process.env.PI_DISH_SESSION_DISCOVERY_MAX_FILES;
    process.env.PI_DISH_SESSION_DISCOVERY_MAX_FILES = '1';
    try {
        assert.equal(resolveNestedSubsessionRouteId(parent, 'AshaPass', { harnessId: 'omp', rootDir: sessions }), null, 'truncated discovery refuses direct task link');
        const truncResolver = createNestedSubsessionResolver({ descriptor: registry.omp, rootDir: sessions, snapshotTtlMs: 2000 });
        assert.equal(truncResolver.forParentFrame(parent)('AshaPass'), null, 'truncated discovery refuses cached resolver task link');
    }
    finally {
        if (prevMaxFiles === undefined)
            delete process.env.PI_DISH_SESSION_DISCOVERY_MAX_FILES;
        else
            process.env.PI_DISH_SESSION_DISCOVERY_MAX_FILES = prevMaxFiles;
    }
    // Missing, malformed, reserved, non-session, and non-nested harnesses return null.
    assert.equal(resolveNestedSubsessionRouteId(parent, 'MissingAgent', { harnessId: 'omp', rootDir: sessions }), null);
    assert.equal(resolveNestedSubsessionRouteId(parent, 'NotASession', { harnessId: 'omp', rootDir: sessions }), null);
    assert.equal(resolveNestedSubsessionRouteId(parent, 'changes', { harnessId: 'omp', rootDir: sessions }), null);
    assert.equal(resolveNestedSubsessionRouteId(parent, '../outside-subagent', { harnessId: 'omp', rootDir: sessions }), null);
    assert.equal(resolveNestedSubsessionRouteId(parent, 'a/b', { harnessId: 'omp', rootDir: sessions }), null);
    assert.equal(resolveNestedSubsessionRouteId(parent, '', { harnessId: 'omp', rootDir: sessions }), null);
    assert.equal(resolveNestedSubsessionRouteId(parent, 'AshaPass', { harnessId: 'pi', rootDir: sessions }), null);
    // Symlinked subagent files and sibling directories are refused.
    let linkedFile = false;
    try {
        fs.symlinkSync(outside, path.join(workspace, 'parent-omp', 'Linked.jsonl'));
        linkedFile = true;
    }
    catch { }
    if (linkedFile)
        assert.equal(resolveNestedSubsessionRouteId(parent, 'Linked', { harnessId: 'omp', rootDir: sessions }), null);
    const symParent = path.join(workspace, 'sym-parent.jsonl');
    write(symParent, { type: 'session', version: 3, id: 'sym-parent', cwd: '/workspace' });
    let linkedDir = false;
    try {
        fs.symlinkSync(path.join(workspace, 'parent-omp'), path.join(workspace, 'sym-parent'), 'dir');
        linkedDir = true;
    }
    catch { }
    if (linkedDir)
        assert.equal(resolveNestedSubsessionRouteId(symParent, 'AshaPass', { harnessId: 'omp', rootDir: sessions }), null);
});
