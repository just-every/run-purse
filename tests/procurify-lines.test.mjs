import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createPortability} from '@runeditrun/rer/modules/portability';
import {exportArchive,importArchive} from '@runeditrun/rer/modules/portability/files';
import portability from '../scripts/installer/portability.mjs';
import {validatePurchasingArchive} from '../scripts/installer/restore-validation.mjs';
import {harness} from './purse-harness.mjs';
import {reauthenticateErasure} from './erasure-flow.mjs';
import {input,configure,importCall,ids,email} from './procurify-lines-fixture.mjs';

test('Procurify Vendors CSV imports reviewed suppliers once and keeps originals in the owning installation', async t => {
    const destination = await harness();
    t.after(() => destination.close());
    const other = await harness();
    t.after(() => other.close());
    const fixture = await readFile(new URL('./fixtures/procurify-vendors.csv', import.meta.url), 'utf8');
    const source = { format: 'procurify-vendors', filename: 'vendors.csv', csv: '\uFEFF' + fixture.replaceAll('\n', '\r\n') };
    const call = (op, body, expected, cookie) => importCall(destination, op, body, expected, cookie);
    const suppliers = async installation => (await installation.state()).data.supplier.filter(supplier => supplier.imported);

    await call('preview', source, 401, '');
    const requester = await destination.member(email(9100), ['requester']);
    await call('preview', source, 403, requester);
    const preview = await call('preview', source);
    assert.equal(preview.report.fixtureOnly, false);
    assert.equal(preview.report.inputRows, 15);
    assert.equal(preview.plan.counts.duplicates, 2);
    assert.equal(preview.plan.counts.effects, 13);
    assert.equal(preview.report.supplierDuplicates.length, 2);
    assert.deepEqual(preview.report.vendor, {
        previouslyImported: 0, originalOnly: ['Fax', 'Comment', 'Url', 'Payment Terms', 'Shipping Terms', 'Ship Via'],
    });
    assert.deepEqual(await suppliers(destination), []);
    assert.equal(await destination.db.prepare('SELECT COUNT(*) AS total FROM ik_jobs').first('total'), 0);

    const invalid = [
        [source.csv.replace('External ID', 'Supplier Code'), /Expected the Vendors CSV/],
        [source.csv.replace('青空計測,', ' ,'), /Vendor CSV row 4: Name is required/],
        [source.csv.replace('00043', '00042'), /Conflicting historical source identity on CSV rows 5 and 6/],
        [source.csv.replace('"Nord & Vale, Inc."', '"Nord & Vale, Inc."!'), /after closing CSV quote/],
    ];
    for (const [csv, message] of invalid) {
        const response = await call('preview', { ...source, csv }, 400);
        assert.match(response.error, message);
    }
    const approved = { ...source, fingerprint: preview.plan.fingerprint };
    await call('commit', { ...approved, csv: source.csv + '\r\n' }, 409);
    await call('commit', approved, 403, requester);
    await importCall(other, 'commit', approved, 401, destination.owner);
    await importCall(other, 'commit', approved, 409);
    assert.deepEqual(await suppliers(other), []);
    assert.equal(await other.db.prepare('SELECT COUNT(*) AS total FROM ik_jobs').first('total'), 0);

    const { job } = await call('commit', approved);
    assert.equal(job.state, 'completed');
    const records = await suppliers(destination);
    assert.equal(records.length, 13);
    assert.ok(records.every(supplier => supplier.status === 'pending_review'));
    const nord = records.find(supplier => supplier.sourceId === 'vendors:external-id:00041');
    assert.equal(nord.name, 'Nord & Vale, Inc.');
    assert.equal(nord.address, '14 "Foundry" Lane, Unit 5, Cambridge, MA, 02139, United States');
    assert.equal(nord.phone, '+1 617-555-0101');
    assert.deepEqual(nord.contacts, [{ name: 'Ana Núñez', email: 'orders@nord-vale.example' }]);
    const atelier = records.find(supplier => supplier.sourceId === 'vendors:name:Atelier Montréal');
    assert.equal(atelier.phone, '+1 514-555-0102');
    assert.deepEqual(atelier.contacts, [{ name: 'Atelier Montréal', email: 'ventes@atelier-mtl.example' }]);
    assert.deepEqual(records.find(supplier => supplier.name === '青空計測').contacts, []);
    assert.equal((await call('commit', approved)).job.id, job.id);
    assert.deepEqual(await suppliers(destination), records);

    const ref = { id: job.id, mappingVersion: job.mappingVersion };
    const { originals } = await call('status', ref);
    assert.deepEqual(Buffer.from(originals[0].original.base64, 'base64'), Buffer.from(source.csv, 'utf8'));
    assert.notEqual((await other.send('/api/purse/import/status', ref, other.owner)).status, 200);
    assert.notEqual((await destination.send('/api/purse/import/status', ref, requester)).status, 200);
    assert.deepEqual(await suppliers(other), []);

    // A different file with just one of two same-name vendors changes the
    // match context. The same source row keeps its original reviewed effect.
    const [header, ...lines] = fixture.trimEnd().split('\n');
    const repeat = lines.find(row => row.includes('00043'));
    const newRow = repeat.replace('00043', '00099');
    const followup = { ...source, filename: 'later-vendors.csv', csv: [header, newRow, repeat].join('\n') };
    const followupPreview = await call('preview', followup);
    assert.equal(followupPreview.report.vendor.previouslyImported, 1);
    assert.equal(followupPreview.plan.counts.rejected, 0);
    const changed = { ...followup, csv: [header, newRow, repeat.replace('8 Wharf Road', '9 Wharf Road')].join('\n') };
    const changedPreview = await call('preview', changed);
    assert.equal(changedPreview.plan.counts.rejected, 1);
    assert.match(changedPreview.plan.entries.find(entry => entry.rejection).rejection, /different source data/);
    await call('commit', { ...changed, fingerprint: changedPreview.plan.fingerprint }, 409);
    assert.equal(await destination.db.prepare('SELECT COUNT(*) AS total FROM ik_jobs').first('total'), 1);
    assert.deepEqual(await suppliers(destination), records);
    const followupCommit = { ...followup, fingerprint: followupPreview.plan.fingerprint };
    const { job: later } = await call('commit', followupCommit);
    assert.equal(later.state, 'completed');
    assert.equal((await suppliers(destination)).length, 14);
    assert.equal((await call('commit', followupCommit)).job.id, later.id);
    await call('undo', { id: later.id, mappingVersion: later.mappingVersion });
    assert.deepEqual(await suppliers(destination), records);

    await call('undo', ref);
    assert.deepEqual(await suppliers(destination), []);

    const editSource = { ...source, filename: 'vendor-for-native-review.csv', csv: [header, repeat].join('\n') };
    const editSourcePreview = await call('preview', editSource);
    const { job: editJob } = await call('commit', { ...editSource, fingerprint: editSourcePreview.plan.fingerprint });
    const [supplier] = await suppliers(destination);
    const edited = await destination.command('supplier', { ...supplier, phone: '+1 503-555-0199', reason: 'Corrected by the purchasing team' });
    const editedPreview = await call('preview', editSource);
    assert.equal(editedPreview.plan.counts.rejected, 1);
    assert.match(editedPreview.plan.entries[0].rejection, /changed in Purse/);
    await call('commit', { ...editSource, fingerprint: editedPreview.plan.fingerprint }, 409);
    await call('undo', { id: editJob.id, mappingVersion: editJob.mappingVersion });
    assert.equal((await suppliers(destination)).find(current => current.id === edited.id).phone, edited.phone);
});

test('Reviewed historical multi-line migration reconciles exact source identities, stays inert and continues safely through undo, restore and erasure', async t => {
    const h=await harness();t.after(()=>h.close());await configure(h);
    const source=await input();const columns=source.csv.split('\n')[0].split(',').length;source.csv += Array.from({length:45},(_,i)=>['supplier','synthetic-purse-resume-'+i,'','Synthetic resume '+i,'active',...Array(columns-5).fill('')].join(',')).join('\n')+'\n';const call=(op,body,status=200,cookie=h.owner)=>importCall(h,op,body,status,cookie);
    const rows=async db=>(await db.prepare('SELECT * FROM p_records ORDER BY kind,id').all()).results;
    const jobSnapshot=async()=>{const result=await h.db.prepare('SELECT * FROM ik_jobs').all();assert.ok(Number.isFinite(result.meta.duration)&&result.meta.duration>=0);const {duration,...meta}=result.meta;return {...result,meta};};
    const before=await rows(h.db),jobs=await jobSnapshot();
    const preview=await call('preview',source);assert.deepEqual(await rows(h.db),before);assert.deepEqual(await jobSnapshot(),jobs);
    assert.deepEqual(preview.report.reconciliation.map(r=>[r.kind,r.currency,r.period,r.records,r.lines,r.totalMinor]),[
        ['request','USD','2026-10',1,2,105000],['request','EUR','2026-09',1,1,3000],['order','USD','2026-10',1,2,105000],['order','EUR','2026-09',1,1,3000],['invoice','USD','2026-10',1,2,40000],['invoice','EUR','2026-09',1,1,1500]
    ]);
    const changed=[{...source,csv:source.csv+'\n'},{...source,mapping:{...source.mapping,columns:{...source.mapping.columns,description:'name'}}},{...source,mapping:{...source.mapping,statuses:{...source.mapping.statuses,approved:'different-history'}}}];
    for(const value of changed)await call('commit',{...value,fingerprint:preview.plan.fingerprint},409);
    const bad=[source.csv.replace(' line 2 ',' line 1 '),source.csv.replace('request, synthetic-purse-request , line 2 ,Synthetic history','request, synthetic-purse-request , line 2 ,Conflicting header'),source.csv.replaceAll(' line 2 ',' missing-line ' ).replace('order, synthetic-purse-order , missing-line ','order, synthetic-purse-order , line 2 '),source.csv.replace('""order-line"": ""Grant B""','""unknown-definition"": ""Grant B""'), source.csv.replace('Source header grant','Vendor bank account'), source.csv.replace('order, synthetic-purse-order , line 1 ,','order, synthetic-purse-order ,,')];
    for(const csv of bad){assert.notEqual(csv,source.csv);const response=await h.send('/api/purse/import/preview',{...source,csv},h.owner);assert.ok(response.status>=400 || response.value.report.unresolved.length>0,JSON.stringify(response.value));const attempt=await h.send('/api/purse/import/commit',{...source,csv,fingerprint:response.value.plan?.fingerprint ?? preview.plan.fingerprint},h.owner);assert.ok(attempt.status>=400,JSON.stringify(attempt.value));assert.deepEqual(await rows(h.db),before);}
    const unauthorized=await h.member(email(9101),['requester']);await call('preview',source,403,unauthorized);assert.equal((await h.send('/api/purse/import/preview',source)).status,401);
    const committed=await call('commit',{...source,fingerprint:preview.plan.fingerprint}),job=committed.job,ref={id:job.id,mappingVersion:job.mappingVersion};
    assert.equal(job.checkpoint,40);assert.ok(job.total>40);assert.equal((await call('resume',ref)).state,'completed');
    const snapshot=await rows(h.db);await call('resume',ref);await call('resume',ref);assert.deepEqual(await rows(h.db),snapshot);assert.equal((await call('commit',{...source,fingerprint:preview.plan.fingerprint})).job.id,job.id);
    const status=await call('status',ref);assert.equal(Buffer.from(status.originals[0].original.base64,'base64').toString(),source.csv);
    assert.deepEqual(status.report.historicalRecords.find(r=>r.id===ids.order).sourceRows.map(r=>r.row),[13,14]);
    let data=(await h.state()).data;const order=data.order.find(r=>r.id===ids.order),invoice=data.invoice.find(r=>r.id===ids.invoice),request=data.request.find(r=>r.id===ids.request);
    assert.equal(order.lines.length,2);assert.deepEqual(order.lines.map(l=>l.sourceLineId),[' line 1 ',' line 2 ']);assert.equal(order.sourceId,' synthetic-purse-order ');assert.equal(order.lines[0].unitMinor,6000);assert.equal(order.lines[1].totalMinor,40000);assert.equal(invoice.totalMinor,40000);assert.deepEqual(invoice.allocations.map(a=>[a.line,a.q,a.amountMinor]),[[order.lines[0].id,5000,30000],[order.lines[1].id,1000,10000]]);
    assert.deepEqual(order.historicalFields.map(f=>[f.sourceId,f.value]),[['order-header','Grant A']]);assert.deepEqual(order.lines.map(l=>l.historicalFields[0].value),['Grant A','Grant B']);assert.equal(data.importField.length,6);assert.equal(data.intakeForm.length,0);assert.equal(data.decision.length,0);assert.equal(data.commitment.length,0);assert.deepEqual(data.totals,{});assert.equal(order.status,'imported');assert.equal(invoice.paymentApproval,undefined);assert.equal(request.policy,null);assert.ok(data.supplier.filter(s=>s.imported).every(s=>s.status==='pending_review'));
    await h.command('convert',{id:request.id,revision:1},h.owner,409);await h.command('issue',{id:order.id},h.owner,409);assert.deepEqual((await h.state()).data.commitment,[]);
    assert.equal(validatePurchasingArchive(await rows(h.db)),true);
    const archive=join(h.dir,'synthetic-purse-history.rer');await exportArchive(await createPortability({db:h.db,buckets:{ORIGINALS:h.originals},policy:portability}),archive,[]);
    const restored=await harness();t.after(()=>restored.close());await importArchive(await createPortability({db:restored.db,buckets:{ORIGINALS:restored.originals},policy:portability}),archive,[]);
    let restoredData=(await restored.state()).data;assert.deepEqual(restoredData.order.find(r=>r.id===ids.order).lines,order.lines);assert.deepEqual(restoredData.importField,data.importField);assert.equal(restoredData.decision.length,0);assert.equal(restoredData.commitment.length,0);
    for(const op of ['status','resume','undo'])assert.notEqual((await restored.send('/api/purse/import/'+op,ref,restored.owner)).status,200);
    assert.ok(restoredData.importJobs.find(j=>j.id===job.id).canClaim);await importCall(restored,'claim',ref);await importCall(restored,'resume',ref);const claimed=await importCall(restored,'status',ref);assert.equal(Buffer.from(claimed.originals[0].original.base64,'base64').toString(),source.csv);assert.deepEqual(claimed.report.reconciliation,preview.report.reconciliation);
    await restored.command('convert',{id:request.id,revision:1},restored.owner,409);await restored.command('issue',{id:order.id},restored.owner,409);
    // A current native edit is preserved, along with its dependent source graph.
    const supplier=data.supplier.find(s=>s.sourceId==='synthetic-purse-1');await h.command('supplier',{...supplier,name:'Edited after import',reason:'Reviewed correction'});
    await call('undo',ref);const undone=await call('status',ref);assert.ok(undone.undo.dispositions.some(d=>d.reason==='edited'&&d.disposition==='retained'));assert.equal((await h.state()).data.supplier.find(s=>s.id===supplier.id).name,'Edited after import');
    await importCall(restored,'undo',ref);restoredData=(await restored.state()).data;assert.equal(restoredData.order.filter(r=>r.imported).length,0);assert.equal(restoredData.importField.length,0);
    // Legacy one-line source identity and supplier matching-only custody still work.
    const legacy={...source,csv:'kind,sourceId,name,status,tin,bankRouting,bankAccount\nsupplier,synthetic-purse-legacy,Synthetic legacy,active,987651234,123456789,9876543210\n'};
    const duplicate=await call('preview',{...legacy,csv:legacy.csv+legacy.csv.split('\n')[1]+'\n'});assert.equal(duplicate.plan.counts.duplicates,1);
    const lp=await call('preview',legacy),lc=await call('commit',{...legacy,fingerprint:lp.plan.fingerprint}),ls=await call('status',{id:lc.job.id,mappingVersion:lc.job.mappingVersion});const retained=Buffer.from(ls.originals[0].original.base64,'base64').toString();assert.ok(retained.includes('[REDACTED]'));for(const value of ['987651234','123456789','9876543210'])assert.ok(!JSON.stringify(ls).includes(value));assert.equal(lp.report.supplierRedaction.originalSha256,createHash('sha256').update(legacy.csv).digest('hex'));
    // Erase a real member appearing only in retained custom values and original rows.
    const personal=email(9102);await h.member(personal,['requester']);
    const personalSource={...source,csv:source.csv.replaceAll('synthetic-purse-','synthetic-purse-erasure-').replaceAll('Grant A',personal)};
    const pp=await call('preview',personalSource),pc=await call('commit',{...personalSource,fingerprint:pp.plan.fingerprint});await call('resume',{id:pc.job.id,mappingVersion:pc.job.mappingVersion});await h.command('member',{email:personal,name:'Synthetic erased member',roles:['requester'],active:false});await reauthenticateErasure(h);
    const meta=(await h.send('/api/purse/erasure',undefined,h.owner)).value,ep=await h.send('/api/purse/erasure/preview',{kind:'member',id:personal,revision:meta.revision},h.owner);assert.equal(ep.status,200,JSON.stringify(ep.value));const er=await h.send('/api/purse/erasure/execute',{...ep.value.subject,revision:ep.value.revision,review:ep.value.review,fingerprint:ep.value.fingerprint,consent:true},h.owner);assert.equal(er.status,200,JSON.stringify(er.value));assert.ok(!JSON.stringify(await rows(h.db)).includes(personal));
    assert.notEqual((await h.send('/api/purse/import/commit',{...personalSource,fingerprint:pp.plan.fingerprint},h.owner)).status,200);await h.send('/api/purse/import/resume',{id:pc.job.id,mappingVersion:pc.job.mappingVersion},h.owner);assert.ok(!JSON.stringify(await rows(h.db)).includes(personal));const retired=await h.send('/api/purse/import/status',{id:pc.job.id,mappingVersion:pc.job.mappingVersion},h.owner);if(retired.status===200){assert.ok(!JSON.stringify(retired.value).includes(personal));for(const original of retired.value.originals)if(original.original.status==='available')assert.ok(!Buffer.from(original.original.base64,'base64').toString().includes(personal));}assert.equal(validatePurchasingArchive(await rows(h.db)),true);
});
