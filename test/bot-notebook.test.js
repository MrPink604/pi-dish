// Generated test/tool from test/bot-notebook.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// Focused unit tests for bot notebook section parsing, reading, atomic patching, and over-cap diagnostics.
const test = require("node:test");
const assert = require("node:assert");
const { parseNotebookSections, readNotebookSection, notebookSectionSizes, formatOverCapRefusal, applyNotebookPatch, executeNotebookPatch, } = require('../lib/bot-notebook');
function expectOk(result) {
    if (!result.ok)
        assert.fail(`expected ok, got error: ${result.error}`);
    return result.value;
}
function expectErr(result) {
    if (result.ok)
        assert.fail('expected error result');
    return result.error;
}
const SAMPLE = [
    '# Fleet Notebook',
    '',
    '## Status',
    'All hosts green.',
    '### Details',
    'beelink is hub.',
    '',
    '## Active Work',
    '- Task A',
    '- Task B',
    '',
    '## Notes',
    'Keep concise.',
].join('\n');
test('parseNotebookSections handles preamble, subsections, trimming, fenced code blocks, and CRLF', () => {
    const doc = [
        'Intro',
        '##NotAHeading',
        '##   ',
        '##   Status   ',
        '### Subheading',
        '```markdown',
        '## Inside backtick fence',
        '```',
        '~~~sh',
        '## Inside tilde fence',
        '~~~',
        '```',
        'unclosed stray fence does not hide later headings',
        '## Next',
        'Body.',
    ].join('\r\n');
    const sections = parseNotebookSections(doc);
    assert.deepEqual(sections.map(s => s.heading), ['Status', 'Next']);
    const readStatus = expectOk(readNotebookSection(doc, 'Status'));
    assert.ok(readStatus.includes('## Inside backtick fence'));
    assert.ok(readStatus.includes('## Inside tilde fence'));
    assert.ok(!readStatus.includes('## Next'));
});
test('readNotebookSection returns one section only and fails loudly on missing, empty, or ambiguous headings', () => {
    assert.equal(expectOk(readNotebookSection(SAMPLE, 'Status')), '## Status\nAll hosts green.\n### Details\nbeelink is hub.');
    assert.equal(expectOk(readNotebookSection(SAMPLE, '  Notes  ')), '## Notes\nKeep concise.');
    const caseMismatch = expectErr(readNotebookSection(SAMPLE, 'status'));
    assert.match(caseMismatch, /"status" not found/);
    assert.match(caseMismatch, /Existing headings: "Status", "Active Work", "Notes"/);
    const emptyName = expectErr(readNotebookSection(SAMPLE, '   '));
    assert.match(emptyName, /non-empty/);
    assert.match(emptyName, /Existing headings: "Status", "Active Work", "Notes"/);
    const onEmptyDoc = expectErr(readNotebookSection('', 'Status'));
    assert.match(onEmptyDoc, /Existing headings: \(none\)/);
    const dup = '## Notes\none\n\n## Status\nok\n\n## Notes\ntwo';
    const ambiguous = expectErr(readNotebookSection(dup, 'Notes'));
    assert.match(ambiguous, /ambiguous \(matches 2 sections\)/);
    assert.match(ambiguous, /Existing headings: "Notes", "Status", "Notes"/);
});
test('applyNotebookPatch: replace_section preserves spacing and handles empty body and EOF', () => {
    const mid = expectOk(applyNotebookPatch(SAMPLE, [{ op: 'replace_section', heading: 'Active Work', text: '- Task C\n' }], 16384));
    assert.equal(mid.notebook, [
        '# Fleet Notebook',
        '',
        '## Status',
        'All hosts green.',
        '### Details',
        'beelink is hub.',
        '',
        '## Active Work',
        '- Task C',
        '',
        '## Notes',
        'Keep concise.',
    ].join('\n'));
    const cleared = expectOk(applyNotebookPatch('## A\nold\n\n## B\nkeep\n', [{ op: 'replace_section', heading: 'A', text: '' }], 16384));
    assert.equal(cleared.notebook, '## A\n\n## B\nkeep\n');
    const tight = expectOk(applyNotebookPatch('## A\nold\n## B\nkeep', [{ op: 'replace_section', heading: 'A', text: 'new' }], 16384));
    assert.equal(tight.notebook, '## A\nnew\n## B\nkeep');
});
test('applyNotebookPatch: append_section appends to end of section without corrupting separators', () => {
    const mid = expectOk(applyNotebookPatch(SAMPLE, [{ op: 'append_section', heading: 'Active Work', text: '- Task C' }], 16384));
    assert.equal(mid.notebook, [
        '# Fleet Notebook',
        '',
        '## Status',
        'All hosts green.',
        '### Details',
        'beelink is hub.',
        '',
        '## Active Work',
        '- Task A',
        '- Task B',
        '- Task C',
        '',
        '## Notes',
        'Keep concise.',
    ].join('\n'));
    const emptySection = expectOk(applyNotebookPatch('## A\n\n## B\nkeep', [{ op: 'append_section', heading: 'A', text: 'first' }], 16384));
    assert.equal(emptySection.notebook, '## A\nfirst\n\n## B\nkeep');
    const headingOnlyEof = expectOk(applyNotebookPatch('## A', [{ op: 'append_section', heading: 'A', text: 'line 1' }], 16384));
    assert.equal(headingOnlyEof.notebook, '## A\nline 1');
    const noop = expectOk(applyNotebookPatch('## A\nline 1\n', [{ op: 'append_section', heading: 'A', text: '' }], 16384));
    assert.equal(noop.notebook, '## A\nline 1\n');
});
test('applyNotebookPatch: add_section appends, inserts after anchor, and rejects duplicates or missing anchors', () => {
    const fromEmpty = expectOk(applyNotebookPatch('', [{ op: 'add_section', heading: 'First', text: 'hello' }], 16384));
    assert.equal(fromEmpty.notebook, '## First\nhello');
    const atEnd = expectOk(applyNotebookPatch('## A\na\n', [{ op: 'add_section', heading: 'B', text: 'b' }], 16384));
    assert.equal(atEnd.notebook, '## A\na\n\n## B\nb\n');
    const afterFirst = expectOk(applyNotebookPatch('## A\na\n\n## C\nc', [{ op: 'add_section', heading: 'B', text: 'b', after: 'A' }], 16384));
    assert.equal(afterFirst.notebook, '## A\na\n\n## B\nb\n\n## C\nc');
    const afterLast = expectOk(applyNotebookPatch('## A\na\n\n## B\nb', [{ op: 'add_section', heading: 'C', text: 'c', after: 'B' }], 16384));
    assert.equal(afterLast.notebook, '## A\na\n\n## B\nb\n\n## C\nc');
    const duplicate = expectErr(applyNotebookPatch(SAMPLE, [{ op: 'add_section', heading: 'Status', text: 'dup' }], 16384));
    assert.match(duplicate, /ops\[0\] \(add_section\).*already exists/);
    assert.match(duplicate, /Existing headings: "Status", "Active Work", "Notes"/);
    const missingAfter = expectErr(applyNotebookPatch(SAMPLE, [{ op: 'add_section', heading: 'New', text: 'x', after: 'Ghost' }], 16384));
    assert.match(missingAfter, /anchor section "Ghost" not found/);
    assert.match(missingAfter, /Existing headings: "Status", "Active Work", "Notes"/);
    const multilineHeading = expectErr(applyNotebookPatch(SAMPLE, [{ op: 'add_section', heading: 'Bad\nLine', text: 'x' }], 16384));
    assert.match(multilineHeading, /non-empty single line/);
    const prefixedHeading = expectErr(applyNotebookPatch(SAMPLE, [{ op: 'add_section', heading: '## Risks', text: 'x' }], 16384));
    assert.match(prefixedHeading, /omit the leading "## "/);
});
test('applyNotebookPatch: delete_section removes first, middle, last, and only sections cleanly', () => {
    assert.equal(expectOk(applyNotebookPatch('## A\na\n\n## B\nb', [{ op: 'delete_section', heading: 'A' }], 16384)).notebook, '## B\nb');
    assert.equal(expectOk(applyNotebookPatch('## A\na\n\n## B\nb\n\n## C\nc', [{ op: 'delete_section', heading: 'B' }], 16384)).notebook, '## A\na\n\n## C\nc');
    assert.equal(expectOk(applyNotebookPatch('## A\na\n\n## B\nb', [{ op: 'delete_section', heading: 'B' }], 16384)).notebook, '## A\na');
    assert.equal(expectOk(applyNotebookPatch('## A\na\n\n## B\nb\n', [{ op: 'delete_section', heading: 'B' }], 16384)).notebook, '## A\na\n');
    assert.equal(expectOk(applyNotebookPatch('## A\na\n', [{ op: 'delete_section', heading: 'A' }], 16384)).notebook, '');
    assert.equal(expectOk(applyNotebookPatch('# Title\n\n## A\na', [{ op: 'delete_section', heading: 'A' }], 16384)).notebook, '# Title');
});
test('applyNotebookPatch: replace_text requires an exact unique match, reports counts, and preserves literal $ sequences', () => {
    const ok = expectOk(applyNotebookPatch(SAMPLE, [{ op: 'replace_text', find: 'beelink is hub.', text: 'cost is $$50 ($&).' }], 16384));
    assert.ok(ok.notebook.includes('cost is $$50 ($&).'));
    const none = expectErr(applyNotebookPatch(SAMPLE, [{ op: 'replace_text', find: 'not present', text: 'x' }], 16384));
    assert.match(none, /0 matches/);
    assert.match(none, /Existing headings: "Status", "Active Work", "Notes"/);
    const multi = expectErr(applyNotebookPatch(SAMPLE, [{ op: 'replace_text', find: '- Task ', text: '* ' }], 16384));
    assert.match(multi, /matched 2 times/);
    assert.match(multi, /Existing headings: "Status", "Active Work", "Notes"/);
    const overlap = expectErr(applyNotebookPatch('## A\naaa', [{ op: 'replace_text', find: 'aa', text: 'b' }], 16384));
    assert.match(overlap, /matched 2 times/);
    const emptyFind = expectErr(applyNotebookPatch(SAMPLE, [{ op: 'replace_text', find: '', text: 'x' }], 16384));
    assert.match(emptyFind, /non-empty/);
});
test('applyNotebookPatch applies multi-op chains atomically and checks the cap on the final result', () => {
    const emptyOps = expectErr(applyNotebookPatch(SAMPLE, [], 16384));
    assert.match(emptyOps, /non-empty ops/);
    // Chained ops see earlier ops' edits.
    const chained = expectOk(applyNotebookPatch(SAMPLE, [
        { op: 'add_section', heading: 'Risks', text: '- Disk filling', after: 'Status' },
        { op: 'append_section', heading: 'Risks', text: '- Cert expires soon' },
        { op: 'replace_text', find: '- Task B', text: '- Task B (done)' },
        { op: 'delete_section', heading: 'Notes' },
    ], 16384));
    assert.deepEqual(parseNotebookSections(chained.notebook).map(s => s.heading), ['Status', 'Risks', 'Active Work']);
    assert.ok(chained.notebook.includes('- Disk filling\n- Cert expires soon'));
    assert.ok(chained.notebook.includes('- Task B (done)'));
    // Failure on op 1 fails the whole patch cleanly and reports ops[1].
    const failed = expectErr(applyNotebookPatch(SAMPLE, [
        { op: 'delete_section', heading: 'Notes' },
        { op: 'replace_section', heading: 'Notes', text: 'too late' },
    ], 16384));
    assert.match(failed, /ops\[1\] \(replace_section\).*"Notes" not found/);
    assert.match(failed, /Existing headings: "Status", "Active Work"/);
    // Intermediate spike over cap is allowed when a later op trims back under the cap.
    const base = `## Big\n${'a'.repeat(80)}\n\n## Small\n${'b'.repeat(20)}`;
    const swap = expectOk(applyNotebookPatch(base, [
        { op: 'add_section', heading: 'Replacement', text: 'c'.repeat(60) },
        { op: 'delete_section', heading: 'Big' },
    ], 110));
    assert.ok(swap.bytes <= 110);
    assert.deepEqual(parseNotebookSections(swap.notebook).map(s => s.heading), ['Small', 'Replacement']);
});
test('formatOverCapRefusal reports exact UTF-8 byte deficit and section sizes summing to total', () => {
    // Multi-byte UTF-8 characters (3 bytes each) verify byte accounting, not JS char length.
    const doc = [
        'Intro',
        '',
        '## Huge',
        '日本語'.repeat(10),
        '',
        '## Tiny',
        'hello',
    ].join('\n');
    const totalBytes = Buffer.byteLength(doc, 'utf8');
    const sizes = notebookSectionSizes(doc);
    assert.equal(sizes.reduce((sum, entry) => sum + entry.bytes, 0), totalBytes);
    assert.deepEqual(sizes.map(entry => entry.label), ['Huge', 'Tiny', '(preamble)']);
    const cap = totalBytes - 17;
    const msg = formatOverCapRefusal(doc, cap);
    assert.match(msg, new RegExp(`Not saved: ${totalBytes} bytes is 17 bytes over the ${cap}-byte cap\\.`));
    assert.match(msg, new RegExp(`- Huge: ${sizes[0].bytes} bytes`));
    assert.match(msg, new RegExp(`- Tiny: ${sizes[1].bytes} bytes`));
    assert.match(msg, new RegExp(`- \\(preamble\\): ${sizes[2].bytes} bytes`));
    assert.match(msg, /Cut at least 17 bytes and retry\./);
    const plain = 'x'.repeat(120);
    const plainMsg = formatOverCapRefusal(plain, 100);
    assert.match(plainMsg, /120 bytes is 20 bytes over the 100-byte cap/);
    assert.match(plainMsg, /No "## " sections found/);
    // Cap section list at top 20 plus "(N more)".
    const many = Array.from({ length: 35 }, (_, i) => `## S${String(i).padStart(2, '0')}\n${'x'.repeat(10 + i * 5)}`).join('\n\n');
    const manyBytes = Buffer.byteLength(many, 'utf8');
    const cappedMsg = formatOverCapRefusal(many, manyBytes - 50);
    const bulletLines = cappedMsg.split('\n').filter(line => line.startsWith('- '));
    assert.equal(bulletLines.length, 21, '20 largest sections plus one "(N more)" summary line');
    assert.match(bulletLines[0], /^- S34: \d+ bytes$/);
    assert.match(bulletLines[20], /^- \(15 more\): \d+ bytes$/);
    const listedBytes = bulletLines.reduce((sum, line) => sum + Number(/: (\d+) bytes$/.exec(line)[1]), 0);
    assert.equal(listedBytes, manyBytes);
    // Inputs far over the cap (>4x) short-circuit before parsing.
    const huge = '## A\n' + 'x'.repeat(1000);
    const hugeMsg = formatOverCapRefusal(huge, 100);
    assert.match(hugeMsg, /too large for section breakdown/);
});
test('section body text rejects embedded "## " headings outside fences while allowing subsections and fenced headings', () => {
    for (const op of [
        { op: 'replace_section', heading: 'Status', text: 'ok\n## Sneaky\nbad' },
        { op: 'append_section', heading: 'Status', text: '## Status\ndup' },
        { op: 'add_section', heading: 'New', text: 'line\n## Extra\nnope' },
    ]) {
        const err = expectErr(applyNotebookPatch(SAMPLE, [op], 16384));
        assert.match(err, /must not contain "## " headings/);
    }
    const fencedAndSub = expectOk(applyNotebookPatch(SAMPLE, [{
            op: 'replace_section',
            heading: 'Status',
            text: '### Sub\n```md\n## Fenced example\n```\nDone.',
        }], 16384));
    assert.deepEqual(parseNotebookSections(fencedAndSub.notebook).map(s => s.heading), ['Status', 'Active Work', 'Notes']);
});
test('fence scan stays linear on 100 KB of fence-like lines and handles nested fence lengths', () => {
    const nested = ['````md', '```', '## Inside 4-tick fence', '````', '## Outside', 'body'].join('\n');
    assert.deepEqual(parseNotebookSections(nested).map(s => s.heading), ['Outside']);
    const adversarial = '```notclosed\n'.repeat(8_000) + '## Tail\nok';
    assert.ok(Buffer.byteLength(adversarial, 'utf8') > 100_000);
    const start = performance.now();
    const sections = parseNotebookSections(adversarial);
    const elapsedMs = performance.now() - start;
    assert.deepEqual(sections.map(s => s.heading), ['Tail']);
    assert.ok(elapsedMs < 500, `expected linear fence scan (<500ms), took ${elapsedMs.toFixed(1)}ms`);
});
test('executeNotebookPatch is replay-idempotent via lastPatchTask and refuses cleanly when commit sees drift', async () => {
    const memory = { notebook: '## A\none', notebookSavedIn: -1, windows: [{}, {}] };
    let commits = 0;
    const store = (taskId, staleSnapshot) => ({
        taskId,
        snapshot: async () => staleSnapshot ?? { ...memory },
        commit: async (change) => { commits++; return change(memory); },
    });
    // First run applies append_section + add_section and stamps lastPatchTask.
    const ops = [
        { op: 'append_section', heading: 'A', text: 'two' },
        { op: 'add_section', heading: 'B', text: 'beta' },
    ];
    const first = expectOk(await executeNotebookPatch(store('task-1'), ops, 16384));
    assert.equal(memory.notebook, '## A\none\ntwo\n\n## B\nbeta');
    assert.equal(memory.notebookSavedIn, 2);
    assert.equal(memory.lastPatchTask, 'task-1');
    assert.equal(first.bytes, Buffer.byteLength(memory.notebook, 'utf8'));
    assert.equal(commits, 1);
    // Rerun with same taskId (snapshot hit): returns success with current bytes without re-applying or committing.
    const rerunSnapshot = expectOk(await executeNotebookPatch(store('task-1'), ops, 16384));
    assert.equal(rerunSnapshot.bytes, first.bytes);
    assert.equal(memory.notebook, '## A\none\ntwo\n\n## B\nbeta');
    assert.equal(commits, 1);
    // Rerun with same taskId when snapshot was stale (commit hit): still idempotent inside commit.
    const rerunCommit = expectOk(await executeNotebookPatch(store('task-1', { notebook: '## A\none', notebookSavedIn: -1, windows: [{}, {}] }), ops, 16384));
    assert.equal(rerunCommit.bytes, first.bytes);
    assert.equal(memory.notebook, '## A\none\ntwo\n\n## B\nbeta');
    assert.equal(commits, 2);
    // Snapshot passes preview, but concurrent change deletes section before commit -> refused inside commit, memory untouched.
    const savedBefore = memory.notebook;
    const driftErr = expectErr(await executeNotebookPatch(store('task-2', { notebook: '## A\none\n\n## Ghost\nhere', notebookSavedIn: 2, windows: [{}, {}] }), [{ op: 'append_section', heading: 'Ghost', text: 'race' }], 16384));
    assert.match(driftErr, /"Ghost" not found/);
    assert.equal(memory.notebook, savedBefore);
    assert.equal(memory.lastPatchTask, 'task-1', 'refused commit does not overwrite lastPatchTask');
});
