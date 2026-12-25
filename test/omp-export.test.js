// Generated test/tool from test/omp-export.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test_types_js_1 = require("./test-types.js");
const { exportOmpSessionHtml, injectOmpExportSnapshot, readOmpExportData, stripVaultAttachmentsFromJsonl, stripVaultAttachmentsFromOmpHtml, } = require('../lib/omp-export');
const { appendVaultAttachmentsContext } = require('../lib/helper-refs');
const piSDK = require('../lib/pi-sdk');
const fakeExporter = path.join(__dirname, 'fixtures', 'fake-omp-export.js');
test('OMP export uses its native renderer, preserves the pre-header, and injects a live snapshot', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-omp-export-test-'));
    const sessionFile = path.join(root, 'session.jsonl');
    const outputFile = path.join(root, 'session.html');
    const source = [
        { type: 'title', title: 'OMP title record' },
        { type: 'session_init', task: 'root task' },
        { type: 'session', version: 3, id: 'omp-export-test', cwd: root },
        { type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: 'hello' } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n';
    fs.writeFileSync(sessionFile, source);
    const subSessions = sessionFile.slice(0, -'.jsonl'.length);
    fs.mkdirSync(subSessions);
    fs.writeFileSync(path.join(subSessions, 'worker.jsonl'), JSON.stringify({ type: 'session', id: 'worker' }));
    const previous = process.env.PI_DISH_OMP_COMMAND;
    process.env.PI_DISH_OMP_COMMAND = `${process.execPath} ${fakeExporter}`;
    try {
        const result = await exportOmpSessionHtml(sessionFile, outputFile, {
            snapshot: {
                systemPrompt: 'effective system prompt',
                tools: [{ name: 'read', description: 'Read a file', parameters: { type: 'object' } }],
            },
        });
        assert.equal(result, outputFile);
        const html = fs.readFileSync(outputFile, 'utf8');
        assert.ok(html.includes('Native OMP fixture export'));
        const data = readOmpExportData(html);
        assert.equal((0, test_types_js_1.record)(data.header).id, 'omp-export-test');
        assert.deepEqual(data.entries.map((entry) => (0, test_types_js_1.record)(entry).type), ['title', 'session_init', 'message']);
        assert.equal(data.systemPrompt, 'effective system prompt');
        assert.deepEqual(data.tools, [{ name: 'read', description: 'Read a file' }]);
        assert.equal(data.subSessionDirectoryPresent, true, 'OMP can still discover native subsessions');
        assert.equal(fs.readFileSync(sessionFile, 'utf8'), source, 'the source JSONL stays byte-for-byte intact');
    }
    finally {
        if (previous === undefined)
            delete process.env.PI_DISH_OMP_COMMAND;
        else
            process.env.PI_DISH_OMP_COMMAND = previous;
        fs.rmSync(root, { recursive: true, force: true });
    }
});
test('OMP export of supplied share content never exposes subsessions (pd-7hi7)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-omp-export-share-'));
    const sessionFile = path.join(root, 'session.jsonl');
    const content = [
        { type: 'title', title: 'OMP title record' },
        { type: 'session', version: 3, id: 'omp-share-test', cwd: root },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n';
    fs.writeFileSync(sessionFile, content);
    fs.mkdirSync(sessionFile.slice(0, -'.jsonl'.length));
    fs.writeFileSync(path.join(sessionFile.slice(0, -'.jsonl'.length), 'worker.jsonl'), JSON.stringify({ type: 'session', id: 'emuchildonly' }));
    const previous = process.env.PI_DISH_OMP_COMMAND;
    process.env.PI_DISH_OMP_COMMAND = `${process.execPath} ${fakeExporter}`;
    try {
        const shared = readOmpExportData(fs.readFileSync(await exportOmpSessionHtml(sessionFile, path.join(root, 'share.html'), { content }), 'utf8'));
        assert.equal(shared.subSessionDirectoryPresent, false);
        assert.ok(!JSON.stringify(shared).includes('emuchildonly'), 'child-only text is not in a public share');
        const full = readOmpExportData(fs.readFileSync(await exportOmpSessionHtml(sessionFile, path.join(root, 'full.html')), 'utf8'));
        assert.ok(JSON.stringify(full).includes('emuchildonly'), 'the authenticated export keeps subsessions');
    }
    finally {
        if (previous === undefined)
            delete process.env.PI_DISH_OMP_COMMAND;
        else
            process.env.PI_DISH_OMP_COMMAND = previous;
        fs.rmSync(root, { recursive: true, force: true });
    }
});
test('OMP export data injection rejects malformed native HTML', () => {
    assert.throws(() => injectOmpExportSnapshot('<html></html>', { systemPrompt: 'x' }), /no embedded session data/);
    const malformed = '<html><script id="session-data">bm90LWpzb24=</script></html>';
    assert.throws(() => injectOmpExportSnapshot(malformed, { systemPrompt: 'x' }), /Could not parse/);
});
test('native decoding preserves import tolerance without weakening export validation', () => {
    const data = { header: { id: 'native' }, entries: [{ type: 'novel', privatePayload: [1, null] }] };
    const encoded = Buffer.from(JSON.stringify(data)).toString('base64');
    const html = `<html><script data-native="yes" id='session-data'>!${encoded}</script></html>`;
    assert.deepEqual(readOmpExportData(html, 'import'), data);
    assert.throws(() => readOmpExportData(html), /invalid embedded session data/);
    assert.throws(() => injectOmpExportSnapshot(html, { systemPrompt: 'x' }), /invalid embedded session data/);
    const badShape = `<html><script id="session-data">${Buffer.from('{"header":{},"entries":{}}').toString('base64')}</script></html>`;
    assert.throws(() => readOmpExportData(badShape, 'import'), /invalid shape/);
});
test('OMP exporter command failures are reported', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-omp-export-fail-'));
    const sessionFile = path.join(root, 'session.jsonl');
    fs.writeFileSync(sessionFile, JSON.stringify({ type: 'session', id: 'failure-test' }) + '\n');
    const previous = process.env.PI_DISH_OMP_COMMAND;
    process.env.PI_DISH_OMP_COMMAND = path.join(root, 'missing-omp');
    try {
        await assert.rejects(exportOmpSessionHtml(sessionFile, path.join(root, 'out.html')), /ENOENT/);
    }
    finally {
        if (previous === undefined)
            delete process.env.PI_DISH_OMP_COMMAND;
        else
            process.env.PI_DISH_OMP_COMMAND = previous;
        fs.rmSync(root, { recursive: true, force: true });
    }
});
test('exports, shared HTML, session tree previews and edit/resend strip trailing <vault-attachments> without altering disk JSONL', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-vault-export-strip-'));
    const attached = appendVaultAttachmentsContext('can i start playing while u set it up?', [
        { item: 'bw-1', name: 'fleet-sudo-desktop', fields: ['password'] },
    ]);
    const userTypedComplete = 'Example:\n<vault-attachments>\nnot a real header\n</vault-attachments>';
    const userTypedRef = 'Look at this:\n<session-refs>\nuser typed ref block\n</session-refs>';
    const assistantRealBlock = appendVaultAttachmentsContext('Assistant quoting block:', [
        { item: 'bw-asst-1', name: 'assistant-quoted-secret', fields: ['password'] },
    ]);
    const jsonl = [
        { type: 'session', version: 3, id: 'vault-strip-session', cwd: root, timestamp: '2026-12-25T00:00:00.000Z' },
        { type: 'message', id: 'u1', parentId: null, timestamp: '2026-12-25T00:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: attached }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }], timestamp: 1 } },
        { type: 'message', id: 'a1', parentId: 'u1', timestamp: '2026-12-25T00:00:02.000Z', message: { role: 'assistant', content: [{ type: 'text', text: assistantRealBlock }], timestamp: 2 } },
        { type: 'message', id: 'u2', parentId: 'a1', timestamp: '2026-12-25T00:00:03.000Z', message: { role: 'user', content: userTypedComplete, timestamp: 3 } },
        { type: 'message', id: 'u3', parentId: 'u2', timestamp: '2026-12-25T00:00:04.000Z', message: { role: 'user', content: userTypedRef, timestamp: 4 } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n';
    // Malformed JSON line mentioning <vault-attachments> must not throw and stays intact.
    const badLine = '{broken json <vault-attachments>';
    const strippedJsonl = stripVaultAttachmentsFromJsonl(`${jsonl}${badLine}\n`);
    assert.ok(!strippedJsonl.includes('fleet-sudo-desktop'));
    assert.ok(strippedJsonl.includes('can i start playing while u set it up?'));
    assert.ok(strippedJsonl.includes('"type":"image"'));
    assert.ok(strippedJsonl.includes('not a real header'));
    assert.ok(strippedJsonl.includes('assistant-quoted-secret'), 'assistant messages are never stripped');
    assert.ok(strippedJsonl.includes(badLine), 'malformed line survives unchanged');
    // OMP HTML import sanitizer strips user <vault-attachments> only, preserving assistant messages and clean shares byte-for-byte.
    const ompData = { header: { id: 'omp-1' }, entries: jsonl.trim().split('\n').slice(1).map(l => JSON.parse(l)) };
    const ompHtml = `<html><script id="session-data">${Buffer.from(JSON.stringify(ompData)).toString('base64')}</script></html>`;
    const cleanedOmpHtml = stripVaultAttachmentsFromOmpHtml(ompHtml);
    const cleanedData = readOmpExportData(cleanedOmpHtml, 'import');
    assert.ok(!JSON.stringify(cleanedData).includes('fleet-sudo-desktop'));
    assert.ok(JSON.stringify(cleanedData).includes('can i start playing while u set it up?'));
    assert.ok(JSON.stringify(cleanedData).includes('assistant-quoted-secret'), 'share import keeps assistant messages intact');
    assert.equal(stripVaultAttachmentsFromOmpHtml(cleanedOmpHtml), cleanedOmpHtml, 'clean HTML stays byte-for-byte unchanged');
    const sessionFile = path.join(root, 'session.jsonl');
    const ompOut = path.join(root, 'omp.html');
    const ompDirectOut = path.join(root, 'omp-direct.html');
    const piOut = path.join(root, 'pi.html');
    const piChunkFile = path.join(root, 'pi-chunk-boundary.jsonl');
    const piChunkOut = path.join(root, 'pi-chunk-boundary.html');
    fs.writeFileSync(sessionFile, jsonl);
    // Place <vault-attachments> directly across the 64 KiB chunk boundary in a direct Pi export.
    const padEntry = JSON.stringify({ type: 'message', id: 'u0', parentId: null, timestamp: '2026-12-25T00:00:00.500Z', message: { role: 'user', content: [{ type: 'text', text: 'x'.repeat(65_000) }], timestamp: 0 } });
    const headerLine = JSON.stringify({ type: 'session', version: 3, id: 'vault-chunk-boundary', cwd: root, timestamp: '2026-12-25T00:00:00.000Z' });
    const boundaryPrefix = `${headerLine}\n${padEntry}\n`;
    const makeBoundaryEntry = (n) => JSON.stringify({
        type: 'message', id: 'u1', parentId: 'u0', timestamp: '2026-12-25T00:00:01.000Z',
        message: { role: 'user', content: [{ type: 'text', text: appendVaultAttachmentsContext('p'.repeat(n), [{ item: 'bw-chunk', name: 'chunk-boundary-secret', fields: ['password'] }]) }], timestamp: 1 },
    });
    const baseTagAt = Buffer.from(`${boundaryPrefix}${makeBoundaryEntry(0)}\n`, 'utf8').indexOf('<vault-attachments>');
    const boundaryJsonl = `${boundaryPrefix}${makeBoundaryEntry(65_536 - baseTagAt - 8)}\n`;
    const tagAt = Buffer.from(boundaryJsonl, 'utf8').indexOf('<vault-attachments>');
    assert.ok(tagAt < 65_536 && tagAt + '<vault-attachments>'.length > 65_536, `tag should straddle 65536 (at ${tagAt})`);
    fs.writeFileSync(piChunkFile, boundaryJsonl);
    const previous = process.env.PI_DISH_OMP_COMMAND;
    process.env.PI_DISH_OMP_COMMAND = `${process.execPath} ${fakeExporter}`;
    try {
        // OMP export strips <vault-attachments> both with supplied content and on header-first direct file reads (cleaned !== raw).
        await exportOmpSessionHtml(sessionFile, ompOut, { content: jsonl });
        const exportedOmp = readOmpExportData(fs.readFileSync(ompOut, 'utf8'));
        assert.ok(!JSON.stringify(exportedOmp).includes('fleet-sudo-desktop'));
        assert.ok(JSON.stringify(exportedOmp).includes('can i start playing while u set it up?'));
        await exportOmpSessionHtml(sessionFile, ompDirectOut);
        const exportedOmpDirect = readOmpExportData(fs.readFileSync(ompDirectOut, 'utf8'));
        assert.ok(!JSON.stringify(exportedOmpDirect).includes('fleet-sudo-desktop'), 'header-first direct OMP export strips <vault-attachments>');
        assert.ok(JSON.stringify(exportedOmpDirect).includes('can i start playing while u set it up?'));
        // Pi export (including tag split across 64 KiB chunk boundary), tree preview, and branchSession editorText all strip real blocks only.
        await piSDK.exportSessionHtml(sessionFile, piOut);
        const exportedPi = JSON.stringify(readOmpExportData(fs.readFileSync(piOut, 'utf8')));
        assert.ok(!exportedPi.includes('fleet-sudo-desktop'));
        assert.ok(exportedPi.includes('can i start playing while u set it up?'));
        await piSDK.exportSessionHtml(piChunkFile, piChunkOut);
        const exportedChunk = JSON.stringify(readOmpExportData(fs.readFileSync(piChunkOut, 'utf8')));
        assert.ok(!exportedChunk.includes('chunk-boundary-secret'), 'chunked scan catches tag split across 64 KiB boundary');
        const tree = await piSDK.getSessionTree(sessionFile);
        const u1 = tree.nodes.find(n => n.id === 'u1');
        const u2 = tree.nodes.find(n => n.id === 'u2');
        assert.equal(u1?.text, 'can i start playing while u set it up?');
        assert.ok(u2?.text?.includes('not a real header'));
        const branched = await piSDK.branchSession(sessionFile, 'u1');
        assert.equal(branched.editorText, 'can i start playing while u set it up?');
        const branchedTypedVault = await piSDK.branchSession(sessionFile, 'u2');
        assert.equal(branchedTypedVault.editorText, userTypedComplete);
        const branchedTypedRef = await piSDK.branchSession(sessionFile, 'u3');
        assert.equal(branchedTypedRef.editorText, userTypedRef, 'typed trailing <session-refs> is not newly dropped from edit/resend');
        assert.equal(fs.readFileSync(sessionFile, 'utf8').includes('fleet-sudo-desktop'), true, 'disk JSONL keeps the original user message');
    }
    finally {
        if (previous === undefined)
            delete process.env.PI_DISH_OMP_COMMAND;
        else
            process.env.PI_DISH_OMP_COMMAND = previous;
        fs.rmSync(root, { recursive: true, force: true });
    }
});
