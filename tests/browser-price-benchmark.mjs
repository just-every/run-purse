import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { nativeWebContext } from './native-web-fixture.mjs';
import { harness } from './purse-harness.mjs';

const bundle = await build({
    stdin: { contents: "import {createRoot} from 'react-dom/client'; import {App} from './src/ui/app'; createRoot(document.getElementById('root')).render(<App/>);",
        resolveDir: process.cwd(), loader: 'tsx' },
    bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
});
const browser = await chromium.launch({ headless: true, executablePath: process.env.PURSE_CHROMIUM_EXECUTABLE_PATH });
const h = await harness();
try {
    const cmd = h.command;
    await cmd('business', { name: 'Benchmark workshop', currencies: ['USD'], locations: ['Denver'], costCentres: ['Operations'], projects: ['Safety'] });
    const buyer = await h.member('buyer@example.test', ['buyer']);
    const approver = await h.member('approver@example.test', ['approver']);
    const supplier = await cmd('supplier', { name: 'Bench Supply', status: 'active', reason: 'Reviewed supplier' });
    await cmd('policy', { name: 'Equipment policy', category: 'Equipment', project: '*', currency: 'USD', approver: 'approver@example.test', limitMinor: 100000, budgetMinor: 1000000 });
    const request = (title, prices) => cmd('request', { title, supplier: supplier.id, currency: 'USD', location: 'Denver', costCentre: 'Operations',
        needDate: '2026-12-15', terms: 'Net 30', lines: prices.map((unitMinor, index) => ({ description: 'Safety kit', partNumber: 'KIT-1',
            unit: 'kit', quantity: index ? '1' : '10', unitMinor, category: 'Equipment', project: 'Safety' })) });
    const old = await request('Earlier purchase', [8500]);
    await cmd('submit', { id: old.id, revision: 1 });
    await cmd('decision', { id: old.id, revision: 1, decision: 'approved', reason: 'Reviewed' }, approver);
    const prepared = await cmd('convert', { id: old.id, revision: 1 });
    const order = await cmd('issue', { id: prepared.id, revision: 1, reason: 'Issued' });
    const current = await request('New supplier offer', [10000, 9300]);
    const quote = await cmd('quote', { request: current.id, revision: 1, supplier: supplier.id, currency: 'USD', source: 'Quoted lots',
        freightMinor: 0, taxMinor: 0, lines: current.lines });
    const open = (width, session) => nativeWebContext(browser, h, width, bundle.outputFiles[0].text, session);

    const owner = await open(1440, h.owner);
    const settings = await owner.newPage();
    await settings.goto(h.origin + '/app?tab=Settings');
    const controls = settings.getByRole('region', { name: 'Agent controls', exact: true });
    await controls.getByLabel('Native agent').selectOption('AGENT-009');
    await controls.getByLabel('Agent purchase type').fill('Equipment');
    await controls.getByLabel('Agent state').selectOption('yes');
    await controls.getByLabel('Agent control reason').fill('Allow comparison of buyer-visible prices');
    const saved = settings.waitForResponse(response => response.url().endsWith('/command/agent-policy'));
    await controls.getByRole('button', { name: 'Save agent controls' }).click();
    assert.equal((await saved).status(), 200);
    await owner.close();

    for (const width of [1440, 390]) {
        const context = await open(width, buyer), page = await context.newPage();
        await page.goto(h.origin + '/app?tab=Preparation');
        const benchmark = page.getByRole('region', { name: 'Price benchmark and negotiation brief' });
        const select = benchmark.getByLabel('Quoted request line');
        await select.waitFor();
        assert.equal(await select.locator('option').count(), 3, 'Each quoted lot binds to exactly one request line');
        await select.selectOption(JSON.stringify([current.lines[0].id, quote.id, quote.lines[0].id]));
        const drafted = page.waitForResponse(response => response.url().endsWith('/command/price-benchmark-run'));
        await benchmark.getByRole('button', { name: 'Draft negotiation brief' }).click();
        const response = await drafted;
        assert.equal(response.status(), 200);
        assert.equal((await response.json()).brief.targetUnitMinor, 8500);
        const po = benchmark.getByRole('link', { name: 'PO ' + order.number, exact: true }).first();
        await po.waitFor();
        assert.equal(await po.getAttribute('href'), '/api/purse/download/order/' + order.id);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        await benchmark.getByRole('link', { name: /^Selected quote / }).first().click();
        const citation = page.getByRole('region', { name: 'Cited quote line' });
        await citation.getByText('$100.00 per kit · quoted quantity 10', { exact: true }).waitFor();
        await citation.getByText('Source: Quoted lots', { exact: true }).waitFor();
        await context.close();
        console.log(`AGENT-009 Settings, buyer brief and exact quote citation passed at ${width}px`);
    }
} finally {
    await h.close();
    await browser.close();
}
