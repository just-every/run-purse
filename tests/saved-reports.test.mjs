import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {createPortability} from '@runeditrun/rer/modules/portability';
import {exportArchive,importArchive} from '@runeditrun/rer/modules/portability/files';
import portability from '../scripts/installer/portability.mjs';
import {harness} from './purse-harness.mjs';
import {reauthenticateErasure} from './erasure-flow.mjs';
import {savedReportFixture,reportMail} from './saved-report-fixture.mjs';
import {assertDownloads,assertNativeReport} from './saved-report-proof.mjs';
import brand from '../src/branding.json' with { type: 'json' };

test('Saved report views recompute scoped allocation rows, literal CSV and parsed XLSX with independent currency totals',async t=>{
 const f=await savedReportFixture();t.after(()=>f.close());const {h}=f;
 const saved=await f.save({groupBy:'glAccount'});assert.equal(saved.status,200);const definition=saved.value,path='/api/purse/saved-reports/'+definition.id;
 const view=await h.send(path+'/view',undefined,f.finance);assert.equal(view.status,200);assertNativeReport(view.value.report,f);
 const direct=await h.send('/api/purse/spend-report?groupBy=glAccount',undefined,f.finance);assert.deepEqual(view.value.report,direct.value);
 const csv=await h.send(path+'/csv',undefined,f.finance),xlsx=await h.mf.dispatchFetch(h.origin+path+'/xlsx',{headers:{cookie:f.finance}});assert.equal(csv.status,200);assert.equal(xlsx.status,200);assert.equal(xlsx.headers.get('cache-control'),'no-store');assert.match(xlsx.headers.get('content-type'),/spreadsheetml/);assert.match(csv.headers.get('content-disposition'),/attachment/);
 await assertDownloads(csv.value,await xlsx.arrayBuffer(),view.value.report,f);
 const supplierView=(await f.save({groupBy:'supplier'})).value,supplierPath='/api/purse/saved-reports/'+supplierView.id;
 const supplierReport=(await h.send(supplierPath+'/view',undefined,f.finance)).value.report,supplierCsv=await h.send(supplierPath+'/csv',undefined,f.finance),supplierXlsx=await h.mf.dispatchFetch(h.origin+supplierPath+'/xlsx',{headers:{cookie:f.finance}});
 await assertDownloads(supplierCsv.value,await supplierXlsx.arrayBuffer(),supplierReport,f);
 for(const [field,value] of Object.entries({department:'Operations',project:'Network',location:'Denver',supplier:f.supplier.id,category:'Equipment'})) {
  const filtered=(await f.save({[field]:value,groupBy:field})).value;
  const result=await h.send('/api/purse/saved-reports/'+filtered.id+'/view',undefined,f.finance);assert.equal(result.status,200);assertNativeReport(result.value.report,f);assert.ok(result.value.report.rows.every(row=>row[field]===value));
 }
 const injected=await h.send('/api/purse/saved-reports',{name:'synthetic-purse-4124',filters:{},report:{rows:[]}},f.finance);assert.equal(injected.status,400);
 const crossOrigin=await h.mf.dispatchFetch(h.origin+'/api/purse/saved-reports',{method:'POST',headers:{cookie:f.finance,origin:'https://example.invalid','content-type':'application/json'},body:JSON.stringify({name:'synthetic-purse-4125',filters:{}})});assert.equal(crossOrigin.status,403);
 const custom=await f.save({groupBy:'line:'+f.form.id+':grant',['header:'+f.form.id+':region']:'synthetic-purse-4108'});assert.equal(custom.status,200);const grouped=await h.send('/api/purse/saved-reports/'+custom.value.id+'/view',undefined,f.finance);assert.equal(grouped.value.report.rows.length,4);assert.deepEqual(grouped.value.report.groups.map(row=>[row.label,row.currency,row.committedMinor,row.actualMinor]),[['-synthetic-purse-4110','USD',6001,4000]]);
 // Use immutable source dates rather than an expectation tied to today's date.
 const dates=[f.order.needDate,f.invoice.at.slice(0,10)].sort(),from=dates[0],through=dates[1];
 const outside=new Date(Date.parse(from+'T00:00:00Z')-86400000).toISOString().slice(0,10);
 const excluded=await f.submit({...f.draft,title:'synthetic-purse-4128',needDate:outside});
 const filtered=await f.save({groupBy:'department',from,through,glAccount:'6300'});assert.equal(filtered.status,200);const single=await h.send('/api/purse/saved-reports/'+filtered.value.id+'/view',undefined,f.finance);assert.deepEqual(single.value.report.rows.map(row=>[row.kind,row.amountMinor]),[['committed',2400],['actual',1600]]);assert.ok(!single.value.report.rows.some(row=>row.request===excluded.id));
 // Save no financial results: a later ordinary purchase changes a reopened broad view.
 await f.submit({...f.draft,title:'synthetic-purse-4120'});const updated=await h.send(path+'/view',undefined,f.finance);assert.equal(updated.value.report.totals.find(row=>row.currency==='USD').reservedMinor,23002);
 assert.equal((await h.send(path+'/view',undefined,h.owner)).status,403);
 assert.equal((await h.send(path+'/view')).status,401);
 for(const filters of [{bankAccount:'synthetic-purse-4121'},{groupBy:'bankAccount'},{from:'2027-02-30'},{through:'2026-01-01',from:'2027-01-01'}])assert.equal((await f.save(filters)).status,400);
 const changed=await h.send('/api/purse/saved-reports',{id:definition.id,version:definition.version,name:'Renamed personal view',filters:{groupBy:'department'}},f.finance);assert.equal(changed.status,200);assert.equal((await h.send('/api/purse/saved-reports',{id:definition.id,version:definition.version,remove:true},f.finance)).status,409);assert.equal((await h.send('/api/purse/saved-reports',{id:definition.id,version:changed.value.version,remove:true},f.finance)).status,200);assert.equal((await h.send(path+'/view',undefined,f.finance)).status,404);
});

test('Only the current author can recover a deleted saved view at its original ID', async t => {
 const f = await savedReportFixture();
 t.after(() => f.close());
 const {h, finance} = f;
 const path = '/api/purse/saved-reports';
 const original = (await f.save({groupBy:'department'}, 'Yard maintenance')).value;
 const originalPath = path + '/' + original.id;
 const changed = (await h.send(path, {id:original.id, version:original.version, name:original.name,
  filters:{groupBy:'project'}}, finance)).value;
 const schedule = await h.send(originalPath+'/schedule', {version:changed.version, scheduleVersion:0, cadence:'weekly'}, finance);
 assert.equal(schedule.status, 200);
 assert.equal((await h.send(path, {id:original.id, version:changed.version, remove:true}, finance)).status, 200);
 const backup = {version:changed.version, name:changed.name, filters:changed.filters};
 const later = (await f.save({groupBy:'supplier'}, 'Next quarter')).value;
 const restore = (body, cookie) => h.send(originalPath+'/restore', body, cookie);
 assert.equal((await restore(backup, '')).status, 401);
 assert.equal((await restore(backup, h.owner)).status, 404);
 assert.equal((await restore({...backup, version:original.version}, finance)).status, 409);
 assert.equal((await restore({...backup, filters:{groupBy:'unknown'}}, finance)).status, 400);
 const restored = await restore(backup, finance);
 assert.equal(restored.status, 200);
 assert.deepEqual(restored.value, {...changed, version:changed.version+1});
 assert.equal((await restore(backup, finance)).status, 409);
 const originalLink = await h.send(originalPath+'/view', undefined, finance);
 assert.deepEqual(originalLink.value.definition, restored.value);
 assert.deepEqual(originalLink.value.schedule, {cadence:'off', version:0, nextAt:null});
 assert.deepEqual((await h.send(path+'/'+later.id+'/view', undefined, finance)).value.definition, later);
 assert.ok((await h.state()).data.audit.some(row => row.record===original.id && row.action==='saved-report-restore'));
});

test('A new installation can import a backup taken after a saved view was recovered', async t => {
 const source = await savedReportFixture();
 t.after(() => source.close());
 const {h, finance} = source;
 const path = '/api/purse/saved-reports';
 const saved = await source.save({department:'Operations', groupBy:'glAccount'}, 'Recovered spend');
 assert.equal(saved.status, 200);
 const {id, version, name, filters} = saved.value;
 assert.equal((await h.send(path, {id, version, remove:true}, finance)).status, 200);
 const recovered = await h.send(path+'/'+id+'/restore', {version, name, filters}, finance);
 assert.equal(recovered.status, 200);
 const later = await source.save({groupBy:'supplier'}, 'Later spend');
 assert.equal(later.status, 200);

 const archive = join(h.dir, 'after-report-recovery.rer');
 const service = await createPortability({db:h.db, buckets:{ORIGINALS:h.originals}, policy:portability});
 await exportArchive(service, archive, []);
 const scratch = await harness();
 t.after(() => scratch.close());
 const target = await createPortability({db:scratch.db, buckets:{ORIGINALS:scratch.originals}, policy:portability});
 await importArchive(target, archive, []);
 const {results} = await scratch.db.prepare("SELECT value FROM p_records WHERE kind='savedReport' ORDER BY id").all();
 assert.deepEqual(results.map(row => JSON.parse(row.value)), [recovered.value, later.value].sort((a, b) => a.id.localeCompare(b.id)));
 assert.equal((await scratch.db.prepare('SELECT count(*) n FROM p_saved_report_schedules').first()).n, 0);
});

test('Saved definitions never restore authority and refuse revoked scope, foreign members and erased identity',async t=>{
 const f=await savedReportFixture();t.after(()=>f.close());const {h,cmd}=f;
 const auditor=await h.member(reportMail(4126),['auditor']);assert.equal((await f.save({},'synthetic-purse-4127',auditor)).status,403);assert.equal((await h.send('/api/purse/saved-reports',undefined,auditor)).value.maySave,false);
 const broad=(await f.save({groupBy:'department'})).value,scoped=(await f.save({department:'Operations'})).value;
 const path=id=>'/api/purse/saved-reports/'+id;
 assert.equal((await h.send(path(broad.id)+'/schedule',{version:broad.version,scheduleVersion:0,cadence:'weekly'},f.finance)).status,200);
 await cmd('member',{email:reportMail(4101),name:'Changed current scope',active:true,grants:[{role:'finance-viewer',scope:{departments:['Research']}}]});
 for(const format of ['view','csv','xlsx'])assert.equal((await h.send(path(scoped.id)+'/'+format,undefined,f.finance)).status,403);
 const narrowed=await h.send(path(broad.id)+'/view',undefined,f.finance);assert.equal(narrowed.status,200);assert.deepEqual(narrowed.value.report.rows.map(row=>[row.request,row.amountMinor]),[[f.hidden.id,7000]]);assert.deepEqual((await h.send('/api/purse/saved-reports',undefined,f.finance)).value.definitions.map(row=>row.id),[broad.id]);
 await cmd('member',{email:reportMail(4101),name:'Revoked report authority',active:true,roles:['receiver']});
 for(const format of ['view','csv','xlsx'])assert.equal((await h.send(path(broad.id)+'/'+format,undefined,f.finance)).status,403);
 const archive=join(h.dir,'synthetic-purse-4122.rer'),service=await createPortability({db:h.db,buckets:{ORIGINALS:h.originals},policy:portability});await exportArchive(service,archive,[]);
 const restored=await harness();t.after(()=>restored.close());const target=await createPortability({db:restored.db,buckets:{ORIGINALS:restored.originals},policy:portability});await importArchive(target,archive,[]);
 assert.equal((await restored.db.prepare("SELECT count(*) n FROM p_records WHERE kind='savedReport'").first()).n,2);
 assert.equal((await restored.db.prepare("SELECT count(*) n FROM p_saved_report_schedules").first()).n,0);
 assert.equal((await restored.send(path(broad.id)+'/view',undefined,f.finance)).status,401,'Old native session never travels with definitions');
 const replacement=await restored.member(reportMail(4101),['receiver']);for(const format of ['view','csv','xlsx'])assert.equal((await restored.send(path(broad.id)+'/'+format,undefined,replacement)).status,403);
 // A new current grant cannot adopt a different native person's private definition.
 await restored.command('member',{email:reportMail(4101),name:'Fresh finance authority',active:true,roles:['finance-viewer']});assert.equal((await restored.send(path(broad.id)+'/view',undefined,replacement)).status,403);
 await cmd('member',{email:reportMail(4101),name:'Inactive finance member',active:false,roles:['finance-viewer']});await reauthenticateErasure(h);
 const meta=(await h.send('/api/purse/erasure',undefined,h.owner)).value,preview=await h.send('/api/purse/erasure/preview',{kind:'member',id:reportMail(4101),revision:meta.revision},h.owner);assert.equal(preview.status,200);const p=preview.value;
 const erased=await h.send('/api/purse/erasure/execute',{...p.subject,revision:p.revision,review:p.review,fingerprint:p.fingerprint,consent:true},h.owner);assert.equal(erased.status,200,JSON.stringify(erased.value));
 assert.equal((await h.send(path(broad.id)+'/view',undefined,f.finance)).status,401);
 const definitions=(await h.db.prepare("SELECT value FROM p_records WHERE kind='savedReport'").all()).results;assert.ok(!JSON.stringify(definitions).includes(reportMail(4101)));assert.ok(definitions.every(row=>JSON.parse(row.value).actor.startsWith('erased-')));
 assert.equal((await h.db.prepare("SELECT count(*) n FROM p_saved_report_schedules").first()).n,0,'Erasure removes the local schedule');
});

test('Scheduled saved reports mail the current scoped CSV once per due slot and suppress revoked access',async t=>{
 const f=await savedReportFixture({worker:'tests/accrual-worker.ts',clock:'2026-11-27T16:00:00Z'});t.after(()=>f.close());
 const {h,finance}=f;
 const weekly=(await f.save({department:'Operations',groupBy:'glAccount'},'Weekly operations')).value;
 const monthly=(await f.save({groupBy:'department'},'Monthly spend')).value;
 const removed=(await f.save({},'Removed view')).value, disabled=(await f.save({},'Disabled view')).value;
 const path=view=>'/api/purse/saved-reports/'+view.id;
 const input=(view,cadence,scheduleVersion=0)=>({version:view.version,scheduleVersion,cadence});
 const schedule=(view,cadence,scheduleVersion=0)=>h.send(path(view)+'/schedule',input(view,cadence,scheduleVersion),finance);
 const mail=()=>h.messages.filter(message=>message.subject===`Your ${brand.name} spend report`);
 const tick=async time=>{
  const response=await h.mf.dispatchFetch(h.origin+'/cdn-cgi/local/scheduled?time='+Date.parse(time));
  assert.equal(response.status,200,await response.text());
 };
 const csv=async view=>{
  const response=await h.mf.dispatchFetch(h.origin+path(view)+'/csv',{headers:{cookie:finance}});
  assert.equal(response.status,200);
  return Buffer.from(await response.arrayBuffer());
 };
 const assertAttachment=(message,expected)=>{
  assert.deepEqual(message.to,[reportMail(4101)]);
  assert.equal(message.attachments.length,1);
  const [attachment]=message.attachments;
  assert.equal(attachment.filename,'purse-report.csv');
  assert.equal(attachment.content_type,'text/csv');
  assert.deepEqual(Buffer.from(attachment.content,'base64'),expected);
 };
 const weeklyInput=input(weekly,'weekly');
 assert.equal((await h.send(path(weekly)+'/schedule',weeklyInput)).status,401);
 assert.equal((await h.send(path(weekly)+'/schedule',weeklyInput,h.owner)).status,403);
 const crossOrigin=await h.mf.dispatchFetch(h.origin+path(weekly)+'/schedule',{method:'POST',headers:{cookie:finance,origin:'https://example.invalid','content-type':'application/json'},body:JSON.stringify(weeklyInput)});
 assert.equal(crossOrigin.status,403);
 assert.equal((await h.send(path(weekly)+'/schedule',{...weeklyInput,to:reportMail(4102)},finance)).status,400);
 assert.equal((await schedule(weekly,'daily')).status,400);
 const weeklySchedule=await schedule(weekly,'weekly');
 assert.equal(weeklySchedule.status,200);
 assert.deepEqual(weeklySchedule.value,{cadence:'weekly',version:1,nextAt:'2026-11-30T09:00:00.000Z'});
 assert.equal((await schedule(weekly,'off')).status,409);
 const monthlySchedule=await schedule(monthly,'monthly');
 assert.equal(monthlySchedule.status,200);
 assert.equal(monthlySchedule.value.nextAt,'2026-12-01T09:00:00.000Z');
 assert.equal((await schedule(removed,'weekly')).status,200);
 assert.equal((await h.send('/api/purse/saved-reports',{id:removed.id,version:removed.version,remove:true},finance)).status,200);
 assert.equal((await schedule(disabled,'weekly')).status,200);
 assert.deepEqual((await schedule(disabled,'off',1)).value,{cadence:'off',version:2,nextAt:null});

 const before=await csv(weekly);
 await f.submit({...f.draft,title:'Purchased after scheduling — café'});
 const expectedWeekly=await csv(weekly);
 assert.notDeepEqual(expectedWeekly,before);
 assert.match(expectedWeekly.toString(),/Purchased after scheduling — café/);
 assert.ok(!expectedWeekly.includes(f.hidden.id));
 await tick('2026-11-30T08:00:00Z');assert.equal(mail().length,0);
 await Promise.all([tick('2026-11-30T09:00:00Z'),tick('2026-11-30T09:00:00Z')]);
 await tick('2026-11-30T10:00:00Z');assert.equal(mail().length,1);
 assertAttachment(mail()[0],expectedWeekly);
 assert.equal((await h.send(path(weekly)+'/view',undefined,finance)).value.schedule.nextAt,'2026-12-07T09:00:00.000Z');

 await f.cmd('member',{email:reportMail(4101),name:'Narrower report scope',active:true,grants:[{role:'finance-viewer',scope:{departments:['Research']}}]});
 const expectedMonthly=await csv(monthly);
 assert.ok(expectedMonthly.includes(f.hidden.id));assert.ok(!expectedMonthly.includes(f.request.id));
 await tick('2026-12-01T09:00:00Z');assert.equal(mail().length,2);
 assertAttachment(mail()[1],expectedMonthly);
 assert.equal((await h.send(path(monthly)+'/view',undefined,finance)).value.schedule.nextAt,'2027-01-01T09:00:00.000Z');
 assert.equal((await h.send(path(weekly)+'/view',undefined,finance)).status,403);
 await tick('2026-12-07T09:00:00Z');assert.equal(mail().length,2,'An unavailable filter suppresses its entire delivery');
 await tick('2027-01-01T09:00:00Z');assert.equal(mail().length,3);
 assertAttachment(mail()[2],expectedMonthly);

 await f.cmd('member',{email:reportMail(4101),name:'Revoked report access',active:true,roles:['receiver']});
 assert.equal((await h.send(path(monthly)+'/csv',undefined,finance)).status,403);
 await tick('2027-02-01T09:00:00Z');assert.equal(mail().length,3,'Revoked report permission suppresses delivery');
});

test('Saved report scheduling checks mail configuration and sends a CSV through SendGrid', async t => {
 const messages = [];
 const f = await savedReportFixture({
  worker: 'tests/accrual-worker.ts',
  clock: '2026-11-27T16:00:00Z',
  mailRequest: async request => {
   if (request.url !== 'https://api.sendgrid.com/v3/mail/send') return;
   messages.push(await request.json());
   return new Response(null, { status: 202 });
  },
 });
 t.after(() => f.close());
 const { h, finance } = f;
 const { value: definition } = await f.save({ groupBy: 'entity' }, '<Research & Operations>');
 const path = '/api/purse/saved-reports/' + definition.id;
 const view = async () => (await h.send(path + '/view', undefined, finance)).value;
 const schedule = () => h.send(path + '/schedule', { version: definition.version, scheduleVersion: 0, cadence: 'weekly' }, finance);
 await h.configureMail({ MAIL_PROVIDER: 'cloudflare', MAIL_ACCOUNT_ID: '' });
 assert.equal((await view()).mailAvailable, false);
 assert.equal((await schedule()).status, 409);
 await h.configureMail({ MAIL_PROVIDER: 'development' });
 assert.equal((await view()).mailSuppressed, true);
 await h.configureMail({ MAIL_PROVIDER: 'sendgrid', MAIL_API_KEY: '' });
 assert.equal((await view()).mailAvailable, false);
 assert.equal((await schedule()).status, 409);
 await h.configureMail({ MAIL_API_KEY: 'synthetic-sendgrid-test' });
 assert.equal((await view()).mailAvailable, true);
 assert.equal((await view()).mailSuppressed, false);
 const result = await schedule();
 assert.equal(result.status, 200);
 const csv = await h.mf.dispatchFetch(h.origin + path + '/csv', { headers: { cookie: finance } });
 assert.equal(csv.status, 200);
 const due = Date.parse(result.value.nextAt);
 for (const time of [due, due + 3_600_000]) {
  const response = await h.mf.dispatchFetch(h.origin + '/cdn-cgi/local/scheduled?time=' + time);
  assert.equal(response.status, 200, await response.text());
 }
 assert.equal(messages.length, 1);
 const [message] = messages;
 assert.deepEqual(message.personalizations, [{ to: [{ email: reportMail(4101) }] }]);
 assert.deepEqual(message.content.map(part => part.type), ['text/plain', 'text/html']);
 assert.match(message.content[1].value, /&lt;Research &amp; Operations&gt;/);
 assert.equal(message.attachments.length, 1);
 const [attachment] = message.attachments;
 assert.equal(attachment.filename, 'purse-report.csv');
 assert.equal(attachment.type, 'text/csv');
 assert.deepEqual(Buffer.from(attachment.content, 'base64'), Buffer.from(await csv.arrayBuffer()));
});
