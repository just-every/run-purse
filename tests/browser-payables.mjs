import {depositsWebJourney} from './browser-deposits.mjs'
import {supplierCreditsWebJourney} from './browser-supplier-credits.mjs'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {parse} from 'csv-parse/sync'
import {session,api,current} from './browser-journey.mjs'
export async function payablesJourney(browser,root,origin,width,evidence){
 const owner=await session(browser,root,origin,'owner',width),buyer=await session(browser,root,origin,'buyer',width),requester=await session(browser,root,origin,'requester',width),approver=await session(browser,root,origin,'approver',width),receiver=await session(browser,root,origin,'receiver',width);
 try{
  const category='Cash planning '+width+' '+crypto.randomUUID().slice(0,6),reference='CASH-'+width+'-'+crypto.randomUUID().slice(0,6);
  const business=(await current(owner.context,origin)).data.business[0];
  if(!business.locations.includes('Denver'))await api(owner.context,origin,'business',{...business,locations:[...business.locations,'Denver']});
  await api(owner.context,origin,'policy',{name:'Cash forecast '+width,currency:'USD',category,project:'Fitout',approver:'approver@dev.localhost',limitMinor:1000000,budgetMinor:5000000});
  const supplier=(await current(buyer.context,origin)).data.supplier.find(s=>s.status==='preferred'&&!s.mergedInto);
  const r=await api(requester.context,origin,'request',{title:'Field safety equipment '+width,supplier:supplier.id,currency:'USD',needDate:'2026-11-18',location:'Denver',costCentre:'Operations',terms:'2/10 Net 30',lines:[
   {description:'Safety harness',quantity:'8',unitMinor:10000,category,project:'Fitout',shipTo:'42 Mesa Road, Denver CO 80202'},
   {description:'Exempt training kit',quantity:'2',unitMinor:10000,category,project:'Fitout'},
  ]});
  await api(requester.context,origin,'submit',{id:r.id,revision:1});await api(approver.context,origin,'decision',{id:r.id,revision:1,decision:'approved',reason:'Approved field equipment budget'});
  const o=await api(buyer.context,origin,'convert',{id:r.id,revision:1});await api(buyer.context,origin,'issue',{id:o.id,revision:1,reason:'Supplier terms confirmed'});
  for(const line of o.lines)await api(receiver.context,origin,'receipt',{order:o.id,line:line.id,event:'receive',quantity:line.quantity,reason:'Received ordered quantity'});
  const originalText=[
   'Supplier: '+supplier.name,'Invoice number: '+reference,'Invoice date: 2026-10-31','PO number: '+o.number,'Currency: USD',
   'Item: Fall protection harness','Quantity: 5','Unit price: 100.00','Line amount: 500.00',
   'Item: Exempt training kit','Quantity: 1','Unit price: 100.00','Line amount: 100.00',
   'Subtotal: 600.00','Freight: 0.00','Tax: 0.00','Total: 600.00',
  ].join('\n');
  const source=await api(buyer.context,origin,'invoice-source',{order:o.id,document:{name:'field-invoice.txt',mediaType:'text/plain',base64:Buffer.from(originalText).toString('base64')}});
  const reading=await api(buyer.context,origin,'invoice-extract',{source:source.id});
  const confirmed=await api(buyer.context,origin,'invoice-reading-confirm',{id:reading.id,version:reading.version,reviewed:true,reason:'Checked both invoice lines and zero supplier tax',lines:reading.lines.map((line,index)=>({id:line.id,orderLine:o.lines[index].id}))});
  const i=(await current(buyer.context,origin)).data.invoice.find(invoice=>invoice.id===confirmed.invoice);
  for(const flag of i.flags??[])await api(buyer.context,origin,'invoice-risk-review',{invoice:i.id,flag:flag.id,version:(await current(buyer.context,origin)).data.invoice.find(x=>x.id===i.id).riskVersion,reason:'Separate received PO and distinct supplier reference for '+width+' cash planning'});
  await buyer.page.reload();await buyer.page.getByRole('navigation').getByRole('button',{name:'Orders',exact:true}).click();
  const panel=buyer.page.getByRole('heading',{name:'Payment terms and cash requirements',exact:true}).locator('..');
  await panel.getByText('Record bill terms and cash-planning approval',{exact:true}).click();
  const invoice=panel.getByRole('heading',{name:`${reference} · ${o.number} · $600.00`,exact:true}).locator('..');
  await invoice.getByLabel('Invoice date',{exact:true}).fill('2026-10-31');await invoice.getByLabel('Payment term',{exact:true}).selectOption('2/10 Net 30');await invoice.getByLabel('Terms evidence',{exact:true}).fill('Supplier signed invoice terms');await invoice.getByRole('button',{name:'Save bill terms',exact:true}).click();
  await invoice.getByText('Due 2026-11-30 · 2% discount through 2026-11-10',{exact:true}).waitFor();await buyer.page.screenshot({path:join(evidence,`AP-003-terms-${width}.png`),fullPage:true});await invoice.getByLabel('Cash-planning approval reason',{exact:true}).fill('Exact invoice and receipt reviewed');await invoice.getByRole('button',{name:'Approve for cash planning',exact:true}).click();
  await invoice.getByText('Approved for cash planning · 2/10 Net 30 · Due 2026-11-30',{exact:true}).waitFor();
  const bill=panel.getByRole('row').filter({has:buyer.page.getByText(reference,{exact:true})});
  await bill.getByText('2026-11-30',{exact:true}).first().waitFor();await bill.getByText('$12.00 through 2026-11-10',{exact:false}).waitFor();
  const taxPanel=buyer.page.getByRole('heading',{name:'Use-tax review',exact:true}).locator('..');
  await taxPanel.getByText('Review untaxed invoice lines',{exact:true}).click();
  const reviewedInvoice=taxPanel.getByRole('heading',{name:`${reference} · ${o.number} · $600.00`,exact:true}).locator('..');
  const taxable=reviewedInvoice.getByRole('region',{name:'Fall protection harness',exact:true});
  const exempt=reviewedInvoice.getByRole('region',{name:'Exempt training kit',exact:true});
  await taxable.getByText('PO line 1 · Quantity 5 · $500.00',{exact:true}).waitFor();
  await taxable.getByText('PO description · Safety harness',{exact:true}).waitFor();
  await exempt.getByText('PO line 2 · Quantity 1 · $100.00',{exact:true}).waitFor();
  await taxable.getByText('PO ship-to · 42 Mesa Road, Denver CO 80202',{exact:true}).waitFor();
  await taxable.getByText('Review this line',{exact:true}).click();
  const jurisdiction='Denver, CO',reason='Taxable safety equipment shipped to Denver with zero supplier tax';
  await taxable.getByLabel('Ship-to jurisdiction',{exact:true}).fill(jurisdiction);
  await taxable.getByLabel('Use-tax review reason',{exact:true}).fill(reason);
  await taxable.getByRole('button',{name:'Flag for use-tax accrual',exact:true}).click();
  await taxable.getByText(`Flagged for use-tax accrual · ${jurisdiction} · ${reason}`,{exact:true}).waitFor();
  await exempt.getByText('No use-tax flag',{exact:true}).waitFor();
  await bill.getByText('$600.00',{exact:true}).waitFor();
  const download=buyer.page.waitForEvent('download');
  await buyer.page.getByRole('link',{name:'Download accounting CSV',exact:true}).click();
  const exported=parse(await readFile(await(await download).path()),{columns:true}).filter(row=>row.invoice===reference);
  assert.deepEqual(exported.map(row=>[row.line,row.use_tax_accrual,row.use_tax_jurisdiction,row.use_tax_reason,row.amount_minor,row.net_minor]),[
   [o.lines[0].id,'true',jurisdiction,reason,'50000','60000'],
   [o.lines[1].id,'false','','','10000','60000'],
  ]);
  await reviewedInvoice.screenshot({path:join(evidence,`PO-007-use-tax-${width}.png`)});
  await panel.getByText('Expected invoices and source POs',{exact:true}).click();await panel.getByLabel('Forecast PO',{exact:true}).selectOption(o.id);await panel.getByLabel('Expected invoice date',{exact:true}).fill('2026-11-30');await panel.getByLabel('Forecast reason',{exact:true}).fill('Supplier bills remainder at month end');await Promise.all([buyer.page.waitForResponse(response=>response.url().endsWith('/api/purse/command/cash-expectation')&&response.request().method()==='POST'&&response.status()===200),panel.getByRole('button',{name:'Save expected invoice date',exact:true}).click()]);
  const data=(await current(buyer.context,origin)).data,cash=data.cashRequirements;
  assert.equal(cash.bills.find(b=>b.invoice===i.id).amountMinor,60000);assert.equal(cash.commitments.find(c=>c.order===o.id).amountMinor,40000);assert.equal(cash.commitments.find(c=>c.order===o.id).expectedDate,'2026-11-30');
  const expected=cash.weeks.find(w=>w.currency==='USD'&&w.week==='2026-11-30');
  const row=panel.getByRole('row').filter({has:buyer.page.getByText('2026-11-30',{exact:true})}).filter({has:buyer.page.getByText('USD',{exact:true})});
  await row.getByText('$'+(expected.totalMinor/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}),{exact:true}).waitFor();
  await panel.scrollIntoViewIfNeeded();await buyer.page.screenshot({path:join(evidence,`AP-003-cash-${width}.png`),fullPage:true});
  await bill.getByRole('button',{name:o.number,exact:true}).click();await buyer.page.getByRole('heading',{name:o.number+' · issued',exact:true}).waitFor();await buyer.page.getByRole('heading',{name:'Invoice '+reference,exact:true}).waitFor();
  await buyer.page.screenshot({path:join(evidence,`AP-003-source-${width}.png`),fullPage:true});
  await requester.page.reload();await requester.page.getByRole('navigation').getByRole('button',{name:'Orders',exact:true}).click();assert.equal(await requester.page.getByRole('heading',{name:'Payment terms and cash requirements',exact:true}).count(),0);
  assert.equal(await buyer.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,`AP-003 fits ${width}`);
  if(width===1440){await supplierCreditsWebJourney();await depositsWebJourney();}
  return {clause:'AP-003',width,invoice:i.id,order:o.id,useTaxAccountingRows:exported};
 }finally{for(const s of [owner,buyer,requester,approver,receiver])await s.context.close()}
}

export async function restoredUseTaxReviews(context,origin,results){
 const proofs=results.filter(result=>result.useTaxAccountingRows);
 if(!proofs.length)return;
 const response=await context.request.get(origin+'/api/purse/accounting');
 assert.equal(response.status(),200);
 const rows=parse(await response.text(),{columns:true});
 for(const {useTaxAccountingRows:expected} of proofs){
  const restored=rows.filter(row=>row.invoice===expected[0].invoice);
  assert.deepEqual(restored,expected,'Archive restore preserves every accounting CSV field for both invoice lines');
 }
}
