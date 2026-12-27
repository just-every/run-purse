import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { createPortability } from '@runeditrun/rer/modules/portability';
import { exportArchive, importArchive } from '@runeditrun/rer/modules/portability/files';
import portability from '../scripts/installer/portability.mjs';
import { harness } from './purse-harness.mjs';
import { nativeWebContext } from './native-web-fixture.mjs';

const { chromium } = await import(process.env.PURSE_PLAYWRIGHT_MODULE || '@playwright/test');
const evidence = resolve(process.env.PURSE_EVIDENCE || '.cache/barcode-receiving');
await mkdir(evidence, { recursive: true });
const bundle = await build({
    stdin: {
        contents: "import {createRoot} from 'react-dom/client'; import {App} from './src/ui/app'; createRoot(document.getElementById('root')).render(<App/>);",
        resolveDir: process.cwd(), loader: 'tsx',
    },
    bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
});
const browser = await chromium.launch({ headless: true, executablePath: process.env.PURSE_CHROMIUM_EXECUTABLE_PATH || undefined });

async function saveCustomRequest(h, width, requester, draft) {
    const context = await nativeWebContext(browser, h, width, bundle.outputFiles[0].text, requester);
    try {
        const page = await context.newPage();
        await page.goto(h.origin + '/app?tab=Requests');
        await page.getByRole('button', { name: 'New purchase request', exact: true }).click();
        const form = page.getByRole('region', { name: 'New purchase request' });
        await form.getByLabel('Request title', { exact: true }).fill(draft.title);
        await form.getByLabel('Supplier', { exact: true }).selectOption(draft.supplier);
        await form.getByLabel('Need date', { exact: true }).fill(draft.needDate);
        await form.getByLabel('Location', { exact: true }).selectOption(draft.location);
        await form.getByLabel('Cost centre', { exact: true }).selectOption(draft.costCentre);
        await form.getByLabel('Supplier-supplied terms', { exact: true }).fill(draft.terms);
        await form.getByRole('button', { name: 'Add line', exact: true }).click();
        for (const [index, line] of draft.lines.entries()) {
            const row = form.locator('.line').nth(index);
            await row.getByLabel('Description', { exact: true }).fill(line.description);
            await row.getByLabel('Quantity', { exact: true }).fill(line.quantity);
            await row.getByLabel('Unit price', { exact: true }).fill((line.unitMinor / 100).toFixed(2));
            await row.getByLabel('Category', { exact: true }).fill(line.category);
            await row.getByLabel('Project', { exact: true }).selectOption(line.project);
            await row.getByLabel('Supplier part number', { exact: true }).fill(line.partNumber);
        }
        const response = page.waitForResponse(r => r.url().endsWith('/api/purse/command/request'));
        await form.getByRole('button', { name: 'Save request draft', exact: true }).click();
        const saved = await response;
        assert.equal(saved.status(), 200);
        return await saved.json();
    } finally {
        await context.close();
    }
}

async function checkArchive(h) {
    const archive = join(h.dir, 'barcode-receiving.rer');
    const storage = ({ db, originals }) => createPortability({ db, buckets: { ORIGINALS: originals }, policy: portability });
    const barcodeRows = async installation => {
        const { data } = await installation.state();
        return {
            receipts: data.receipt.filter(receipt => receipt.barcode).sort((a, b) => a.id.localeCompare(b.id)),
            audit: data.audit.filter(event => event.action === 'receipt' && event.barcode).sort((a, b) => a.id.localeCompare(b.id)),
        };
    };
    const original = await barcodeRows(h);
    assert.equal(original.receipts.length, 2);
    assert.equal(original.audit.length, 2);
    await exportArchive(await storage(h), archive, []);
    const restored = await harness();
    try {
        await importArchive(await storage(restored), archive, []);
        assert.deepEqual(await barcodeRows(restored), original, 'Restore preserves every field on scanned receipts and their audit entries');
    } finally {
        await restored.close();
    }
}

try {
    const h = await harness();
    try {
        await h.command('business', { name: 'Columbus dock', currencies: ['USD'], locations: ['Columbus'], costCentres: ['Facilities'], projects: ['Fitout'] });
        const requester = await h.member('requester@example.test', ['requester']);
        const approver = await h.member('approver@example.test', ['approver']);
        const buyer = await h.member('buyer@example.test', ['buyer']);
        const receiver = await h.member('receiver@example.test', ['receiver']);
        const supplier = await h.command('supplier', { name: 'Hartwell Supply', status: 'preferred', reason: 'Fixture supplier', contacts: [{ name: 'Sales', email: 'sales@example.test' }] }, buyer);
        await h.command('policy', { name: 'Facilities budget', currency: 'USD', category: '*', project: '*', approver: 'approver@example.test', limitMinor: 1000000, budgetMinor: 5000000 });
        const partNumber = '036000291452';
        const firstOrderBracketCode = '042100005264';
        const invalidBracketCode = '123456789013';
        const catalogue = await h.command('catalogue', { supplier: supplier.id, currency: 'USD', description: 'Shelving units', category: 'Equipment', project: 'Fitout', unitMinor: 2400, approved: true, partNumber }, buyer);
        for (const width of [1440, 390]) {
            // Exercise the frozen catalogue part number and the supplier part number on a free-entry line.
            const shelving = width === 1440 ? { catalogue: catalogue.id } : { description: 'Shelving units', unitMinor: 2400, category: 'Equipment', partNumber };
            const bracketCode = width === 1440 ? firstOrderBracketCode : invalidBracketCode;
            const secondShelvingLine = width === 1440 ? [{ description: 'Shelving for aisle 2', quantity: '1', unitMinor: 2400, category: 'Equipment', project: 'Fitout', partNumber }] : [];
            const draft = {
                title: 'Dock delivery ' + width, supplier: supplier.id, currency: 'USD', needDate: '2026-12-07',
                location: 'Columbus', costCentre: 'Facilities', terms: 'Net 30', lines: [
                    { description: 'Shelf brackets', quantity: '4', unitMinor: 1000, category: 'Equipment', project: 'Fitout', partNumber: bracketCode },
                    { ...shelving, quantity: '12', project: 'Fitout' },
                    ...secondShelvingLine,
                ],
            };
            const request = width === 1440 ? await h.command('request', draft, requester) : await saveCustomRequest(h, width, requester, draft);
            await h.command('submit', { id: request.id, revision: 1 }, requester);
            await h.command('decision', { id: request.id, revision: 1, decision: 'approved', reason: 'Approved fitout' }, approver);
            const order = await h.command('convert', { id: request.id, revision: 1 }, buyer);
            await h.command('issue', { id: order.id, revision: 1, reason: 'Issued to supplier' }, buyer);
            await h.command('receipt-rule', { order: order.id, version: 0, receiver: 'receiver@example.test', reason: 'Assigned to the dock' }, buyer);

            const context = await nativeWebContext(browser, h, width, bundle.outputFiles[0].text, receiver);
            try {
                const page = await context.newPage();
                await page.goto(h.origin + '/app?receipt=' + order.id);
                const panel = page.getByRole('region', { name: 'Barcode receiving' });
                const input = panel.getByLabel('UPC or GTIN', { exact: true });
                const confirm = panel.getByRole('button', { name: 'Confirm scanned receipt', exact: true });
                const scan = async code => {
                    await input.fill('');
                    await input.pressSequentially(code);
                    await input.press('Enter');
                };
                const state = async () => {
                    const { data } = await h.state(receiver);
                    return { po: data.order.find(row => row.id === order.id), receipts: data.receipt.filter(row => row.order === order.id) };
                };
                const [brackets, line] = order.lines;
                const barcode = width === 1440 ? '00' + partNumber : partNumber;
                // A code on another PO is still unmatched here.
                const unmatched = width === 1440 ? '012345678905' : firstOrderBracketCode;
                await scan(unmatched);
                await panel.getByRole('alert').filter({ hasText: 'No outstanding goods line on this PO matches the barcode.' }).waitFor();
                assert.equal(await confirm.count(), 0);
                const { po, receipts } = await state();
                assert.deepEqual(receipts, []);
                const command = { order: order.id, line: line.id, receiptVersion: po.receiptVersion, event: 'receive', barcode, quantity: '10', reason: 'Ten units arrived at the dock' };
                if (width === 390) {
                    // A numeric supplier SKU with the wrong check digit is not a UPC or GTIN.
                    await input.fill(invalidBracketCode);
                    await panel.getByRole('button', { name: 'Find PO line', exact: true }).click();
                    await panel.getByRole('alert').filter({ hasText: 'Enter a valid UPC-A or GTIN' }).waitFor();
                    assert.equal(await confirm.count(), 0);
                    const badCheckDigit = await h.command('receipt', { ...command, line: brackets.id, barcode: invalidBracketCode, quantity: '1' }, receiver, 400);
                    assert.match(badCheckDigit.error, /including the check digit/);
                }
                const badMatch = await h.command('receipt', { ...command, barcode: unmatched }, receiver, 409);
                assert.match(badMatch.error, /Barcode does not match the selected PO line/);
                await h.command('receipt', { ...command, line: brackets.id }, receiver, 409);
                await h.command('receipt', { ...command, receiptVersion: undefined }, receiver, 409);
                await h.command('receipt', command, requester, 403);
                await h.command('receipt', command, '', 401);
                assert.deepEqual((await state()).receipts, []);

                await scan(barcode);
                const matchingLine = panel.getByLabel('Matching PO line', { exact: true });
                if (width === 1440) {
                    assert.equal(await matchingLine.inputValue(), '', 'Multiple matching lines need an explicit choice');
                    assert.deepEqual(await matchingLine.locator('option').allTextContents(), ['Choose…', 'Shelving units · 12 outstanding', 'Shelving for aisle 2 · 1 outstanding']);
                    await matchingLine.selectOption(line.id);
                }
                assert.equal(await matchingLine.inputValue(), line.id);
                assert.equal(await matchingLine.locator('option:checked').textContent(), 'Shelving units · 12 outstanding');
                assert.deepEqual((await state()).receipts, [], 'Scanning a match awaits confirmation');
                await panel.getByLabel('Received quantity', { exact: true }).fill('10');
                await panel.getByLabel('Receipt reason', { exact: true }).fill(command.reason);
                const response = page.waitForResponse(r => r.url().endsWith('/api/purse/command/receipt'));
                await confirm.click();
                assert.equal((await response).status(), 200);
                await page.getByText('Barcode ' + barcode, { exact: false }).waitFor();
                const saved = await state();
                assert.equal(saved.receipts.length, 1);
                assert.equal(saved.receipts[0].barcode, barcode);
                assert.equal(saved.receipts[0].line, line.id);
                assert.equal(saved.receipts[0].quantity, '10');
                const position = saved.po.positions.find(row => row.line === line.id);
                assert.equal(position.accepted, 10000);
                assert.equal(position.outstanding, 2000);
                assert.equal(saved.po.positions.find(row => row.line === brackets.id).outstanding, 4000);

                await scan(barcode);
                assert.ok((await matchingLine.locator('option').allTextContents()).includes('Shelving units · 2 outstanding'));
                await h.command('receipt', { ...command, quantity: '1' }, receiver, 409);
                await h.command('receipt', { ...command, receiptVersion: saved.po.receiptVersion, quantity: '3' }, receiver, 409);
                assert.deepEqual((await state()).receipts, saved.receipts);
                assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
                await page.screenshot({ path: join(evidence, `MOBILE-002-barcode-receiving-${width}.png`), fullPage: true });

                // The dock loses the reply after saving one of four brackets. An identical
                // later delivery is new work, even on the same line, day and shift.
                const submit = page.getByRole('button', { name: 'Record receiving event', exact: true });
                const form = page.locator('form').filter({ has: submit });
                const enterTray = async () => {
                    await form.getByLabel('PO line').selectOption(brackets.id);
                    await form.getByLabel('Event', { exact: true }).selectOption('receive');
                    await form.getByLabel('Quantity', { exact: true }).fill('1');
                    await form.getByLabel('Reason or service milestone').fill('Dock tray');
                };
                const endpoint = h.origin + '/api/purse/command/receipt';
                const record = async () => {
                    const reply = page.waitForResponse(r => r.url() === endpoint);
                    await submit.click();
                    const response = await reply;
                    assert.equal(response.status(), 200);
                    return response.json();
                };
                await enterTray();
                assert.equal(await form.locator('option[value="return"]').count(), 0, 'No brackets have been accepted yet');
                await page.route(endpoint, async route => {
                    await route.fetch();
                    await route.abort();
                }, { times: 1 });
                await submit.click();
                await form.getByRole('alert').filter({ hasText: 'Retry the same entry unchanged' }).waitFor();
                const interrupted = await state();
                const first = interrupted.receipts.find(r => r.line === brackets.id);
                assert.equal(first.q, 1000);
                const retry = await record();
                assert.equal(retry.id, first.id);
                assert.equal(retry.replayed, true);
                await h.command('receipt', {
                    order: order.id, line: brackets.id, event: 'receive', quantity: '2', reason: first.reason,
                    attempt: first.receiptAttempt, receiptVersion: interrupted.po.receiptVersion,
                }, receiver, 409);
                assert.deepEqual((await state()).receipts, interrupted.receipts);
                const confirmation = page.getByRole('status').filter({ hasText: 'Already recorded' });
                await confirmation.waitFor();
                assert.ok((await confirmation.innerText()).includes(first.id.slice(0, 8)));
                assert.equal(await form.getByLabel('Quantity', { exact: true }).inputValue(), '');
                await enterTray();
                const later = await record();
                assert.notEqual(later.id, first.id);
                await page.locator('#receipt-' + later.id).waitFor();
                for (const row of [first, later]) {
                    const entry = await page.locator('#receipt-' + row.id).innerText();
                    assert.match(entry, /Shelf brackets/);
                    assert.ok(entry.includes(row.id.slice(0, 8)), 'The handoff distinguishes otherwise identical trays');
                }
                // The buyer is still looking at the balance after only the first tray.
                await h.command('close-order', {
                    id: order.id, version: 0, line: brackets.id, receiptVersion: interrupted.po.receiptVersion,
                    reason: 'Close the shortfall from the first count',
                }, buyer, 409);
                const delivered = await state();
                assert.equal(delivered.receipts.filter(r => r.line === brackets.id).length, 2);
                assert.equal(delivered.po.positions.find(p => p.line === brackets.id).outstanding, 2000);
                assert.equal(delivered.po.positions.find(p => p.line === line.id).outstanding, 2000);
                assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
            } finally {
                await context.close();
            }
        }
        await checkArchive(h);
        console.log('MOBILE-002 web barcode receiving passed at 1440 and 390 pixels');
    } finally {
        await h.close();
    }
} finally {
    await browser.close();
}
