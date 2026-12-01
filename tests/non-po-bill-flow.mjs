import assert from 'node:assert/strict';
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

    const document = (reference, amount, remit) => {
        const original = ['Supplier: Canyon Municipal Utility', 'Invoice number: ' + reference,
            'Invoice date: 2026-11-02', 'Due date: 2026-12-02', 'Payment terms: 2/10 Net 30', 'Currency: USD',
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

    const boundarySource = await command('invoice-source', { ...stage, document: document('UTILITY-THRESHOLD', '1000.00').file }, ap);
    const boundary = await command('invoice-extract', { source: boundarySource.id }, ap);
    const within = await command('invoice-reading-confirm', { ...confirm, id: boundary.id, version: boundary.version,
        lines: [{ ...confirm.lines[0], id: boundary.lines[0].id }] }, ap);
    assert.deepEqual((await state(delegate)).data.nonPoApprovalTasks.map(task => task.id), [within.invoice]);
    assert.equal((await cash()).bills.length, 1);
    assert.equal(validatePurchasingArchive((await h.db.prepare('SELECT * FROM p_records').all()).results), true);
}
