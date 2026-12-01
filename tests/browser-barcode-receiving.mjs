import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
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
        const catalogue = await h.command('catalogue', { supplier: supplier.id, currency: 'USD', description: 'Shelving units', category: 'Equipment', project: 'Fitout', unitMinor: 2400, approved: true, partNumber }, buyer);
        for (const width of [1440, 390]) {
            // Exercise the frozen catalogue part number and the supplier part number on a free-entry line.
            const shelving = width === 1440 ? { catalogue: catalogue.id } : { description: 'Shelving units', unitMinor: 2400, category: 'Equipment', partNumber };
            const bracketCode = width === 1440 ? firstOrderBracketCode : '123456789012';
            const secondShelvingLine = width === 1440 ? [{ description: 'Shelving for aisle 2', quantity: '1', unitMinor: 2400, category: 'Equipment', project: 'Fitout', partNumber }] : [];
            const request = await h.command('request', {
                title: 'Dock delivery ' + width, supplier: supplier.id, currency: 'USD', needDate: '2026-12-07',
                location: 'Columbus', costCentre: 'Facilities', terms: 'Net 30', lines: [
                    { description: 'Shelf brackets', quantity: '4', unitMinor: 1000, category: 'Equipment', project: 'Fitout', partNumber: bracketCode },
                    { ...shelving, quantity: '12', project: 'Fitout' },
                    ...secondShelvingLine,
                ],
            }, requester);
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
                const badMatch = await h.command('receipt', { ...command, barcode: unmatched }, receiver, 409);
                assert.match(badMatch.error, /Barcode does not match the selected PO line/);
                await h.command('receipt', { ...command, line: brackets.id }, receiver, 409);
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
            } finally {
                await context.close();
            }
        }
        console.log('MOBILE-002 web barcode receiving passed at 1440 and 390 pixels');
    } finally {
        await h.close();
    }
} finally {
    await browser.close();
}
