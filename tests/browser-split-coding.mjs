import assert from 'node:assert/strict';
import {join} from 'node:path';
import {splitCodingFixture} from './split-coding-fixture.mjs';

export async function splitCodingJourney({h,context,width,evidence}) {
 const {requester,input,line,departments,project,policies,balances}=await splitCodingFixture(h);
 const requesterContext=await context(requester,width),page=await requesterContext.newPage();
 await page.goto(h.origin+'/app?tab=Requests');
 await page.getByRole('button',{name:'New purchase request',exact:true}).click();
 const form=page.locator('form').filter({has:page.getByRole('button',{name:'Save request draft',exact:true})});
 for(const [label,value] of [['Request title',input.title],['Need date',input.needDate],['Supplier-supplied terms',input.terms],
  ['Description',line.description],['Quantity',line.quantity],['Unit price',line.unitAmount],['Category',line.category]]) {
  await form.getByLabel(label,{exact:true}).fill(value);
 }
 for(const [label,value] of [['Supplier',input.supplier],['Currency',input.currency],['Location',input.location],['Cost centre',input.costCentre],['Project',project]]) {
  await form.getByLabel(label,{exact:true}).selectOption(value);
 }
 await form.getByText('Split line cost',{exact:true}).click();
 const split=form.getByRole('group',{name:'Cost split',exact:true});
 for(const [index,department] of departments.entries()) {
  await split.getByRole('button',{name:'Add split share',exact:true}).click();
  await split.getByLabel('Split cost centre',{exact:true}).nth(index).selectOption(department);
  await split.getByLabel('Split project',{exact:true}).nth(index).selectOption(project);
 }
 const method=split.getByLabel('Split by',{exact:true});
 await method.selectOption('amount');
 for(let i=0;i<departments.length;i++)await split.getByLabel('Share amount',{exact:true}).nth(i).fill('330');
 assert.equal(await split.getByRole('status').textContent(),'$10.00 left to allocate');
 await split.getByLabel('Share amount',{exact:true}).last().fill('350');
 assert.equal(await split.getByRole('status').textContent(),'$10.00 overallocated');
 await split.getByLabel('Share amount',{exact:true}).last().fill('330');
 const before=await balances();
 const responseFor=op=>page.waitForResponse(response=>response.url().endsWith('/command/'+op));
 const save=()=>form.getByRole('button',{name:'Save request draft',exact:true}).click();
 const rejected=responseFor('request');await save();assert.equal((await rejected).status(),400);
 await form.getByRole('alert').filter({hasText:/10\.00 left to allocate/}).waitFor();
 assert.deepEqual(await balances(),before);

 await method.selectOption('percentage');
 for(const [index,percentage] of ['50','30','15'].entries())await split.getByLabel('Share percent',{exact:true}).nth(index).fill(percentage);
 assert.equal(await split.getByRole('status').textContent(),'5% left to allocate');
 const rejectedPercentage=responseFor('request');await save();assert.equal((await rejectedPercentage).status(),400);
 await form.getByRole('alert').filter({hasText:/5% left to allocate/}).waitFor();
 assert.deepEqual(await balances(),before);

 await method.selectOption('quantity');
 for(const [index,quantity] of ['0.5','0.25','0.125'].entries())await split.getByLabel('Share quantity',{exact:true}).nth(index).fill(quantity);
 assert.equal(await split.getByRole('status').textContent(),'0.125 units left to allocate');
 await split.getByLabel('Share quantity',{exact:true}).last().fill('0.25');
 assert.equal(await split.getByRole('status').textContent(),'0 units left to allocate · $0.00 left to allocate');
 assert.deepEqual(await split.getByText(/^Allocated /).allTextContents(),['Allocated $500.00','Allocated $250.00','Allocated $250.00']);

 await method.selectOption('equal');
 assert.deepEqual(await split.getByText(/^Allocated /).allTextContents(),['Allocated $333.34','Allocated $333.33','Allocated $333.33']);
 assert.equal(await split.getByRole('status').textContent(),'$0.00 left to allocate');
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
 await split.screenshot({path:join(evidence,`CODING-001-${width}-equal.png`)});
 const saved=responseFor('request');await save();const result=await saved;assert.equal(result.status(),200);
 const request=await result.json();
 await page.goto(h.origin+'/app?tab=Requests&request='+request.id);
 for(const [index,department] of departments.entries()) {
  await page.getByText(line.description+' · '+department+' / '+project+': '+(index===0?'$333.34':'$333.33'),{exact:true}).waitFor();
 }
 const submitted=responseFor('submit');
 await page.getByRole('button',{name:'Submit for approval',exact:true}).click();
 assert.equal((await submitted).status(),200);
 assert.deepEqual((await balances()).map(balance=>balance.reservedMinor),[33334,33333,33333]);

 const ownerContext=await context(h.owner,width),reports=await ownerContext.newPage();
 await reports.goto(h.origin+'/app?tab=Reports');
 const positions=reports.getByRole('region',{name:'Dated financial budget positions',exact:true});
 for(const [index,policy] of policies.entries()) {
  const row=positions.getByRole('row').filter({hasText:policy.name});
  const reserved=row.locator('td[data-label="Reserved"]');
  await reserved.filter({hasText:index===0?/^\$333\.34$/:/^\$333\.33$/}).waitFor();
 }
 await positions.screenshot({path:join(evidence,`CODING-001-${width}-reserved.png`)});
 console.log('CODING-001 request split and budget reservations passed at '+width);
}
