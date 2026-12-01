import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { parse } from 'csv-parse/sync';
import { createPortability } from '@runeditrun/rer/modules/portability';
import { exportArchive, importArchive } from '@runeditrun/rer/modules/portability/files';
import portability from '../scripts/installer/portability.mjs';
import { validatePurchasingArchive } from '../scripts/installer/restore-validation.mjs';
import { harness } from './purse-harness.mjs';
import { accrualFixture, accrualTimeline, accrualMail } from './accrual-fixture.mjs';
import { mainRow, assertAccrualDownloads } from './accrual-proof.mjs';
import { reauthenticateErasure } from './erasure-flow.mjs';
import { adoptionFixture, importInput } from './order-adoption-fixture.mjs';

test('Native period-end accrual reconciles dated goods and services, genuine approvals, scoped exports and restored source history without restoring authority',async t=>{
    const f=await accrualFixture();t.after(()=>f.close());const {h,cmd}=f;
    const amount=await f.issue({title:'synthetic-purse-4720',quantity:'1',unitMinor:100000,service:{mode:'amount'}});
    const percent=await f.issue({title:'synthetic-purse-4721',quantity:'1',unitMinor:100000,service:{mode:'percentage'}});
    const milestone=await f.issue({title:'synthetic-purse-4722',quantity:'1',unitMinor:100000,service:{mode:'milestone',milestones:[{id:'first',name:'Foundation',valueMinor:30000},{id:'last',name:'Completion',valueMinor:70000}]}});
    const split=await f.issue({title:'synthetic-purse-4723',quantity:'1',unitMinor:10001,allocations:[{costCentre:'Operations',project:'General',glAccount:'6100',basisPoints:6000},{costCentre:'Operations',project:'General',glAccount:'6200',basisPoints:4000}]});
    const cad=await f.issue({title:'synthetic-purse-4724',currency:'CAD',quantity:'1',unitMinor:5011});
    const hidden=await f.issue({title:'synthetic-purse-4725',department:'Research',quantity:'1',unitMinor:9900});
    const closed=await f.issue({title:'synthetic-purse-4726'}),cash=await f.issue({title:'synthetic-purse-4727'});
    const before=(await h.state()).data;
    for(const effectiveDate of ['2026-06-26','2026-06-28','2026-02-30'])await cmd('receipt',{order:f.order.id,line:f.order.lines[0].id,event:'receive',quantity:'1',effectiveDate,reason:'Invalid date refused'},h.owner,effectiveDate==='2026-02-30'?400:409);
    await cmd('receipt',{order:f.order.id,line:f.order.lines[0].id,event:'receive',quantity:'1',reason:'Unassigned member refused'},f.people.outsider,403);
    assert.deepEqual((await h.state()).data,before,'Invalid dates and authority change nothing');
    await f.advance('2026-06-28');
    for(const [order,input] of [[amount,{valueMinor:25000}],[percent,{percentage:'40'}],[milestone,{milestone:'first'}]]) {
        const state=(await h.state()).data.order.find(row=>row.id===order.id);await cmd('service-receipt',{order:order.id,line:order.lines[0].id,receiptVersion:state.receiptVersion,effectiveDate:'2026-06-28',reason:'Recorded service acceptance',...input});
    }
    for(const order of [split,cad,hidden])await f.receive(order,'1','2026-06-28');
    await f.receive(closed,'2','2026-06-28');await cmd('close-order',{id:closed.id,version:0,reason:'Close the remaining balance'});
    await f.receive(cash,'3','2026-06-28');
    const cashBill=await cmd('invoice',{order:cash.id,reference:'synthetic-purse-4728',source:'Native source evidence',invoiceDate:'2026-06-28',allocations:[{line:cash.lines[0].id,quantity:'1',amountMinor:10000}]});
    const terms=await cmd('payable-terms',{invoice:cashBill.id,version:0,invoiceDate:'2026-06-28',term:'Net 30',reason:'Cash forecast only'});await cmd('approve-payable',{invoice:cashBill.id,version:terms.version,reason:'Cash planning is not bill approval'});
    const held=await cmd('invoice',{order:cash.id,reference:'synthetic-purse-4729',source:'Held invoice evidence',invoiceDate:'2026-06-28',allocations:[{line:cash.lines[0].id,quantity:'10',amountMinor:100000}]});assert.ok(held.flags.length);
    assert.ok((await h.state()).data.cashRequirements.bills.some(row=>row.invoice===cashBill.id));
    await cmd('invoice-dispute',{invoice:cashBill.id,version:0,disputed:true,reason:'Previously approved forecast is held for review'});
    const cashHeld=(await h.state()).data;
    assert.ok(!cashHeld.cashRequirements.bills.some(row=>row.invoice===cashBill.id),'A disputed historical cash approval is not a current approved bill');
    assert.equal(cashHeld.cashRequirements.commitments.find(row=>row.order===cash.id).amountMinor,100000,'Held bills return to expected liability without double counting');
    await cmd('invoice-dispute',{invoice:cashBill.id,version:1,disputed:false,reason:'Forecast source review complete'});
    assert.ok((await h.state()).data.cashRequirements.bills.some(row=>row.invoice===cashBill.id));
    const timeline=await accrualTimeline(f),june=await f.report('2026-06-30'),july=await f.report('2026-07-31');
    assert.equal(mainRow(june,f.order).accrualMinor,60000);assert.equal(mainRow(july,f.order).accrualMinor,20000);
    assert.equal((await timeline.approved.replay()).status,200);assert.equal(mainRow(await f.report('2026-07-31'),f.order).billedMinor,40000,'Replayed capture has one approved reduction');
    assert.equal(mainRow(june,f.order).billedMinor,0);assert.equal(mainRow(july,f.order).billedMinor,40000);
    assert.equal(mainRow(june,f.order).receipts[0].recordedAt,'2026-06-28T12:00:00.000Z');assert.equal(mainRow(june,f.order).receipts[0].effectiveDate,'2026-06-28');
    assert.ok(mainRow(july,f.order).excludedBills.some(bill=>bill.invoice===timeline.pending.invoice.id));
    for(const [order,expected] of [[amount,25000],[percent,40000],[milestone,30000],[cash,30000],[cad,5011]])assert.equal(mainRow(june,order).accrualMinor,expected);
    assert.deepEqual(june.rows.filter(row=>row.order===split.id).map(row=>[row.glAccount,row.accrualMinor]),[['6100',6001],['6200',4000]]);
    assert.ok(!june.rows.some(row=>row.order===hidden.id||row.order===closed.id));
    const filtered=await f.report('2026-06-30',f.people.finance,{glAccount:'6200',supplier:f.supplier.id,department:'Operations',location:'Denver'});assert.deepEqual(filtered.rows.map(row=>row.accrualMinor),[4000]);
    assert.equal((await h.send('/api/purse/accrual-report/view?cutoff=2026-06-30')).status,401);
    assert.equal((await h.send('/api/purse/accrual-report/xero?cutoff=2026-06-30',undefined,f.people.finance)).status,400);
    const xero=await h.send('/api/purse/accrual-report/xero?cutoff=2026-06-30&currency=USD&liabilityAccount=2100',undefined,f.people.finance);assert.equal(xero.status,200,JSON.stringify(xero.value));const journal=parse(xero.value,{columns:true});assert.equal(journal.reduce((n,row)=>n+Math.round(Number(row.Amount)*100),0),0);assert.equal(journal.filter(row=>row.AccountCode==='2100').reduce((n,row)=>n+Math.round(Number(row.Amount)*100),0),-june.totals.find(row=>row.currency==='USD').accrualMinor);assert.ok(journal.every(row=>row.Date==='30/06/2026'));
    // A historical genuine approval stays evidence, but current disputes and risk holds stop reductions.
    const bill=timeline.approved.invoice, dispute={invoice:bill.id,version:0,disputed:true,reason:'Supplier quantity under review'};
    const unchanged=(await h.state()).data;
    await cmd('invoice-dispute',dispute,f.people.finance,403);
    await cmd('invoice-dispute',{...dispute,version:1},h.owner,409);
    assert.deepEqual((await h.state()).data,unchanged,'Refused dispute decisions change nothing');
    await cmd('member',{email:accrualMail(4704),name:'Reviewer in another department',active:true,grants:[{role:'ap-clerk',scope:{departments:['Research']}}]});
    const outside=(await h.state()).data;
    await cmd('invoice-dispute',dispute,f.people.outsider,403);
    assert.deepEqual((await h.state()).data,outside,'Review permission in another department grants no access');
    await cmd('invoice-dispute',dispute);
    assert.equal(mainRow(await f.report('2026-07-31'),f.order).accrualMinor,60000,'A disputed genuine approval cannot reduce accrual');
    const disputedTerms=await cmd('payable-terms',{invoice:bill.id,version:0,invoiceDate:'2026-07-02',term:'Net 30',reason:'Recorded terms do not resolve a dispute'});
    await cmd('approve-payable',{invoice:bill.id,version:disputedTerms.version,reason:'Unsafe disputed payment'},h.owner,409);
    await cmd('supplier-invoice-schedule',{invoice:bill.id,version:0,date:'2026-07-15',reason:'Unsafe disputed schedule'},h.owner,409);
    await cmd('invoice-dispute',{...dispute,version:1,disputed:false,reason:'Source quantities reconciled'});
    assert.equal(mainRow(await f.report('2026-07-31'),f.order).accrualMinor,20000);
    await cmd('attachment',{kind:'invoice',record:bill.id,...timeline.pending.body.document});
    const riskHeld=(await h.state()).data.invoice.find(row=>row.id===bill.id);
    assert.ok(riskHeld.paymentApproval,'Risk review does not delete historical approval');
    assert.ok(riskHeld.flags.some(flag=>flag.code==='duplicate-document'));
    assert.equal(mainRow(await f.report('2026-07-31'),f.order).accrualMinor,60000,'A risk-held genuine approval cannot reduce accrual');
    for(const flag of riskHeld.flags){const current=(await h.state()).data.invoice.find(row=>row.id===bill.id);if(!current.riskReviews.some(review=>review.flag===flag.id))await cmd('invoice-risk-review',{invoice:bill.id,flag:flag.id,version:current.riskVersion,reason:'Separate invoice original reviewed'});}
    assert.equal(mainRow(await f.report('2026-07-31'),f.order).accrualMinor,20000);
    await cmd('receipt',{order:f.order.id,line:f.order.lines[0].id,event:'return',quantity:'2',effectiveDate:'2026-07-02',reason:'Return creates a current receiving exception'});
    assert.equal(mainRow(await f.report('2026-07-31'),f.order).billedMinor,0,'A current matching exception holds a historical approval');
    await f.receive(f.order,'2','2026-07-02');
    assert.equal(mainRow(await f.report('2026-07-31'),f.order).accrualMinor,20000);
    await cmd('invoice-dispute',{invoice:timeline.pending.invoice.id,version:0,disputed:true,reason:'Pending supplier quantities are disputed'});
    const confirmedDispute=await timeline.pending.confirm();
    assert.equal(confirmedDispute.sourceConfirmation,'confirmed');assert.equal(confirmedDispute.paymentApproval,undefined,'AP source confirmation cannot auto-approve a disputed invoice');
    assert.equal(mainRow(await f.report('2026-07-31'),f.order).accrualMinor,20000);
    const audit=await h.send('/api/purse/audit?subject='+bill.id,undefined,h.owner),auditCsv=await h.send('/api/purse/audit.csv?subject='+bill.id,undefined,h.owner);
    assert.equal(audit.status,200);assert.equal(auditCsv.status,200);
    assert.deepEqual(audit.value.events.filter(event=>event.action==='invoice-dispute').sort((a,b)=>a.version-b.version).map(event=>event.disputed),[true,false]);
    assert.ok(auditCsv.value.includes('Supplier quantity under review'));assert.ok(auditCsv.value.includes('Source quantities reconciled'));
    await reauthenticateErasure(h);
    const meta=await h.send('/api/purse/erasure',undefined,h.owner),erasurePreview=await h.send('/api/purse/erasure/preview',{kind:'contact',id:f.supplier.id,email:accrualMail(4708),revision:meta.value.revision},h.owner);
    assert.equal(erasurePreview.status,200,JSON.stringify(erasurePreview.value));
    const erased=await h.send('/api/purse/erasure/execute',{...erasurePreview.value.subject,revision:erasurePreview.value.revision,review:erasurePreview.value.review,fingerprint:erasurePreview.value.fingerprint,consent:true},h.owner);assert.equal(erased.status,200,JSON.stringify(erased.value));
    assert.equal((await timeline.approved.replay()).status,410,'Erased supplier capture cannot replay');
    const anonymous=(await h.state()).data.invoice.find(row=>row.id===bill.id);assert.ok(anonymous.sourceValuesErased);
    const original=(await h.state()).data.attachment.find(row=>row.record===anonymous.supplierSource);
    assert.ok(original);assert.equal((await h.send('/api/purse/download/attachment/'+original.id,undefined,h.owner)).status,410);
    assert.equal(mainRow(await f.report('2026-07-31'),f.order).billedMinor,40000,'Anonymous approved financial evidence remains counted');
    await f.advance('2026-08-03',true);
    await f.receive(f.order,'1','2026-06-29');
    const late=await f.report('2026-06-30');assert.equal(mainRow(late,f.order).accrualMinor,70000);assert.equal(mainRow(late,f.order).lateEntered,true);assert.deepEqual(mainRow(late,f.order).receipts.map(row=>[row.effectiveDate,row.recordedAt]),[['2026-06-28','2026-06-28T12:00:00.000Z'],['2026-06-29','2026-08-03T12:00:00.000Z']]);
    await cmd('reopen-order',{id:closed.id,version:1,reason:'Reopen after period end'});assert.ok(!(await f.report('2026-06-30')).rows.some(row=>row.order===closed.id),'Later reopening preserves historical exclusion');assert.ok((await f.report('2026-08-31')).rows.some(row=>row.order===closed.id));
    const csv=await h.send('/api/purse/accrual-report/csv?cutoff=2026-06-30',undefined,f.people.finance),xlsx=await h.mf.dispatchFetch(h.origin+'/api/purse/accrual-report/xlsx?cutoff=2026-06-30',{headers:{cookie:f.people.finance}});assert.equal(csv.status,200);assert.equal(xlsx.status,200);await assertAccrualDownloads(csv.value,Buffer.from(await xlsx.arrayBuffer()),late);
    const fixture=adoptionFixture({base:4800,number:'synthetic-purse-4800'}),input=importInput(fixture),preview=await h.send('/api/purse/import/preview',input,h.owner);assert.equal(preview.status,200,JSON.stringify(preview.value));assert.equal((await h.send('/api/purse/import/commit',{...input,fingerprint:preview.value.plan.fingerprint},h.owner)).status,200);await cmd('screen-supplier',{id:fixture.ids.supplier});
    const policy=await cmd('policy',{name:'synthetic-purse-4731',currency:'USD',category:'Equipment',project:'Fitout',approver:accrualMail(4702),limitMinor:100000,budgetMinor:100000}),selection={id:fixture.ids.order,policy:policy.id,budget:fixture.ids.budget,location:'Denver',costCentre:'Operations',receiver:accrualMail(4703)};
    // Adoption requires a current receiver grant and retains imported approvals as evidence only.
    await cmd('member',{email:accrualMail(4703),name:'Controller and receiver',active:true,roles:['finance-viewer','receiver']});const review=await cmd('adopt-order-preview',selection);await cmd('adopt-order',{...selection,fingerprint:review.fingerprint,reviewed:true,reason:'Reviewed source custody'});
    const historical=await f.report('2026-08-31');assert.ok(historical.warnings.some(warning=>warning.includes('historical')));assert.equal(historical.deposits.find(row=>row.order===fixture.ids.order).unappliedMinor,1000);assert.ok(!historical.rows.some(row=>row.order===fixture.ids.order));
    const rows=(await h.db.prepare('SELECT * FROM p_records').all()).results;assert.equal(validatePurchasingArchive(rows),true);
    const altered=structuredClone(rows),receipt=altered.find(row=>row.kind==='receipt'&&row.id===timeline.first.id),value=JSON.parse(receipt.value);value.effectiveDate='2026-06-01';receipt.value=JSON.stringify(value);assert.throws(()=>validatePurchasingArchive(altered),/received_date_range/);
    const archive=join(h.dir,'synthetic-purse-4730.rer');await exportArchive(await createPortability({db:h.db,buckets:{ORIGINALS:h.originals},policy:portability}),archive,[]);
    const restored=await harness({worker:'tests/accrual-worker.ts',clock:'2026-08-03T12:00:00.000Z'});t.after(()=>restored.close());await importArchive(await createPortability({db:restored.db,buckets:{ORIGINALS:restored.originals},policy:portability}),archive,[]);
    const restoredReport=await restored.send('/api/purse/accrual-report/view?cutoff=2026-06-30',undefined,restored.owner);assert.equal(restoredReport.status,200,JSON.stringify(restoredReport.value));assert.deepEqual(mainRow(restoredReport.value,f.order),mainRow(late,f.order));
    for(const format of ['view','csv','xlsx','xero'])assert.equal((await restored.send('/api/purse/accrual-report/'+format+'?cutoff=2026-06-30',undefined,f.people.finance)).status,401);
    await cmd('member',{email:accrualMail(4703),name:'Report authority revoked',active:true,roles:['receiver']});
    for(const format of ['view','csv','xlsx','xero']){const response=await h.send('/api/purse/accrual-report/'+format+'?cutoff=2026-06-30&currency=USD&liabilityAccount=2100',undefined,f.people.finance);assert.equal(response.status,403);assert.equal(response.headers.get('cache-control'),'no-store');}
});

test('Explicit Pantry accrual retry confirms one dated journal and reversal with audit read and export', async t => {
    const origin = 'http://127.0.0.1:43132', entries = new Map(), writes = [];
    const accounts = [
        { id: 'expense', code: '6100', name: 'Operations expense', type: 'expense', active: true },
        { id: 'asset', code: '1500', name: 'Equipment', type: 'asset', active: true },
        { id: 'liability', code: '2200', name: 'Accrued liabilities', type: 'liability', active: true },
    ];
    let calls = 0;
    const f = await accrualFixture({ protectedKey: 'a'.repeat(64), mailRequest: async request => {
        const url = new URL(request.url);
        if (url.origin !== origin) return;
        calls++;
        assert.ok(request.headers.get('authorization')?.startsWith('Bearer '));
        if (url.pathname === '/api/pantry/integration/v1/state') return Response.json({ accounts });
        assert.equal(url.pathname, '/api/pantry/integration/v1/journals');
        if (request.method === 'GET') {
            const entry = entries.get(url.searchParams.get('externalId'));
            return Response.json({ journals: entry ? [entry] : [] });
        }
        const input = await request.json();
        assert.equal(request.headers.get('idempotency-key'), input.externalId);
        assert.equal(input.post, true);
        assert.equal(input.reference, input.externalId);
        writes.push(input.reference);
        assert.ok(!entries.has(input.reference), 'Readback of this reference must avoid another write');
        const lines = input.lines.map(line => ({
            account_id: line.accountId, debit_cents: Math.round(Number(line.debit) * 100),
            credit_cents: Math.round(Number(line.credit) * 100), memo: line.memo,
        }));
        assert.equal(lines.reduce((net, line) => net + line.debit_cents - line.credit_cents, 0), 0);
        entries.set(input.reference, { id: 'journal-' + (entries.size + 1), external_ref: input.externalId,
            reference: input.reference, entry_date: input.date, status: 'posted', lines });
        // The ledger accepts each write, but the caller loses its response before local confirmation.
        return new Response(null, { status: 503 });
    } });
    t.after(() => f.close());
    const { h, cmd } = f;
    const role = await cmd('access-role', { name: 'Controller', permissions: ['accrual.post','report.read','po.read','invoice.read'] });
    const controller = await h.member(accrualMail(4760), [role.id]);
    const scoped = await h.member(accrualMail(4761), [role.id]);
    await cmd('member', { email: accrualMail(4761), name: 'Department controller', active: true, grants: [{role:role.id,scope:{departments:['Operations']}}] });
    const connection = await h.send('/api/purse/pantry/connection', { origin, currency:'USD', confirmed:true, generation:0, token:'synthetic-pantry-fixture' }, h.owner);
    assert.equal(connection.status, 200);
    const posting = async (operation, input, cookie = controller, status = 200) => {
        const result = await h.send('/api/purse/accrual-report/pantry/' + operation, input, cookie);
        assert.equal(result.status, status, JSON.stringify(result.value));
        return result.value;
    };
    const cutoff = '2026-06-30', selection = { cutoff, liabilityAccount:'2200' };
    await posting('preview', selection, '', 401);
    await posting('preview', selection, f.people.finance, 403);
    await posting('post', selection, scoped, 403);
    assert.equal(calls, 0);
    const second = await f.issue({ title:'Equipment accrual', quantity:'1', unitMinor:25001, glAccount:'1500' });
    const foreign = await f.issue({ title:'Canadian accrual', currency:'CAD', quantity:'1', unitMinor:41000 });
    await f.advance(cutoff);
    await f.receive(f.order,'5',cutoff);
    await f.receive(second,'1',cutoff);
    await f.receive(foreign,'1',cutoff);
    await posting('preview', {...selection, cutoff:'2026-06-29'}, controller, 400);
    await posting('preview', {...selection, liabilityAccount:'6100'}, controller, 409);
    const stale = await posting('preview',selection);
    await f.receive(f.order,'1',cutoff);
    await posting('post',{ ...selection, fingerprint:stale.fingerprint, confirmed:true, reason:'Old total' },controller,409);
    const { plan, fingerprint } = await posting('preview',{ ...selection, department:'Research' });
    assert.equal(plan.amountMinor,85001,'Review includes the full native USD period');
    assert.deepEqual([plan.period,plan.reversalDate,plan.currency],['2026-06-30','2026-07-01','USD']);
    assert.deepEqual(plan.debits.map(line=>[line.account.code,line.amountMinor]),[['1500',25001],['6100',60000]]);
    const approved = { ...selection, fingerprint, confirmed:true, reason:'Reviewed June close with the reversal' };
    await posting('post',{ ...approved, confirmed:false },controller,400);
    await posting('post',approved,h.owner,409);
    assert.equal(entries.size,0,'Preview, stale consent, and a different session never post');
    assert.equal((await f.report(cutoff,h.owner)).pantryPosting,undefined,'Preview saves no posting');

    await posting('post',approved,controller,502);
    assert.equal(entries.size,1);
    let saved = (await f.report(cutoff,controller)).pantryPosting;
    assert.equal(saved.journalId,undefined);
    await f.receive(f.order,'1',cutoff);
    const retry = await posting('preview',selection);
    assert.deepEqual(retry.plan,plan,'A late receipt cannot change an authorized journal after the first attempt');
    assert.equal(retry.fingerprint,fingerprint);
    await posting('post',approved,controller,502);
    assert.equal(entries.size,2);
    saved = (await f.report(cutoff,controller)).pantryPosting;
    assert.equal(saved.journalId,'journal-1');
    assert.equal(saved.reversalId,undefined);
    const done = (await posting('post',approved)).posting;
    assert.equal(done.reversalId,'journal-2');
    assert.deepEqual((await posting('post',approved)).posting,done);
    assert.deepEqual(writes,[done.reference,done.reference + ':reversal']);
    assert.equal((await f.report(cutoff,f.people.finance)).pantryPosting,undefined);
    const finalReport = await f.report(cutoff,controller,{department:'Research'});
    assert.deepEqual(finalReport.pantryPosting.differences.map(line=>[line.coding.glAccount,line.amountMinor]),[['6100',10000]]);

    const [journal,reversal] = [...entries.values()];
    assert.deepEqual([journal.entry_date,reversal.entry_date],[cutoff,'2026-07-01']);
    const amounts = entry => entry.lines.map(line => [line.account_id,line.debit_cents,line.credit_cents,line.memo]);
    assert.deepEqual(amounts(journal),[['asset',25001,0,'Operations · Denver · General'],['expense',60000,0,'Operations · Denver · General'],['liability',0,85001,'Accrued liabilities']]);
    assert.deepEqual(amounts(reversal),amounts(journal).map(([account,debit,credit,memo])=>[account,credit,debit,memo]));

    const read = await h.send('/api/purse/audit?subject='+cutoff,undefined,h.owner);
    const exported = await h.send('/api/purse/audit.csv?subject='+cutoff,undefined,h.owner);
    assert.equal(read.status,200);
    assert.equal(exported.status,200);
    const audit = read.value.events.filter(event=>event.action.startsWith('accrual-'));
    assert.equal(audit.length,3);
    const rows = parse(exported.value,{columns:true}).filter(row=>row.action.startsWith('accrual-'));
    assert.deepEqual(rows.map(row=>JSON.parse(row.details_json)),audit);
    for (const [action,entry] of [['accrual-posted',journal],['accrual-reversed',reversal]]) {
        const event = audit.find(event=>event.action===action);
        assert.deepEqual([event.entity,event.period,event.date,event.amountMinor,event.reference,event.externalId],
            ['main',cutoff,entry.entry_date,85001,entry.reference,entry.id]);
        assert.equal(event.actor,done.approvedBy);
        assert.equal(event.email,accrualMail(4760));
        assert.equal(event.reason,approved.reason);
        assert.deepEqual(event.lines.map(line=>[line.accountId,line.debitMinor,line.creditMinor,line.memo]),amounts(entry));
    }
    const archiveRows = (await h.db.prepare('SELECT * FROM p_records').all()).results;
    assert.equal(validatePurchasingArchive(archiveRows),true,'Retained posting identities survive same-release archive validation');
});
