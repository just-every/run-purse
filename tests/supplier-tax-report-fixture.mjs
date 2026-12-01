import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {harness} from './purse-harness.mjs';

export async function supplierTaxReportFixture() {
    const origin = 'https://synthetic-pantry.example.test', credential = randomUUID();
    const bills = new Map(), payments = [];
    const prefix = '/api/pantry/integration/v1';
    let delayedReturn, omitReversed = false;
    const mailRequest = async request => {
        const url = new URL(request.url);
        if (url.origin !== origin) return;
        assert.ok(request.headers.get('authorization') === 'Bearer ' + credential);
        const path = url.pathname.slice(prefix.length);
        if (path.startsWith('/contacts/')) return Response.json({kind:'vendor', active:true});
        if (path === '/bills' && request.method === 'GET') return Response.json({bills:[], nextCursor:null});
        if (path === '/bills' && request.method === 'POST') {
            const input = await request.json();
            const lines = input.lines.map(line => ({description:line.description, account_id:line.accountId, amount_cents:Math.round(Number(line.amount) * 100)}));
            const bill = {id:'bill-' + input.reference, vendor_id:input.vendorId, reference:input.reference, status:'posted',
                bill_date:input.billDate, due_date:input.dueDate, total_cents:lines.reduce((sum, line) => sum + line.amount_cents, 0), lines};
            bills.set(bill.id, bill);
            return Response.json({...bill, open_cents:bill.total_cents});
        }
        const paymentsFor = bill => payments.filter(payment => payment.allocations.some(allocation => allocation.target_id === bill));
        if (path.startsWith('/bills/')) {
            const bill = bills.get(decodeURIComponent(path.slice('/bills/'.length)));
            const paid = paymentsFor(bill.id).filter(payment => !payment.reversal_id).flatMap(payment => payment.allocations)
                .filter(allocation => allocation.target_id === bill.id && !allocation.voided_on)
                .reduce((sum, allocation) => sum + allocation.amount_cents, 0);
            return Response.json({...bill, open_cents:bill.total_cents - paid});
        }
        if (path === '/payments') {
            const billId = url.searchParams.get('billId');
            const response = Response.json({payments:paymentsFor(billId).filter(payment => !omitReversed || !payment.reversal_id), nextCursor:null});
            if (delayedReturn?.billId === billId) {
                const pending = delayedReturn;
                delayedReturn = undefined;
                pending.captured();
                await pending.released;
            }
            return response;
        }
        throw new Error('Unexpected synthetic Pantry request ' + path);
    };
    const h = await harness({protectedKey:randomBytes(32).toString('hex'), mailRequest});
    try {
        const cmd = h.command;
        const call = async (path, body) => {
            const result = await h.send('/api/purse/pantry/' + path, body, h.owner);
            assert.equal(result.status, 200, `${path}: ${JSON.stringify(result.value)}`);
            return result.value;
        };
        await cmd('business', {name:'North Ridge Field Services', currencies:['USD'], locations:['Denver'], costCentres:['Operations'], projects:['Safety'], timezone:'America/Denver'});
        const requester = await h.member('report-requester@example.test', ['requester']);
        const approver = await h.member('report-approver@example.test', ['approver']);
        const auditor = await h.member('report-auditor@example.test', ['auditor']);
        await cmd('policy', {name:'Field safety', currency:'USD', category:'Safety', project:'Safety', approver:'report-approver@example.test', limitMinor:100000, budgetMinor:1000000});
        await call('connection', {origin, token:credential, currency:'USD', generation:0, confirmed:true});

        const supplier = async (name, eligibility, box) => {
            const record = await cmd('supplier', {name, status:'preferred', reason:'Approved field supplier'});
            const file = await cmd('attachment', {kind:'supplier', record:record.id, privateSupplierDocument:true, name:'w9.txt', mediaType:'text/plain',
                base64:Buffer.from('Synthetic private W-9 for ' + name).toString('base64')});
            await cmd('supplier-document', {supplier:record.id, type:'w9', attachment:file.id, expires:'2099-12-31', required:false, reminderDays:[], version:0});
            const review = async (eligibility, box, installation = h, cookie = installation.owner) => {
                const state = await installation.send('/api/purse/state', undefined, cookie);
                assert.equal(state.status, 200);
                const view = state.value.data.supplierTax.find(row => row.supplier === record.id);
                const {document, documentVersion, attachment, sha256} = view.evidence[0];
                const result = await installation.send('/api/purse/command/supplier-tax-review', {supplier:record.id, version:view.version, basis:view.basis, document, documentVersion, attachment, sha256,
                    reviewed:true, eligibility, box, backupWithholding:'not-required', reason:'Reviewed synthetic W-9'}, cookie);
                assert.equal(result.status, 200, JSON.stringify(result.value));
                return result.value;
            };
            await review(eligibility, box);
            return {...record, review};
        };
        const nec = await supplier('Canyon Safety Equipment', 'eligible', 'NEC-1');
        const misc = await supplier('Summit Equipment Rentals', 'eligible', 'MISC-1');
        const ineligible = await supplier('Mesa Supply Company', 'ineligible', null);

        const bill = async (supplier, reference, invoiceDate = '2026-12-15') => {
            const request = await cmd('request', {title:'Safety supplies ' + reference, supplier:supplier.id, currency:'USD', needDate:'2026-12-01',
                location:'Denver', costCentre:'Operations', terms:'Net 30', lines:[{description:'Fall-arrest harness', quantity:'2', unitMinor:12500, category:'Safety', project:'Safety'}]}, requester);
            await cmd('submit', {id:request.id, revision:1}, requester);
            await cmd('decision', {id:request.id, revision:1, decision:'approved', reason:'Reviewed field requirement'}, approver);
            const order = await cmd('convert', {id:request.id, revision:1});
            await cmd('issue', {id:order.id, revision:1, reason:'Issued through existing channel'});
            await cmd('receipt', {order:order.id, line:order.lines[0].id, quantity:'2', event:'receive', reason:'Stores receiving'});
            const invoice = await cmd('invoice', {order:order.id, reference, invoiceDate, source:'Supplier invoice', allocations:[{line:order.lines[0].id, quantity:'2', amountMinor:25000}]});
            const terms = await cmd('payable-terms', {invoice:invoice.id, version:0, invoiceDate, term:'Net 30', reason:'Confirmed invoice terms'});
            const payable = await cmd('approve-payable', {invoice:invoice.id, version:terms.version, reason:'Reviewed for cash planning'});
            const vendorId = 'vendor-' + supplier.id;
            const input = {invoice:invoice.id, payableVersion:payable.version, accountId:'field-expenses', vendorId};
            const {plan} = await call('preview', input);
            const {sync} = await call('sync', {...input, fingerprint:plan.fingerprint, confirmed:true, reason:'Approved exact posting'});
            return {invoice:invoice.id, externalId:sync.externalId, reference, vendorId};
        };
        const first = await bill(nec, 'TAX-101'), second = await bill(nec, 'TAX-102', '2026-12-16');
        const rental = await bill(misc, 'TAX-103'), excluded = await bill(ineligible, 'TAX-104');
        const allocation = (id, target, amount) => ({id, target_kind:'bill', target_id:target.externalId, amount_cents:amount});
        const pay = (id, vendor, date, amount, allocations) => {
            const payment = {id, journal_id:'journal-' + id, payment_date:date, direction:'paid', contact_id:vendor.vendorId, amount_cents:amount, allocations};
            payments.push(payment);
            return payment;
        };
        pay('split-december', first, '2026-12-31', 35000, [allocation('dec-first', first, 4500), allocation('dec-second', second, 7500),
            {id:'unlinked', target_kind:'bill', target_id:'unsynced-bill', amount_cents:23000},
            {...allocation('voided', first, 9000), voided_on:'2026-12-31'}]);
        const reversed = pay('reversed-december', first, '2026-12-31', 4000, [
            allocation('dec-reversed-first', first, 2500), allocation('dec-reversed-second', second, 1500),
        ]);
        pay('january', first, '2027-01-01', 6500, [allocation('jan-first', first, 6500)]);
        pay('rent-december', rental, '2026-12-30', 8100, [allocation('dec-rental', rental, 8100)]);
        pay('excluded-december', excluded, '2026-12-31', 10300, [allocation('dec-excluded', excluded, 10300)]);
        const refresh = bill => call('refresh', {invoice:bill.invoice});
        for (const current of [first, second, rental, excluded]) await refresh(current);
        return {h, auditor, nec, misc, ineligible, first, refresh,
            reverse() {reversed.reversal_id = 'void-journal';},
            omitReversedPayments() {omitReversed = true;},
            pauseNextPaymentReturn(bill) {
                const {promise:captured, resolve:markCaptured} = Promise.withResolvers();
                const {promise:released, resolve:release} = Promise.withResolvers();
                delayedReturn = {billId:bill.externalId, captured:markCaptured, released};
                return {captured, release};
            },
        };
    } catch (error) {
        await h.close();
        throw error;
    }
}
