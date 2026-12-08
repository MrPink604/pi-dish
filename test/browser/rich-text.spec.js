// Generated test/tool from test/browser/rich-text.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fs = require("node:fs");
const path = require("node:path");
const fixtures_js_1 = require("./fixtures.js");
const katexScript = fs.readFileSync(path.resolve(__dirname, '../../public/vendor/katex.min.js'), 'utf8');
const katexStyles = fs.readFileSync(path.resolve(__dirname, '../../public/vendor/katex.min.css'), 'utf8');
(0, fixtures_js_1.test)('Markdown keeps HTML and unsafe links inert, literal single tildes and explicit strike', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    await page.evaluate(() => {
        const root = document.createElement('div');
        root.id = 'rich-fixture';
        root.innerHTML = fixtureApp.features.richText.format('<img src=x onerror="window.richInjected=1">\n\n[unsafe](javascript:alert(1))\n\n~literal~ ~~strike~~ **bold**\n\n| fix |\n|---|\n| one<br>two<br />three `<br>` <br onclick=x> |');
        document.body.append(root);
    });
    await (0, fixtures_js_1.expect)(page.locator('#rich-fixture img')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(page.locator('#rich-fixture a')).toHaveAttribute('href', '#');
    await (0, fixtures_js_1.expect)(page.locator('#rich-fixture')).toContainText('~literal~');
    await (0, fixtures_js_1.expect)(page.locator('#rich-fixture del')).toHaveText('strike');
    await (0, fixtures_js_1.expect)(page.locator('#rich-fixture strong')).toHaveText('bold');
    // A bare <br> breaks a table cell; code and attribute-carrying tags stay text.
    await (0, fixtures_js_1.expect)(page.locator('#rich-fixture td br')).toHaveCount(2);
    await (0, fixtures_js_1.expect)(page.locator('#rich-fixture td')).toHaveText('onetwothree <br> <br onclick=x>');
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.richInjected)).toBeUndefined();
});
(0, fixtures_js_1.test)('a link or image whose scheme is spelled with character references stays inert', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    const rendered = await page.evaluate(() => {
        const root = document.createElement('div');
        root.innerHTML = fixtureApp.features.richText.format('[dec](&#106;avascript:alert(1)) [hex](&#x6A;avascript:alert(1)) [tab](java&#x09;script:alert(1)) [named](javascript&colon;alert(1)) [ok](https://example.test/a) [rel](/page/x/a.md) [mail](mailto:a@example.test)\n\n![img](&#x6A;avascript:x)');
        return {
            links: Array.from(root.querySelectorAll('a')).map(link => [link.textContent, link.getAttribute('href')]),
            images: Array.from(root.querySelectorAll('img')).map(img => img.getAttribute('src')),
        };
    });
    (0, fixtures_js_1.expect)(rendered.links).toEqual([
        ['dec', '#'], ['hex', '#'], ['tab', '#'], ['named', '#'],
        ['ok', 'https://example.test/a'], ['rel', '/page/x/a.md'], ['mail', 'mailto:a@example.test'],
    ]);
    (0, fixtures_js_1.expect)(rendered.images).toEqual([null]);
});
(0, fixtures_js_1.test)('session refs navigate by owning host without linking examples or ambiguous prefixes', async ({ page, fleet }) => {
    const remote = `${fleet.peer.hostId}:${fixtures_js_1.CHILD}`;
    const markdown = `Open #${fixtures_js_1.CHILD}. Again #${fixtures_js_1.CHILD}, or \`${fixtures_js_1.CHILD}\`.\n\nRemote #${remote}.\n\nUnknown #include; ambiguous #2026-09-; glued word#${fixtures_js_1.CHILD}.\n\n[Existing #${fixtures_js_1.CHILD}](https://example.com)\n\n\`command #${fixtures_js_1.CHILD}\`\n\n\`\`\`text\n#${fixtures_js_1.CHILD}\n\`\`\``;
    await page.route(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/messages?**`, route => route.fulfill({
        json: { messages: [{ role: 'assistant', index: 0, content: markdown }], session: {} },
    }));
    await fleet.select(fleet.self);
    const links = page.locator('#messages .session-ref-link');
    await (0, fixtures_js_1.expect)(links).toHaveText([`#${fixtures_js_1.CHILD}`, `#${fixtures_js_1.CHILD}`, fixtures_js_1.CHILD, `#${remote}`]);
    await (0, fixtures_js_1.expect)(page.locator('#messages pre .session-ref-link, #messages a .session-ref-link')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('Unknown #include; ambiguous #2026-09-; glued word#');
    await links.first().click();
    await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('self child transcript');
    await (0, fixtures_js_1.expect)(fleet.row(fleet.self, fixtures_js_1.CHILD)).toHaveClass(/\bactive\b/);
    await fleet.select(fleet.self);
    await links.last().focus();
    await links.last().press('Enter');
    await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('peer child transcript');
    await (0, fixtures_js_1.expect)(fleet.row(fleet.peer, fixtures_js_1.CHILD)).toHaveClass(/\bactive\b/);
    // A ref rendered on self must not resolve against peer after a selection
    // switch, even if its node is retained and displayed outside the old feed.
    await fleet.select(fleet.self);
    await page.evaluate(() => {
        const button = fixtureElement(document.querySelector('#messages .session-ref-link'), 'local session ref');
        document.body.append(button);
        button.id = 'retained-session-ref';
    });
    await fleet.select(fleet.peer);
    await page.locator('#retained-session-ref').click();
    await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('self child transcript');
    await (0, fixtures_js_1.expect)(fleet.row(fleet.self, fixtures_js_1.CHILD)).toHaveClass(/\bactive\b/);
});
(0, fixtures_js_1.test)('published page and share paths open on the browsing origin, not as files', async ({ page, fleet }) => {
    const pageToken = 'MBavZPYvWkvzohuFjANqHg', shareToken = 'dudLylaLf55dbQEevAtwkA';
    const markdown = `Review \`/page/${pageToken}\`, [the plan](/page/${pageToken}/) or /share/${shareToken}. Notes in \`/etc/hosts\` and /page/short.`;
    await page.route(`${fleet.peer.base}/api/sessions/${fixtures_js_1.ROOT}/messages?**`, route => route.fulfill({
        json: { messages: [{ role: 'assistant', index: 0, content: markdown }], session: {} },
    }));
    // A remote host's transcript: the artifact may live on any fleet host, and
    // only the browsing origin's discovery can find it.
    await fleet.select(fleet.peer);
    const links = page.locator('#messages a.published-link');
    await (0, fixtures_js_1.expect)(links).toHaveCount(3);
    const origin = new URL(fleet.self.base).origin;
    (0, fixtures_js_1.expect)(await links.evaluateAll(nodes => nodes.map(node => [node.href, node.target, node.textContent]))).toEqual([
        [`${origin}/page/${pageToken}`, '_blank', `/page/${pageToken}`],
        [`${origin}/page/${pageToken}/`, '_blank', 'the plan'],
        [`${origin}/share/${shareToken}`, '_blank', `/share/${shareToken}`],
    ]);
    await (0, fixtures_js_1.expect)(page.locator('#messages a.published-link code')).toHaveCount(1);
    await (0, fixtures_js_1.expect)(page.locator('#messages .file-link')).toHaveText(['/etc/hosts', '/page/short']);
    const opened = page.context().waitForEvent('page');
    await links.first().click();
    const tab = await opened;
    await tab.waitForLoadState();
    (0, fixtures_js_1.expect)(tab.url()).toBe(`${origin}/page/${pageToken}`);
    await tab.close();
    await (0, fixtures_js_1.expect)(page.locator('#sessionView.file-open')).toHaveCount(0);
});
(0, fixtures_js_1.test)('markdown tables sort by column type, filter rows and keep their state across a session switch', async ({ page, fleet }) => {
    const markdown = '| Name | Time |\n|---|---|\n| beta | 1,200 ms |\n| alpha | 95 ms |\n| gamma |  |\n| delta | 7.5 ms |\n| epsilon | 300 ms |\n\n'
        + '| Key | Value |\n|---|---|\n| b | 2 |\n| a | 10 |';
    const page1 = { messages: [{ role: 'assistant', index: 0, content: markdown }], session: {}, firstIndex: 0, lastIndex: 0, hasMore: false, totalMessages: 1 };
    await page.route(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/messages?**`, route => route.fulfill({ json: page1 }));
    await page.evaluate(({ id, host }) => fixtureApp.features.sessionView.select(id, { host, forceTranscriptReload: true }), { id: fixtures_js_1.ROOT, host: fleet.self.hostId });
    const big = page.locator('#messages .md-table table'), small = page.locator('#messages .markdown-body > table');
    const names = big.locator('tbody tr:not([hidden]) td:first-child'), time = big.locator('th', { hasText: 'Time' });
    // Numbers order by value within a unit (not text, not natural-decimal); empty cells stay last.
    await time.click();
    await (0, fixtures_js_1.expect)(time).toHaveAttribute('aria-sort', 'ascending');
    await (0, fixtures_js_1.expect)(names).toHaveText(['delta', 'alpha', 'epsilon', 'beta', 'gamma']);
    await time.click();
    await (0, fixtures_js_1.expect)(names).toHaveText(['beta', 'epsilon', 'alpha', 'delta', 'gamma']);
    await time.click();
    await (0, fixtures_js_1.expect)(time).not.toHaveAttribute('aria-sort', /./);
    await (0, fixtures_js_1.expect)(names).toHaveText(['beta', 'alpha', 'gamma', 'delta', 'epsilon']);
    const name = big.locator('th', { hasText: 'Name' });
    await name.focus();
    await name.press('Enter');
    await (0, fixtures_js_1.expect)(names).toHaveText(['alpha', 'beta', 'delta', 'epsilon', 'gamma']);
    // Every term must match; the count is styling, not transcript text.
    const filter = page.locator('#messages .md-table-filter');
    await filter.fill('E ms');
    await (0, fixtures_js_1.expect)(names).toHaveText(['beta', 'delta', 'epsilon']);
    await (0, fixtures_js_1.expect)(page.locator('#messages .md-table-tools')).toHaveAttribute('data-count', '3 of 5');
    await (0, fixtures_js_1.expect)(page.locator('#messages .markdown-body')).not.toContainText('3 of 5');
    // Two rows can still be sorted, but get no filter box.
    await (0, fixtures_js_1.expect)(small).toHaveCount(1);
    await small.locator('th', { hasText: 'Value' }).click();
    await (0, fixtures_js_1.expect)(small.locator('tbody td:first-child')).toHaveText(['b', 'a']);
    await small.locator('th', { hasText: 'Value' }).click();
    await (0, fixtures_js_1.expect)(small.locator('tbody td:first-child')).toHaveText(['a', 'b']);
    await fleet.select(fleet.peer);
    await fleet.select(fleet.self);
    await (0, fixtures_js_1.expect)(names).toHaveText(['beta', 'delta', 'epsilon']);
    await (0, fixtures_js_1.expect)(filter).toHaveValue('E ms');
    await filter.fill('');
    await (0, fixtures_js_1.expect)(names).toHaveText(['alpha', 'beta', 'delta', 'epsilon', 'gamma']);
    await (0, fixtures_js_1.expect)(page.locator('#messages .md-table-tools')).not.toHaveAttribute('data-count', /./);
});
(0, fixtures_js_1.test)('streamed session mentions become clickable before the turn finishes', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    await page.evaluate(id => {
        fixtureElement(document.getElementById('messages'), '#messages').replaceChildren();
        fixtureApp.features.streamingRenderer.render({ role: 'assistant', content: `See #${id} for context.` });
    }, fixtures_js_1.CHILD);
    await page.locator('#messages .session-ref-link').click();
    await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('self child transcript');
});
(0, fixtures_js_1.test)('local assets share in-flight loads, retry errors and retire pending elements on disposal', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    let held, requests = 0;
    await page.route('**/vendor/fixture-owned.js', route => { requests++; held = route; });
    await page.evaluate(() => {
        window.testAssets = PiDishBrowser.createBrowserAssets(document);
        window.assetFirst = window.testAssets.load('script', { src: 'vendor/fixture-owned.js' });
        window.assetSecond = window.testAssets.load('script', { src: 'vendor/fixture-owned.js' });
        window.assetsSame = window.assetFirst === window.assetSecond;
        window.assetFirst.catch(() => { });
    });
    await fixtures_js_1.expect.poll(() => !!held).toBe(true);
    (0, fixtures_js_1.expect)(requests).toBe(1);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.assetsSame)).toBe(true);
    await (0, fixtures_js_1.requiredRoute)(held).abort();
    await page.evaluate(() => window.assetFirst.catch(() => { }));
    await (0, fixtures_js_1.expect)(page.locator('script[src="vendor/fixture-owned.js"]')).toHaveCount(0);
    held = undefined;
    await page.evaluate(() => { window.assetRetry = window.testAssets.load('script', { src: 'vendor/fixture-owned.js' }); window.assetRetry.catch(() => { }); });
    await fixtures_js_1.expect.poll(() => !!held).toBe(true);
    (0, fixtures_js_1.expect)(requests).toBe(2);
    await page.evaluate(() => window.testAssets.dispose());
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.assetRetry.then(() => 'loaded', error => error instanceof Error ? error.message : String(error)))).toBe('Browser assets disposed');
    await (0, fixtures_js_1.expect)(page.locator('script[src="vendor/fixture-owned.js"]')).toHaveCount(0);
    await (0, fixtures_js_1.requiredRoute)(held).fulfill({ contentType: 'text/javascript', body: '' });
});
async function diagrams(page) {
    await page.evaluate(() => {
        window.diagramCalls = [];
        window.diagramScrolls = 0;
        const runtime = { initialize() { }, render: () => new Promise((resolve, reject) => window.diagramCalls.push({ resolve, reject })) };
        window.diagramFragment = document.createDocumentFragment();
        window.testDiagrams = PiDishBrowser.createDiagrams({ document, assets: { load: async () => { }, dispose() { } }, runtime: () => runtime,
            retainedRoots: () => [window.diagramFragment], isPinned: () => !window.diagramRequireBeforeSvg || !window.fixtureDiagram.querySelector('.diagram-render'), scrollBottom: () => { window.diagramScrolls++; } });
        const block = document.createElement('div');
        block.id = 'diagram-fixture';
        block.className = 'code-block';
        const pre = document.createElement('pre'), code = document.createElement('code');
        code.textContent = 'flowchart LR\nA-->B';
        pre.append(code);
        block.append(pre);
        fixtureElement(document.getElementById('messages'), "document.getElementById('messages')").append(block);
        window.fixtureDiagram = block;
        window.testDiagrams.prepare(block, 'mermaid');
        window.testDiagrams.render(fixtureElement(document.getElementById('messages'), '#messages'));
    });
    await fixtures_js_1.expect.poll(() => page.evaluate(() => window.diagramCalls.length)).toBe(1);
}
(0, fixtures_js_1.test)('new theme renders own the SVG when older diagram renders settle later', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    await diagrams(page);
    await page.evaluate(() => window.testDiagrams.refreshTheme());
    await fixtures_js_1.expect.poll(() => page.evaluate(() => window.diagramCalls.length)).toBe(2);
    await page.evaluate(() => fixtureElement(window.diagramCalls[1], 'new diagram render').resolve({ svg: '<svg><text>New theme</text></svg>' }));
    await (0, fixtures_js_1.expect)(page.locator('#diagram-fixture .diagram-render')).toContainText('New theme');
    await page.evaluate(() => fixtureElement(window.diagramCalls[0], 'old diagram render').resolve({ svg: '<svg><text>Old theme</text></svg>' }));
    await (0, fixtures_js_1.expect)(page.locator('#diagram-fixture .diagram-render')).toContainText('New theme');
    await (0, fixtures_js_1.expect)(page.locator('#diagram-fixture')).toHaveAttribute('data-diagram-state', 'rendered');
});
(0, fixtures_js_1.test)('retained diagrams render without scrolling the currently selected feed', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    await diagrams(page);
    await page.evaluate(() => { window.diagramFragment.append(window.fixtureDiagram); fixtureElement(window.diagramCalls[0], 'diagram render').resolve({ svg: '<svg><text>Retained diagram</text></svg>' }); });
    await fixtures_js_1.expect.poll(() => page.evaluate(() => window.fixtureDiagram.dataset.diagramState)).toBe('rendered');
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.diagramScrolls)).toBe(0);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.fixtureDiagram.textContent)).toContain('Retained diagram');
});
(0, fixtures_js_1.test)('diagram disposal ignores in-flight errors and retires old lightbox controls', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    await diagrams(page);
    await page.evaluate(() => fixtureElement(window.diagramCalls[0], 'diagram render').resolve({ svg: '<svg viewBox="0 0 100 100"><text>Diagram</text></svg>' }));
    await (0, fixtures_js_1.expect)(page.locator('#diagram-fixture .diagram-render svg')).toHaveCount(1);
    await page.evaluate(() => {
        window.testDiagrams.openLightbox(window.fixtureDiagram);
        window.oldDiagramZoom = document.querySelector('.diagram-lightbox button[title="Zoom in"]');
        window.oldDiagramLabel = document.querySelector('.diagram-zoom-label');
        window.oldDiagramText = fixtureElement(window.oldDiagramLabel, 'diagram zoom label').textContent;
        window.testDiagrams.openLightbox(window.fixtureDiagram);
        fixtureElement(window.oldDiagramZoom, 'old diagram zoom').click();
    });
    (0, fixtures_js_1.expect)(await page.evaluate(() => fixtureElement(window.oldDiagramLabel, 'old diagram label').textContent)).toBe(await page.evaluate(() => window.oldDiagramText));
    await (0, fixtures_js_1.expect)(page.locator('.diagram-lightbox')).toHaveCount(1);
    await page.evaluate(() => window.testDiagrams.refreshTheme());
    await fixtures_js_1.expect.poll(() => page.evaluate(() => window.diagramCalls.length)).toBe(2);
    await page.evaluate(() => { window.testDiagrams.dispose(); fixtureElement(window.diagramCalls[1], 'retired diagram render').reject(new Error('retired error')); });
    await (0, fixtures_js_1.expect)(page.locator('.diagram-lightbox')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(page.locator('#diagram-fixture .diagram-error')).toHaveCount(0);
});
(0, fixtures_js_1.test)('copy completion and feedback timers retire on selection change and rich-text disposal', async ({ page, fleet }) => {
    await page.clock.install();
    await fleet.select(fleet.self);
    await page.evaluate(() => {
        const root = document.createElement('div');
        root.id = 'rich-fixture';
        root.innerHTML = '<div class="markdown-body"><pre><code>fixture</code></pre></div>';
        document.body.append(root);
        fixtureApp.features.richText.highlight(root);
        navigator.clipboard.writeText = () => new Promise(resolve => { window.finishRichCopy = resolve; });
    });
    await page.locator('#rich-fixture .code-copy-btn').click();
    await fixtures_js_1.expect.poll(() => page.evaluate(() => !!window.finishRichCopy)).toBe(true);
    await fleet.select(fleet.peer);
    await page.evaluate(() => window.finishRichCopy());
    await (0, fixtures_js_1.expect)(page.locator('#rich-fixture .code-copy-btn')).toHaveText('⧉');
    await page.evaluate(() => { navigator.clipboard.writeText = async () => { }; });
    await page.locator('#rich-fixture .code-copy-btn').click();
    await (0, fixtures_js_1.expect)(page.locator('#rich-fixture .code-copy-btn')).toHaveText('✓');
    await page.evaluate(() => fixtureApp.features.richText.dispose());
    await page.clock.runFor(1500);
    await (0, fixtures_js_1.expect)(page.locator('#rich-fixture .code-copy-btn')).toHaveText('✓');
});
(0, fixtures_js_1.test)('diagram growth carries a still-pinned feed after measuring before SVG insertion', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    await diagrams(page);
    await page.evaluate(() => { window.diagramRequireBeforeSvg = true; fixtureElement(window.diagramCalls[0], 'diagram render').resolve({ svg: '<svg><text>Taller diagram</text></svg>' }); });
    await fixtures_js_1.expect.poll(() => page.evaluate(() => window.diagramScrolls)).toBe(1);
});
(0, fixtures_js_1.test)('svg fences render as inert, theme-colored images without the diagram bundle', async ({ page, fleet }) => {
    const vendor = [];
    page.on('request', request => { if (/vendor\/mermaid\./.test(request.url()))
        vendor.push(request.url()); });
    // No xmlns, as agents often write it; a script must stay inert.
    const drawing = '<svg viewBox="0 0 120 60"><rect width="120" height="60" fill="var(--accent)"/><script>window.svgInjected = 1</script></svg>';
    const markdown = `Mockup:\n\n\`\`\`svg\n${drawing}\n\`\`\`\n\n\`\`\`svg\n<svg><rect></svg>\n\`\`\``;
    await page.route(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/messages?**`, route => route.fulfill({ json: { messages: [{ role: 'assistant', index: 0, content: markdown }], session: {} } }));
    await page.evaluate(({ id, host }) => fixtureApp.features.sessionView.select(id, { host, forceTranscriptReload: true }), { id: fixtures_js_1.ROOT, host: fleet.self.hostId });
    const image = page.locator('#messages .diagram-block[data-diagram-state="rendered"] .diagram-render img');
    await (0, fixtures_js_1.expect)(image).toHaveCount(1);
    await (0, fixtures_js_1.expect)(page.locator('#messages .diagram-block').first().locator('pre')).toBeHidden();
    await (0, fixtures_js_1.expect)(page.locator('#messages .diagram-block').last()).toHaveAttribute('data-diagram-state', 'error');
    await (0, fixtures_js_1.expect)(page.locator('#messages .diagram-block').last().locator('.diagram-error')).toHaveText('⚠ invalid SVG');
    const painted = await image.evaluate(node => {
        const img = node, canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const context = fixtureElement(canvas.getContext('2d'), 'canvas context');
        context.drawImage(img, 0, 0);
        const [r, g, b] = context.getImageData(60, 30, 1, 1).data;
        const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
        return { size: [img.naturalWidth, img.naturalHeight], pixel: `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`, accent };
    });
    (0, fixtures_js_1.expect)(painted.size).toEqual([120, 60]);
    (0, fixtures_js_1.expect)(painted.pixel).toBe(painted.accent);
    (0, fixtures_js_1.expect)(await page.evaluate(() => Reflect.get(globalThis, 'svgInjected'))).toBeUndefined();
    (0, fixtures_js_1.expect)(vendor).toEqual([]);
});
(0, fixtures_js_1.test)('a math-free transcript never requests the KaTeX bundle', async ({ page, fleet }) => {
    const vendor = [];
    page.on('request', request => { if (/vendor\/katex\./.test(request.url()))
        vendor.push(request.url()); });
    // Prose, inline code and a code fence that merely *mention* the placeholder
    // markup must stay literal text and never pull the math bundle in.
    const prose = 'Report: `data-math-source` and `<span class="math-pending" data-math-source="x">` are literal text.\n\n```html\n<span class="math-pending" data-math-source="y">z</span>\n```';
    await page.route(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/messages?**`, route => route.fulfill({ json: { messages: [{ role: 'assistant', index: 0, content: prose }], session: {} } }));
    await page.evaluate(({ id, host }) => fixtureApp.features.sessionView.select(id, { host, forceTranscriptReload: true }), { id: fixtures_js_1.ROOT, host: fleet.self.hostId });
    await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('are literal text');
    await (0, fixtures_js_1.expect)(page.locator('#messages .math-pending')).toHaveCount(0);
    (0, fixtures_js_1.expect)(vendor).toEqual([]);
});
(0, fixtures_js_1.test)('math loads on first render and hydrates a retired fragment once KaTeX arrives', async ({ page, fleet }) => {
    let script = null, styles = null;
    await page.route('**/vendor/katex.min.js*', route => { script = route; });
    await page.route('**/vendor/katex.min.css*', route => { styles = route; });
    const markdown = 'Energy $E=mc^2$ here.\n\n$$\\int_0^1 x\\,dx$$\n\nUnsafe $\\text{<img src=x onerror=window.richInjected=1>}$';
    const page1 = { messages: [{ role: 'assistant', index: 0, content: markdown }], session: {}, firstIndex: 0, lastIndex: 0, hasMore: false, totalMessages: 1 };
    await page.route(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/messages?**`, route => route.fulfill({ json: page1 }));
    await page.evaluate(({ id, host }) => fixtureApp.features.sessionView.select(id, { host, forceTranscriptReload: true }), { id: fixtures_js_1.ROOT, host: fleet.self.hostId });
    // KaTeX is absent, so math holds inert placeholders; nothing unsafe rendered.
    await (0, fixtures_js_1.expect)(page.locator('#messages .math-pending')).toHaveCount(3);
    await (0, fixtures_js_1.expect)(page.locator('#messages img')).toHaveCount(0);
    await fixtures_js_1.expect.poll(() => !!script && !!styles).toBe(true);
    // Retire the session with the bundle still in flight: the stashed fragment
    // keeps placeholders, and the completion pass must reach into the cache.
    await page.evaluate(() => { const node = document.querySelector('#messages [data-msg-index]'); if (node instanceof HTMLElement)
        node.dataset.fixtureMark = 'kept'; });
    await fleet.select(fleet.peer);
    await (0, fixtures_js_1.requiredRoute)(styles).fulfill({ contentType: 'text/css', body: katexStyles });
    await (0, fixtures_js_1.requiredRoute)(script).fulfill({ contentType: 'text/javascript', body: katexScript });
    await fixtures_js_1.expect.poll(() => page.evaluate(() => typeof Reflect.get(globalThis, 'katex'))).not.toBe('undefined');
    await fleet.select(fleet.self);
    // The marked node proves this is the retained fragment, not a fresh render.
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-msg-index][data-fixture-mark="kept"]')).toHaveCount(1);
    await (0, fixtures_js_1.expect)(page.locator('#messages .math-pending')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(page.locator('#messages .math-block .katex')).toHaveCount(1);
    await (0, fixtures_js_1.expect)(page.locator('#messages .katex')).toHaveCount(3);
    await (0, fixtures_js_1.expect)(page.locator('#messages img')).toHaveCount(0);
    // Late hydration must land on exactly the markup a first-pass render produces.
    (0, fixtures_js_1.expect)(await page.evaluate(source => {
        const live = document.querySelector('#messages .markdown-body');
        const reference = document.createElement('div');
        reference.innerHTML = fixtureApp.features.richText.format(source);
        return !!live && live.innerHTML === reference.innerHTML;
    }, markdown)).toBe(true);
});
(0, fixtures_js_1.test)('video embeds, links, and media paths in markdown render inline players for the owning host', async ({ page, fleet }) => {
    await page.route(`${fleet.peer.base}/api/sessions/${fixtures_js_1.ROOT}/file/content?*`, route => {
        const reqPath = new URL(route.request().url()).searchParams.get('path') ?? '';
        if (reqPath === 'missing.mp4')
            return route.fulfill({ status: 404, json: { error: 'Not found' } });
        return route.fulfill({ status: 200, headers: { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes' }, body: Buffer.from('bad-codec-bytes') });
    });
    await page.route('https://media.example.test/external.webm', route => route.fulfill({
        status: 200, headers: { 'Content-Type': 'video/webm' }, body: Buffer.from('bad-codec-bytes'),
    }));
    const markdown = [
        '![Walkthrough](demo.mp4)',
        '',
        'Repeated link [Watch demo](demo.mp4), another [Clip](clips/take.mov), bare `out/screen.m4v`, and missing.mp4.',
        '',
        'External: [Remote clip](https://media.example.test/external.webm).',
    ].join('\n');
    await page.route(`${fleet.peer.base}/api/sessions/${fixtures_js_1.ROOT}/messages?**`, route => route.fulfill({
        json: { messages: [{ role: 'assistant', index: 0, content: markdown }], session: {} },
    }));
    await fleet.select(fleet.peer);
    // `missing.mp4` (inferred bare prose path with 404 HEAD) collapses quietly,
    // while `demo.mp4` (deduplicated), `clips/take.mov`, `out/screen.m4v`, and the external URL remain.
    const players = page.locator('#messages .video-player');
    await (0, fixtures_js_1.expect)(players).toHaveCount(4);
    const srcs = await players.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-video-src')));
    (0, fixtures_js_1.expect)(srcs).toEqual([
        `${fleet.peer.base}/api/sessions/${fixtures_js_1.ROOT}/file/content?path=demo.mp4`,
        `${fleet.peer.base}/api/sessions/${fixtures_js_1.ROOT}/file/content?path=${encodeURIComponent('clips/take.mov')}`,
        `${fleet.peer.base}/api/sessions/${fixtures_js_1.ROOT}/file/content?path=${encodeURIComponent('out/screen.m4v')}`,
        'https://media.example.test/external.webm',
    ]);
    await (0, fixtures_js_1.expect)(page.locator('#messages img')).toHaveCount(0);
    // Every rendered <video> uses preload="metadata" and never autoplays.
    (0, fixtures_js_1.expect)(await page.locator('#messages video').evaluateAll(nodes => nodes.map(node => ({
        preload: node.getAttribute('preload'),
        autoplay: node.hasAttribute('autoplay'),
        controls: node.hasAttribute('controls'),
        playsinline: node.hasAttribute('playsinline'),
    })))).toEqual([
        { preload: 'metadata', autoplay: false, controls: true, playsinline: true },
        { preload: 'metadata', autoplay: false, controls: true, playsinline: true },
        { preload: 'metadata', autoplay: false, controls: true, playsinline: true },
        { preload: 'metadata', autoplay: false, controls: true, playsinline: true },
    ]);
    // Existing files with unsupported codecs show the clear fallback with Open/Download links,
    // while the prose file link for `missing.mp4` stays clickable in the transcript.
    await (0, fixtures_js_1.expect)(players.first().locator('.video-fallback')).toBeVisible();
    await (0, fixtures_js_1.expect)(page.locator('#messages .file-link', { hasText: 'missing.mp4' })).toHaveCount(1);
});
(0, fixtures_js_1.test)('streamed math keeps an inert placeholder until the bundle lands, then hydrates in place', async ({ page, fleet }) => {
    let script = null, styles = null;
    await page.route('**/vendor/katex.min.js*', route => { script = route; });
    await page.route('**/vendor/katex.min.css*', route => { styles = route; });
    await fleet.select(fleet.self);
    await page.evaluate(() => {
        fixtureElement(document.getElementById('messages'), '#messages').replaceChildren();
        fixtureApp.features.streamingRenderer.render({ role: 'assistant', content: 'answer $x^2$' });
    });
    await (0, fixtures_js_1.expect)(page.locator('#messages .math-pending')).toHaveCount(1);
    await fixtures_js_1.expect.poll(() => !!script && !!styles).toBe(true);
    await (0, fixtures_js_1.requiredRoute)(styles).fulfill({ contentType: 'text/css', body: katexStyles });
    await (0, fixtures_js_1.requiredRoute)(script).fulfill({ contentType: 'text/javascript', body: katexScript });
    await (0, fixtures_js_1.expect)(page.locator('#messages .math-pending')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(page.locator('#messages .katex')).toHaveCount(1);
    // Continuing the stream after hydration must not reintroduce placeholders.
    await page.evaluate(() => fixtureApp.features.streamingRenderer.render({ role: 'assistant', content: 'answer $x^2$ plus more text' }));
    await (0, fixtures_js_1.expect)(page.locator('#messages .math-pending')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(page.locator('#messages .katex')).toHaveCount(1);
});
