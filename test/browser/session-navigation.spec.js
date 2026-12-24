// Generated test/tool from test/browser/session-navigation.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const helper_values_js_1 = require("../../lib/helper-values.js");
const fixtures_js_1 = require("./fixtures.js");
const lineageNode = (id, name, children = [], isActive = true) => ({
    session: { id, name, isActive, lastActivity: '2026-09-11T00:00:00Z' },
    edge: children.length ? null : { kind: 'child', source: 'fixture' }, children,
});
const lineagePayload = (childName = 'Related child') => ({
    session: { id: fixtures_js_1.CHILD, name: 'Current' },
    tree: lineageNode(fixtures_js_1.ROOT, 'Root', [lineageNode(fixtures_js_1.CHILD, childName)]),
    members: 2,
});
(0, fixtures_js_1.test)('retained lineage link and tree rows cannot retarget a same-id peer or a refreshed view', async ({ page, fleet }) => {
    await page.route('**/api/sessions/*/lineage', route => route.fulfill({ json: lineagePayload() }));
    await fleet.select(fleet.self);
    await page.evaluate(() => fixtureApp.features.sessionRelationsController.load(fixtureApp.features.sessionState.captureSelection()));
    await (0, fixtures_js_1.expect)(page.locator('#sessionRelations .session-relation-chip')).toContainText('Subagents · 1');
    await page.evaluate(() => { window.oldRelationLink = document.querySelector('#sessionRelations .session-relation-chip'); });
    await fleet.select(fleet.peer);
    await page.evaluate(() => fixtureElement(window.oldRelationLink, 'old relation link').click());
    await (0, fixtures_js_1.expect)(page.locator('.main')).not.toHaveClass(/\bsubagents-open\b/);
    await (0, fixtures_js_1.expect)(fleet.row(fleet.peer, fixtures_js_1.ROOT)).toHaveClass(/\bactive\b/);
    await page.evaluate(() => fixtureApp.features.sessionRelationsController.load(fixtureApp.features.sessionState.captureSelection()));
    await page.locator('#sessionRelations .session-relation-chip').click();
    await (0, fixtures_js_1.expect)(page.locator('.main')).toHaveClass(/\bsubagents-open\b/);
    await (0, fixtures_js_1.expect)(page.locator('.lineage-row')).toHaveCount(2);
    await page.evaluate(() => { window.oldLineageRow = document.querySelectorAll('.lineage-row')[1] ?? null; });
    await page.route('**/api/sessions/*/lineage', route => route.fulfill({ json: { session: { id: fixtures_js_1.CHILD }, tree: null, members: 0 } }));
    await page.evaluate(() => fixtureApp.features.subagentsController.reload());
    await (0, fixtures_js_1.expect)(page.locator('#subagentsTree .subagents-state')).toContainText('No related sessions');
    await page.evaluate(() => fixtureElement(window.oldLineageRow, 'old lineage row').click());
    await (0, fixtures_js_1.expect)(fleet.row(fleet.peer, fixtures_js_1.ROOT)).toHaveClass(/\bactive\b/);
    await (0, fixtures_js_1.expect)(page.locator('#subagentsDetailEmpty')).toBeVisible();
});
(0, fixtures_js_1.test)('a task job id opens the family view with that subagent selected', async ({ page, fleet }) => {
    const agent = lineageNode(fixtures_js_1.CHILD, 'Related child');
    agent.session.agentId = 'Scout';
    const payload = { session: { id: fixtures_js_1.ROOT, name: 'Current' }, tree: lineageNode(fixtures_js_1.ROOT, 'Root', [agent]), members: 2 };
    await page.route('**/api/sessions/*/lineage', route => route.fulfill({ json: payload }));
    await fleet.select(fleet.self);
    await page.evaluate(() => {
        const root = fixtureElement(document.getElementById('messages'), '#messages');
        root.replaceChildren();
        root.insertAdjacentHTML('beforeend', fixtureApp.features.messageRenderer.message(PiDishBrowser.decodeRenderMessage({ role: 'custom', customType: 'async-result', display: true,
            details: { jobs: [{ jobId: 'Scout', agentId: 'Scout', type: 'task', status: 'completed', label: 'Scout', durationMs: 1000 }] },
            content: '<system-notice>\nBackground job Scout has completed. Resume your work using the result below.\n<task-result id="Scout">\n<output>\ndone\n</output>\n</task-result>\n</system-notice>' })));
    });
    await page.locator('#messages .job-agent-link[data-agent-id="Scout"]').click();
    await (0, fixtures_js_1.expect)(page.locator('.main')).toHaveClass(/\bsubagents-open\b/);
    await (0, fixtures_js_1.expect)(page.locator('#subagentsDetailName')).toContainText('Related child');
    await (0, fixtures_js_1.expect)(page.locator(`.lineage-row[data-session-id="${fixtures_js_1.CHILD}"]`)).toHaveClass(/\blineage-selected\b/);
});
(0, fixtures_js_1.test)('peeking at a relative reads its trace without switching the selected session', async ({ page, fleet }) => {
    const payload = lineagePayload();
    payload.session = { id: fixtures_js_1.ROOT, name: 'Current' };
    await page.route('**/api/sessions/*/lineage', route => route.fulfill({ json: payload }));
    await fleet.select(fleet.self);
    await page.evaluate(() => fixtureApp.features.sessionRelationsController.load(fixtureApp.features.sessionState.captureSelection()));
    await page.locator('#sessionRelations .session-relation-chip').click();
    await (0, fixtures_js_1.expect)(page.locator('.main')).toHaveClass(/\bsubagents-open\b/);
    await (0, fixtures_js_1.expect)(page.locator('#sessionView')).toBeHidden();
    await page.locator(`.lineage-row[data-session-id="${fixtures_js_1.CHILD}"]`).click();
    // The trace comes from the fixture server's real transcript file.
    await (0, fixtures_js_1.expect)(page.locator('#subagentsTrace')).toContainText('self child transcript');
    await (0, fixtures_js_1.expect)(page.locator('#subagentsDetailName')).toContainText('Related child');
    await (0, fixtures_js_1.expect)(page.locator('#sessionName')).toBeHidden(); // session view stays parked underneath
    await page.locator('[data-app-click="closeSubagentsView"]').click();
    await (0, fixtures_js_1.expect)(page.locator('.main')).not.toHaveClass(/\bsubagents-open\b/);
    await (0, fixtures_js_1.expect)(page.locator('#sessionView')).toBeVisible();
    await (0, fixtures_js_1.expect)(fleet.row(fleet.self, fixtures_js_1.ROOT)).toHaveClass(/\bactive\b/);
});
(0, fixtures_js_1.test)('signaling a relative uses its capabilities and keeps the viewer in place', async ({ page, fleet }) => {
    const payload = lineagePayload();
    payload.session = { id: fixtures_js_1.ROOT, name: 'Current' };
    payload.tree.children[0].session.capabilities = { prompt: true, steer: true, followUp: true };
    await page.route('**/api/sessions/*/lineage', route => route.fulfill({ json: payload }));
    const steers = [];
    await page.route(`**/api/sessions/${fixtures_js_1.CHILD}/steer`, route => {
        steers.push(route.request().postDataJSON());
        return route.fulfill({ json: { success: true } });
    });
    await fleet.select(fleet.self);
    await page.evaluate(() => fixtureApp.features.sessionRelationsController.load(fixtureApp.features.sessionState.captureSelection()));
    await page.locator('#sessionRelations .session-relation-chip').click();
    await page.locator(`.lineage-row[data-session-id="${fixtures_js_1.CHILD}"]`).click();
    await (0, fixtures_js_1.expect)(page.locator('#subagentsSendBtn')).toBeVisible();
    await (0, fixtures_js_1.expect)(page.locator('#subagentsSteerBtn')).toBeVisible();
    await (0, fixtures_js_1.expect)(page.locator('#subagentsFollowUpBtn')).toBeVisible();
    await page.fill('#subagentsSignalInput', 'focus on src/auth');
    await page.locator('#subagentsSteerBtn').click();
    await fixtures_js_1.expect.poll(() => steers.map(entry => (0, helper_values_js_1.record)(entry) ? entry.message : undefined)).toEqual(['focus on src/auth']);
    await (0, fixtures_js_1.expect)(page.locator('#subagentsSignalStatus')).toContainText('Steered');
    await (0, fixtures_js_1.expect)(page.locator('#subagentsSignalInput')).toHaveValue('');
    await (0, fixtures_js_1.expect)(fleet.row(fleet.self, fixtures_js_1.ROOT)).toHaveClass(/\bactive\b/);
});
(0, fixtures_js_1.test)('a finished relative shows why signaling is unavailable', async ({ page, fleet }) => {
    const payload = lineagePayload();
    payload.session = { id: fixtures_js_1.ROOT, name: 'Current' };
    payload.tree.children[0].session.isActive = false;
    await page.route('**/api/sessions/*/lineage', route => route.fulfill({ json: payload }));
    await fleet.select(fleet.self);
    await page.evaluate(() => fixtureApp.features.sessionRelationsController.load(fixtureApp.features.sessionState.captureSelection()));
    await page.locator('#sessionRelations .session-relation-chip').click();
    await page.locator(`.lineage-row[data-session-id="${fixtures_js_1.CHILD}"]`).click();
    await (0, fixtures_js_1.expect)(page.locator('#subagentsSignalBox')).toBeHidden();
    await (0, fixtures_js_1.expect)(page.locator('#subagentsSignalNote')).toContainText('has ended');
});
(0, fixtures_js_1.test)('lineage tree collapses subtrees and marks the current session', async ({ page, fleet }) => {
    const payload = lineagePayload();
    payload.tree.children[0].children.push(lineageNode('grandchild-1', 'Grandchild'));
    payload.tree.children[0].edge = { kind: 'child', source: 'fixture' };
    payload.members = 3;
    await page.route('**/api/sessions/*/lineage', route => route.fulfill({ json: payload }));
    await fleet.select(fleet.self);
    await page.evaluate(() => fixtureApp.features.sessionRelationsController.load(fixtureApp.features.sessionState.captureSelection()));
    await (0, fixtures_js_1.expect)(page.locator('#sessionRelations')).toContainText('Subagents · 2');
    await page.locator('#sessionRelations .session-relation-chip').click();
    await (0, fixtures_js_1.expect)(page.locator('.lineage-row')).toHaveCount(3);
    await (0, fixtures_js_1.expect)(page.locator('.lineage-row.lineage-current')).toHaveCount(1);
    await (0, fixtures_js_1.expect)(page.locator('.lineage-row.lineage-current')).toHaveAttribute('data-session-id', fixtures_js_1.CHILD);
    await page.locator(`.lineage-row[data-session-id="${fixtures_js_1.CHILD}"] .lineage-twisty`).click();
    await (0, fixtures_js_1.expect)(page.locator('.lineage-row')).toHaveCount(2);
    await (0, fixtures_js_1.expect)(page.locator('.lineage-row[data-session-id="grandchild-1"]')).toHaveCount(0);
    await page.locator(`.lineage-row[data-session-id="${fixtures_js_1.CHILD}"] .lineage-twisty`).click();
    await (0, fixtures_js_1.expect)(page.locator('.lineage-row')).toHaveCount(3);
});
(0, fixtures_js_1.test)('relation disposal retires the indexing repoll as well as rendered controls', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    await page.clock.install();
    let reads = 0;
    await page.route('**/api/sessions/*/lineage', route => { reads++; return route.fulfill({ json: { indexing: true, ...lineagePayload('Indexed child') } }); });
    await page.evaluate(() => fixtureApp.features.sessionRelationsController.load(fixtureApp.features.sessionState.captureSelection()));
    const before = reads;
    await (0, fixtures_js_1.expect)(page.locator('#sessionRelations')).toContainText('Subagents');
    await page.evaluate(() => fixtureApp.features.sessionRelationsController.dispose());
    await page.clock.runFor(1500);
    (0, fixtures_js_1.expect)(reads).toBe(before);
    await (0, fixtures_js_1.expect)(page.locator('#sessionRelations')).toBeHidden();
});
fixtures_js_1.test.describe('live family chip', () => {
    fixtures_js_1.test.use({ liveSessions: true });
    for (const indexing of [false, true])
        (0, fixtures_js_1.test)(`covered peer header pauses ${indexing ? 'indexing' : 'live'} reads and refreshes once on reveal`, async ({ page, fleet }) => {
            await page.clock.install();
            let reads = 0;
            await page.route(`${fleet.peer.base}/api/sessions/${fixtures_js_1.ROOT}/lineage`, route => {
                reads++;
                const payload = lineagePayload();
                if (reads > 1) {
                    payload.tree.children.push(lineageNode('spawned', 'New worker'));
                    payload.members++;
                }
                return route.fulfill({ json: { ...payload, indexing: indexing && reads === 1 } });
            });
            await fleet.select(fleet.peer);
            const chip = page.locator('#sessionRelations .session-relation-tree-link');
            await (0, fixtures_js_1.expect)(chip).toContainText('Subagents · 1');
            await page.locator('[data-app-click="openUsageView"]').click();
            await (0, fixtures_js_1.expect)(chip).toBeHidden();
            await page.clock.fastForward(4500);
            await page.locator('[data-app-click="openNewSessionView"]').click();
            await (0, fixtures_js_1.expect)(page.locator('#newSessionView')).toBeVisible();
            await page.clock.fastForward(4500);
            (0, fixtures_js_1.expect)(reads).toBe(1);
            await page.locator('[data-app-click="closeNewSessionView"]').click();
            await (0, fixtures_js_1.expect)(chip).toContainText('Subagents · 2', { timeout: 2000 });
            (0, fixtures_js_1.expect)(reads).toBe(2);
            await page.clock.fastForward(4100);
            await fixtures_js_1.expect.poll(() => reads).toBe(3);
        });
    (0, fixtures_js_1.test)('a session that ends while covered refreshes its final family once on reveal', async ({ page, fleet }) => {
        await page.clock.install();
        let reads = 0;
        await page.route(`${fleet.peer.base}/api/sessions/${fixtures_js_1.ROOT}/lineage`, route => {
            reads++;
            return route.fulfill({ json: reads === 1
                    ? { session: { id: fixtures_js_1.ROOT }, tree: null, members: 0 }
                    : lineagePayload('Finished child') });
        });
        await fleet.select(fleet.peer);
        await fixtures_js_1.expect.poll(() => reads).toBe(1);
        await page.locator('[data-app-click="openUsageView"]').click();
        await (0, fixtures_js_1.expect)(page.locator('#sessionView')).toBeHidden();
        await page.evaluate(({ id, host }) => window.fixtureSessionListPatch(id, { isActive: false }, host), { id: fixtures_js_1.ROOT, host: fleet.peer.hostId });
        await page.clock.fastForward(4100);
        (0, fixtures_js_1.expect)(reads).toBe(1);
        (0, fixtures_js_1.expect)(await page.evaluate(() => fixtureApp.features.sessionState.currentSession?.isActive)).toBe(false);
        await page.locator('[data-app-click="closeUsageView"]').click();
        await (0, fixtures_js_1.expect)(page.locator('#sessionRelations')).toContainText('Subagents · 1', { timeout: 2000 });
        await page.clock.fastForward(4100);
        (0, fixtures_js_1.expect)(reads).toBe(2);
    });
    (0, fixtures_js_1.test)('the header chip picks up spawned subagents without a reselect', async ({ page, fleet }) => {
        let reads = 0;
        await page.route('**/api/sessions/*/lineage', route => {
            reads++;
            return route.fulfill({ json: reads === 1
                    ? { session: { id: fixtures_js_1.ROOT }, tree: null, members: 0 }
                    : lineagePayload('Spawned child') });
        });
        await fleet.select(fleet.self);
        // The selection's own load reports no relatives yet: no chip to show.
        await fixtures_js_1.expect.poll(() => reads, { timeout: 5000 }).toBeGreaterThanOrEqual(1);
        await (0, fixtures_js_1.expect)(page.locator('#sessionRelations .session-relation-chip')).toHaveCount(0);
        // Only the repoll can fetch again — the family grew while the session ran.
        await fixtures_js_1.expect.poll(async () => {
            const chip = page.locator('#sessionRelations .session-relation-chip');
            return await chip.count() ? await chip.first().textContent() : '';
        }, { timeout: 10000 }).toContain('Subagents · 1');
        (0, fixtures_js_1.expect)(reads).toBeGreaterThanOrEqual(2);
    });
    (0, fixtures_js_1.test)('peeking a child keeps wake final output even when lineage refreshes first and marks it finished', async ({ page, fleet }) => {
        let childActive = true;
        await page.route('**/api/sessions/*/lineage', route => route.fulfill({
            json: {
                session: { id: fixtures_js_1.ROOT, name: 'Current', isActive: true },
                tree: lineageNode(fixtures_js_1.ROOT, 'Root', [lineageNode(fixtures_js_1.CHILD, 'Worker', [], childActive)], true),
                members: 2,
            },
        }));
        await fleet.select(fleet.self);
        await (0, fixtures_js_1.expect)(page.locator('#sessionRelations .session-relation-chip')).toContainText('Subagents · 1');
        await page.locator('#sessionRelations .session-relation-chip').click();
        await (0, fixtures_js_1.expect)(page.locator('.main')).toHaveClass(/\bsubagents-open\b/);
        await page.locator(`.lineage-row[data-session-id="${fixtures_js_1.CHILD}"]`).click();
        await (0, fixtures_js_1.expect)(page.locator('#subagentsTrace')).toContainText('self child transcript');
        await page.evaluate(() => {
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => document.documentElement.hasAttribute('data-fixture-hidden') });
        });
        const setHidden = (hidden) => page.evaluate(value => {
            document.documentElement.toggleAttribute('data-fixture-hidden', value);
            document.dispatchEvent(new Event('visibilitychange'));
        }, hidden);
        await setHidden(true);
        // Child finishes while hidden; hold the wake peek reply until after wake lineage replaces peekTarget.
        childActive = false;
        let heldWakePeek = null;
        await page.route(`**/api/sessions/${fixtures_js_1.CHILD}/messages?after=*`, route => { heldWakePeek = route; });
        try {
            await setHidden(false);
            await (0, fixtures_js_1.expect)(page.locator('#subagentsSignalNote')).toContainText('has ended');
            await fixtures_js_1.expect.poll(() => !!heldWakePeek).toBe(true);
            await (0, fixtures_js_1.requiredRoute)(heldWakePeek).fulfill({
                json: { messages: [{ role: 'assistant', index: 1, content: 'final worker answer' }], lastIndex: 1 },
            });
            heldWakePeek = null;
            await (0, fixtures_js_1.expect)(page.locator('#subagentsTrace')).toContainText('final worker answer');
        }
        finally {
            await page.unroute(`**/api/sessions/${fixtures_js_1.CHILD}/messages?after=*`);
            await heldWakePeek?.abort().catch(() => { });
        }
    });
    (0, fixtures_js_1.test)('subagent peek shows empty-branch note only when emptyBranch is true and removes it when the first message arrives (pd-qdou)', async ({ page, fleet }) => {
        const NOTE = 'This session’s current branch is empty. Its earlier messages are still saved.';
        const emptyChild = '2026-12-24T02-00-00-peek-empty';
        const freshChild = '2026-12-24T02-01-00-peek-fresh';
        const errChild = '2026-12-24T02-02-00-peek-err';
        let arrived = false;
        await page.route('**/api/sessions/*/lineage', route => route.fulfill({
            json: {
                session: { id: fixtures_js_1.ROOT, name: 'Current', isActive: true },
                tree: lineageNode(fixtures_js_1.ROOT, 'Root', [
                    lineageNode(freshChild, 'Fresh Worker', [], true),
                    lineageNode(errChild, 'Error Worker', [], true),
                    lineageNode(emptyChild, 'Empty Branch Worker', [], true),
                ], true),
                members: 4,
            },
        }));
        await page.route(`**/api/sessions/${freshChild}/messages?*`, route => route.fulfill({
            json: { messages: [], totalMessages: 0, firstIndex: null, lastIndex: null, hasMore: false },
        }));
        await page.route(`**/api/sessions/${errChild}/messages?*`, route => route.fulfill({
            status: 500, json: { error: 'peek read failed' },
        }));
        await page.route(`**/api/sessions/${emptyChild}/messages?*`, route => route.fulfill({
            json: arrived
                ? { messages: [{ role: 'assistant', index: 0, content: 'first subagent reply' }], firstIndex: 0, lastIndex: 0, totalMessages: 1, hasMore: false }
                : { messages: [], totalMessages: 0, firstIndex: null, lastIndex: null, hasMore: false, emptyBranch: true },
        }));
        await fleet.select(fleet.self);
        await (0, fixtures_js_1.expect)(page.locator('#sessionRelations .session-relation-chip')).toContainText('Subagents · 3');
        await page.locator('#sessionRelations .session-relation-chip').click();
        await (0, fixtures_js_1.expect)(page.locator('.main')).toHaveClass(/\bsubagents-open\b/);
        // Fresh child without emptyBranch: shows "No messages yet.", never the empty-branch note.
        await page.locator(`.lineage-row[data-session-id="${freshChild}"]`).click();
        await (0, fixtures_js_1.expect)(page.locator('#subagentsTrace .subagents-state')).toHaveText('No messages yet.');
        // Failed peek read: shows error state, never the empty-branch note.
        await page.locator(`.lineage-row[data-session-id="${errChild}"]`).click();
        await (0, fixtures_js_1.expect)(page.locator('#subagentsTrace .subagents-state')).toContainText('Trace unavailable: peek read failed');
        await (0, fixtures_js_1.expect)(page.locator('#subagentsTrace')).not.toContainText(NOTE);
        // Empty-branch child: shows plain note, then removes it once the first message arrives.
        await page.locator(`.lineage-row[data-session-id="${emptyChild}"]`).click();
        await (0, fixtures_js_1.expect)(page.locator('#subagentsTrace .subagents-state')).toHaveText(NOTE);
        arrived = true;
        await page.evaluate(() => {
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await (0, fixtures_js_1.expect)(page.locator('#subagentsTrace')).toContainText('first subagent reply');
        await (0, fixtures_js_1.expect)(page.locator('#subagentsTrace .subagents-state')).toHaveCount(0);
    });
});
for (const close of [false, true])
    (0, fixtures_js_1.test)(`a late same-session search cannot overwrite ${close ? 'a closed bar' : 'a newer query'}`, async ({ page, fleet }) => {
        await fleet.select(fleet.self);
        let held;
        await page.route('**/api/sessions/*/search?q=old-query', route => { held = route; });
        await page.route('**/api/sessions/*/search?q=self', route => route.fulfill({ json: { matches: [{ index: 0, role: 'user' }] } }));
        await page.evaluate(() => { fixtureApp.features.sessionSearch.open(); window.oldNavigationSearch = fixtureApp.features.sessionSearch.run('old-query'); });
        await fixtures_js_1.expect.poll(() => !!held).toBe(true);
        if (close)
            await page.evaluate(() => fixtureApp.features.sessionSearch.close());
        else
            await page.evaluate(() => fixtureApp.features.sessionSearch.run('self'));
        await (0, fixtures_js_1.requiredRoute)(held).fulfill({ json: { matches: [{ index: 0, role: 'user' }] } });
        await page.evaluate(() => window.oldNavigationSearch);
        (0, fixtures_js_1.expect)(await page.evaluate(() => fixtureApp.features.sessionSearch.state.query)).toBe(close ? '' : 'self');
        if (close)
            await (0, fixtures_js_1.expect)(page.locator('#searchBar')).toBeHidden();
        else
            await (0, fixtures_js_1.expect)(page.locator('mark.search-mark')).toHaveText('self');
    });
