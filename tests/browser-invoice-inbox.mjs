import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {session,api,current} from './browser-journey.mjs';

/** INVOICE-001: held AP mail arrives through real signed ingress in the imported fixture archive. */
export async function invoiceInboxJourney(browser,root,origin,width,evidence){
 const owner=await session(browser,root,origin,'owner',width),buyer=await session(browser,root,origin,'buyer',width),requester=await session(browser,root,origin,'requester',width),approver=await session(browser,root,origin,'approver',width);
 try{
  let data=(await current(buyer.context,origin)).data;const capture=data.apInvoiceEmail.find(c=>c.providerEmailId==='browser_ap_invoice_'+width);assert.ok(capture);assert.equal(capture.status,'held');
  assert.equal((await current(requester.context,origin)).data.apInvoiceEmail.length,0,'Requesters never see AP mail');
  let supplier=data.supplier.find(s=>s.name==='Canyon Field Supply');
  if(!supplier){const profile={name:'Canyon Field Supply',status:'preferred',reason:'Field equipment supplier',contacts:[{name:'Jordan',email:'invoices@canyon.example.test'}],remitTo:'Canyon Field Supply, 1550 Market Street, Denver CO 80202'};const duplicates=await api(buyer.context,origin,'supplier-duplicates',profile);supplier=await api(buyer.context,origin,'supplier',{...profile,...(duplicates.matches.length?{duplicateFingerprint:duplicates.fingerprint,duplicateReason:'Distinct field supplier and source invoice, shared purchasing contact reviewed'}:{})});}
  const business=data.business[0];await api(owner.context,origin,'policy',{name:'AP inbox '+width,currency:'USD',category:'AP inbox',project:'*',approver:'approver@dev.localhost',limitMinor:1000000,budgetMinor:5000000});
  const request=await api(requester.context,origin,'request',{title:'INVOICE-001 field kits '+width,supplier:supplier.id,currency:'USD',needDate:'2026-12-01',location:business.locations[0],costCentre:business.costCentres[0],terms:'Net 30',lines:[{description:'Field inspection kit',quantity:'10',unitAmount:'50.00',category:'AP inbox',project:business.projects[0]}]});
  await api(requester.context,origin,'submit',{id:request.id,revision:1});await api(approver.context,origin,'decision',{id:request.id,revision:1,decision:'approved',reason:'Field kit requirement approved'});const order=await api(buyer.context,origin,'convert',{id:request.id,revision:1});await api(buyer.context,origin,'issue',{id:order.id,revision:1,reason:'Issued approved supplier document'});
  await owner.page.reload();await owner.page.getByRole('navigation').getByRole('button',{name:'Orders',exact:true}).click();
  const settings=owner.page.getByRole('region',{name:'Supplier invoice inbox'});await settings.getByText('AP inbox address',{exact:true}).click();assert.equal(await settings.getByLabel('AP email address',{exact:true}).inputValue(),'ap@example.test');
  await buyer.page.reload();await buyer.page.getByRole('navigation').getByRole('button',{name:'Orders',exact:true}).click();
  const inbox=buyer.page.getByRole('region',{name:'Supplier invoice inbox'});assert.equal(await inbox.getByText('AP inbox address',{exact:true}).count(),0,'Only the owner changes the AP address');
  await inbox.getByRole('row').filter({hasText:'Supplier invoice '+width}).getByRole('button',{name:'Open AP email',exact:true}).click();
  const draft=buyer.page.getByRole('region',{name:'AP email draft'});await draft.getByText('Held: Sender matches no supplier contact',{exact:true}).waitFor();
  const href=await draft.getByRole('link',{name:'quote.pdf',exact:true}).getAttribute('href'),file=await buyer.context.request.get(origin+href);assert.equal(file.status(),200);assert.equal(createHash('sha256').update(await file.body()).digest('hex'),capture.files[0].sha256,'The AP original downloads byte for byte');
  assert.equal(await buyer.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await buyer.page.screenshot({path:join(evidence,`INVOICE-001-held-${width}.png`),fullPage:true});
  await draft.getByLabel('Assign to supplier',{exact:true}).selectOption(supplier.id);await draft.getByLabel('Assignment reason',{exact:true}).fill('Supplier confirmed its billing mailbox by phone');
  const assigned=buyer.page.waitForResponse(r=>r.url().endsWith('/api/purse/command/invoice-inbox-assign'));await draft.getByRole('button',{name:'Assign AP email',exact:true}).click();assert.equal((await assigned).status(),200);
  await draft.getByLabel('Purchase order for quote.pdf',{exact:true}).selectOption(order.id);
  const started=buyer.page.waitForResponse(r=>r.url().endsWith('/api/purse/command/invoice-extract'));await draft.getByRole('button',{name:'Start invoice reading: quote.pdf',exact:true}).click();assert.equal((await started).status(),200);
  await draft.getByText(/invoice reading started/).waitFor();
  data=(await current(buyer.context,origin)).data;const source=data.invoiceSource.find(s=>s.apInvoiceEmail===capture.id);assert.ok(source);assert.equal(source.order,order.id);assert.equal(source.apSender,capture.providerSender);
  assert.ok(data.invoiceReading.some(r=>r.source===source.id));assert.equal(data.invoice.filter(i=>i.order===order.id).length,0,'Starting a reading creates no invoice evidence');
  assert.equal(await buyer.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await buyer.page.screenshot({path:join(evidence,`INVOICE-001-reading-${width}.png`),fullPage:true});
  const nonPoInvoice=await nonPoJourney(owner,buyer,approver,origin,supplier,business,width,evidence);
  return {clause:'INVOICE-001',width,capture:capture.id,source:source.id,nonPoInvoice};
 }catch(error){await buyer.page.screenshot({path:join(evidence,`INVOICE-001-buyer-failure-${width}.png`),fullPage:true});throw error;}finally{for(const s of [owner,buyer,requester,approver])await s.context.close();}
}

export async function nonPoJourney(owner, buyer, approver, origin, supplier, business, width, evidence) {
 const ownerData=await current(owner.context,origin), approverData=await current(approver.context,origin);
 const panel=page=>page.getByRole('region',{name:'Non-PO bills',exact:true});
 const orders=async page=>{await page.reload();await page.getByRole('navigation').getByRole('button',{name:'Orders',exact:true}).click();};
 const post=async(page,op,action)=>{
  const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/purse/command/'+op)&&r.request().method()==='POST'),action()]);
  assert.equal(response.status(),200,await response.text());
  return response.json();
 };
 await panel(owner.page).getByText('Configure non-PO approval thresholds',{exact:true}).click();
 const form=panel(owner.page).locator('form').filter({has:owner.page.getByRole('button',{name:'Save USD approval threshold',exact:true})});
 await form.getByLabel('USD threshold amount',{exact:true}).fill('1000.00');
 await form.getByLabel('Approver at or below threshold',{exact:true}).fill(ownerData.actor.email);
 await form.getByLabel('Approver above threshold',{exact:true}).fill(approverData.actor.email);
 await post(owner.page,'non-po-policy',()=>form.getByRole('button',{name:'Save USD approval threshold',exact:true}).click());

 const reference='UTILITY-BROWSER-'+width,name=reference+'.txt';
 const original=['Supplier: '+supplier.name,'Invoice number: '+reference,'Invoice date: 2026-11-02','Payment terms: 2/10 Net 30',
  'Currency: USD','Item: November electricity','Quantity: 1','Unit price: 2500.00','Line amount: 2500.00',
  'Subtotal: 2500.00','Freight: 0.00','Tax: 0.00','Total: 2500.00'].join('\n');
 // Select a different date for each viewport to keep their supplier/date/amount identities distinct.
 const sourceText=width===1440?original:original.replace('2026-11-02','2026-11-03');
 const coverage=async()=>{
  const response=await buyer.context.request.get(origin+'/api/purse/performance-report');
  assert.equal(response.status(),200);
  return (await response.json()).poCoverage.totals.find(row=>row.currency==='USD');
 };
 const beforeCoverage=await coverage();
 await panel(buyer.page).getByText('Add a non-PO bill',{exact:true}).click();
 await panel(buyer.page).getByLabel('Non-PO supplier',{exact:true}).selectOption(supplier.id);
 await panel(buyer.page).getByLabel('Bill department',{exact:true}).selectOption(business.costCentres[0]);
 await panel(buyer.page).getByLabel('Bill location',{exact:true}).selectOption(business.locations[0]);
 await panel(buyer.page).getByLabel('Bill project',{exact:true}).selectOption(business.projects[0]);
 await panel(buyer.page).getByLabel('Private bill original',{exact:true}).setInputFiles({name,mimeType:'text/plain',buffer:Buffer.from(sourceText)});
 await post(buyer.page,'invoice-extract',()=>panel(buyer.page).getByRole('button',{name:'Stage and read non-PO original',exact:true}).click());
 const link=panel(buyer.page).getByRole('link',{name,exact:true});
 await link.waitFor();
 const href=await link.getAttribute('href');
 assert.equal((await approver.context.request.get(origin+href)).status(),403);
 await panel(buyer.page).getByText('Confirm reviewed invoice',{exact:true}).click();
 await panel(buyer.page).getByLabel('GL account',{exact:true}).fill('6100 Utilities');
 await panel(buyer.page).getByLabel('I reviewed every invoice field and original',{exact:true}).check();
 await panel(buyer.page).getByLabel('Invoice confirmation reason',{exact:true}).fill('Confirmed utility original and GL coding');
 const confirmation=await post(buyer.page,'invoice-reading-confirm',()=>panel(buyer.page).getByRole('button',{name:'Confirm and route non-PO bill',exact:true}).click());
 const cashRow=buyer.page.locator('tr').filter({has:buyer.page.getByText(reference,{exact:true})});
 assert.equal(await cashRow.count(),0);
 await orders(approver.page);
 const assigned=approver.page.getByRole('region',{name:'Assigned non-PO approvals'});
 await assigned.getByText(/6100 Utilities/).waitFor();
 assert.equal(await assigned.getByRole('link').count(),0);
 await assigned.getByLabel('Bill approval reason',{exact:true}).fill('Approved electricity for November');
 await post(approver.page,'approve-non-po',()=>assigned.getByRole('button',{name:'Approve non-PO bill',exact:true}).click());
 await orders(buyer.page);
 await cashRow.getByText(width===1440?'2026-12-02':'2026-12-03',{exact:true}).waitFor();
 assert.equal(await cashRow.count(),1);
 await cashRow.getByText('Non-PO',{exact:true}).waitFor();
 const afterCoverage=await coverage();
 assert.equal(afterCoverage.numeratorMinor,beforeCoverage?.numeratorMinor??0);
 assert.equal(afterCoverage.denominatorMinor,(beforeCoverage?.denominatorMinor??0)+250000);
 if(beforeCoverage?.numeratorMinor>0)assert.ok(afterCoverage.rate<beforeCoverage.rate);
 assert.equal(await buyer.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await buyer.page.screenshot({path:join(evidence,`INVOICE-004-cash-${width}.png`),fullPage:true});
 await buyer.page.getByRole('navigation').getByRole('button',{name:'Reports',exact:true}).click();
 await buyer.page.getByRole('button',{name:'Procurement performance',exact:true}).click();
 await buyer.page.getByRole('button',{name:'PO coverage USD',exact:true}).click();
 const reportRow=buyer.page.getByRole('region',{name:'Performance source records'}).getByRole('row').filter({hasText:reference});
 await reportRow.getByText('Source evidence',{exact:true}).click();
 assert.equal(await reportRow.getByRole('link',{name,exact:true}).getAttribute('href'),href);
 await reportRow.getByText(/Non-PO bill.*Cash-planning approval recorded/).waitFor();
 assert.equal(await buyer.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 return confirmation.invoice;
}
