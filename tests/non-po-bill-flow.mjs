import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createPortability } from '@runeditrun/rer/modules/portability';
import { exportArchive, importArchive } from '@runeditrun/rer/modules/portability/files';
import portability from '../scripts/installer/portability.mjs';
import { records, rows } from './browser-archive.mjs';
import { harness } from './purse-harness.mjs';
import { validatePurchasingArchive } from '../scripts/installer/restore-validation.mjs';

export async function nonPoBillJourney(t) {
    const h = await harness();
    t.after(() => h.close());
    const { command, send, state } = h;
    await command('business', { name: 'Canyon Field Services', currencies: ['USD'],
        locations: ['Denver', 'Boulder'], costCentres: ['Operations', 'IT'], projects: ['Facilities'] });
    const ap = await h.member('ap@example.test', ['ap-clerk']);
    const outsideAP = await h.member('outside-ap@example.test', ['ap-clerk']);
    const delegate = await h.member('facilities@example.test', ['approver']);
    const director = await h.member('director@example.test', ['approver']);
    const finance = await h.member('finance@example.test', ['finance-viewer']);
    const scope = { departments: ['Operations'], locations: ['Denver'], projects: ['Facilities'], entities: ['main'] };
    for (const [email, role, departments] of [
        ['ap@example.test', 'ap-clerk', ['Operations']], ['outside-ap@example.test', 'ap-clerk', ['IT']],
        ['director@example.test', 'approver', ['Operations']], ['finance@example.test', 'finance-viewer', ['Operations']],
    ]) await command('member', { email, name: email, grants: [{ role, scope: { ...scope, departments } }] });
    const supplier = await command('supplier', { name: 'Canyon Municipal Utility', status: 'preferred', reason: 'Electricity supplier' });
    const policy = { currency: 'USD', version: 0, threshold: '1000.00', within: 'facilities@example.test', above: 'director@example.test' };
    await command('non-po-policy', policy, ap, 403);
    await command('non-po-policy', policy);

    const document = (reference, amount, remit, invoiceDate = '2026-11-02', dueDate = '2026-12-02') => {
        const original = ['Supplier: Canyon Municipal Utility', 'Invoice number: ' + reference,
            'Invoice date: ' + invoiceDate, 'Due date: ' + dueDate, 'Payment terms: 2/10 Net 30', 'Currency: USD',
            ...(remit ? ['Remit to: Canyon Municipal Utility, 123 City Street, Denver CO 80202'] : []),
            'Item: November electricity', 'Quantity: 1', 'Unit price: ' + amount, 'Line amount: ' + amount,
            'Subtotal: ' + amount, 'Freight: 0.00', 'Tax: 0.00', 'Total: ' + amount].join('\n');
        return { original, file: { name: reference + '.txt', mediaType: 'text/plain', base64: Buffer.from(original).toString('base64') } };
    };
    const utility = document('UTILITY-NOV-2026', '2500.00', true);
    const stage = { nonPo: true, supplier: supplier.id, costCentre: 'Operations', location: 'Denver', project: 'Facilities', document: utility.file };
    await command('invoice-source', stage, '', 401);
    await command('invoice-source', stage, outsideAP, 403);
    await command('invoice-source', { ...stage, costCentre: 'IT' }, ap, 403);
    await command('invoice-source', { ...stage, entity: 'subsidiary' }, ap, 409);
    const source = await command('invoice-source', stage, ap);
    assert.equal(source.order, null);
    const originalUrl = '/api/purse/download/attachment/' + source.attachment;
    assert.equal((await send(originalUrl, undefined, ap)).value, utility.original);
    for (const [session, status] of [[director, 403], [outsideAP, 403], ['', 401]])
        assert.equal((await send(originalUrl, undefined, session)).status, status);
    assert.equal((await state(outsideAP)).data.invoiceSource.length, 0);
    await command('invoice-extract', { source: source.id }, outsideAP, 403);
    const reading = await command('invoice-extract', { source: source.id }, ap);
    const confirm = { id: reading.id, version: reading.version, reviewed: true, reason: 'Checked the exact utility bill original',
        lines: [{ id: reading.lines[0].id, glAccount: '6100 Utilities', class: 'Building operations' }] };
    await command('invoice-reading-confirm', { ...confirm, reviewed: false }, ap, 400);
    await command('invoice-reading-confirm', { ...confirm, lines: [] }, ap, 400);
    await command('invoice-reading-confirm', confirm, outsideAP, 403);
    const confirmed = await command('invoice-reading-confirm', confirm, ap);
    await command('invoice-reading-confirm', confirm, ap, 409);
    const duplicateSource = await command('invoice-source', stage, ap);
    const duplicateReading = await command('invoice-extract', { source: duplicateSource.id }, ap);
    await command('invoice-reading-confirm', { ...confirm, id: duplicateReading.id,
        version: duplicateReading.version, lines: [{ ...confirm.lines[0], id: duplicateReading.lines[0].id }] }, ap, 409);
    const bill = (await state(ap)).data.invoice.find(invoice => invoice.id === confirmed.invoice);
    assert.equal(bill.document.sha256, reading.sourceDescriptor.sha256);
    assert.equal(bill.totalMinor, 250000);
    assert.equal(bill.allocations[0].glAccount, '6100 Utilities');
    assert.equal(bill.allocations[0].class, 'Building operations');
    assert.equal(bill.nonPoApproval.email, 'director@example.test');
    assert.equal(bill.nonPoApproval.band, 'above');
    assert.equal(bill.remitPostal.verified, false);
    const flag = bill.flags.find(flag => flag.code === 'remit-details-changed');
    assert.ok(flag);

    const cash = async () => (await state(finance)).data.cashRequirements;
    const performance = async actor => {
        const response = await send('/api/purse/performance-report', undefined, actor);
        assert.equal(response.status, 200);
        return response.value;
    };
    assert.deepEqual(await cash(), { bills: [], commitments: [], weeks: [] });
    const pendingReport = await performance(finance);
    assert.deepEqual(pendingReport.poCoverage.totals.map(({ currency, numeratorMinor, denominatorMinor, rate }) =>
        [currency, numeratorMinor, denominatorMinor, rate]), [['USD', 0, 250000, 0]]);
    assert.equal(pendingReport.offContract.rows.find(row => row.invoiceId === bill.id).offContract, true);
    assert.equal(pendingReport.unapprovedSpend.rows.find(row => row.invoiceId === bill.id).unapproved, true);
    assert.deepEqual((await performance(outsideAP)).poCoverage.rows, []);
    assert.equal((await send('/api/purse/performance-report', undefined, director)).status, 403);
    const taskView = (await state(director)).data;
    assert.deepEqual(taskView.nonPoApprovalTasks.map(task => [task.id, task.dueDate, task.held]), [[bill.id, '2026-12-02', true]]);
    assert.deepEqual(taskView.invoiceSource, []);
    assert.deepEqual(taskView.invoice, []);
    assert.equal((await state(delegate)).data.nonPoApprovalTasks.length, 0);
    const approve = { invoice: bill.id, version: 1, reason: 'Approved November electricity charge' };
    await command('approve-non-po', approve, '', 401);
    await command('approve-non-po', approve, delegate, 403);
    await command('approve-non-po', approve, h.owner, 403);
    await command('approve-payable', approve, ap, 409);
    await command('approve-non-po', approve, director, 409);
    assert.deepEqual((await cash()).bills, []);
    await command('invoice-risk-review', { invoice: bill.id, flag: flag.id, version: bill.riskVersion,
        reason: 'Confirmed payee and postal address against the original and supplier records' }, ap);
    await command('approve-non-po', { ...approve, version: 0 }, director, 409);
    const directorMembership = { email: 'director@example.test', name: 'Finance director' };
    await command('member', { ...directorMembership, grants: [{ role: 'approver', scope: { ...scope, departments: ['IT'] } }] });
    assert.deepEqual((await state(director)).data.nonPoApprovalTasks, []);
    await command('approve-non-po', approve, director, 403);
    await command('member', { ...directorMembership, grants: [{ role: 'approver', scope }] });
    const attempts = await Promise.all([send('/api/purse/command/approve-non-po', approve, director),
        send('/api/purse/command/approve-non-po', approve, director)]);
    assert.deepEqual(attempts.map(result => result.status).sort(), [200, 409]);
    assert.deepEqual((await state(director)).data.nonPoApprovalTasks, []);
    assert.equal((await state(outsideAP)).data.invoice.length, 0);
    assert.deepEqual((await state(outsideAP)).data.cashRequirements.bills, []);
    const planned = await cash();
    assert.deepEqual(planned.bills.map(row => ({ invoice: row.invoice, order: row.order, amount: row.amountMinor,
        term: row.term, due: row.dueDate, discountDate: row.discountDate, discount: row.discountMinor })),
    [{ invoice: bill.id, order: null, amount: 250000, term: '2/10 Net 30', due: '2026-12-02', discountDate: '2026-11-12', discount: 5000 }]);
    assert.deepEqual(planned.weeks, [{ week: '2026-11-30', currency: 'USD', billsMinor: 250000, commitmentsMinor: 0, totalMinor: 250000 }]);
    assert.deepEqual(planned.commitments, []);
    const approvedReport = await performance(finance);
    assert.equal(approvedReport.unapprovedSpend.rows.find(row => row.invoiceId === bill.id).unapproved, false);
    assert.equal(approvedReport.unapprovedSpend.totals[0].numeratorMinor, 0);
    assert.equal((await state()).data.audit.filter(event => event.action === 'approve-non-po' && event.record === bill.id).length, 1);

    const boundarySource = await command('invoice-source', { ...stage, document: document('UTILITY-THRESHOLD', '1000.00', false, '2026-12-02', '2027-01-01').file }, ap);
    const boundary = await command('invoice-extract', { source: boundarySource.id }, ap);
    const within = await command('invoice-reading-confirm', { ...confirm, id: boundary.id, version: boundary.version,
        lines: [{ ...confirm.lines[0], id: boundary.lines[0].id }] }, ap);
    assert.deepEqual((await state(delegate)).data.nonPoApprovalTasks.map(task => task.id), [within.invoice]);
    assert.equal((await cash()).bills.length, 1);
    const suggestions = async (actor = ap) => (await state(actor)).data.nonPoBlanketSuggestions;
    assert.deepEqual(await suggestions(), []);
    await command('agent-policy', { agent: 'AGENT-008', purchaseType: '*', version: 0, enabled: true,
        cadenceDays: 7, maxChases: 1, reason: 'Enable review of repeated non-PO activity' });
    const [suggestion] = await suggestions();
    assert.equal(suggestion.supplier, supplier.name);
    assert.equal(suggestion.currency, 'USD');
    assert.deepEqual(suggestion.sources.map(row => [row.invoice, row.originalUrl]).sort(), [
        [bill.id, originalUrl], [within.invoice, '/api/purse/download/attachment/' + boundarySource.attachment],
    ].sort());
    assert.deepEqual(await suggestions(outsideAP), []);
    assert.deepEqual(await suggestions(director), []);
    assert.equal(validatePurchasingArchive((await h.db.prepare('SELECT * FROM p_records').all()).results), true);

    const restored = await harness({ empty: true });
    t.after(() => restored.close());
    const service = instance => createPortability({ db: instance.db, buckets: { ORIGINALS: instance.originals }, policy: portability });
    const before = join(h.dir, 'non-po.rer'), after = join(restored.dir, 'restored.rer');
    await exportArchive(await service(h), before, []);
    const target = await service(restored);
    await importArchive(target, before, []);
    await exportArchive(target, after, []);
    assert.deepEqual(rows(await records(after)), rows(await records(before)), 'Every portable row and original round-trips');
    assert.equal((await restored.send('/api/purse/state', undefined, delegate)).status, 401);
    const bootstrap = await restored.send('/auth/bootstrap', { token: 'synthetic-local-test-bootstrap-token-0123456789', displayName: 'Restored owner' });
    assert.equal(bootstrap.status, 303);
    const restoredOwner = bootstrap.cookie;
    const restoredCommand = async (op, body, status = 200) => {
        const result = await restored.send('/api/purse/command/' + op, body, restoredOwner);
        assert.equal(result.status, status, JSON.stringify(result.value));
        return result.value;
    };
    assert.equal((await restored.send(originalUrl, undefined, restoredOwner)).value, utility.original);
    assert.deepEqual((await restored.send('/api/purse/state', undefined, restoredOwner)).value.data.nonPoApprovalTasks, []);
    const route = { invoice: within.invoice, routeVersion: 1, reason: 'Bind pending bill to current native policy' };
    await restoredCommand('reassign-non-po', route, 409);
    await restoredCommand('non-po-policy', { ...policy, version: 1, threshold: '500.00', within: 'owner@example.test', above: 'owner@example.test' });
    const reassigned = await restoredCommand('reassign-non-po', route);
    assert.equal(reassigned.band, 'within');
    assert.equal(reassigned.thresholdMinor, 100000);
    const restoredApproval = { invoice: within.invoice, version: 1, reason: 'Approve the exact inherited terms' };
    await restoredCommand('approve-non-po', restoredApproval, 409);
    await restoredCommand('approve-non-po', { ...restoredApproval, routeVersion: reassigned.version });
    assert.deepEqual((await restored.send('/api/purse/state', undefined, restoredOwner)).value.data.cashRequirements.bills
        .map(row => [row.invoice, row.dueDate]), [[bill.id, '2026-12-02'], [within.invoice, '2027-01-01']]);
    assert.equal(validatePurchasingArchive((await restored.db.prepare('SELECT * FROM p_records').all()).results), true);
}
