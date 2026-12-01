import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { createPortability } from '@runeditrun/rer/modules/portability';
import { exportArchive, importArchive } from '@runeditrun/rer/modules/portability/files';
import portability from '../scripts/installer/portability.mjs';
import { nativeWebContext } from './native-web-fixture.mjs';
import { pantryPeer } from './pantry-fixture.mjs';
import { harness } from './purse-harness.mjs';
import { supplierCreditsFixture } from './supplier-credits-fixture.mjs';

let creditWrites = 0, allocationWrites = 0, lost = false, hideAccount = false;
const peer = await pantryPeer({
    async afterResponse(request, response) {
        const path = new URL(request.url).pathname;
        if (hideAccount && path.endsWith('/state') && response.ok) {
            const state = await response.json();
            return Response.json({ ...state, accounts: [] });
        }
        if (request.method !== 'POST') return response;
        if (path.endsWith('/allocations')) allocationWrites++;
        if (!path.endsWith('/vendor-credits')) return response;
        creditWrites++;
        if (lost || !response.ok) return response;
        // Pantry committed the credit and its first allocation. Drop its response at the edge.
        await response.arrayBuffer();
        lost = true;
        return Response.error();
    },
});
let browser;
try {
    const { h, ready, call, command } = peer;
    const f = await supplierCreditsFixture(h);
    const cmd = h.command;
    const rma = await cmd('rma-prepare', { receipt: f.returned.id, reason: 'Returned three damaged units' }, f.buyer);
    const credit = await cmd('supplier-credit-capture', f.capture(rma), f.ap);
    await call('/connection', { origin: ready.origin, currency: 'USD', token: ready.token, generation: 0, confirmed: true });
    const billAmount = async invoice => (await h.state()).data.cashRequirements.bills.find(row => row.invoice === invoice.id)?.amountMinor;
    const postBill = async invoice => {
        const payable = (await h.state()).data.payable.find(row => row.invoice === invoice.id);
        const input = { invoice: invoice.id, payableVersion: payable.version, accountId: ready.accountId };
        const { plan } = await call('/preview', input);
        return (await call('/sync', { ...input, fingerprint: plan.fingerprint, confirmed: true, reason: 'Approved gross bill posting' })).sync;
    };
    assert.equal(await billAmount(f.invoice), 100000);
    const reviewed = await cmd('supplier-credit-review', f.review(credit), f.ap);
    const app = await cmd('supplier-credit-apply', await f.application(reviewed, f.invoice, 20000), f.ap);
    const input = { application: app.id, accountId: ready.accountId };
    for (const path of ['/credits/preview', '/credits/sync']) {
        await call(path, input, '', 401);
        await call(path, input, f.ap, 403);
    }
    await call('/credits/preview', input, h.owner, 409);
    const bill = await postBill(f.invoice);
    assert.equal(bill.returned.openMinor, 100000, 'The original bill posts at gross');
    assert.equal(await billAmount(f.invoice), 80000, 'The local allocation still reduces planned cash once');
    await call('/credits/preview', { ...input, accountId: 'unknown-account' }, h.owner, 409);
    const { plan, generation, vendorName } = await call('/credits/preview', input);
    assert.ok(vendorName);
    const posting = { ...input, generation, fingerprint: plan.fingerprint, confirmed: true, reason: 'Owner reviewed credit and exact account' };
    await call('/credits/sync', { ...posting, confirmed: false }, h.owner, 400);
    await call('/credits/sync', { ...posting, fingerprint: 'stale' }, h.owner, 409);
    hideAccount = true;
    const refused = await call('/credits/sync', posting, h.owner, 409);
    assert.match(refused.error, /active Pantry expense or asset account/);
    assert.equal((await h.state()).data.supplierCreditApplication.find(row => row.id === app.id).pantry, undefined);
    hideAccount = false;
    assert.equal(creditWrites, 0);

    const bundle = await build({
        stdin: { contents: "import {createRoot} from 'react-dom/client'; import {App} from './src/ui/app'; createRoot(document.getElementById('root')).render(<App/>);",
            resolveDir: process.cwd(), loader: 'tsx' },
        bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic',
        define: { 'process.env.NODE_ENV': '"production"' },
    });
    browser = await chromium.launch({ headless: true, ...(process.env.PURSE_CHROMIUM_EXECUTABLE_PATH
        ? { executablePath: process.env.PURSE_CHROMIUM_EXECUTABLE_PATH } : {}) });
    const context = await nativeWebContext(browser, h, 390, bundle.outputFiles[0].text);
    const page = await context.newPage();
    await page.goto(h.origin + '/app?tab=Orders&receipt=' + f.order.id);
    const panel = page.getByRole('region', { name: 'Credit memo ' + credit.reference, exact: true });
    await panel.getByText('Send credit to Pantry', { exact: true }).click();
    await panel.getByRole('button', { name: 'Load Pantry credit accounts', exact: true }).click();
    await panel.getByLabel('Original Pantry expense or asset account').selectOption(ready.accountId);
    await panel.getByRole('button', { name: 'Review Pantry credit', exact: true }).click();
    await panel.getByText('Apply $200.00 to ' + f.invoice.reference, { exact: false }).waitFor();
    await panel.getByText('Vendor ' + vendorName, { exact: false }).waitFor();
    await panel.getByLabel('Credit posting approval reason').fill(posting.reason);
    await panel.getByRole('checkbox', { name: /exact credit/ }).check();
    const submit = () => panel.getByRole('button', { name: 'Approve and send Pantry credit', exact: true }).click();
    const response = () => page.waitForResponse(r => r.url().endsWith('/pantry/credits/sync'));
    const first = response();
    await submit();
    assert.equal((await first).status(), 502);
    await panel.getByRole('alert').waitFor();
    assert.equal(lost, true);
    const afterLoss = await command('snapshot');
    assert.equal(afterLoss.vendorCredits.length, 1);
    assert.equal(afterLoss.bills.find(row => row.id === bill.externalId).open_cents, 80000);
    assert.equal((await h.state()).data.supplierCreditApplication.find(row => row.id === app.id).pantry.status, 'held');
    // An independent payment refresh can observe the credit before its own retry.
    await call('/refresh', { invoice: f.invoice.id });
    assert.equal(await billAmount(f.invoice), 80000, 'Readback cannot net the same credit twice');

    await page.reload();
    await panel.getByText('Send credit to Pantry', { exact: true }).click();
    await panel.getByRole('button', { name: 'Load Pantry credit accounts', exact: true }).click();
    await panel.getByText('Retained Pantry account', { exact: false }).waitFor();
    await panel.getByRole('button', { name: 'Review Pantry credit', exact: true }).click();
    await panel.getByLabel('Credit posting approval reason').fill(posting.reason);
    await panel.getByRole('checkbox', { name: /exact credit/ }).check();
    const retry = response();
    await submit();
    assert.equal((await retry).status(), 200);
    const synced = (await (await retry).json()).sync;
    await panel.getByText('Applied in Pantry', { exact: false }).waitFor();
    assert.equal(await panel.getByRole('link', { name: 'Open Pantry bill' }).getAttribute('href'), bill.url);
    assert.equal(synced.externalId, afterLoss.vendorCredits[0].id);
    assert.equal(synced.externalAllocationId, afterLoss.vendorCredits[0].allocations[0].id);
    assert.equal(creditWrites, 1, 'Retry adopts the exact Pantry credit and allocation by readback');
    assert.deepEqual(await call('/credits/sync', posting), { sync: synced }, 'Completed transport replays locally');
    assert.equal(await billAmount(f.invoice), 80000);
    assert.equal((await h.state()).data.invoice.find(row => row.id === f.invoice.id).pantry.paidMinor, 0);

    const { invoice: secondInvoice } = await f.bill(await f.purchase('USD', f.supplier, false, 120000), 'synthetic-purse-6248', 120000);
    const terms = await cmd('payable-terms', { invoice: secondInvoice.id, version: 0, invoiceDate: '2026-10-25', term: 'Net 30', reason: 'Reviewed later bill' }, f.ap);
    await cmd('approve-payable', { invoice: secondInvoice.id, version: terms.version, reason: 'Approved later bill' }, f.ap);
    const secondBill = await postBill(secondInvoice);
    const remaining = await cmd('supplier-credit-apply', await f.application(reviewed, secondInvoice, 10000), f.ap);
    const secondInput = { application: remaining.id, accountId: ready.accountId };
    const secondPreview = await call('/credits/preview', secondInput);
    const second = (await call('/credits/sync', { ...secondInput, generation: secondPreview.generation,
        fingerprint: secondPreview.plan.fingerprint, confirmed: true, reason: 'Apply the remaining reviewed balance' })).sync;
    assert.equal(second.externalId, synced.externalId);
    assert.equal(allocationWrites, 1);
    const afterRetry = await command('snapshot');
    assert.equal(afterRetry.vendorCredits.length, 1);
    assert.equal(afterRetry.vendorCredits[0].allocations.length, 2);
    assert.equal(afterRetry.vendorCredits[0].unallocated_cents, 0);
    assert.equal(afterRetry.bills.find(row => row.id === bill.externalId).open_cents, 80000);
    assert.equal(afterRetry.bills.find(row => row.id === secondBill.externalId).open_cents, 110000);
    assert.equal(await billAmount(secondInvoice), 110000);
    assert.equal((await h.state()).data.supplierCreditBalances.find(row => row.supplier === f.supplier.id).balanceMinor, 190000);

    const original = '/api/purse/download/attachment/' + credit.attachment;
    const events = (await h.send('/api/purse/audit?subject=' + credit.id, undefined, h.owner)).value.events;
    assert.equal(events.filter(e => e.action === 'pantry-credit-attempt').length, 3);
    assert.ok(events.some(e => e.action === 'pantry-credit-result' && e.outcome === 'held' && e.application === app.id));
    const success = events.find(e => e.action === 'pantry-credit-result' && e.outcome === 'synced' && e.application === app.id);
    assert.ok(success.actor);
    assert.deepEqual([success.record, success.sourceHash, success.externalId, success.externalAllocationId, success.evidence.creditOriginalUrl],
        [credit.id, credit.document.sha256, synced.externalId, synced.externalAllocationId, original]);
    const download = await h.mf.dispatchFetch(h.origin + success.evidence.creditOriginalUrl, { headers: { cookie: h.owner } });
    assert.equal(download.status, 200);
    assert.equal(Buffer.from(await download.arrayBuffer()).toString('base64'), f.document.base64);
    const csv = (await h.send('/api/purse/audit.csv?subject=' + credit.id, undefined, h.owner)).value;
    assert.ok(csv.includes(original) && csv.includes(synced.externalAllocationId) && !csv.includes(ready.token));

    const directory = await mkdtemp('.cache/pantry-credit-');
    let restored;
    try {
        const archive = join(directory, 'installation.rer');
        const storage = app => createPortability({ db: app.db, buckets: { ORIGINALS: app.originals }, policy: portability });
        const applications = async db => (await db.prepare("SELECT value FROM p_records WHERE kind='supplierCreditApplication' ORDER BY id").all())
            .results.map(row => JSON.parse(row.value));
        await exportArchive(await storage(h), archive, []);
        restored = await harness();
        await importArchive(await storage(restored), archive, []);
        assert.deepEqual(await applications(restored.db), await applications(h.db));
        assert.equal((await restored.db.prepare('SELECT COUNT(*) n FROM p_pantry_credentials').first()).n, 0);
        const restoredAudit = (await restored.send('/api/purse/audit?subject=' + credit.id, undefined, restored.owner)).value.events;
        assert.deepEqual(restoredAudit.find(row => row.id === success.id), success);
    } finally {
        try { await restored?.close(); } finally { await rm(directory, { recursive: true, force: true }); }
    }
    console.log('Pantry credit response-loss, retry, cash and audit passed against ' + ready.head);
} finally {
    try { await browser?.close(); } finally { await peer.close(); }
}
