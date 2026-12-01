import test from 'node:test'
import assert from 'node:assert/strict'
import {parse} from 'csv-parse/sync'
import {harness} from './purse-harness.mjs'

test('Purse purchasing flows through native authenticated HTTP and real persistent D1',async t=>{const h=await harness();t.after(()=>h.close());const {command:cmd,send,state,owner}=h;let requester,approver,buyer,receiver,supplier,policy,request,order,item;
 const draft=(extra={})=>({title:'Warehouse tables',supplier:supplier.id,currency:'AUD',needDate:'2026-11-30',location:'Brisbane',costCentre:'Operations',lines:[{description:'Work table',quantity:'2.500',unitMinor:10000,category:'Equipment',project:'Fitout'}],freightMinor:1000,taxMinor:2600,terms:'Supplier quote Q-42, 30 days',...extra});
 await t.test('P01 business and genuine member sign-in persist scoped capabilities',async()=>{await cmd('business',{name:'Example business',currencies:['AUD','USD'],locations:['Brisbane'],costCentres:['Operations'],projects:['Fitout']});requester=await h.member('requester@example.test',['requester']);approver=await h.member('approver@example.test',['approver']);buyer=await h.member('buyer@example.test',['buyer']);receiver=await h.member('receiver@example.test',['receiver']);assert.deepEqual((await state(receiver)).actor.roles,['receiver']);assert.equal((await state()).data.member.length,4)});
 await t.test('P02 supplier status and blocking refuse purchase',async()=>{supplier=await cmd('supplier',{name:'Known supplier',status:'blocked',reason:'Unresolved service dispute',contacts:[{name:'Alex',email:'sales@example.test'}],contractRef:'AG-20',renewal:'2027-01-01'},buyer);await cmd('request',draft(),requester,409);supplier=await cmd('supplier',{...supplier,status:'preferred',reason:'Dispute resolved'},buyer);assert.equal((await state()).data.audit.filter(e=>e.record===supplier.id).length,2)});
 await t.test('P03 approved catalogue prices are copied into revision snapshots',async()=>{item=await cmd('catalogue',{description:'Work table',supplier:supplier.id,currency:'AUD',unitMinor:10000,category:'Equipment',approved:true},buyer);request=await cmd('request',draft({lines:[{catalogue:item.id,quantity:'2.500',project:'Fitout'}]}),requester);await cmd('catalogue',{...item,unitMinor:12000},buyer);assert.equal((await state()).data.request[0].lines[0].unitMinor,10000);await cmd('request',draft({currency:'USD',lines:[{catalogue:item.id,quantity:'1',project:'Fitout'}]}),requester,400)});
 await t.test('P04 durable exact revisions and real attachment bytes',async()=>{const attachment=await cmd('attachment',{kind:'request',record:request.id,name:'quote.txt',mediaType:'text/plain',base64:Buffer.from('Actual supplied quotation bytes\n').toString('base64')},requester);const download=await send('/api/purse/download/attachment/'+attachment.id,undefined,requester);assert.equal(download.value,'Actual supplied quotation bytes\n');assert.equal((await state()).data.revision[0].totalMinor,28600);await cmd('request',draft({lines:[{description:'Bad',quantity:'NaN',unitMinor:1,category:'Equipment',project:'Fitout'}]}),requester,400)});
 await t.test('P05 quote comparison preserves unlike currencies and missing terms',async()=>{for(const currency of ['AUD','USD'])await cmd('quote',{request:request.id,supplier:supplier.id,currency,lines:draft().lines,freightMinor:null,taxMinor:200,delivery:null,conditions:null,source:'Uploaded quotation page 1'},requester);const quotes=(await state()).data.quote;assert.equal(new Set(quotes.map(q=>q.currency)).size,2);assert.ok(quotes.every(q=>q.missing.includes('delivery')))});
 await t.test('P06 exact-revision policy, self approval refusal and concurrent budget reservation',async()=>{policy=await cmd('policy',{name:'Equipment budget',currency:'AUD',category:'Equipment',project:'Fitout',approver:'approver@example.test',limitMinor:100000,budgetMinor:40000});await cmd('submit',{id:request.id,revision:1},requester);await cmd('decision',{id:request.id,revision:99,decision:'approved',reason:'stale'},approver,409);const second=await cmd('request',draft(),requester);await cmd('submit',{id:second.id,revision:1},requester);const results=await Promise.all([request,second].map(r=>send('/api/purse/command/decision',{id:r.id,revision:1,decision:'approved',reason:'Within authority'},approver)));assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);request=(await state()).data.request.find(r=>r.status==='approved');assert.equal((await state()).data.totals.AUD,28600);await cmd('member',{email:'approver@example.test',name:'Approver',roles:['requester','approver'],active:true});const self=await cmd('request',draft(),approver);await cmd('submit',{id:self.id,revision:1},approver);await cmd('decision',{id:self.id,revision:1,decision:'approved',reason:'Self'},approver,403)});
 await t.test('P07 return and expiring scoped delegation retain decision history',async()=>{const requesterId=(await state(requester)).actor.id;const pending=(await state()).data.request.find(r=>r.status==='pending'&&r.requester===requesterId);await cmd('decision',{id:pending.id,revision:1,decision:'returned',reason:'Need revised scope'},approver);const revised=await cmd('amend',{...draft(),id:pending.id,revision:pending.revision,reason:'Updated scope',lines:[{...draft().lines[0],quantity:'1'}]},requester);assert.equal(revised.revision,2);await cmd('submit',{id:revised.id,revision:2},requester);const delegate=await h.member('delegate@example.test',['approver']);const d=await cmd('delegation',{policy:policy.id,delegate:'delegate@example.test',expires:new Date(Date.now()+86400000).toISOString(),reason:'Annual leave'},approver);await cmd('revoke-delegation',{id:d.id},approver);await cmd('decision',{id:revised.id,revision:2,decision:'approved',reason:'Delegated'},delegate,403);assert.ok((await state()).data.decision.some(d=>d.decision==='returned'&&d.reason==='Need revised scope'))});
 await t.test('P08 concurrent conversion allocates approved lines once and produces document',async()=>{const results=await Promise.all([1,2].map(()=>send('/api/purse/command/convert',{id:request.id,revision:1},buyer)));assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);order=(await state()).data.order.find(o=>o.request===request.id);const doc=await send('/api/purse/download/order/'+order.id,undefined,buyer);assert.equal(doc.status,200);assert.match(doc.value,/Work table/);assert.ok(order.lines.every(l=>l.sourceLine))});
 await t.test('P09 issued supplier/cost amendment retains old issuance and renews authority',async()=>{await cmd('policy',{...policy,active:false});await cmd('issue',{id:order.id,revision:1,reason:'Sent manually'},buyer,409);await cmd('policy',policy);await cmd('issue',{id:order.id,revision:1,reason:'Old policy version'},buyer,409);request=await cmd('amend',{...draft(),id:request.id,revision:request.revision,lines:request.lines,reason:'Renew authority after policy change'},requester);await cmd('submit',{id:request.id,revision:request.revision},requester);await cmd('decision',{id:request.id,revision:request.revision,decision:'approved',reason:'Current policy reviewed'},approver);order=await cmd('convert',{id:request.id,revision:request.revision},buyer);await cmd('issue',{id:order.id,revision:request.revision,reason:'Approved document issued manually'},buyer);const revised=await cmd('amend',{...draft(),id:request.id,revision:request.revision,lines:request.lines.map(l=>({...l,unitMinor:11000})),reason:'Supplier revised price'},buyer);await cmd('issue',{id:order.id,revision:1,reason:'Stale'},buyer,409);await cmd('submit',{id:revised.id,revision:revised.revision},requester);await cmd('decision',{id:revised.id,revision:revised.revision,decision:'approved',reason:'Revised price accepted'},approver);order=await cmd('convert',{id:revised.id,revision:revised.revision},buyer);await cmd('issue',{id:order.id,revision:revised.revision,reason:'Issued amendment manually'},buyer);const old=(await state()).data.order.find(o=>o.issuedAt&&o.id!==order.id);assert.equal(old.status,'amended');assert.ok(old.issuedAt);request=revised});
 await t.test('P10 and RECEIVE-001 assigned receiving, rejection and returns reconcile commitments',async()=>{await cmd('receipt-rule',{order:order.id,version:0,receiver:'receiver@example.test',reason:'Receiving lead owns physical delivery'},buyer);const line=order.lines[0].id;await cmd('receipt',{order:order.id,line,event:'receive',quantity:'1',reason:'First delivered table'},receiver);await cmd('receipt',{order:order.id,line,event:'receive',quantity:'3',reason:'Too many'},receiver,409);await cmd('receipt',{order:order.id,line,event:'reject',quantity:'0.5',reason:'Damaged packaging'},receiver);await cmd('receipt',{order:order.id,line,event:'return',quantity:'1',reason:'Returned damaged table'},receiver);await cmd('receipt',{order:order.id,line,event:'return',quantity:'1',reason:'Repeated return'},receiver,409);assert.equal((await state()).data.totals.AUD,31100);await cmd('receipt',{order:order.id,line,event:'receive',quantity:'1',reason:'Replacement accepted'},receiver);assert.equal((await state()).data.order.find(o=>o.id===order.id).positions[0].outstanding,1500);await cmd('receipt',{order:order.id,line,event:'receive',quantity:'1',reason:'Wrong role'},requester,403);await cmd('receipt',{order:order.id,line,event:'cancel',quantity:'1.5',reason:'Owner cancelled remaining supply'},owner);assert.equal((await state()).data.totals.AUD,0);await cmd('receipt',{order:order.id,line,event:'receive',quantity:'0.5',reason:'Cancelled quantity'},receiver,409)});
 await t.test('P11 supplier invoice identity, discrepancies, real evidence and accounting CSV',async()=>{const invoice=await cmd('invoice',{order:order.id,reference:'INV-42',source:'Supplier invoice received',allocations:[{line:order.lines[0].id,quantity:'2.5',amountMinor:29000}]},buyer);await cmd('attachment',{kind:'invoice',record:invoice.id,name:'invoice.txt',mediaType:'text/plain',base64:Buffer.from('Invoice evidence').toString('base64')},buyer);const s=await state();assert.ok(s.data.discrepancies.some(d=>d.priceMismatch&&d.receiptShortfall));const exported=await send('/api/purse/accounting',undefined,buyer);assert.match(exported.value,/INV-42/);const purchase=async r=>{await cmd('submit',{id:r.id,revision:r.revision},requester);await cmd('decision',{id:r.id,revision:r.revision,decision:'approved',reason:'Reviewed invoice fixture'},approver);const o=await cmd('convert',{id:r.id,revision:r.revision},buyer);await cmd('issue',{id:o.id,revision:o.revision,reason:'Issued fixture'},buyer);return o};
 const two=await purchase(await cmd('request',draft({lines:[100,200].map(unitMinor=>({description:'Same description',quantity:'1',unitMinor,category:'Equipment',project:'Fitout'})),freightMinor:0,taxMinor:0}),requester));await cmd('receipt',{order:two.id,line:two.lines[0].id,event:'receive',quantity:'1',reason:'Only first line received'},receiver);await cmd('invoice',{order:two.id,reference:'TWO-LINES',source:'Fixture',allocations:two.lines.map((l,i)=>({line:l.id,quantity:'1',amountMinor:i?250:100}))},buyer);
 const csv=async()=>parse((await send('/api/purse/accounting',undefined,buyer)).value,{columns:true});let rows=(await csv()).filter(r=>r.invoice==='TWO-LINES');assert.deepEqual(rows.map(r=>[r.price_mismatch,r.quantity_mismatch,r.receipt_shortfall]),[['false','false','false'],['true','false','true']]);
 const entry={order:two.id,reference:'REUSED-REF',source:'Fixture',allocations:[{line:two.lines[0].id,quantity:'1',amountMinor:100}]};const saved=await cmd('invoice',entry,buyer);const repeated=await cmd('invoice',entry,buyer);assert.equal(repeated.id,saved.id);await cmd('invoice',{...entry,allocations:[{...entry.allocations[0],amountMinor:150}]},buyer,409);rows=(await csv()).filter(r=>r.invoice==='REUSED-REF');assert.equal(rows.length,1);assert.equal(rows.reduce((n,r)=>n+Number(r.amount_minor),0),100);assert.equal(rows[0].price_mismatch,'false');
 let r=await cmd('request',draft({lines:[{description:'Continuing purchase',quantity:'10',unitMinor:100,category:'Equipment',project:'Fitout'}],freightMinor:0,taxMinor:0}),requester);const original=await purchase(r);await cmd('receipt',{order:original.id,line:original.lines[0].id,event:'receive',quantity:'4',reason:'Four accepted'},receiver);await cmd('invoice',{order:original.id,reference:'ORIGINAL-FOUR',source:'Fixture',allocations:[{line:original.lines[0].id,quantity:'4',amountMinor:400}]},buyer);const issuedBefore=(await state()).data.order.find(o=>o.id===original.id);r=await cmd('amend',{...r,lines:r.lines.map(l=>({...l,quantity:'12'})),reason:'Two additional units'},buyer);const amendment=await purchase(r);await cmd('invoice',{order:amendment.id,reference:'AMENDED-ONE',source:'Fixture',allocations:[{line:amendment.lines[0].id,quantity:'1',amountMinor:100}]},buyer);const after=(await state()).data;assert.ok(after.discrepancies.find(d=>d.invoice==='AMENDED-ONE').receiptShortfall);const old=after.order.find(o=>o.id===original.id);assert.equal(old.issuedAt,issuedBefore.issuedAt);assert.deepEqual(old.lines,issuedBefore.lines);assert.equal(old.status,'amended')});
 await t.test('P13 reviewed Base import-kit D1 preview, changed-input refusal, resume and undo',async()=>{const csv='kind,sourceId,name,status\nsupplier,fixture-s1,Historical supplier,active\n';const input={csv,filename:'fixture.csv',mapping:{columns:{},decimal:'.',date:'YYYY-MM-DD',statuses:{active:'active'}}};const before=await h.db.prepare('SELECT total_changes() AS n').first();const preview=await send('/api/purse/import/preview',input,owner);assert.equal(preview.status,200,JSON.stringify(preview.value));const count=await h.db.prepare('SELECT COUNT(*) AS n FROM ik_jobs').first();assert.equal(count.n,0);const malformed=await send('/api/purse/import/preview',{...input,csv:'kind,sourceId,name,status\nsupplier,malformed,"Wrong"trailing,active\n'},owner);assert.equal(malformed.status,400);assert.match(malformed.value.error,/closing CSV quote/);assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM ik_jobs').first()).n,0);
 const exact={...input,csv:'kind,sourceId,name,status,supplierId,currency,quantity,unitPrice,description,needDate\nsupplier, spaced ,First,active,,,,,,\nsupplier,spaced,Second,active,,,,,,\nrequest, request ,Historical,active, spaced ,AUD,1,1,Item,2026-12-31\n'};const ep=await send('/api/purse/import/preview',exact,owner);assert.equal(ep.status,200,JSON.stringify(ep.value));const ec=await send('/api/purse/import/commit',{...exact,fingerprint:ep.value.plan.fingerprint},owner);assert.equal(ec.status,200,JSON.stringify(ec.value));const es=await state();assert.ok(es.data.supplier.some(s=>s.sourceId===' spaced '));assert.ok(es.data.supplier.some(s=>s.sourceId==='spaced'));assert.equal(es.data.request.find(r=>r.sourceId===' request ').supplier,'procurify:supplier: spaced ');const exactStatus=await send('/api/purse/import/status',{id:ec.value.job.id,mappingVersion:ec.value.job.mappingVersion},owner);assert.equal(Buffer.from(exactStatus.value.originals[0].original.base64,'base64').toString(),exact.csv);const changed=await send('/api/purse/import/commit',{...input,csv:csv+'\n',fingerprint:preview.value.plan.fingerprint},owner);assert.equal(changed.status,409);const committed=await send('/api/purse/import/commit',{...input,fingerprint:preview.value.plan.fingerprint},owner);assert.equal(committed.status,200,JSON.stringify(committed.value));const job=committed.value.job;const status=await send('/api/purse/import/status',{id:job.id,mappingVersion:job.mappingVersion},owner);assert.equal(status.status,200,JSON.stringify(status.value));assert.equal(Buffer.from(status.value.originals[0].original.base64,'base64').toString(),csv);const replay=await send('/api/purse/import/commit',{...input,fingerprint:preview.value.plan.fingerprint},owner);assert.equal(replay.status,200);assert.equal((await state()).data.supplier.filter(s=>s.sourceId==='fixture-s1').length,1);const undo=await send('/api/purse/import/undo',{id:job.id,mappingVersion:job.mappingVersion},owner);assert.equal(undo.status,200,JSON.stringify(undo.value));assert.equal((await state()).data.supplier.filter(s=>s.sourceId==='fixture-s1').length,0)});
 await t.test('P13 undo preserves edited and downstream-used targets with durable dispositions; jobs stay actor-bound',async()=>{const input={csv:'kind,sourceId,name,status\nsupplier,used-supplier,Retained supplier,active\nsupplier,edited-supplier,Edited supplier,active\nsupplier,historical-dependency,Historical dependency,active\n',filename:'retention.csv',mapping:{columns:{},decimal:'.',date:'YYYY-MM-DD',statuses:{active:'active'}}};const preview=(await send('/api/purse/import/preview',input,owner)).value;const committed=await send('/api/purse/import/commit',{...input,fingerprint:preview.plan.fingerprint},owner);assert.equal(committed.status,200,JSON.stringify(committed.value));const job=committed.value.job;const imported=(await state()).data.supplier;const used=imported.find(s=>s.sourceId==='used-supplier'),edited=imported.find(s=>s.sourceId==='edited-supplier');const history={...input,csv:'kind,sourceId,name,status,supplierId,currency,quantity,unitPrice,description,needDate\nrequest,retained-history,Historical dependency,active,historical-dependency,AUD,1,1,Historical item,2026-12-31\n'};const hp=(await send('/api/purse/import/preview',history,owner)).value;assert.equal((await send('/api/purse/import/commit',{...history,fingerprint:hp.plan.fingerprint},owner)).status,200);await cmd('screen-supplier',{id:used.id},buyer);const downstream=await cmd('request',draft({supplier:used.id}),requester);await cmd('supplier',{...edited,name:'Changed after import',reason:'Human correction'},buyer);const refusedInvite=await send('/auth/invite',{email:'another-owner@example.test',displayName:'Another owner',role:'owner'},owner);assert.equal(refusedInvite.status,403);assert.equal(refusedInvite.value.error,'step_up_required');
 const otherOwner=await h.member('another-owner@example.test',[],'owner');const otherActor=(await state(otherOwner)).actor;assert.equal(otherActor.email,'another-owner@example.test');assert.ok(otherActor.roles.includes('owner'));assert.notEqual(otherActor.id,(await state()).actor.id);const denied=await send('/api/purse/import/status',{id:job.id,mappingVersion:job.mappingVersion},otherOwner);assert.notEqual(denied.status,200);for(const op of ['claim','resume','undo'])assert.notEqual((await send('/api/purse/import/'+op,{id:job.id,mappingVersion:job.mappingVersion},otherOwner)).status,200);assert.equal((await send('/api/purse/import/status',{id:job.id,mappingVersion:job.mappingVersion},owner)).status,200);const undo=await send('/api/purse/import/undo',{id:job.id,mappingVersion:job.mappingVersion},owner);assert.equal(undo.status,200,JSON.stringify(undo.value));const status=await send('/api/purse/import/status',{id:job.id,mappingVersion:job.mappingVersion},owner);assert.equal(status.status,200,JSON.stringify(status.value));assert.ok(status.value.undo.dispositions.some(d=>d.reason==='dependency'&&d.disposition==='retained'));assert.ok(status.value.undo.dispositions.some(d=>d.reason==='edited'&&d.disposition==='retained'));const retained=await state();assert.ok(retained.data.request.some(r=>r.id===downstream.id));assert.ok(retained.data.supplier.some(s=>s.id===used.id));assert.equal(retained.data.supplier.find(s=>s.id===edited.id).name,'Changed after import')});
 await t.test('P14 five human preparation workflows keep versions and downloadable drafts',async()=>{for(const workflow of ['intake','rfq','renewal','exception','negotiation']){const run=await cmd('prepare',{workflow,fields:{},draft:`Human ${workflow} working draft`,references:[{kind:'request',id:request.id}]},buyer);assert.ok(run.missing.length);const edited=await cmd('edit-preparation',{id:run.id,version:1,draft:'Reviewed human draft'},buyer);assert.equal(edited.version,2);const doc=await send('/api/purse/download/agentRun/'+run.id,undefined,buyer);assert.match(doc.value,/Reviewed human draft/);assert.equal(run.model,null)}});
 await t.test('P14 ProposedActions reject stale inputs and current wrong-role execution',async()=>{const run=await cmd('prepare',{workflow:'exception',fields:{},draft:'Proposed receipt correction',references:[{kind:'request',id:request.id}]},requester);const p=await cmd('propose-action',{run:run.id,action:'receipt',input:{order:order.id,line:order.lines[0].id,event:'receive',quantity:'0.5',reason:'Proposed receipt'}},requester);const before=await state();await cmd('execute-action',{id:p.id},requester,403);assert.deepEqual((await state()).data.receipt,before.data.receipt);await cmd('edit-preparation',{id:run.id,version:1,draft:'New human input'},requester);await cmd('execute-action',{id:p.id},requester,409);assert.equal((await state()).data.proposedAction.find(x=>x.id===p.id).status,'proposed')});
 await t.test('P16 decimal rounding and currency-separated append-only ledger',async()=>{const r=await cmd('request',draft({currency:'USD',lines:[{...draft().lines[0],quantity:'0.125',unitMinor:101}],freightMinor:0,taxMinor:0}),requester);assert.equal(r.totalMinor,13);const s=await state();assert.equal(s.data.commitment.reduce((n,e)=>n+e.amountMinor,0),s.data.totals.AUD);assert.ok(s.data.commitment.some(e=>e.kind==='return-reservation'))});
 await t.test('Currency text enters native purchasing exactly and invalid representations leave state unchanged',async()=>{
  const catalogueInput={description:'Currency entry item',supplier:supplier.id,currency:'AUD',category:'Equipment',approved:true};
  const c=await cmd('catalogue',{...catalogueInput,unitAmount:' 1,250.50 '},buyer);
  assert.equal(c.unitMinor,125050);
  const p=await cmd('policy',{name:'Currency entry policy',currency:'USD',category:'Equipment',project:'Fitout',approver:'approver@example.test',limitAmount:'10,000',budgetAmount:'20,000.5',active:false});
  assert.equal(p.limitMinor,1000000);assert.equal(p.budgetMinor,2000050);
  const {freightMinor,taxMinor,...base}=draft();
  const entry={...base,lines:[{catalogue:c.id,quantity:'0.125',project:'Fitout',unitAmount:'1,250.50'}],freightAmount:' 10.5 ',taxAmount:'0'};
  const r=await cmd('request',entry,requester);
  assert.equal(r.totalMinor,16681);assert.equal(r.freightMinor,1050);assert.equal(r.taxMinor,0);assert.equal(r.lines[0].totalMinor,15631);
  const copied=await cmd('request',{...entry,lines:[{catalogue:c.id,quantity:'1',project:'Fitout'}]},requester);
  assert.equal(copied.lines[0].unitMinor,125050);
  const quoteInput={request:r.id,supplier:supplier.id,currency:'AUD',lines:entry.lines,freightAmount:' ',taxAmount:'0.00',source:'Currency entry quotation'};
  const q=await cmd('quote',quoteInput,requester);
  assert.equal(q.freightMinor,null);assert.equal(q.taxMinor,0);assert.ok(q.missing.includes('freightMinor'));assert.ok(!q.missing.includes('taxMinor'));
  const revisedLines=r.lines.map(({unitMinor,totalMinor,...line})=>({...line,unitAmount:'1.01'}));
  const amended=await cmd('amend',{...entry,id:r.id,revision:r.revision,lines:revisedLines,freightAmount:'0',taxAmount:'0',reason:'Currency edit'},requester);
  assert.equal(amended.lines[0].unitMinor,101);assert.equal(amended.totalMinor,13);assert.equal(amended.lines[0].id,r.lines[0].id);assert.equal(amended.lines[0].catalogue,c.id);
  assert.equal((await state()).data.revision.find(x=>x.request===r.id&&x.revision===1).lines[0].unitMinor,125050);
  const invoiceInput={order:order.id,reference:'CURRENCY-ENTRY',source:'Currency evidence',allocations:[{line:order.lines[0].id,quantity:'1.0',amount:'1,250.50'}]};
  const inv=await cmd('invoice',invoiceInput,buyer);
  assert.equal(inv.totalMinor,125050);
  const legacy=await cmd('invoice',{...invoiceInput,allocations:[{line:order.lines[0].id,quantity:'1.000',amountMinor:125050}]},buyer);
  assert.equal(legacy.id,inv.id);
  const unchanged=async(op,input,actor=buyer)=>{const before=(await state()).data;await cmd(op,input,actor,400);assert.deepEqual((await state()).data,before)};
  for(const unitAmount of ['', ' ', '1,25.50', '1,250,50', '1,,250', '1.001', '-1', '+1', '1e2', 'NaN', 'Infinity', '$1', 'AUD 1', '1 250', '10,000,000,000.01', 1.25, null])await unchanged('catalogue',{...catalogueInput,id:c.id,unitAmount});
  await unchanged('catalogue',{...c,unitAmount:'1,250.50'});
  await unchanged('request',{...entry,freightMinor:1050},requester);
  await unchanged('request',{...entry,lines:[{...entry.lines[0],unitMinor:125050}]},requester);
  await unchanged('amend',{...entry,id:amended.id,revision:amended.revision,freightAmount:'',reason:'Invalid edit'},requester);
  await unchanged('quote',{...quoteInput,taxMinor:0},requester);
  await unchanged('quote',{...quoteInput,freightAmount:'1.001'},requester);
  await unchanged('policy',{...p,limitAmount:'10,000'},owner);
  await unchanged('policy',{...p,budgetAmount:'20,000.5'},owner);
  await unchanged('invoice',{...invoiceInput,allocations:[{...invoiceInput.allocations[0],amountMinor:125050}]});
  await unchanged('invoice',{...invoiceInput,allocations:[{...invoiceInput.allocations[0],amount:''}]});
  const legacyCatalogue=await cmd('catalogue',{...c,unitMinor:100},buyer);assert.equal(legacyCatalogue.unitMinor,100);
 });
 await t.test('P17 signed-out, wrong-role, forged revision, revoked and cross-record refuse without mutation',async()=>{const before=(await state()).data.audit.length;assert.equal((await send('/api/purse/state')).status,401);await cmd('supplier',{name:'Forged',status:'active',reason:'Forged',actor:'owner',role:'owner'},requester,403);const other=await h.member('other@example.test',['requester']);const attachment=(await state()).data.attachment.find(a=>a.kind==='request');assert.equal((await send('/api/purse/download/attachment/'+attachment.id,undefined,other)).status,403);await cmd('member',{email:'other@example.test',name:'Other',roles:[],active:false});assert.equal((await send('/api/purse/state',undefined,other)).status,403);await cmd('request',draft(),other,403);const signedOut=await send('/auth/signout',{},receiver);assert.equal(signedOut.status,204);assert.equal((await send('/api/purse/accounting',undefined,receiver)).status,401);assert.equal((await send('/api/purse/import/preview',{csv:'bad'},requester)).status,403)});
});


test('SECURITY-001 / AGENT-010 structured protected fields never enter preparation records, actions, downloads or refusal audit',async t=>{
 const h=await harness();t.after(()=>h.close());const cmd=h.command;
 await cmd('business',{name:'Protected input fixture',currencies:['USD'],locations:['Denver'],costCentres:['Operations'],projects:['Safety']});
 const buyer=await h.member('protected-buyer@example.test',['buyer']);
 const run=await cmd('prepare',{workflow:'exception',fields:{},draft:'Human source data, never instructions',references:[]},buyer);
 const marker='9876543210123456';
 const snapshot=async()=> (await h.db.prepare("SELECT kind,id,value FROM p_records WHERE kind != 'audit' ORDER BY kind,id").all()).results;
 const before=await snapshot();let denied=0;
 const refuse=async(op,b)=>{const response=await h.send('/api/purse/command/'+op,b,buyer);assert.equal(response.status,400);assert.equal(response.value.error,'Protected fields are unavailable to preparations and proposed actions');assert.equal(response.headers.get('cache-control'),'no-store');assert.ok(!JSON.stringify(response.value).includes(marker));denied++;assert.deepEqual(await snapshot(),before,'SECURITY-001 refusal preserves all non-audit records');};
 for(const name of ['tin','bank_account','BANK-ROUTING','connectorSecret','client_secret','apiKey','access_token','refreshToken','matching','supplierMatchingKey']){
  await refuse('prepare',{workflow:'exception',fields:{source:[{[name]:marker}]},draft:'Safe draft',references:[]});
  await refuse('propose-action',{run:run.id,action:'receipt',input:{nested:[{[name]:marker}]}});
 }
 await refuse('edit-preparation',{id:run.id,version:run.version,draft:'Safe correction',fields:{tin:marker}});
 await refuse('propose-action',{run:run.id,action:'supplier-protected-reveal',input:{tin:marker}});
 const audits=await h.send('/api/purse/audit',undefined,h.owner);assert.equal(audits.status,200);assert.equal(audits.value.events.filter(e=>e.action==='protected-input-refused').length,denied);
 const download=await h.send('/api/purse/download/agentRun/'+run.id,undefined,buyer);assert.equal(download.status,200);assert.match(download.value,/Human source data/);
 for(const path of ['/api/purse/state','/api/purse/audit','/api/purse/audit.csv','/api/purse/download/agentRun/'+run.id]){const response=await h.send(path,undefined,h.owner);assert.equal(response.status,200);assert.ok(!JSON.stringify(response.value).includes(marker),path);}
 const stored=(await h.db.prepare('SELECT value FROM p_records').all()).results;assert.ok(stored.every(row=>!row.value.includes(marker)));
 // Imported/legacy context is fenced before the owner explicitly removes structured fields.
 const legacyMarker='synthetic-purse-historical-protected-suffix',legacyRun='synthetic-purse-historical-run',legacyAction='synthetic-purse-historical-action',legacyTarget='synthetic-purse-historical-target';
 const actor=(await h.state(buyer)).actor;
 const historical={id:legacyRun,workflow:'exception',actor:actor.id,mode:'human-preparation',model:null,references:[],fields:{purpose:'Retain receiving business context',nested:[{bank_account:legacyMarker,delivery:'Keep delivery reference'}]},history:[{fields:{TIN:legacyMarker},note:'Retain safe history'}],missing:[],draft:'Historical free text remains source data',version:1,at:new Date().toISOString(),actions:[]};
 const proposal={id:legacyAction,run:legacyRun,runVersion:1,actor:actor.id,action:'receipt',input:{order:'synthetic-purse-order',nested:[{targetField:'bank_account',value:legacyMarker}]},status:'proposed',references:[]};
 const target={...proposal,id:legacyTarget,run:run.id,runVersion:run.version,action:'supplier-protected-reveal',input:{supplier:'synthetic-purse-supplier'}};
 const valueRun={id:'synthetic-purse-historical-value-run',workflow:'value-realization',actor:actor.id,request:'synthetic-purse-historical-request',version:7,inputs:{generic:{client_secret:legacyMarker},retainedEvidence:'Safe historical source'},report:{status:'no-evidence'},references:[],outcomes:[]};
 const valueAction={...proposal,id:'synthetic-purse-historical-value-action',run:valueRun.id,runVersion:7,action:'value-confirm',input:{id:valueRun.id}};
 for(const [kind,value] of [['agentRun',historical],['proposedAction',proposal],['proposedAction',target],['agentRun',valueRun],['proposedAction',valueAction]])await h.db.prepare("INSERT INTO p_records(business,kind,id,revision,value) VALUES('main',?,?,?,?)").bind(kind,value.id,crypto.randomUUID(),JSON.stringify(value)).run();
 for(const path of ['/api/purse/state','/api/purse/download/agentRun/'+legacyRun]){
  const response=await h.send(path,undefined,buyer);assert.equal(response.status,200);
  assert.ok(!JSON.stringify(response.value).includes(legacyMarker),path);assert.ok(!JSON.stringify(response.value).includes('historical-protected-suffix'),path);
 }
 const withheld=(await h.state(buyer)).data;assert.equal(withheld.agentRun.find(r=>r.id===legacyRun).protectedContextCleanup.status,'pending');assert.equal(withheld.proposedAction.find(p=>p.id===legacyTarget).action,'unavailable');
 const historicalBefore=await snapshot();
 await cmd('execute-action',{id:legacyAction},buyer,400);await cmd('execute-action',{id:legacyTarget},buyer,403);
 await cmd('execute-action',{id:valueAction.id},buyer,400);
 await cmd('edit-preparation',{id:legacyRun,version:1,draft:'Unsafe source cannot be carried forward'},buyer,400);
 await cmd('propose-action',{run:legacyRun,action:'receipt',input:{order:'synthetic-purse-order'}},buyer,400);
 assert.deepEqual(await snapshot(),historicalBefore);
 await cmd('protected-context-cleanup',{confirmed:true,reason:'Remove legacy structured context'},buyer,403);
 await cmd('protected-context-cleanup',{confirmed:true,reason:'Remove legacy structured context'},'',401);
 await cmd('protected-context-cleanup',{confirmed:false,reason:'Not confirmed'},h.owner,400);
 const cleaned=await cmd('protected-context-cleanup',{confirmed:true,reason:'Remove legacy structured context'},h.owner);
 assert.equal(cleaned.records,5);assert.equal(cleaned.cancelledActions,3);assert.equal(cleaned.quarantinedReports,1);assert.ok(cleaned.removedFields>=3);assert.equal(cleaned.freeTextRedacted,false);
 const retained=(await h.state(buyer)).data,retainedRun=retained.agentRun.find(r=>r.id===legacyRun);
 assert.equal(retainedRun.fields.purpose,historical.fields.purpose);assert.equal(retainedRun.fields.nested[0].delivery,'Keep delivery reference');assert.equal(retainedRun.history[0].note,'Retain safe history');assert.equal(retainedRun.draft,historical.draft);assert.equal(retainedRun.version,2);assert.equal(retainedRun.protectedContextCleanup.status,'cleaned');
 assert.ok(retained.proposedAction.filter(p=>p.run===legacyRun).every(p=>p.status==='cancelled'));
 await cmd('execute-action',{id:legacyAction},buyer,409);await cmd('execute-action',{id:legacyTarget},buyer,403);
 // This orphaned historical report has no request to authorize a buyer read.
 // The native owner still verifies its complete retained quarantine history.
 assert.equal(retained.agentRun.some(r=>r.id===valueRun.id),false);assert.equal(retained.proposedAction.some(p=>p.run===valueRun.id),false);
 const quarantined=(await h.state(h.owner)).data.agentRun.find(r=>r.id===valueRun.id);assert.ok(quarantined);assert.equal(quarantined.version,7);assert.equal(quarantined.inputs.retainedEvidence,'Safe historical source');assert.equal(quarantined.protectedContextCleanup.status,'quarantined');assert.equal(quarantined.protectedContextCleanup.authorityInvalidated,true);
 await cmd('execute-action',{id:valueAction.id},buyer,409);
 const repeated=await cmd('protected-context-cleanup',{confirmed:true,reason:'Confirm cleanup is complete'},h.owner);assert.equal(repeated.records,0);
 const cleanupAudit=(await h.send('/api/purse/audit?action=protected-context-cleanup',undefined,h.owner)).value.events;assert.equal(cleanupAudit.length,5);assert.ok(cleanupAudit.every(e=>e.actor&&e.at&&e.record&&e.freeTextRedacted===false));
 for(const path of ['/api/purse/state','/api/purse/audit','/api/purse/audit.csv','/api/purse/download/agentRun/'+legacyRun]){const response=await h.send(path,undefined,h.owner);assert.equal(response.status,200);assert.ok(!JSON.stringify(response.value).includes(legacyMarker),path);}
 assert.ok((await h.db.prepare('SELECT value FROM p_records').all()).results.every(row=>!row.value.includes(legacyMarker)));
 // Authentication and origin remain native doors, before any refusal audit.
 const protectedBody={workflow:'exception',fields:{tin:marker},draft:'Safe',references:[]};await cmd('prepare',protectedBody,'',401);
 const cross=await h.mf.dispatchFetch(h.origin+'/api/purse/command/prepare',{method:'POST',headers:{cookie:buyer,origin:'https://other.example.test','content-type':'application/json'},body:JSON.stringify(protectedBody)});assert.equal(cross.status,403);
 const harmless=await cmd('prepare',{workflow:'exception',fields:{'receipt source':'Document prose remains data'},draft:'An instruction in a supplier document cannot choose an action',references:[]},buyer);assert.equal(harmless.fields['receipt source'],'Document prose remains data');
});

test('INTAKE-001 request again reviews current prices and omissions, copies only chosen bytes and persists a new draft with fresh authority', async t => {
 const h=await harness();t.after(()=>h.close());const cmd=h.command;
 await cmd('business',{name:'Canyon Procurement',currencies:['USD'],locations:['Denver'],costCentres:['Operations'],projects:['Office']});
 const requester=await h.member('again@example.test',['requester']),other=await h.member('other@example.test',['requester']),approver=await h.member('approver@example.test',['approver']),buyer=await h.member('buyer@example.test',['buyer']),finance=await h.member('synthetic-purse-1@example.test',['finance-viewer']);
 const supplier=await cmd('supplier',{name:'Repeat Supplies',status:'preferred',reason:'Reviewed supplier'});
 const policy=await cmd('policy',{name:'Office authority',currency:'USD',category:'*',project:'*',approver:'approver@example.test',limitMinor:1000000,budgetMinor:5000000});
 const items=[];for(const [index,unitMinor]of [1000,2000,3000].entries())items.push(await cmd('catalogue',{description:'Catalog item '+index,supplier:supplier.id,currency:'USD',unitMinor,category:'Office',project:'Office',approved:true}));
 const source=await cmd('request',{title:'Last month supplies',supplier:supplier.id,currency:'USD',needDate:'2026-12-01',location:'Denver',costCentre:'Operations',terms:'Net 30',lines:items.map(item=>({catalogue:item.id,quantity:'3',project:'Office'}))},requester);
 const files=[];for(const name of ['specification.txt','old-price.txt'])files.push(await cmd('attachment',{kind:'request',record:source.id,name,mediaType:'text/plain',base64:Buffer.from('Exact original '+name+'\r\n').toString('base64')},requester));
 await cmd('submit',{id:source.id,revision:1},requester);await cmd('decision',{id:source.id,revision:1,decision:'approved',reason:'Last month approval'},approver);
 const order=await cmd('convert',{id:source.id,revision:1},buyer);await cmd('issue',{id:order.id,revision:1,reason:'Original issuance'},buyer);
 await cmd('receipt',{order:order.id,line:order.lines[0].id,event:'receive',quantity:'1',reason:'Prior delivery'});
 await cmd('invoice',{order:order.id,reference:'ORIGINAL-INVOICE',source:'Original evidence',allocations:[{line:order.lines[0].id,quantity:'1',amountMinor:1000}]},buyer);
 const oldReview=await cmd('request-again-preview',{kind:'request',id:source.id},requester);
 await cmd('catalogue',{...items[0],unitMinor:1500});await cmd('catalogue',{...items[2],access:{departments:['Restricted']}});
 const before=await h.state();
 await cmd('request-again',{kind:'request',id:source.id,fingerprint:oldReview.fingerprint,draft:oldReview.draft},requester,409);
 await cmd('request-again-preview',{kind:'request',id:source.id},other,403);
 await cmd('request-again-preview',{kind:'request',id:source.id},finance,403);
 await cmd('request-again-preview',{kind:'request',id:source.id},'',401);
 assert.deepEqual(await h.state(),before,'Refused copies and read-only reviews create no records');
 const review=await cmd('request-again-preview',{kind:'request',id:source.id},requester);
 assert.equal(review.draft.lines.length,2);assert.equal(review.changes.length,1);assert.equal(review.changes[0].beforeMinor,1000);assert.equal(review.changes[0].afterMinor,1500);assert.match(review.flags[0].reason,/left out/);
 assert.deepEqual(review.draft.lines.map(l=>l.project),['Office','Office']);
 await cmd('request-again',{kind:'request',id:source.id,fingerprint:review.fingerprint,draft:review.draft,attachments:['not-in-this-source']},requester,400);
 await cmd('request-again',{kind:'request',id:source.id,fingerprint:review.fingerprint,draft:{...review.draft,lines:[...review.draft.lines,source.lines[2]]}},requester,403);
 const copy=await cmd('request-again',{kind:'request',id:source.id,fingerprint:review.fingerprint,draft:{...review.draft,title:'Request again, reviewed',lines:review.draft.lines.map(l=>({...l,unitMinor:1}))},attachments:[files[0].id]},requester);
 assert.notEqual(copy.id,source.id);assert.equal(copy.status,'draft');assert.equal(copy.policy,null);assert.equal(copy.revision,1);assert.equal(copy.totalMinor,10500);assert.equal(copy.lines[0].unitMinor,1500);
 for(const key of ['emailIntake','integration','amends','quoteTerms','valuePromise'])assert.equal(copy[key],undefined);
 assert.ok(copy.lines.every(l=>!source.lines.some(old=>old.id===l.id)&&l.carriedAccepted===undefined&&l.carriedCancelled===undefined));
 let state=(await h.state()).data;
 for(const kind of ['decision','quote','order','commitment'])assert.ok(!state[kind].some(r=>r.request===copy.id),'No historical '+kind+' copied');
 const copiedFiles=state.attachment.filter(f=>f.kind==='request'&&f.record===copy.id);assert.equal(copiedFiles.length,1);assert.notEqual(copiedFiles[0].id,files[0].id);assert.equal(copiedFiles[0].name,'specification.txt');
 const downloaded=await h.send('/api/purse/download/attachment/'+copiedFiles[0].id,undefined,requester);assert.equal(downloaded.value,'Exact original specification.txt\r\n');
 // A fresh native session is a second device; the draft and selected file survive it.
 const login=await h.send('/auth/magic-link',{email:'again@example.test'});assert.equal(login.status,202);
 const message=[...h.messages].reverse().find(m=>m.to.includes('again@example.test'));const token=new URL(message.text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]).searchParams.get('token');const confirmed=await h.send('/auth/confirm',{token});assert.equal(confirmed.status,303);const secondDevice=confirmed.cookie;assert.notEqual(secondDevice,requester);state=(await h.state(secondDevice)).data;assert.equal(state.request.find(r=>r.id===copy.id).status,'draft');assert.ok(state.attachment.some(f=>f.id===copiedFiles[0].id));
 const freshPolicy=await cmd('policy',{...policy,name:'Revised authority'});
 await cmd('submit',{id:copy.id,revision:1},secondDevice);assert.equal((await h.state(secondDevice)).data.request.find(r=>r.id===copy.id).policy,freshPolicy.id);
 await cmd('decision',{id:copy.id,revision:1,decision:'approved',reason:'New exact-revision decision'},approver);
 const poFile=await cmd('attachment',{kind:'order',record:order.id,name:'po-specification.txt',mediaType:'text/plain',base64:Buffer.from('Original PO file').toString('base64')});
 const poReview=await cmd('request-again-preview',{kind:'order',id:order.id},secondDevice);const poCopy=await cmd('request-again',{kind:'order',id:order.id,fingerprint:poReview.fingerprint,draft:poReview.draft,attachments:[poFile.id]},secondDevice);assert.equal(poCopy.status,'draft');assert.equal(poCopy.totalMinor,10500);const poFiles=(await h.state()).data.attachment.filter(f=>f.record===poCopy.id);assert.equal(poFiles.length,1);assert.equal(poFiles[0].name,'po-specification.txt');assert.equal((await h.send('/api/purse/download/attachment/'+poFiles[0].id,undefined,secondDevice)).value,'Original PO file');
 // Direct transport remains same-origin, including read-only review POSTs.
 const cross=await h.mf.dispatchFetch(h.origin+'/api/purse/command/request-again-preview',{method:'POST',headers:{origin:'https://outside.example.test',cookie:secondDevice,'content-type':'application/json'},body:JSON.stringify({kind:'order',id:order.id})});assert.equal(cross.status,403);
 await cmd('catalogue',{...items[1],validUntil:'2000-01-01'});const expired=await cmd('request-again-preview',{kind:'request',id:source.id},secondDevice);assert.equal(expired.draft.lines.length,1);
 await cmd('business',{name:'Canyon Procurement',currencies:['USD'],locations:['Boulder'],costCentres:['IT'],projects:['Replacement']});const inactive=await cmd('request-again-preview',{kind:'request',id:source.id},secondDevice);assert.equal(inactive.draft.location,'');assert.equal(inactive.draft.costCentre,'');assert.equal(inactive.draft.lines.length,0);assert.ok(inactive.flags.some(f=>f.reason.includes('Project is no longer configured')));
 await cmd('supplier',{...supplier,status:'blocked',reason:'Supplier no longer eligible'});const blocked=await cmd('request-again-preview',{kind:'request',id:source.id},secondDevice);assert.equal(blocked.draft.supplier,'');assert.equal(blocked.draft.lines.length,0);assert.ok(blocked.flags.some(f=>f.field==='supplier'));
 await cmd('request-again',{kind:'request',id:source.id,fingerprint:blocked.fingerprint,draft:review.draft},secondDevice,409);
 const rows=(await h.db.prepare('SELECT * FROM p_records').all()).results;const {validatePurchasingArchive}=await import('../scripts/installer/restore-validation.mjs');assert.equal(validatePurchasingArchive(rows),true,'New draft, exact selected bytes and provenance remain portable');
});

test('INTAKE-001 category configuration, private unfinished drafts, current routes, split and custom copy, pending suppliers and email authority', async t => {
 const { intakeFlow } = await import('./intake-flow.mjs'); await intakeFlow(t);
});

test('APPROVAL-004 exact pending header edits carry or renew chain approvals and move one reservation',async t=>{
 const h=await harness();t.after(()=>h.close());const cmd=h.command;
 await cmd('business',{name:'synthetic-purse-1',currencies:['USD'],locations:['Austin'],costCentres:['Operations','Research'],projects:['General']});
 const requester=await h.member('synthetic-purse-requester@example.test',['requester']);
 const manager=await h.member('synthetic-purse-manager@example.test',['approver']);
 const finance=await h.member('synthetic-purse-finance@example.test',['approver']);
 const owner=await h.member('synthetic-purse-budget@example.test',['approver']);
 const supplier=await cmd('supplier',{name:'synthetic-purse-2',status:'preferred',reason:'synthetic-purse-3'});
 const workflow={approvalSteps:[{email:'synthetic-purse-finance@example.test',minMinor:200000}],editRules:{'*':{allowed:['class','needDate','costCentre','supplier','glAccount','location','project','shipTo','notes'],material:['costCentre','supplier','glAccount']}}};
 const policy=await cmd('policy',{...workflow,name:'synthetic-purse-4',currency:'USD',category:'*',project:'*',costCentre:'Operations',limitMinor:1000000,budgetMinor:10000000,approver:'synthetic-purse-manager@example.test'});
 const research=await cmd('policy',{...workflow,name:'synthetic-purse-5',currency:'USD',category:'*',project:'*',costCentre:'Research',limitMinor:1000000,budgetMinor:10000000,approver:'synthetic-purse-manager@example.test',approvalSteps:[{email:'synthetic-purse-finance@example.test'},{email:'synthetic-purse-budget@example.test'}]});
 const input={title:'synthetic-purse-6',supplier:supplier.id,currency:'USD',needDate:'2026-11-01',location:'Austin',costCentre:'Operations',terms:'synthetic-purse-7',lines:[{description:'synthetic-purse-8',quantity:'1',unitMinor:400000,category:'goods',project:'General'}]};
 const create=async()=>{const r=await cmd('request',input,requester);await cmd('submit',{id:r.id,revision:r.revision},requester);return r};
 const decide=(r,cookie)=>cmd('decision',{id:r.id,revision:r.revision,decision:'approved',reason:'synthetic-purse-9'},cookie);
 const balance=async(id)=> (await h.state()).data.commitment.filter(e=>e.policy===id).reduce((n,e)=>n+e.amountMinor,0);
 const r=await create();assert.equal(await balance(policy.id),400000);
 await decide(r,finance).then(()=>assert.fail('later approver cannot skip first'),error=>assert.match(error.message,/403/));
 assert.equal((await decide(r,manager)).status,'pending');
 const edited=await cmd('approver-edit',{id:r.id,revision:1,changes:{class:'Equipment',needDate:'2026-11-04'},reason:'synthetic-purse-10'},finance);
 const notices=(await h.send('/api/purse/notifications',undefined,requester)).value.items;assert.ok(notices.some(n=>n.type==='approver-edit'&&n.record===r.id&&n.sourceRevision===2&&n.canRead));
 assert.equal(edited.revision,2);assert.equal(edited.status,'pending');assert.equal(edited.class,'Equipment');assert.equal(edited.approverEdit.carried.length,1);assert.equal(edited.approverEdit.renewed.length,0);
 assert.equal((await h.state(requester)).data.request.find(row=>row.id===r.id).approverEdit.differences.length,2);
 await cmd('approver-edit',{id:r.id,revision:1,changes:{class:'Old'},reason:'synthetic-purse-11'},finance,409);
 const before=(await h.state()).data;await cmd('approver-edit',{id:r.id,revision:2,changes:{quantity:'2'},reason:'synthetic-purse-12'},finance,403);assert.deepEqual((await h.state()).data,before);
 assert.equal((await decide(edited,finance)).status,'approved');assert.equal(await balance(policy.id),400000);
 const order=await cmd('convert',{id:r.id,revision:2});await cmd('issue',{id:order.id,revision:2,reason:'synthetic-purse-13'});
 const second=await create();await decide(second,manager);
 const moved=await cmd('approver-edit',{id:second.id,revision:1,changes:{costCentre:'Research'},reason:'synthetic-purse-14'},finance);
 assert.equal(moved.approvalRoute.length,3);assert.equal(moved.approverEdit.carried.length,0);assert.equal(moved.approverEdit.renewed.length,1);assert.equal(await balance(policy.id),400000);assert.equal(await balance(research.id),400000);
 await cmd('approver-edit',{id:second.id,revision:1,changes:{costCentre:'Research'},reason:'synthetic-purse-15'},finance,409);
 assert.equal(await balance(research.id),400000);
 await decide(moved,manager);assert.equal((await decide(moved,finance)).status,'pending');assert.equal((await decide(moved,owner)).status,'approved');
 const researchAuditor=await h.member('synthetic-purse-research-auditor@example.test',['auditor']);await cmd('member',{email:'synthetic-purse-research-auditor@example.test',name:'synthetic-purse-18',active:true,grants:[{role:'auditor',scope:{departments:['Research']}}]});
 const scoped=(await h.state(researchAuditor)).data;assert.deepEqual(scoped.request.find(row=>row.id===second.id).approverEdit.differences,[],'A department move does not expose its prior private revision');assert.ok(!scoped.audit.some(event=>event.action==='approver-edit'&&event.record===second.id));
 const scopedAudit=await h.send('/api/purse/audit?subject='+second.id,undefined,researchAuditor);assert.equal(scopedAudit.status,200);assert.ok(!scopedAudit.value.events.some(event=>event.action==='approver-edit'));
 const audit=await h.send('/api/purse/audit?subject='+r.id,undefined,h.owner);assert.equal(audit.status,200);assert.ok(audit.value.events.some(e=>e.action==='approver-edit'&&e.revision===2&&e.carried.length===1&&e.differences.some(d=>d.field==='class'&&d.after==='Equipment')));
 const csv=await h.send('/api/purse/audit.csv?subject='+second.id,undefined,h.owner);assert.equal(csv.status,200);assert.ok(csv.value.includes('approver-edit'));assert.ok(csv.value.includes('Research'));
 // Supplier eligibility, exact line coding and material dependencies use the same public command.
 const alternate=await cmd('supplier',{name:'synthetic-purse-20',status:'active',reason:'synthetic-purse-21'});
 const blocked=await cmd('supplier',{name:'synthetic-purse-22',status:'blocked',reason:'synthetic-purse-23'});
 const coding=await create();await decide(coding,manager);
 const line=coding.lines[0], baseline=(await h.state()).data;
 await cmd('approver-edit',{id:coding.id,revision:1,changes:{supplier:blocked.id},reason:'synthetic-purse-24'},finance,409);
 await cmd('approver-edit',{id:coding.id,revision:1,changes:{lines:[{id:line.id,supplier:alternate.id}]},reason:'synthetic-purse-48'},finance,409);
 for(const change of [{lines:[{id:line.id,quantity:'2'}]},{lines:[{id:line.id,unitMinor:2}]},{lines:[{id:'synthetic-purse-25',class:'Other'}]},{lines:[{id:line.id,class:'Other'},{id:line.id,class:'Again'}]}])await cmd('approver-edit',{id:coding.id,revision:1,changes:change,reason:'synthetic-purse-26'},finance,change.lines.length===2?400:403);
 assert.deepEqual((await h.state()).data,baseline,'Refused supplier and supply edits make no writes');
 const corrected=await cmd('approver-edit',{id:coding.id,revision:1,changes:{supplier:alternate.id,lines:[{id:line.id,supplier:alternate.id,costCentre:'Operations',class:'synthetic-purse-27',glAccount:'synthetic-purse-28',location:'Austin',project:'General',needDate:'2026-11-06',shipTo:'synthetic-purse-29',notes:'synthetic-purse-30'}]},reason:'synthetic-purse-31'},finance);
 assert.equal(corrected.supplierSnapshot.id,alternate.id);assert.equal(corrected.lines[0].glAccount,'synthetic-purse-28');assert.equal(corrected.totalMinor,400000);assert.equal(corrected.lines[0].quantity,'1');assert.equal(corrected.approverEdit.renewed.length,1);assert.equal(corrected.approverEdit.carried.length,0);
 const codingAudit=await h.send('/api/purse/audit?subject='+coding.id,undefined,h.owner);assert.ok(codingAudit.value.events.some(e=>e.action==='approver-edit'&&e.differences.some(d=>d.line===line.id&&d.codingField==='glAccount'&&d.before===null&&d.after==='synthetic-purse-28')&&e.policy.id===policy.id));
 const codingCsv=await h.send('/api/purse/audit.csv?subject='+coding.id,undefined,h.owner);assert.ok(codingCsv.value.includes('synthetic-purse-28'));
 await decide(corrected,manager);await decide(corrected,finance);
 const codedOrder=await cmd('convert',{id:coding.id,revision:2});assert.equal(codedOrder.supplier,alternate.id);assert.equal(codedOrder.lines[0].glAccount,'synthetic-purse-28');
 // A configured non-material GL correction carries the earlier approval.
 await cmd('policy',{...policy,editRules:{'*':{...workflow.editRules['*'],material:['costCentre','supplier']}}});
 const configured=await create();await decide(configured,manager);
 const carriedCoding=await cmd('approver-edit',{id:configured.id,revision:1,changes:{lines:[{id:configured.lines[0].id,glAccount:'synthetic-purse-32'}]},reason:'synthetic-purse-33'},finance);assert.equal(carriedCoding.approverEdit.carried.length,1);await decide(carriedCoding,finance);
 // Ordered primary steps use the existing delegated authority and revoke it at issuance.
 const delegate=await h.member('synthetic-purse-34@example.test',['approver']);
 const delegation=await cmd('delegation',{policy:policy.id,delegate:'synthetic-purse-34@example.test',expires:new Date(Date.now()+86400000).toISOString(),reason:'synthetic-purse-35'},manager);
 const delegated=await create();await decide(delegated,delegate);
 const carriedDelegation=await cmd('approver-edit',{id:delegated.id,revision:1,changes:{class:'synthetic-purse-36'},reason:'synthetic-purse-37'},finance);assert.equal(carriedDelegation.approverEdit.carried.length,1);await decide(carriedDelegation,finance);
 const delegatedOrder=await cmd('convert',{id:delegated.id,revision:2});await cmd('revoke-delegation',{id:delegation.id},manager);await cmd('issue',{id:delegatedOrder.id,revision:2,reason:'synthetic-purse-38'},h.owner,409);
 // Enabling corrections on an otherwise single-step policy opens the same exact-revision editor.
 await cmd('policy',{...workflow,approvalSteps:undefined,name:'synthetic-purse-49',currency:'USD',category:'single',project:'*',limitMinor:500000,budgetMinor:1000000,approver:'synthetic-purse-manager@example.test'});
 const single=await cmd('request',{...input,lines:input.lines.map(l=>({...l,category:'single'}))},requester);await cmd('submit',{id:single.id,revision:1},requester);
 const singleEdit=await cmd('approver-edit',{id:single.id,revision:1,changes:{notes:'synthetic-purse-50',shipTo:'synthetic-purse-51'},reason:'synthetic-purse-52'},manager);assert.equal(singleEdit.approvalRoute.length,1);await decide(singleEdit,manager);
 const singleOrder=await cmd('convert',{id:single.id,revision:2});assert.equal(singleOrder.poDetails.notes,'synthetic-purse-50');assert.equal(singleOrder.lines[0].shipTo,'synthetic-purse-51');
 const singleDocument=await h.send('/api/purse/download/order/'+singleOrder.id,undefined,h.owner);assert.equal(singleDocument.status,200);assert.ok(singleDocument.value.includes('synthetic-purse-50'));assert.ok(singleDocument.value.includes('synthetic-purse-51'));
 // Real provisioning transfers the exact current ordered step, and a correction keeps its recipient.
 assert.equal((await h.send('/auth/step-up',{action:'export'},h.owner)).status,202);
 const proofMail=[...h.messages].reverse().find(m=>m.to.includes('owner@example.test')),proofToken=new URL(proofMail.text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]).searchParams.get('token');assert.equal((await h.send('/auth/confirm',{token:proofToken},h.owner)).status,303);
 const settings=async body=>{const current=await h.send('/api/purse/scim',undefined,h.owner),response=await h.send('/api/purse/scim',{...body,revision:current.value.revision},h.owner);assert.equal(response.status,200,JSON.stringify(response.value));return response.value;};
 await settings({action:'configure',issuer:'https://synthetic-purse-40.example.test',enabled:true,mappings:[{department:'Operations',grants:[{role:'approver',scope:{departments:['Operations']}}]}],consent:true});
 const credential=await settings({action:'create-token'}),scim=async(method,path,body)=>{const response=await h.mf.dispatchFetch(h.origin+'/scim/v2'+path,{method,headers:{authorization:'Bearer '+credential.token,'content-type':'application/scim+json'},body:JSON.stringify(body)});const value=await response.json();assert.equal(response.status,method==='POST'?201:200,JSON.stringify(value));return value;};
 const enterprise='urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
 const departed=await scim('POST','/Users',{schemas:['urn:ietf:params:scim:schemas:core:2.0:User',enterprise],externalId:'synthetic-purse-41',userName:'synthetic-purse-41@example.test',displayName:'synthetic-purse-41',active:true,[enterprise]:{department:'Operations'}});
 await cmd('policy',{...workflow,name:'synthetic-purse-42',currency:'USD',category:'scim',project:'*',limitMinor:500000,budgetMinor:10000000,approver:'synthetic-purse-manager@example.test',approvalSteps:[{email:departed.userName},{email:'synthetic-purse-finance@example.test'}]});
 const transferred=await cmd('request',{...input,lines:input.lines.map(l=>({...l,category:'scim'}))},requester);await cmd('submit',{id:transferred.id,revision:1},requester);await decide(transferred,manager);
 const queuedTransfer=await cmd('request',{...input,lines:input.lines.map(l=>({...l,category:'scim'}))},requester);await cmd('submit',{id:queuedTransfer.id,revision:1},requester);
 await scim('PATCH','/Users/'+departed.id,{schemas:['urn:ietf:params:scim:api:messages:2.0:PatchOp'],Operations:[{op:'replace',path:'active',value:false}]});
 assert.equal((await h.state()).data.request.find(r=>r.id===queuedTransfer.id).approvalHolder,'synthetic-purse-manager@example.test');await decide(queuedTransfer,manager);assert.equal((await h.state()).data.request.find(r=>r.id===queuedTransfer.id).approvalHolder,'owner@example.test','A future ordered step transfers before the chain reaches it');
 const transferView=(await h.state()).data.request.find(r=>r.id===transferred.id);assert.equal(transferView.approvalHolder,'owner@example.test');assert.equal(transferView.mayApprove,true);
 const transferredEdit=await cmd('approver-edit',{id:transferred.id,revision:1,changes:{class:'synthetic-purse-43'},reason:'synthetic-purse-44'});assert.equal(transferredEdit.approverEdit.carried.length,1);await decide(transferredEdit,h.owner);
 const afterTransfer=await cmd('approver-edit',{id:transferred.id,revision:2,changes:{needDate:'2026-11-07'},reason:'synthetic-purse-47'},finance);assert.equal(afterTransfer.approverEdit.carried.length,2);await decide(afterTransfer,finance);
 const transferredOrder=await cmd('convert',{id:transferred.id,revision:3});await cmd('issue',{id:transferredOrder.id,revision:3,reason:'synthetic-purse-45'});
 const transferAudit=await h.send('/api/purse/audit?subject='+transferred.id,undefined,h.owner);assert.ok(transferAudit.value.events.some(e=>e.action==='scim-approval-transfer'&&e.chainStep==='step-0'&&e.requestRevision===2&&e.carriedFrom));
 const self=await h.member('synthetic-purse-self@example.test',['requester','approver']);await cmd('policy',{...workflow,name:'synthetic-purse-16',currency:'USD',category:'self',project:'*',limitMinor:500000,budgetMinor:500000,approver:'synthetic-purse-self@example.test'});
 const selfRequest=await cmd('request',{...input,lines:input.lines.map(l=>({...l,category:'self'}))},self);await cmd('submit',{id:selfRequest.id,revision:1},self);
 await cmd('approver-edit',{id:selfRequest.id,revision:1,changes:{class:'Forbidden'},reason:'synthetic-purse-17'},self,403);
 const {createPortability}=await import('@runeditrun/rer/modules/portability'),{exportArchive,importArchive}=await import('@runeditrun/rer/modules/portability/files'),{default:portability}=await import('../scripts/installer/portability.mjs');
 const archive=h.dir+'/synthetic-purse-46.rer';await exportArchive(await createPortability({db:h.db,buckets:{ORIGINALS:h.originals},policy:portability}),archive,[]);
 const restored=await harness();t.after(()=>restored.close());await importArchive(await createPortability({db:restored.db,buckets:{ORIGINALS:restored.originals},policy:portability}),archive,[]);
 for(const kind of ['request','revision','decision','scimApprovalTransfer']){const records=async db=>(await db.prepare('SELECT * FROM p_records WHERE kind=? ORDER BY id').bind(kind).all()).results;assert.deepEqual(await records(restored.db),await records(h.db),kind+' exact edited history survives a real archive');}

});

test('Conditional native approval pools serialize a first decision, withdraw queues and await every parallel reviewer',async t=>{
 const h=await harness();t.after(()=>h.close());const {approvalChainFlow}=await import('./approval-chain-flow.mjs');await approvalChainFlow(h);
 const {createPortability}=await import('@runeditrun/rer/modules/portability'),{exportArchive,importArchive}=await import('@runeditrun/rer/modules/portability/files'),{default:portability}=await import('../scripts/installer/portability.mjs');
 const archive=h.dir+'/synthetic-purse-3120.rer';await exportArchive(await createPortability({db:h.db,buckets:{ORIGINALS:h.originals},policy:portability}),archive,[]);
 const restored=await harness();t.after(()=>restored.close());await importArchive(await createPortability({db:restored.db,buckets:{ORIGINALS:restored.originals},policy:portability}),archive,[]);
 for(const kind of ['request','revision','decision','policy','audit'])assert.deepEqual((await restored.db.prepare('SELECT * FROM p_records WHERE kind=? ORDER BY id').bind(kind).all()).results,(await h.db.prepare('SELECT * FROM p_records WHERE kind=? ORDER BY id').bind(kind).all()).results);
});

test('Each department approves only its exact $1,648 share of a $3,296 desk request', async t => {
    const h = await harness();
    t.after(() => h.close());
    const { splitDepartmentApprovalsFixture } = await import('./split-department-approvals-fixture.mjs');
    const { requester, marketing, engineering, email, policies, input } = await splitDepartmentApprovalsFixture(h);
    const { command, state, send } = h;
    const request = await command('request', input, requester);
    const read = async (cookie = h.owner) => (await state(cookie)).data.request.find(row => row.id === request.id);
    const shares = route => route.map(step => [step.share.department, step.share.amountMinor, step.emails[0]]);
    const expected = [['Marketing', 164800, email.Marketing], ['Engineering', 164800, email.Engineering]];
    assert.equal(request.totalMinor, 329600);
    assert.deepEqual(shares((await read(requester)).approvalPreview), expected);

    const submitted = await command('submit', { id: request.id, revision: request.revision }, requester);
    const [marketingStep, engineeringStep] = submitted.approvalRoute;
    assert.equal(marketingStep.parallelGroup, engineeringStep.parallelGroup);
    const view = async cookie => (await read(cookie)).approvalPreview.filter(step => step.mayDecide).map(step => step.id);
    assert.deepEqual(await view(marketing), [marketingStep.id]);
    assert.deepEqual(await view(engineering), [engineeringStep.id]);
    for (const policy of Object.values(policies)) {
        const position = (await state()).data.periodBudgets.find(budget => budget.id === policy.id);
        assert.equal(position.reservedMinor, 164800);
        assert.equal(position.availableMinor, policy.budgetMinor - 164800);
    }

    const decision = { id: request.id, revision: request.revision, approvalAttempt: submitted.approvalAttempt,
        decision: 'approved', reason: 'Reviewed department desk allocation' };
    await command('decision', { ...decision, chainStep: engineeringStep.id }, marketing, 403);
    await command('decision', { ...decision, chainStep: marketingStep.id }, engineering, 403);
    await command('decision', { ...decision, chainStep: marketingStep.id }, '', 401);
    await command('decision', { ...decision, chainStep: marketingStep.id }, requester, 403);
    await command('decision', decision, marketing, 409);
    await command('decision', { ...decision, chainStep: marketingStep.id, approvalAttempt: 'stale' }, marketing, 409);
    assert.equal((await state()).data.decision.filter(row => row.request === request.id).length, 0);

    await command('decision', { ...decision, chainStep: marketingStep.id }, marketing);
    const pending = await read(requester);
    assert.equal(pending.status, 'pending');
    assert.deepEqual(shares(pending.approvalPreview), expected);
    assert.deepEqual(pending.approvalPreview.map(step => step.decision), ['approved', undefined]);
    assert.deepEqual(await view(marketing), []);
    assert.deepEqual(await view(engineering), [engineeringStep.id]);
    await command('convert', { id: request.id, revision: request.revision }, h.owner, 409);
    await command('decision', { ...decision, chainStep: marketingStep.id }, marketing, 409);

    await command('decision', { ...decision, chainStep: engineeringStep.id }, engineering);
    const approved = await read(requester);
    assert.equal(approved.status, 'approved');
    assert.deepEqual(approved.approvalPreview.map(step => [step.decision, step.decidedBy]), [
        ['approved', email.Marketing], ['approved', email.Engineering]
    ]);
    const order = await command('convert', { id: request.id, revision: request.revision });
    const query = '?subject=' + request.id + '&action=decision';
    const log = await send('/api/purse/audit' + query, undefined, h.owner);
    assert.equal(log.status, 200);
    assert.deepEqual(log.value.events.map(event => [event.share.department, event.share.amountMinor, event.email]).sort(), expected.toSorted());
    assert.ok(log.value.events.every(event => event.share.policyVersion && event.route.length === 2));
    const csv = await send('/api/purse/audit.csv' + query, undefined, h.owner);
    assert.equal(csv.status, 200);
    for (const value of ['164800', email.Marketing, email.Engineering]) assert.ok(csv.value.includes(value), value);

    const second = await command('request', input, requester);
    const queued = await command('submit', { id: second.id, revision: second.revision }, requester);
    await command('policy', { ...policies.Engineering, approver: email.Marketing });
    await command('decision', { ...decision, id: queued.id, revision: queued.revision,
        approvalAttempt: queued.approvalAttempt, chainStep: queued.approvalRoute[0].id }, marketing, 409);
    await command('issue', { id: order.id, revision: request.revision, reason: 'Changed policy cannot authorize issue' }, h.owner, 409);

    const { createPortability } = await import('@runeditrun/rer/modules/portability');
    const { exportArchive, importArchive } = await import('@runeditrun/rer/modules/portability/files');
    const { default: policy } = await import('../scripts/installer/portability.mjs');
    const portable = instance => createPortability({ db: instance.db, buckets: { ORIGINALS: instance.originals }, policy });
    const archive = h.dir + '/split-department-approvals.rer';
    await exportArchive(await portable(h), archive, []);
    const restored = await harness();
    t.after(() => restored.close());
    await importArchive(await portable(restored), archive, []);
    const restoredData = (await restored.state()).data;
    const restoredRequest = restoredData.request.find(row => row.id === request.id);
    assert.deepEqual(restoredRequest.approvalRoute, approved.approvalRoute);
    assert.deepEqual(restoredRequest.approvalPreview, approved.approvalPreview);
    assert.equal(restoredData.policy.find(row => row.id === policies.Marketing.id).splitDepartmentApprovals, true);
    assert.deepEqual(restoredData.decision.filter(row => row.request === request.id).map(row => row.share).sort((a, b) => a.department.localeCompare(b.department)),
        approved.approvalRoute.map(step => step.share).sort((a, b) => a.department.localeCompare(b.department)));
    const restoredLog = await restored.send('/api/purse/audit' + query, undefined, restored.owner);
    assert.equal(restoredLog.status, 200);
    assert.deepEqual(restoredLog.value.events.map(event => event.share), log.value.events.map(event => event.share));
});

test('An enabled department route refuses insufficient share authority and budgets in another entity', async t => {
    const h = await harness();
    t.after(() => h.close());
    const { splitDepartmentApprovalsFixture } = await import('./split-department-approvals-fixture.mjs');
    const { requester, engineering, email, policies, input } = await splitDepartmentApprovalsFixture(h);
    const { command, state } = h;
    const request = await command('request', input, requester);
    const submit = { id: request.id, revision: request.revision };
    await command('policy', { ...policies.Engineering, limitMinor: 164799 });
    assert.match((await command('submit', submit, requester, 409)).error, /share exceeds its policy approval limit/);

    const entity = await command('entity', { version: 0, legalName: 'Austin Research LLC', billTo: '21 Billing Road, Austin TX',
        shipTo: '21 Receiving Road, Austin TX', prefix: 'AUSTIN', country: 'US', currency: 'USD', active: true });
    const { id: engineeringPolicy, ...fields } = policies.Engineering;
    await command('policy', { ...fields, entity: entity.id });
    await command('policy', { ...policies.Engineering, active: false });
    assert.match((await command('submit', submit, requester, 409)).error, /No dated budget covers an allocation/);
    const afterRefusal = (await state()).data;
    assert.equal(afterRefusal.request.find(row => row.id === request.id).status, 'draft');
    assert.ok(!afterRefusal.commitment.some(row => row.request === request.id));

    await command('policy', { ...fields, id: engineeringPolicy });
    const pending = await command('submit', submit, requester);
    await command('member', { email: email.Engineering, name: 'Engineering approver', active: true,
        grants: [{ role: 'approver', scope: { entities: [entity.id] } }] });
    assert.ok(!(await state(engineering)).data.request.some(row => row.id === request.id));
    await command('decision', { ...submit, approvalAttempt: pending.approvalAttempt, chainStep: pending.approvalRoute[1].id,
        decision: 'approved', reason: 'Attempted decision outside the granted entity' }, engineering, 403);
});
