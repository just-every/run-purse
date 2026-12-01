import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { createPortability } from '@runeditrun/rer/modules/portability';
import { exportArchive, importArchive } from '@runeditrun/rer/modules/portability/files';
import portability from '../scripts/installer/portability.mjs';
import { validatePurchasingArchive } from '../scripts/installer/restore-validation.mjs';
import { harness } from './purse-harness.mjs';
import { reauthenticateErasure } from './erasure-flow.mjs';
import { shipmentFixture, shipmentAddress } from './shipment-references-fixture.mjs';

const rows = async h => (await h.db.prepare('SELECT * FROM p_records ORDER BY kind,id').all()).results;
const financial = data => data.filter(row => ['order','request','revision','receipt','invoice','commitment','policy','receiptPromptEvent'].includes(row.kind));
async function unchangedRefusal(h, operation, status) {
    const before = await rows(h), response = await operation();
    assert.equal(response.status, status, await response.text());
    assert.deepEqual(await rows(h), before, 'Refusal must change no purchasing or shipment history');
}

test('A supplier reports a partial package after acknowledgment without changing the PO receiving balance', async t => {
    const h = await harness(); t.after(() => h.close()); const f = await shipmentFixture(h, { multipleLines: true });
    assert.equal((await f.send()).status, 200);
    const line = f.order.lines[0], trackingNumber = 'synthetic-purse-6605';
    const form = new URLSearchParams({ decision: 'shipment-notice', revision: '1', carrier: 'UPS', trackingNumber,
        expectedArrival: '2026-11-10', line: line.id, ['shipped:' + line.id]: '0.500' });
    form.append('line', f.order.lines[1].id);
    form.set('shipped:' + f.order.lines[1].id, '');
    const submit = (body = form) => fetch(f.link(), { method: 'POST', headers: { origin: h.origin }, body });
    assert.doesNotMatch(await (await fetch(f.link())).text(), /Record shipment notice/);
    await unchangedRefusal(h, submit, 409);
    assert.equal((await f.respond(f.input({ decision: 'reject', promisedDate: null, shipment: undefined }))).status, 200);
    assert.doesNotMatch(await (await fetch(f.link())).text(), /Record shipment notice/);
    await unchangedRefusal(h, submit, 409);
    assert.equal((await f.respond(f.input({ version: 1 }))).status, 200);
    assert.match(await (await fetch(f.link())).text(), /Record shipment notice/);

    const json = { decision: 'shipment-notice', revision: 1, carrier: 'UPS', trackingNumber, expectedArrival: '2026-11-10', lines: [{ line: line.id, quantity: '0.5' }] };
    for (const [input, status] of [
        [{ revision: 2 }, 409], [{ order: f.initial.id }, 409], [{ expectedArrival: '2026-02-30' }, 400],
        [{ lines: [] }, 400], [{ lines: [...json.lines, ...json.lines] }, 409],
        [{ lines: [{ line: f.initial.lines[0].id, quantity: '1' }] }, 409],
        [{ lines: [{ line: line.id, quantity: '3' }] }, 400],
    ]) await unchangedRefusal(h, () => f.respond({ ...json, ...input }), status);

    const original = financial(await rows(h)), mailCount = h.messages.length;
    const before = (await h.state(f.receiver)).data.order.find(order => order.id === f.order.id);
    const [first, concurrent] = (await Promise.all([submit(), submit()])).sort((a, b) => a.status - b.status);
    assert.equal(first.status, 200);
    assert.ok([200, 409].includes(concurrent.status));
    assert.match(await first.text(), /Shipment notice recorded/);
    const recorded = await rows(h);
    assert.equal((await f.respond({ ...json, trackingNumber: trackingNumber.toUpperCase() })).status, 200);
    assert.deepEqual(await rows(h), recorded, 'Replaying equivalent package details adds no evidence or audit row');
    await unchangedRefusal(h, () => f.respond({ ...json, expectedArrival: '2026-11-11' }), 409);

    const after = (await h.state(f.receiver)).data.order.find(order => order.id === f.order.id);
    assert.equal(after.shipmentReferences.length, 2, 'Keeps the acknowledgment reference and one advance notice');
    const notice = after.shipmentReferences[1];
    assert.deepEqual({ order: notice.order, revision: notice.revision, advanceNotice: notice.advanceNotice,
        carrier: notice.carrier, trackingNumber: notice.trackingNumber, expectedArrival: notice.expectedArrival,
        lines: notice.lines, source: notice.source, carrierStatus: notice.carrierStatus }, {
        order: f.order.id, revision: 1, advanceNotice: true, carrier: 'UPS', trackingNumber, expectedArrival: '2026-11-10',
        lines: [{ line: line.id, quantity: '0.5', q: 500 }], source: 'supplier-reported', carrierStatus: 'unknown',
    });
    assert.deepEqual(after.positions, before.positions);
    assert.equal(after.receiptVersion, before.receiptVersion);
    assert.deepEqual((await h.state()).data.order.find(order => order.id === f.initial.id).shipmentReferences, []);
    assert.equal(await f.references(f.outsider), undefined);
    assert.deepEqual(financial(recorded), original);
    assert.equal(h.messages.length, mailCount);
    assert.equal(validatePurchasingArchive(recorded), true);
    await unchangedRefusal(h, () => f.respond(json, { origin: 'https://synthetic-purse-6607.test' }), 403);
    assert.equal((await h.send('/api/purse/order-send/' + f.order.id, undefined, f.outsider)).status, 403);
    assert.equal((await h.send('/api/purse/order-send/' + f.order.id + '/revoke', {}, f.buyer)).status, 200);
    await unchangedRefusal(h, submit, 410);
});

test('Supplier acknowledgment captures bounded shipment references, appends corrections and fences unsafe writes without changing purchasing', async t => {
    const h = await harness(); t.after(() => h.close()); const f = await shipmentFixture(h);
    assert.equal((await f.send()).status, 200);
    const original = financial(await rows(h)), mailCount = h.messages.length;
    const pdf = Buffer.from(await (await fetch(f.link().href + '/pdf')).arrayBuffer());
    for (const shipment of [{carrier:'Other',trackingNumber:'synthetic-purse-6605'}, {carrier:'UPS',trackingNumber:'bad value'}, {carrier:'UPS',trackingNumber:'x'.repeat(81)}, {carrier:'UPS',trackingNumber:shipmentAddress(6606)}, {carrier:'UPS',trackingNumber:'synthetic-purse-6605',order:f.initial.id}, {carrier:'UPS',trackingNumber:'synthetic-purse-6605',revision:2}, {carrier:'UPS',trackingNumber:'synthetic-purse-6605',correctionOf:'unrelated',reason:'Wrong order'}])
        await unchangedRefusal(h, () => f.respond(f.input({shipment})), shipment.order || shipment.revision || shipment.correctionOf ? 409 : 400);
    await unchangedRefusal(h, () => f.respond(f.input({revision:2})), 409);
    await unchangedRefusal(h, () => f.respond(f.input({order:f.initial.id})), 409);
    await unchangedRefusal(h, () => f.respond(f.input(), {origin:'https://synthetic-purse-6607.test'}), 403);
    await unchangedRefusal(h, () => f.respond(f.input(), {'sec-fetch-site':'cross-site'}), 403);
    await unchangedRefusal(h, () => f.respond(f.input({decision:'reject',promisedDate:null})), 409);
    const concurrent = await Promise.all([f.respond(), f.respond()]);
    assert.deepEqual(concurrent.map(result => result.status).sort(), [200,409]);
    const first = (await f.references())[0];
    assert.equal(first.carrier, 'UPS'); assert.equal(first.trackingNumber, 'synthetic-purse-6605');
    assert.equal(first.order, f.order.id); assert.equal(first.revision, 1); assert.equal(first.source, 'supplier-reported'); assert.equal(first.carrierStatus, 'unknown');
    const status = await h.send('/api/purse/order-send/' + f.order.id, undefined, f.receiver);
    assert.equal(status.status, 200); assert.equal(status.value.responses[0].shipmentReference, first.id); assert.equal(first.response, status.value.responses[0].id); assert.equal(first.send, status.value.event.id);
    await unchangedRefusal(h, () => f.respond(f.input({version:1})), 409);
    await unchangedRefusal(h, () => f.respond(f.input({version:1,shipment:{carrier:'FedEx',trackingNumber:'synthetic-purse-6608',correctionOf:first.id}})), 400);
    const corrected = f.input({version:1,shipment:{carrier:'FedEx',trackingNumber:'synthetic-purse-6608',correctionOf:first.id,reason:'Corrected supplier label'}});
    assert.deepEqual((await Promise.all([f.respond(corrected), f.respond(corrected)])).map(result => result.status).sort(), [200,409]);
    await unchangedRefusal(h, () => f.respond(f.input({version:2,shipment:{carrier:'DHL',trackingNumber:'synthetic-purse-6609',correctionOf:first.id,reason:'Stale correction'}})), 409);
    for (const [version,carrier,number] of [[2,'USPS',6610],[3,'DHL',6611]]) assert.equal((await f.respond(f.input({version,shipment:{carrier,trackingNumber:`synthetic-purse-${number}`}}))).status, 200);
    const history = await f.references(); assert.equal(history.length, 4); assert.deepEqual(history[0], first); assert.equal(history[1].correctionOf, first.id); assert.equal(history[1].reason, 'Corrected supplier label');
    assert.deepEqual(financial(await rows(h)), original); assert.equal(h.messages.length, mailCount, 'Tracking emits no delivery prompts or supplier sends');
    assert.deepEqual(Buffer.from(await (await fetch(f.link().href + '/pdf')).arrayBuffer()), pdf);
    const supplierPage = await (await fetch(f.link())).text(); for (const field of ['FedEx','synthetic-purse-6608','USPS','synthetic-purse-6610','DHL','synthetic-purse-6611','Carrier status unknown']) assert.ok(supplierPage.includes(field), field);
    const auditor = await h.member(shipmentAddress(6613), ['auditor']);
    await h.command('member',{email:shipmentAddress(6613),name:'Scoped audit reader',active:true,grants:[{role:'auditor',scope:{locations:['Austin']}}]});
    const csv = await h.send('/api/purse/audit.csv?subject=' + f.order.id, undefined, auditor); assert.equal(csv.status, 200);
    for (const field of ['shipment-reference-recorded',first.id,'synthetic-purse-6605','synthetic-purse-6608','Corrected supplier label']) assert.ok(csv.value.includes(field), field);
    await h.command('member',{email:shipmentAddress(6613),name:'Scoped audit reader',active:true,grants:[{role:'auditor',scope:{locations:['Denver']}}]});
    const scopedExport = await h.send('/api/purse/audit.csv?subject=' + f.order.id, undefined, auditor); assert.equal(scopedExport.status,200); assert.ok(!scopedExport.value.includes('synthetic-purse-6608'));
    const hidden = await h.state(f.outsider); assert.ok(!JSON.stringify(hidden).includes('synthetic-purse-6608'));
    const hiddenAudit = await h.send('/api/purse/audit.csv?subject=' + f.order.id, undefined, f.outsider); assert.ok(!JSON.stringify(hiddenAudit.value).includes('synthetic-purse-6608'));
    await h.command('member',{email:shipmentAddress(6602),name:'Scoped receiver',active:true,grants:[{role:'receiver',scope:{locations:['Denver']}}]});
    assert.equal((await f.references()), undefined, 'Receiver reads recheck current PO scope');
    assert.equal((await h.send('/api/purse/order-send/'+f.order.id,undefined,f.receiver)).status,403);
    assert.equal(validatePurchasingArchive(await rows(h)), true);
});

test('Shipment history survives archive and erasure while expired, withdrawn, superseded and revoked capabilities remain inert', async t => {
    const h = await harness(); t.after(() => h.close()); const f = await shipmentFixture(h);
    assert.equal((await f.send()).status,200); assert.equal((await f.respond()).status,200);
    const first = (await f.references())[0];
    const notice = { decision: 'shipment-notice', revision: 1, carrier: 'FedEx', trackingNumber: 'synthetic-purse-6615', expectedArrival: '2026-11-10', lines: [{ line: f.order.lines[0].id, quantity: '0.5' }] };
    assert.equal((await f.respond(notice)).status, 200);
    const correction = await f.respond(f.input({ version: 1, shipment: {
        carrier: notice.carrier, trackingNumber: notice.trackingNumber, correctionOf: first.id, reason: 'Replacement tracking label',
    } }));
    assert.equal(correction.status, 200, await correction.text());
    const original = await rows(h);
    const recordedNotice = (await f.references()).find(entry => entry.advanceNotice);
    const noticeEvidence = row => row.kind === 'shipmentReference' && row.id === recordedNotice.id
        || row.kind === 'audit' && JSON.parse(row.value).shipmentReference === recordedNotice.id;
    const expiredNotice = original.map(row => noticeEvidence(row)
        ? { ...row, value: JSON.stringify({ ...JSON.parse(row.value), at: '9999-01-01T00:00:00.000Z' }) } : row);
    assert.throws(() => validatePurchasingArchive(expiredNotice), error => error.code === 'purse_shipment_notice_time');
    const archive = join(h.dir,'shipment-history.rer');
    await exportArchive(await createPortability({db:h.db,buckets:{ORIGINALS:h.originals},policy:portability}),archive,[]);
    const restored = await harness({empty:true}); t.after(() => restored.close());
    await importArchive(await createPortability({db:restored.db,buckets:{ORIGINALS:restored.originals},policy:portability}),archive,[]);
    const restoredRows = await rows(restored);
    assert.deepEqual(restoredRows.filter(row => row.kind === 'shipmentReference' || noticeEvidence(row)),
        original.filter(row => row.kind === 'shipmentReference' || noticeEvidence(row)));
    const restoredUrl = new URL(f.link()); restoredUrl.host = new URL(restored.origin).host;
    assert.equal((await fetch(restoredUrl)).status,410); assert.equal((await fetch(restoredUrl,{method:'POST',headers:{origin:restored.origin,'content-type':'application/json'},body:JSON.stringify(f.input({version:2}))})).status,410);
    assert.equal((await restored.db.prepare('SELECT count(*) AS n FROM p_order_send_links').first()).n,0);
    const boot = await restored.send('/auth/bootstrap',{token:'synthetic-local-test-bootstrap-token-0123456789',displayName:'Restored owner'}); assert.equal(boot.status,303);
    const retained = (await restored.send('/api/purse/state',undefined,boot.cookie)).value.data.order.find(order=>order.id===f.order.id).shipmentReferences;
    assert.deepEqual(retained, await f.references()); assert.equal(retained[1].carrierStatus,'unknown');
    await h.command('member',{email:shipmentAddress(2804),name:'Buyer',active:false,roles:['buyer']});
    await unchangedRefusal(h, () => f.respond(f.input({version:2})),410); assert.equal((await fetch(f.link())).status,410);
    await h.command('member',{email:shipmentAddress(2804),name:'Buyer',active:true,roles:['buyer']});
    const principal = (await h.send('/auth/session',undefined,f.buyer)).value.operator;
    assert.equal((await h.send('/auth/operator/status',{operatorId:principal.id,status:'inactive'},h.owner)).status,200);
    await unchangedRefusal(h, () => f.respond(f.input({version:2})),410);
    assert.equal((await h.send('/auth/operator/status',{operatorId:principal.id,status:'active'},h.owner)).status,200);
    await unchangedRefusal(h, () => f.respond(f.input({version:2})),410);
    await reauthenticateErasure(h);
    const inventory = await h.send('/api/purse/erasure',undefined,h.owner);
    const preview = await h.send('/api/purse/erasure/preview',{kind:'contact',id:f.supplier.id,email:shipmentAddress(6603),revision:inventory.value.revision},h.owner); assert.equal(preview.status,200,JSON.stringify(preview.value));
    assert.ok(preview.value.fields.some(field=>field.kind==='shipmentReference'&&field.path.includes('trackingNumber')));
    const erased = await h.send('/api/purse/erasure/execute',{...preview.value.subject,revision:preview.value.revision,review:preview.value.review,fingerprint:preview.value.fingerprint,consent:true},h.owner); assert.equal(erased.status,200,JSON.stringify(erased.value));
    const anonymous = await rows(h); for (const value of ['synthetic-purse-6604','synthetic-purse-6605',notice.trackingNumber,shipmentAddress(6603),'Replacement tracking label']) assert.ok(!JSON.stringify(anonymous).includes(value),value);
    const history = (await h.state()).data.order.find(order=>order.id===f.order.id).shipmentReferences; assert.equal(history.length,3); assert.ok(history.every(entry=>entry.erasure&&entry.trackingNumber==='Personal data erased')); assert.equal(history[2].correctionOf,first.id);
    assert.equal(history[1].lines[0].q, 500);
    assert.equal(validatePurchasingArchive(anonymous),true);
    const erasedExport = await h.send('/api/purse/audit.csv?subject='+f.order.id,undefined,h.owner); assert.equal(erasedExport.status,200);
    for(const value of ['synthetic-purse-6605',notice.trackingNumber,'Replacement tracking label']) assert.ok(!erasedExport.value.includes(value));
    await unchangedRefusal(h, () => f.respond(f.input({version:2})),410);
    await unchangedRefusal(h, () => f.respond(notice), 410);
    const erasedArchive = join(h.dir,'anonymous-shipments.rer'); await exportArchive(await createPortability({db:h.db,buckets:{ORIGINALS:h.originals},policy:portability}),erasedArchive,[]);
    const erasedCopy = await harness({empty:true}); t.after(()=>erasedCopy.close());
    await importArchive(await createPortability({db:erasedCopy.db,buckets:{ORIGINALS:erasedCopy.originals},policy:portability}),erasedArchive,[]);
    assert.equal(validatePurchasingArchive(await rows(erasedCopy)),true); assert.deepEqual((await rows(erasedCopy)).filter(row=>row.kind==='shipmentReference'),anonymous.filter(row=>row.kind==='shipmentReference'));
    // Independent native links exercise real expiry, explicit withdrawal and source supersession.
    const expired = await harness(); t.after(()=>expired.close()); const e = await shipmentFixture(expired);
    const expiresAt = new Date(Date.now()+3000).toISOString(); assert.equal((await e.send({expiresAt})).status,200);
    await delay(Math.max(0,Date.parse(expiresAt)-Date.now()+30)); await unchangedRefusal(expired,()=>e.respond(),410);
    const withdrawn = await harness(); t.after(()=>withdrawn.close()); const w = await shipmentFixture(withdrawn); assert.equal((await w.send()).status,200);
    assert.equal((await withdrawn.send('/api/purse/order-send/'+w.order.id+'/revoke',{},w.buyer)).status,200); await unchangedRefusal(withdrawn,()=>w.respond(),410);
    const superseded = await harness(); t.after(()=>superseded.close()); const s = await shipmentFixture(superseded); assert.equal((await s.send()).status,200);
    await superseded.command('need-date-edit',{id:s.request.id,revision:1,needDate:'2026-11-09',reason:'A newer approved date revision'},s.requester); await unchangedRefusal(superseded,()=>s.respond(),410);
    const change = await s.send({order:s.order.id,revision:1}); assert.equal(change.status,409);
});
