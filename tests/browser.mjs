import {browserShard} from './browser-shard.mjs';
import {orderAdoptionJourney,restoredOrderAdoption} from './browser-order-adoption.mjs';
import {quoteAgentJourney} from './browser-quote-agent.mjs'
import {agentValueJourney} from './browser-agent-value.mjs';
import {agreementsJourney,agreementsEmptyJourney} from './browser-agreements.mjs';
import {searchJourney} from './browser-search.mjs';
import {integrationTokensJourney} from './browser-integration-tokens.mjs'
import {emailIntakeJourney} from './browser-email-intake.mjs';
import {prepareHeldIntakeArchive} from './email-intake-fixture.mjs';
import {restoreSeedInclude} from './browser-seed-archive.mjs';
import {rfqJourney} from './browser-rfq.mjs'
import {invoiceReadingJourney} from './browser-invoice-reading.mjs'
import {invoiceInboxJourney} from './browser-invoice-inbox.mjs'
import {quoteReadingJourney} from './browser-quote-reading.mjs'
import {receiptRoutingJourney} from './browser-receipt-routing.mjs'
import {invoiceRiskJourney} from './browser-invoice-risk.mjs'
import {performanceReportJourney} from './browser-performance-report.mjs'
import {queuedEntrypoint} from '@runeditrun/rer/queued-entry'
const queued=await queuedEntrypoint(import.meta.url,'test:purse-browser');if(queued!==null)process.exit(queued);
const {chromium}=await import(process.env.PURSE_PLAYWRIGHT_MODULE||'@playwright/test')
import assert from 'node:assert/strict'
import {isDeepStrictEqual} from 'node:util'
import {mkdir,readFile,writeFile,rm,copyFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {fresh,freePort,command,start,report} from './browser-runtime.mjs'
import {session,api,current,journey,protectedPreparationJourney,protectedStorageJourney} from './browser-journey.mjs'
import {restoredPoDocuments} from './restore-po-documents.mjs'
import {poDocumentsJourney} from './browser-po-documents.mjs'
import {spendReportJourney} from './browser-spend-report.mjs'
import {auditLogJourney} from './browser-audit-log.mjs'
import {payablesJourney,restoredUseTaxReviews} from './browser-payables.mjs'
import {orderChasingJourney} from './browser-order-chasing.mjs'
import {supplierDocumentsJourney} from './browser-supplier-documents.mjs'
import {supplierDuplicatesJourney} from './browser-supplier-duplicates.mjs'
import {catalogueJourney} from './browser-catalogue.mjs'
import {supplierPerformanceJourney} from './browser-supplier-performance.mjs'
import {supplierScreeningJourney} from './browser-supplier-screening.mjs'
import {stockroomJourney} from './browser-stockroom.mjs'
import {orderClosureJourney} from './browser-order-closure.mjs'
import {assertArchiveRecords,rejectSemanticArchives,pendingImport,preparedForRestore,restoredContinuation,records,rows} from './browser-archive.mjs'
const shard=browserShard(process.argv);
const widthArg=process.argv.find(arg=>arg.startsWith('--width='));
const widths=widthArg?[Number(widthArg.slice(8))]:[1440,390];
assert.ok(widths.every(width=>[1440,390].includes(width)),'Browser shard width must be 1440 or 390');
const existing=process.argv.includes('--existing'),sourceCopy=process.argv.includes('--source-copy'),archiveOnly=process.argv.includes('--archive-only');
const root=existing?process.cwd():await fresh({sourceCopy});
const evidence=resolve(process.env.PURSE_EVIDENCE??'.cache/purse-browser-proof');
const intakeArchive='exports/email-intake-source.rer';
const importIntake=['import','--input',intakeArchive,'--journal',intakeArchive,'--yes'];
const launchBrowser=()=>chromium.launch({executablePath:process.env.PURSE_CHROMIUM_EXECUTABLE_PATH||undefined,headless:true,args:['--use-mock-keychain','--password-store=basic']});
await mkdir(evidence,{recursive:true});
let second,server,browser;
const results=[];

async function verifyFreshFirstContent(browser,sourceArchive) {
 const installation=await fresh({sourceCopy});
 let starter;
 try {
  await command(installation,['install']);
  const port=await freePort();
  await command(installation,['setup','--owner-email','owner@example.test','--port',String(port)]);
  await mkdir(join(installation,'exports'),{recursive:true});
  await copyFile(sourceArchive,join(installation,intakeArchive));
  starter=await start(installation,port);
  const owner=await session(browser,installation,starter.origin,'owner',1440);
  const {data}=await current(owner.context,starter.origin);
  assert.equal(data.business.length,1,'Opening the fresh workspace creates one native business');
  assert.deepEqual(data.request.map(({title,status,revision})=>[title,status,revision]),[['Plan a supplier visit','draft',1]]);
  const card=owner.page.getByRole('article',{name:'Plan a supplier visit',exact:true});
  await card.getByRole('button',{name:'Open request',exact:true}).waitFor();
  await owner.context.close();
  await starter.close();starter=undefined;
  const occupied=await command(installation,importIntake,{expected:4});
  assert.match(occupied,/Restore refused \(target_not_empty\)/,'The original intake archive refuses a destination occupied by the native starter');
 } finally {
  await starter?.close();
  await rm(installation,{recursive:true,force:true});
 }
}

try{
 await command(root,['install']);
 const port=existing?4829:await freePort();
 await command(root,['setup','--owner-email','owner@example.test','--port',String(port)]);
 await command(root,['check']);
 await command(root,['describe']);
 browser=await launchBrowser();
 let seed;
 if(!archiveOnly){
  seed=await prepareHeldIntakeArchive(join(root,intakeArchive),{protectedInclude:true});
  await verifyFreshFirstContent(browser,seed.path);
  // Install the same archive into a separate destination before its first workspace open.
  await command(root,importIntake);
 }
 server=await start(root,port);
 const owner=await session(browser,root,server.origin,'owner',1440);
 if(!archiveOnly){
 await restoreSeedInclude(root,server.origin,seed.protectedInclude);await api(owner.context,server.origin,'business',{name:'Fixture purchasing business',currencies:['AUD','USD'],locations:['Brisbane'],costCentres:['Operations'],projects:['Fitout']});for(const role of ['requester','approver','buyer','receiver'])await api(owner.context,server.origin,'member',{email:role+'@dev.localhost',name:'Dev '+role,roles:[role],active:true});const supplier=await api(owner.context,server.origin,'supplier',{name:'Fixture office supplier',status:'preferred',reason:'Known fixture supplier',contacts:[{name:'Alex',email:'sales@example.test'}],contractRef:'Agreement-42',renewal:'2027-01-01'});await api(owner.context,server.origin,'policy',{name:'Equipment authority',currency:'AUD',category:'Equipment',project:'Fitout',approver:'approver@dev.localhost',limitMinor:1000000,budgetMinor:5000000});
 for(const width of widths){results.push(await journey(browser,root,server.origin,width,evidence,{supplier}));results.push(await supplierScreeningJourney(browser,root,server.origin,width,evidence));results.push(await stockroomJourney(browser,root,server.origin,width,evidence,supplier));results.push(await orderClosureJourney(browser,root,server.origin,width,evidence,supplier));}
 // Every selected width creates three native requests and two orders. The CSV source
 // and the prepared continuation add one request/order each. Both widths run in CI.
 const mapping={columns:{},decimal:'.',date:'YYYY-MM-DD',statuses:{active:'active',approved:'historical-approved',issued:'historical-issued',received:'historical-received'}};const csv=await readFile(join(root,'public/fixtures/procurify-shape.csv'),'utf8');let response=await owner.context.request.post(server.origin+'/api/purse/import/preview',{headers:{origin:server.origin},data:{csv,filename:'fixture.csv',mapping}});const preview=await response.json();assert.equal(response.status(),200,JSON.stringify(preview));response=await owner.context.request.post(server.origin+'/api/purse/import/commit',{headers:{origin:server.origin},data:{csv,filename:'fixture.csv',mapping,fingerprint:preview.plan.fingerprint}});const imported=await response.json();assert.equal(response.status(),200,JSON.stringify(imported));await pendingImport(owner.context,server.origin);await preparedForRestore(browser,root,server.origin,owner);}let beforeWindow={from:Date.now()};let before=(await current(owner.context,server.origin)).data;beforeWindow.to=Date.now();assert.equal(before.request.length,2+3*widths.length);assert.equal(before.order.length,2+2*widths.length);if(!archiveOnly){const supplier=before.supplier.find(s=>s.name==='Fixture office supplier');
 if(shard.includes('supplier-performance'))for(const width of widths)results.push(await supplierPerformanceJourney(browser,root,server.origin,width,evidence,supplier));
 if(shard.includes('catalogue'))for(const width of widths)results.push(await catalogueJourney(browser,root,server.origin,width,evidence,supplier));
 if(shard.includes('order-chasing'))for(const width of widths)results.push(await orderChasingJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('supplier-documents'))for(const width of widths)results.push(await supplierDocumentsJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('supplier-duplicates'))for(const width of widths)results.push(await supplierDuplicatesJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('payables'))for(const width of widths)results.push(await payablesJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('audit-log'))for(const width of widths)results.push(await auditLogJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('spend-report'))for(const width of widths)results.push(await spendReportJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('po-documents'))for(const width of widths)results.push(await poDocumentsJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('performance-report'))for(const width of widths)results.push(await performanceReportJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('invoice-risk'))for(const width of widths)results.push(await invoiceRiskJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('receipt-routing'))for(const width of widths)results.push(await receiptRoutingJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('quote-reading'))for(const width of widths)results.push(await quoteReadingJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('rfq'))for(const width of widths)results.push(await rfqJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('invoice-reading'))for(const width of widths)results.push(await invoiceReadingJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('invoice-inbox'))for(const width of widths)results.push(await invoiceInboxJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('email-intake'))for(const width of widths)results.push(await emailIntakeJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('search'))for(const width of widths)results.push(await searchJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('agreements'))for(const width of widths)results.push(await agreementsJourney(browser,root,server.origin,width,evidence,{siteOrigin:server.siteOrigin}));
 if(shard.includes('integration-tokens'))for(const width of widths)results.push(await integrationTokensJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('quote-agent'))for(const width of widths)results.push(await quoteAgentJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('agent-value'))for(const width of widths)results.push(await agentValueJourney(browser,root,server.origin,width,evidence,{siteOrigin:server.siteOrigin}));
 if(shard.includes('order-adoption'))for(const width of widths)results.push(await orderAdoptionJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('protected-storage'))for(const width of widths)results.push(await protectedStorageJourney(browser,root,server.origin,width,evidence));
 if(shard.includes('protected-preparation'))for(const width of widths)results.push(await protectedPreparationJourney(browser,root,server.origin,width,evidence));beforeWindow={from:Date.now()};before=(await current(owner.context,server.origin)).data;beforeWindow.to=Date.now();}await owner.context.close();await browser.close();browser=undefined;await server.close();server=undefined;
 // An idempotent setup rerun must preserve all business data and identity.
 await command(root,['setup','--owner-email','owner@example.test','--port',String(port)]);await command(root,['build']);server=await start(root,port,'preview');assert.equal((await fetch(server.origin+'/health')).status,200,'Emitted preview is healthy');assert.equal((await fetch(server.origin+'/api/purse/state')).status,401,'Preview retains the native session boundary');await server.close();server=undefined;
 // The fixture owns and builds this checkout. Select local trust only for the offline dry run.
 const dryRun=await command(root,['deploy','--dry-run'],{env:{RER_DEPLOY_TRUST:'operator-trusted',RER_DEPLOY_CONTROL:undefined}});
 assert.match(dryRun,/local dry run complete/);assert.match(dryRun,/no Cloudflare requests were made and nothing was changed remotely/);assert.match(dryRun,/Target secrets and remote readiness were not checked/);const archive=join(evidence,'installation.rer');await rm(archive,{force:true});await rm(join(root,'exports/installation.rer'),{force:true});await command(root,['export','--output','exports/installation.rer']);await copyFile(join(root,'exports/installation.rer'),archive);await command(root,['import','--input','exports/installation.rer','--yes'],{expected:4});
 second=await fresh({sourceCopy});await command(second,['install']);const secondPort=await freePort();await command(second,['setup','--owner-email','restored-owner@example.test','--port',String(secondPort)]);await mkdir(join(second,'exports'),{recursive:true});await copyFile(archive,join(second,'exports/installation.rer'));const corrupt=join(second,'exports/corrupt.rer');const bytes=await readFile(archive);await writeFile(corrupt,Buffer.concat([bytes.subarray(0,Math.floor(bytes.length/2)),Buffer.from('\ncorrupt\n')]),{mode:0o600});const corruptLog=await command(second,['import','--input','exports/corrupt.rer','--yes'],{expected:2});assert.match(corruptLog,/Restore refused: the archive is damaged or incomplete/,'Private corrupt archive is refused with a readable damaged-archive message');await rejectSemanticArchives(second,archive);const held=await command(second,['import','--input','exports/installation.rer','--yes'],{expected:4});assert.match(held,/Restore held \(erasure_history_unacknowledged\): erasure history unverified: supply your latest archive as the journal/,'A journal-less restore is held until the native owner acknowledges');
 // The native hold leaves the business empty while the owner opens the workspace.
 if(!archiveOnly){
  server=await start(second,secondPort);
  browser=await launchBrowser();
  const heldOwner=await session(browser,second,server.origin,'owner',1440);
  assert.equal((await current(heldOwner.context,server.origin)).data.business.length,0,'The held restore leaves an empty business installation');
  const emptyAgreements=[];
  for(const width of widths)emptyAgreements.push(await agreementsEmptyJourney(heldOwner,width,evidence));
  results.unshift(...emptyAgreements);
  await heldOwner.context.close();
  await browser.close();browser=undefined;
  await server.close();server=undefined;
 }
 await command(second,['import','--input','exports/installation.rer','--journal','exports/installation.rer','--yes']);await command(second,['export','--output','exports/restored.rer']);await copyFile(join(second,'exports/restored.rer'),join(evidence,'restored.rer'));
 server=await start(second,secondPort);browser=await launchBrowser();const restored=await session(browser,second,server.origin,'owner',1440),afterWindow={from:Date.now()},after=(await current(restored.context,server.origin)).data;afterWindow.to=Date.now();await restoredUseTaxReviews(restored.context,server.origin,results);for(const proof of results.filter(r=>r.protectedSupplier)){const expected={tin:'Not restored – re-enter',bankAccount:'Not restored – re-enter',bankRouting:'Not restored – re-enter'};const metadata=await restored.context.request.get(server.origin+'/api/purse/supplier-protected/'+proof.protectedSupplier);assert.equal(metadata.status(),200);assert.deepEqual((await metadata.json()).masks,expected,'SECURITY-001 excluded values require reentry');const source=before.supplier.find(s=>s.id===proof.protectedSupplier);assert.deepEqual(source.protectedData,{tin:'••••1234',bankAccount:'••••5678',bankRouting:'••••6789'});source.protectedData=expected;const restoredFamilyMembers=after.supplierFamilies.flatMap(family=>family.members).filter(member=>member.id===proof.protectedSupplier),sourceFamilyMembers=before.supplierFamilies.flatMap(family=>family.members).filter(member=>member.id===proof.protectedSupplier);assert.ok(sourceFamilyMembers.length);assert.equal(restoredFamilyMembers.length,sourceFamilyMembers.length);for(const member of restoredFamilyMembers)assert.deepEqual(member.protectedData,expected,'Restored supplier family never retains protected suffixes');for(const member of sourceFamilyMembers){assert.deepEqual(member.protectedData,{tin:'••••1234',bankAccount:'••••5678',bankRouting:'••••6789'});member.protectedData=expected;}}for(const source of [...before.supplier,...before.supplierFamilies.flatMap(family=>family.members)])if(source.matchingOnly?.tin||source.matchingOnly?.bank){source.matchingOnly={tin:false,bank:false};source.matchingStatus='Not restored – re-enter';}assertArchiveRecords(before,after,['valuePolicy','valueSeatImport','valueConfirmation','valueCheckin','valueRun','agreement','agreementInvoice','agreementReminder','agreementReading','agreementReadingEvent','agreementAward','budget','orderAdoption','deposit','request','decision','revision','order','receipt','invoice','attachment','commitment','supplier','quote','audit','stockroom','orderClosure','supplierOrderEvidence','supplierIssue','catalogue','catalogueBundle','catalogueGrant','supplierDocument','supplierDocumentReminder','supplierDocumentSubmission','orderChasePolicy','orderChaseEvent','payable','cashExpectation','poProfile','quoteAward','receiptRule','receiptPromptEvent','quoteReading','quoteReadingEvent','invoiceSource','invoiceReading','invoiceReadingEvent','rfq','rfqResponse','rfqMailEvent','emailIntake','emailIntakeConfig','emailIntakeMailEvent'],{before:beforeWindow,after:afterWindow});assert.deepEqual(after.totals,before.totals);assert.deepEqual(after.supplierScorecards,before.supplierScorecards);assert.ok(isDeepStrictEqual(after.supplierFamilies,before.supplierFamilies),'Scoped supplier families survive restore with explicit protected re-entry masks');for(const proof of results.filter(r=>r.clause==='SUPPLIER-003')){const supplier=after.supplier.find(s=>s.id===proof.supplier);const matching=await api(restored.context,server.origin,'supplier-duplicates',{name:supplier.name,address:supplier.address,contacts:supplier.contacts});assert.ok(matching.matches.some(m=>m.id===proof.supplier),'Ordinary supplier matching survives default restore without the private matching key');const refused=await restored.context.request.post(server.origin+'/api/purse/command/supplier-duplicates',{headers:{origin:server.origin},data:{name:supplier.name,matching:{tin:'987651234'}}});assert.equal(refused.status(),503,'Sensitive matching requires explicit owner include or recovery');}await restoredPoDocuments(restored.context,server.origin,before,after,results);for(const intake of after.emailIntake)for(const file of [intake.original,...intake.files]){const downloaded=await restored.context.request.get(server.origin+`/api/purse/email-intake/${intake.id}/files/${file.id}`);assert.equal(downloaded.status(),200);assert.equal((await import('node:crypto')).createHash('sha256').update(await downloaded.body()).digest('hex'),file.sha256,'INTAKE-004 restored source remains exact');}for(const response of after.rfqResponse)for(const file of response.files){const downloaded=await restored.context.request.get(server.origin+`/api/purse/rfq-original/${response.id}/${file.id}`);assert.equal(downloaded.status(),200);const bytes=await downloaded.body();assert.equal(bytes.length,file.size);assert.equal((await import('node:crypto')).createHash('sha256').update(bytes).digest('hex'),file.sha256,'SOURCE-001 restored R2 original bytes match retained digest');}
 if(shard.includes('invoice-reading')&&!archiveOnly){
  const query=new URLSearchParams({q:'Field inspection kit',kind:'invoiceReading'});
  const restoredSearch=await restored.context.request.get(server.origin+'/api/purse/search?'+query);
  assert.equal(restoredSearch.status(),200);
  const restoredMatches=await restoredSearch.json();
  assert.ok(restoredMatches.results.some(row=>after.invoiceReading.some(reading=>reading.id===row.id)),'SEARCH-001 restored domain records rebuild scoped document search');
 }
 const attachment=after.attachment.find(a=>a.kind==='request'&&a.name==='quote.txt');assert.ok(attachment,'Restored original quotation evidence exists');const downloaded=await restored.context.request.get(server.origin+'/api/purse/download/attachment/'+attachment.id);assert.equal(downloaded.status(),200);assert.match(await downloaded.text(),/Owner-supplied fixture quotation/);await restoredOrderAdoption(restored.context,server.origin,before,after);const continuation=await restoredContinuation(browser,second,server.origin,restored,before,evidence);await restored.context.close();await browser.close();browser=undefined;await server.close();server=undefined;
 const a=await records(archive),b=await records(join(evidence,'restored.rer'));assert.ok(!rows(a).some(r=>r.table==='p_supplier_protected'),'SECURITY-001 ciphertext excluded from default archives');assert.ok(!rows(a).some(r=>JSON.stringify(r).includes('9876543215678')),'SECURITY-001 full protected values excluded');assert.ok(!rows(a).some(r=>r.table==='p_rfq_links'),'SOURCE-001 bearer authority never travels in an archive');assert.ok(!rows(a).some(r=>r.table==='p_supplier_document_links'),'SUPPLIER-004 bearer authority never travels in an archive');assert.deepEqual(rows(b),rows(a),'Every portable row and payload, including import jobs, originals, source claims and journal, survives restore');await command(second,['reset','--yes']);await report(evidence,{passed:true,shard:shard.name,journeys:results,archive:'complete export/restore/export equivalence, corrupt/nonempty and five semantic-link refusals',continuation,root:existing?root:sourceCopy?'precommit author source copies':'fresh committed clones'});console.log(`Browser and CLI proof passed; screenshots and documents: ${evidence}`);
}finally{await browser?.close();await server?.close();if(second)await rm(second,{recursive:true,force:true});if(!existing)await rm(root,{recursive:true,force:true})}
