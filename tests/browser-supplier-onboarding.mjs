import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { build } from 'esbuild';
import { join } from 'node:path';
import { createPortability } from '@runeditrun/rer/modules/portability';
import { exportArchive, importArchive } from '@runeditrun/rer/modules/portability/files';
import portability from '../scripts/installer/portability.mjs';
import { nativeWebContext } from './native-web-fixture.mjs';
import { harness } from './purse-harness.mjs';
import { supplierProposalsFixture, proposalEmail } from './supplier-proposals-fixture.mjs';
import { validatePurchasingArchive } from '../scripts/installer/restore-validation.mjs';

const { chromium } = await import(process.env.PURSE_PLAYWRIGHT_MODULE || '@playwright/test');
const bundle = await build({
    stdin: { contents: "import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./src/ui/app';createRoot(document.getElementById('root')).render(<App/>);",
        resolveDir: process.cwd(), loader: 'tsx' },
    bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
});
const f = await supplierProposalsFixture({ protectedKey: randomBytes(32).toString('hex') });
const { h } = f;
let browser, restored;
try {
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'],
        ...(process.env.PURSE_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PURSE_CHROMIUM_EXECUTABLE_PATH } : {}) });
    const proposal = await f.propose();
    const request = await h.command('request', f.requestInput(proposal.id), f.requester);
    await f.approve(request);
    const invitePath = '/api/purse/supplier-onboarding-invite';
    assert.equal((await h.send(invitePath, { id: proposal.id })).status, 401);
    assert.equal((await h.send(invitePath, { id: proposal.id }, f.requester)).status, 403);
    const beforeInvitation = (await h.send(invitePath, { id: proposal.id }, f.buyer)).value;
    assert.equal(new URL(beforeInvitation.url).origin, h.origin);
    const purchaser = await nativeWebContext(browser, h, 1440, bundle.outputFiles[0].text, f.buyer);
    const buyerPage = await purchaser.newPage();
    await buyerPage.goto(h.origin + '/app?tab=Suppliers');
    const review = buyerPage.getByRole('region', { name: 'Supplier onboarding for ' + proposal.name, exact: true });
    const inviteResponse = buyerPage.waitForResponse(response => response.url().endsWith(invitePath));
    await review.getByRole('button', { name: 'Replace onboarding link' }).click();
    assert.equal((await inviteResponse).status(), 200);
    const linkField = review.getByRole('textbox', { name: 'Supplier onboarding link' });
    await linkField.waitFor();
    const url = await linkField.inputValue();
    assert.ok(url !== beforeInvitation.url);
    const unauthenticated = await browser.newContext({ viewport: { width: 390, height: 900 } });
    assert.deepEqual(await unauthenticated.cookies(), []);
    const supplier = await unauthenticated.newPage();
    assert.equal((await unauthenticated.request.get(beforeInvitation.url)).status(), 410, 'Reissuing revokes the previous link');
    const expiring = await f.propose(6870);
    const expired = (await h.send(invitePath, { id: expiring.id }, f.buyer)).value;
    await h.db.prepare('UPDATE p_supplier_onboarding_links SET expires_at=? WHERE proposal=?').bind(Date.now() - 1, expiring.id).run();
    assert.equal((await unauthenticated.request.get(expired.url)).status(), 410);
    assert.equal((await unauthenticated.request.post(expired.url, { headers: { origin: h.origin } })).status(), 410);
    const opened = await supplier.goto(url);
    assert.equal(opened.status(), 200);
    assert.equal(opened.headers()['cache-control'], 'no-store');
    assert.equal(opened.headers()['referrer-policy'], 'strict-origin');
    assert.equal(await supplier.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const tin = '991228431', legalName = 'Synthetic Catering Legal LLC', contactEmail = proposalEmail(6879);
    const insurance = Buffer.from('%PDF-1.4\nSynthetic certificate of insurance\n%%EOF\n');
    const upload = { name: 'synthetic-coi.pdf', mimeType: 'application/pdf', buffer: insurance };
    const certification = 'Under penalties of perjury';
    const fields = {
        name: legalName, entityType: 'LLC', address: '10 Synthetic Avenue, Denver, CO 80000',
        contactName: 'Synthetic Supplier Contact', contactEmail, remitTo: 'PO Box 15, Denver, CO 80000',
        paymentTerms: 'Net 30', tin, classification: 'LLC (partnership)', backupWithholding: 'I am not subject to backup withholding',
        signer: 'Synthetic Supplier Signer', insuranceExpiry: '2099-01-10', certified: 'yes',
    };
    const submit = (data, headers = { origin: h.origin }) => unauthenticated.request.post(url, { multipart: { ...data, insurance: upload }, headers });
    assert.equal((await submit(fields, { origin: 'https://unrelated.example.test' })).status(), 403);
    const invalid = await submit({ ...fields, certified: '' });
    assert.equal(invalid.status(), 400);
    assert.ok(!(await invalid.text()).includes(tin));
    const unavailable = await submit({ ...fields, bankRouting: '123456780' });
    assert.equal(unavailable.status(), 400, 'The W-9 form accepts only its defined fields');
    assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM p_supplier_protected').first()).n, 0);
    for (const [field, value] of Object.entries(fields)) {
        const input = supplier.locator('[name="' + field + '"]');
        if (field === 'certified') await supplier.getByRole('checkbox', { name: new RegExp(certification) }).check();
        else if (['classification', 'backupWithholding'].includes(field)) await input.selectOption(value);
        else await input.fill(value);
    }
    await supplier.getByLabel('Certificate of insurance', { exact: true }).setInputFiles(upload);
    await supplier.getByRole('button', { name: 'Sign and submit for review' }).click();
    await supplier.getByRole('heading', { name: 'Onboarding submitted' }).waitFor();
    assert.ok(!(await supplier.content()).includes(tin));
    assert.equal((await unauthenticated.request.get(url)).status(), 410);
    assert.equal((await submit(fields)).status(), 410, 'The same link cannot create another submission');
    const protectedRows = (await h.db.prepare('SELECT field,ciphertext FROM p_supplier_protected WHERE supplier=?').bind(proposal.id).all()).results;
    assert.deepEqual(protectedRows.map(row => row.field), ['tin']);
    assert.ok(protectedRows[0].ciphertext && !protectedRows[0].ciphertext.includes(tin));
    const buyerState = (await h.state(f.buyer)).data;
    const entry = buyerState.supplierOnboarding.find(item => item.id === proposal.id);
    assert.equal(entry.onboarding.business.name, legalName);
    assert.ok(!JSON.stringify(buyerState).includes(tin));
    const requestState = (await h.state(f.requester)).data;
    assert.equal(requestState.supplierOnboarding.length, 0);
    assert.ok(!JSON.stringify(requestState).includes(contactEmail));
    assert.ok(!JSON.stringify(requestState).includes(entry.onboarding.insurance));
    await buyerPage.reload();
    const w9Link = review.getByRole('link', { name: 'Download signed W-9' });
    const insuranceLink = review.getByRole('link', { name: 'Download certificate of insurance' });
    for (const [link, attachment] of [[w9Link, entry.onboarding.w9], [insuranceLink, entry.onboarding.insurance]]) {
        const path = await link.getAttribute('href');
        assert.ok(path.endsWith('/' + attachment));
        const downloaded = await purchaser.request.get(h.origin + path);
        assert.equal(downloaded.status(), 200);
        assert.equal(downloaded.headers()['cache-control'], 'no-store');
        if (attachment === entry.onboarding.insurance) assert.deepEqual(await downloaded.body(), insurance);
        else {
            const signed = await downloaded.json();
            assert.equal(signed.signer, fields.signer);
            assert.match(signed.certification, new RegExp(certification));
            assert.equal(signed.classification, fields.classification);
            assert.equal(signed.backupWithholding, fields.backupWithholding);
            assert.ok(!JSON.stringify(signed).includes(tin));
        }
        assert.equal((await unauthenticated.request.get(h.origin + path)).status(), 401);
        assert.equal((await h.send(path, undefined, f.requester)).status, 403);
        assert.equal((await h.send(path, undefined, h.owner)).status, 200);
    }
    async function assertHolds() {
        const result = await h.command('convert', { id: request.id, revision: 1, issue: true }, f.buyer, 409);
        assert.match(result.error, /Supplier pending vendor approval/);
        const forged = await h.command('supplier', { id: proposal.id, name: legalName, status: 'active', reason: 'Attempt activation' }, h.owner, 409);
        assert.match(forged.error, /verified-bank prerequisites/);
        const protectedState = await h.send('/api/purse/supplier-protected/' + proposal.id, undefined, h.owner);
        assert.equal(protectedState.value.masks.tin, '••••' + tin.slice(-4));
        assert.equal(protectedState.value.bankStatus, 'Not recorded');
        const state = (await h.state()).data;
        assert.equal(state.request.find(row => row.id === request.id).status, 'approved');
        assert.equal(state.totals.USD, 90000);
        assert.equal(state.order.length, 0);
    }
    await assertHolds();
    const reviewInput = { id: entry.id, version: entry.version, basis: entry.basis, insuranceExpiry: fields.insuranceExpiry, reason: 'Reviewed synthetic evidence', confirm: true };
    const track = { supplier: entry.id, version: 0, type: 'w9', required: false, expires: '',
        attachment: entry.onboarding.w9, reminderDays: [] };
    await h.command('supplier-document', track, f.buyer, 409);
    await h.command('supplier-onboarding-review', reviewInput, '', 401);
    await h.command('supplier-onboarding-review', reviewInput, f.requester, 403);
    await h.command('supplier-onboarding-review', { ...reviewInput, basis: 'stale' }, f.buyer, 409);
    await h.command('supplier', { name: legalName, status: 'active', reason: 'Existing supplier entered during onboarding review' });
    await h.command('supplier-onboarding-review', reviewInput, f.buyer, 409);
    await buyerPage.reload();
    await review.getByText('Possible duplicate suppliers').waitFor();
    await review.getByLabel('Onboarding review reason').fill(reviewInput.reason);
    await review.getByRole('checkbox').check();
    const reviewResponse = buyerPage.waitForResponse(response => response.url().endsWith('/command/supplier-onboarding-review'));
    await review.getByRole('button', { name: 'Record onboarding review' }).click();
    assert.equal((await reviewResponse).status(), 200);
    await review.getByText('Evidence reviewed', { exact: false }).waitFor();
    await assertHolds();
    const reviewed = (await h.state()).data;
    const w9Document = reviewed.supplierDocument.find(document => document.supplier === proposal.id && document.type === 'w9');
    assert.equal(reviewed.supplierDocument.find(document => document.supplier === proposal.id && document.type === 'insurance').required, true);
    assert.ok(reviewed.supplierTax.find(row => row.supplier === proposal.id).evidence.some(file => file.attachment === entry.onboarding.w9));
    await h.command('supplier-document', track, f.buyer, 409);
    const refresh = await h.send('/api/purse/supplier-document-refresh', { id: w9Document.id }, f.buyer);
    assert.equal(refresh.status, 200);
    const refreshed = await unauthenticated.request.post(refresh.value.reminders[0].refreshUrl, {
        multipart: { file: { name: 'refreshed-w9.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic W-9 replacement') } },
        headers: { origin: h.origin },
    });
    assert.equal(refreshed.status(), 200);
    const pending = (await h.state()).data.supplierDocumentSubmission.find(file => file.document === w9Document.id);
    const replacement = { id: w9Document.id, version: w9Document.version, attachment: pending.attachment, expires: '' };
    await h.command('review-supplier-document', replacement, f.buyer, 409);
    await h.command('review-supplier-document', { ...replacement, submission: pending.id }, f.buyer);

    const audits = (await h.state()).data.audit.filter(row => row.action === 'supplier-onboarding-refused' && row.record === proposal.id);
    assert.deepEqual(audits.map(row => row.status).sort(), [400, 400, 403, 410]);
    assert.ok(!JSON.stringify(audits).includes(tin));
    const auditorEmail = proposalEmail(6878);
    const scopedAuditor = await h.member(auditorEmail, ['buyer']);
    await h.command('member', { email: auditorEmail, name: 'Buyer with scoped audit access',
        grants: [{ role: 'buyer', scope: {} }, { role: 'auditor', scope: { locations: ['Denver'] } }] });
    const onboardingAudit = '/api/purse/audit?subject=' + proposal.id + '&action=attachment';
    const scopedAudit = await h.send(onboardingAudit, undefined, scopedAuditor);
    assert.equal(scopedAudit.status, 200);
    assert.deepEqual(scopedAudit.value.events, [], 'Unrestricted buyer access cannot widen a separate scoped audit grant');
    assert.ok((await h.send(onboardingAudit, undefined, h.owner)).value.events.some(row => row.attachment === entry.onboarding.w9));
    const stillLive = (await h.send(invitePath, { id: expiring.id }, f.buyer)).value;
    const livePath = new URL(stillLive.url).pathname;
    assert.equal((await h.send(livePath)).status, 200);
    const originalRows = await f.snapshot();
    assert.equal(validatePurchasingArchive(originalRows), true);
    const archive = await createPortability({ db: h.db, buckets: { ORIGINALS: h.originals }, policy: portability });
    const archivePath = join(h.dir, 'onboarding.rer');
    const receipt = await exportArchive(archive, archivePath, []);
    assert.ok(receipt.exclusions.tables.includes('p_supplier_onboarding_links'));
    assert.ok(receipt.exclusions.tables.includes('p_supplier_protected'));
    restored = await harness({ empty: true });
    await importArchive(await createPortability({ db: restored.db, buckets: { ORIGINALS: restored.originals }, policy: portability }), archivePath, []);
    assert.equal((await restored.send(livePath)).status, 410, 'A live link is scoped to its issuing installation');
    assert.equal((await restored.db.prepare('SELECT COUNT(*) AS n FROM p_supplier_protected').first()).n, 0);
    const portable = "kind IN ('supplierProposal', 'attachment', 'supplierDocument', 'supplierDocumentSubmission', 'supplierDocumentReminder')";
    const expected = await h.db.prepare(`SELECT * FROM p_records WHERE ${portable} ORDER BY kind,id`).all();
    const actual = await restored.db.prepare(`SELECT * FROM p_records WHERE ${portable} ORDER BY kind,id`).all();
    assert.deepEqual(actual.results, expected.results, 'Archive round trip retains every onboarding evidence field and exact uploaded bytes');
    console.log('Supplier onboarding passed in a signed-out mobile browser with private review, encrypted tax storage, one-use links, purchasing holds, document renewal and archive restore.');
} finally {
    await browser?.close();
    await restored?.close();
    await h.close();
}
