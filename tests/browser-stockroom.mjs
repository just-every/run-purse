import {openTab} from './workspace-nav.mjs';
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {session,api,current} from './browser-journey.mjs'

export async function stockroomJourney(browser,root,origin,width,evidence,supplier){
 const buyer=await session(browser,root,origin,'buyer',width),owner=await session(browser,root,origin,'owner',width);
 try{
  const name='Floor cleaner cases '+width;
  const item=await api(buyer.context,origin,'catalogue',{description:name,supplier:supplier.id,currency:'AUD',unitMinor:4250,category:'Equipment',approved:true});
  await buyer.page.reload();await openTab(buyer.page,'Catalogue');
  const stock=buyer.page.getByRole('heading',{name:'Stockroom consumables',exact:true}).locator('..');
  await stock.getByText('Add stockroom item',{exact:true}).click();
  for(const [label,value] of Object.entries({'Stockroom item name':name,'Reorder point':'5','Replenish to':'12','Need date':'2026-11-30','Supplier-supplied terms':'Net 30; cleaning supplies'}))await stock.getByLabel(label,{exact:true}).fill(value);
  for(const [label,value] of Object.entries({'Preferred catalogue item':item.id,'Location':'Brisbane','Cost centre':'Operations','Project':'Fitout'}))await stock.getByLabel(label,{exact:true}).selectOption(value);
  await stock.getByRole('button',{name:'Save stockroom item',exact:true}).click();
  await stock.getByRole('row').filter({hasText:name}).getByRole('button',{name:'Record count / edit'}).click();
  await stock.getByLabel('Count on hand',{exact:true}).fill('2');await stock.getByRole('button',{name:'Record stock count',exact:true}).click();
  await stock.getByRole('row').filter({hasText:name}).getByText('draft',{exact:true}).waitFor();
  let data=(await current(buyer.context,origin)).data;const counted=data.stockroom.find(s=>s.catalogue===item.id),request=data.request.find(r=>r.id===counted.request);
  assert.equal(request.status,'draft');assert.equal(request.lines[0].quantity,'10');assert.equal(request.lines[0].unitMinor,4250);assert.equal(data.decision.filter(d=>d.request===request.id).length,0);
  await buyer.page.screenshot({path:join(evidence,`STOCK-001-draft-${width}.png`),fullPage:true});
  await owner.page.reload();await owner.page.getByRole('navigation').getByRole('button',{name:'Requests',exact:true}).click();
  await owner.page.getByRole('article').filter({hasText:request.title}).getByRole('button',{name:'Open request',exact:true}).click();
  await owner.page.getByRole('button',{name:'Submit for approval',exact:true}).click();await owner.page.getByRole('article').filter({hasText:request.title}).locator('[data-status=pending]').waitFor();
  await owner.page.screenshot({path:join(evidence,`STOCK-001-submitted-${width}.png`),fullPage:true});
  assert.equal((await current(owner.context,origin)).data.request.find(r=>r.id===request.id).status,'pending');
  await reusedShelf(buyer,owner,origin,width,evidence,supplier);
  for(const page of [buyer.page,owner.page])assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,`STOCK-001 fits ${width}px`);
  return {clause:'STOCK-001',width,request:request.id};
 }finally{await buyer.context.close();await owner.context.close()}
}

// A count belongs to the item that was counted: a new label keeps it, another item on the shelf does not.
async function reusedShelf(buyer,owner,origin,width,evidence,supplier){
 const approved=description=>api(buyer.context,origin,'catalogue',{description,supplier:supplier.id,currency:'AUD',unitMinor:1250,category:'Equipment',approved:true});
 const wipes=await approved('Surface wipes '+width),gloves=await approved('Nitrile gloves '+width);
 const shelf=await api(buyer.context,origin,'stockroom-item',{name:'Supply shelf '+width,catalogue:wipes.id,location:'Brisbane',costCentre:'Operations',project:'Fitout',reorderPoint:'5',replenishTo:'12',needDate:'2026-11-30',terms:'Net 30; cleaning supplies'});
 await api(buyer.context,origin,'stockroom-count',{id:shelf.id,count:'5'});
 const saved=async()=>{const {data}=await current(owner.context,origin);return {stock:data.stockroom.find(s=>s.id===shelf.id),counts:data.audit.filter(a=>a.action==='stockroom-count'&&a.record===shelf.id),requests:data.request.length}};
 const before=await saved(),panel=buyer.page.getByRole('heading',{name:'Stockroom consumables',exact:true}).locator('..');
 assert.equal(before.stock.count,'5');assert.ok(before.stock.countedAt&&before.stock.countedBy);assert.equal(before.stock.request,null);assert.equal(before.counts.length,1);
 const open=async name=>{await buyer.page.reload();await openTab(buyer.page,'Catalogue');await panel.getByRole('row').filter({hasText:name}).getByRole('button',{name:'Record count / edit'}).click()};
 const save=async()=>{const response=buyer.page.waitForResponse(r=>r.url()===origin+'/api/purse/command/stockroom-item'&&r.request().method()==='POST');await panel.getByRole('button',{name:'Save stockroom item',exact:true}).click();assert.equal((await response).status(),200);return saved()};
 await open(shelf.name);await panel.getByText('Edit stockroom item',{exact:true}).click();
 const name='Hygiene shelf '+width;await panel.getByLabel('Stockroom item name',{exact:true}).fill(name);
 assert.deepEqual(await save(),{...before,stock:{...before.stock,name}});
 await open(name);await panel.getByText('Edit stockroom item',{exact:true}).click();
 await panel.getByLabel('Preferred catalogue item',{exact:true}).selectOption(gloves.id);
 const {countedAt,countedBy,...uncounted}=before.stock;
 assert.deepEqual(await save(),{...before,stock:{...uncounted,name,catalogue:gloves.id,count:null,countQ:null}});
 await open(name);
 assert.equal(await panel.getByLabel('Count on hand',{exact:true}).inputValue(),'');
 const row=panel.getByRole('row').filter({hasText:name});
 assert.equal(await row.locator('td').nth(1).textContent(),'Not counted');
 await buyer.page.screenshot({path:join(evidence,`STOCK-001-reused-shelf-${width}.png`),fullPage:true});
}
