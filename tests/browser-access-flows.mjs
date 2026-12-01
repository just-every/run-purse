import assert from 'node:assert/strict';
export async function manageAccess(page,f,snap){
 await page.goto(f.h.origin+'/app?tab=Settings');const panel=page.getByRole('region',{name:'Access and buyer limits',exact:true});await panel.waitFor();
 const designer=page.getByRole('region',{name:'Custom role designer',exact:true});await designer.getByLabel('Custom role to edit',{exact:true}).selectOption('receiving-lead');
 await designer.getByRole('checkbox',{name:'Receive goods',exact:true}).check();await designer.getByRole('checkbox',{name:'View purchase orders',exact:true}).check();await designer.getByRole('button',{name:'Save custom role',exact:true}).click();await panel.getByRole('status').filter({hasText:'Custom role saved'}).waitFor();await snap(page,'custom-role');
 const limits=page.getByRole('region',{name:'Buyer role limits',exact:true});await limits.getByLabel('Role dollar increase limit',{exact:true}).fill('50.00');await limits.getByLabel('Role price increase percent',{exact:true}).fill('10');await limits.getByLabel('Role quantity increase percent',{exact:true}).fill('0');await limits.getByRole('button',{name:'Save buyer role limits',exact:true}).click();await panel.getByRole('status').filter({hasText:'Buyer role limits saved'}).waitFor();await snap(page,'role-limits');
 await panel.getByLabel('Grant member',{exact:true}).selectOption('receiving-lead@example.test');await panel.getByLabel('Grant to replace',{exact:true}).selectOption('0');await panel.getByLabel('Grant role',{exact:true}).selectOption('receiving-lead');await panel.getByLabel('Grant locations',{exact:true}).selectOption(['Denver']);await panel.getByRole('button',{name:'Save role grant',exact:true}).click();await panel.getByRole('status').filter({hasText:'Role grant saved'}).waitFor();await snap(page,'grant-assigned');
 await onboardScopedMember(page,f,panel);
}
async function onboardScopedMember(page,f,access){
 const email='warehouse-onboarding@example.test',people=page.getByRole('region',{name:'People',exact:true});
 const row=people.getByRole('row').filter({hasText:email});
 const status=active=>row.getByText(active?'Active':'Inactive',{exact:true});
 await people.getByLabel('Name',{exact:true}).fill('Warehouse onboarding');
 await people.getByLabel('Email',{exact:true}).fill(email);
 await people.getByLabel('Active',{exact:true}).selectOption('false');
 await people.getByRole('button',{name:'Add member',exact:true}).click();
 await status(false).waitFor();

 await access.getByLabel('Grant member',{exact:true}).selectOption(email);
 await access.getByLabel('Grant to replace',{exact:true}).selectOption('0');
 await access.getByLabel('Grant role',{exact:true}).selectOption('buyer');
 await access.getByRole('checkbox',{name:'Restrict grant locations',exact:true}).check();
 await access.getByLabel('Grant locations',{exact:true}).selectOption(['Denver']);
 await access.getByRole('checkbox',{name:'Use per-person buyer limits',exact:true}).check();
 await access.getByLabel('Person dollar increase limit',{exact:true}).fill('0');
 const replacement=page.waitForResponse(response=>response.url().endsWith('/command/member') && response.request().method()==='POST');
 await access.getByRole('button',{name:'Save role grant',exact:true}).click();
 assert.equal((await replacement).status(),200);
 await row.getByText('buyer',{exact:true}).waitFor();
 const saved=async()=> (await f.h.state()).data.member.find(member=>member.email===email);
 const restricted=await saved();
 assert.equal(restricted.active,false);
 assert.deepEqual(restricted.grants,[{role:'buyer',scope:{locations:['Denver']},limits:{absoluteMinor:0}}]);

 await people.getByLabel('Email',{exact:true}).fill(email);
 await people.getByRole('button',{name:'Add member',exact:true}).click();
 await people.getByRole('alert').filter({hasText:'Member already exists'}).waitFor();
 assert.deepEqual(await saved(),restricted);

 await row.getByRole('button',{name:'Edit member profile',exact:true}).click();
 await people.getByLabel('Name',{exact:true}).fill('Warehouse buyer');
 await people.getByLabel('Active',{exact:true}).selectOption('true');
 await people.getByRole('button',{name:'Save member profile',exact:true}).click();
 await status(true).waitFor();
 assert.deepEqual(await saved(),{...restricted,name:'Warehouse buyer',active:true});
}
export async function zeroBuyer(page,f,snap){
 await page.goto(f.h.origin+'/app?tab=Settings');const panel=page.getByRole('region',{name:'Access and buyer limits',exact:true}),zero=page.getByRole('region',{name:'Set buyer limits to zero',exact:true});await zero.getByLabel('Buyer grant to zero',{exact:true}).selectOption(JSON.stringify(['buyer@example.test',0]));assert.equal(await panel.getByLabel('Grant member',{exact:true}).count(),0);assert.equal(await panel.getByRole('button',{name:'Save buyer role limits',exact:true}).count(),0);await zero.getByRole('button',{name:'Set buyer grant limits to zero',exact:true}).click();await panel.getByRole('status').filter({hasText:'Buyer grant limits set to zero'}).waitFor();assert.deepEqual((await f.h.state()).data.member.find(row=>row.email==='buyer@example.test').grants[0].limits,{absoluteMinor:0,percent:0,quantityPercent:0});await snap(page,'personal-zero');
}
export async function zeroBuyerRole(page,f,snap){
 await page.goto(f.h.origin+'/app?tab=Settings');const zero=page.getByRole('region',{name:'Set buyer limits to zero',exact:true});await zero.getByLabel('Buyer role to zero',{exact:true}).selectOption('buyer');await zero.getByRole('button',{name:'Set buyer role limits to zero',exact:true}).click();await page.getByRole('status').filter({hasText:'Buyer role limits set to zero'}).waitFor();assert.deepEqual((await f.h.state()).data.buyerRoleLimit.find(row=>row.role==='buyer').limits,{absoluteMinor:0,percent:0,quantityPercent:0});await snap(page,'admin-role-zero');
}
export async function conversionEdit(page,f,request,price,allowed,snap,name){
 await page.goto(f.h.origin+'/app?tab=Requests&request='+request.id);const article=page.locator('#request-'+request.id);await article.getByText('Adjust price or quantity at conversion',{exact:true}).click();await article.getByLabel('Conversion unit price for line 1',{exact:true}).fill(price);await article.getByLabel('Conversion edit reason',{exact:true}).fill('Supplier confirmed the current unit price');await article.getByRole('button',{name:'Generate purchase order with conversion edits',exact:true}).click();
 if(allowed){await page.getByText('Saved.',{exact:true}).waitFor();const order=(await f.h.state(f.cookies.buyer)).data.order.find(order=>order.request===request.id);assert.ok(order);assert.equal(order.totalMinor,Math.round(Number(price)*100)*10);await page.goto(f.h.origin+'/app?tab=Orders&receipt='+order.id);await page.getByRole('heading',{name:order.number+' · issued',exact:true}).waitFor();await snap(page,name??'conversion-allowed');}
 else{await article.getByRole('alert').waitFor();assert.ok(!(await f.h.state()).data.order.some(order=>order.request===request.id));await snap(page,'conversion-refused');}
}
export async function scopedReports(page,f,role,snap){
 await page.goto(f.h.origin+'/app?tab=Reports');await page.getByLabel('Department',{exact:true}).waitFor();assert.deepEqual(await page.getByLabel('Department',{exact:true}).locator('option').allTextContents(),['All departments','Facilities']);assert.equal(await page.getByText('PRIVATE-ENG-204',{exact:true}).count(),0);
 await page.getByRole('button',{name:'Prairie Safety Supply '+(role==='requester'?'committed':'actual')+' USD',exact:true}).click();const detail=page.getByRole('region',{name:'Report source records'});await detail.waitFor();assert.equal(await detail.getByText('Facilities safety order',{exact:true}).count(),1);await detail.getByText('Source record',{exact:true}).click();if(role!=='requester')await detail.getByText(/Invoice FAC-203/).first().waitFor();await snap(page,role+'-spend');
 const request=await page.context().request.get(f.h.origin+'/api/purse/download/order/'+f.orders[1].id);assert.equal(request.status(),403);
 if(['ap-clerk','finance-viewer','auditor'].includes(role)){await page.getByRole('button',{name:'Procurement performance',exact:true}).click();await page.getByRole('heading',{name:'Procurement performance',exact:true}).waitFor();await page.getByRole('button',{name:'Request to PO',exact:true}).click();await page.getByRole('region',{name:'Performance source records'}).getByRole('row').filter({hasText:'Facilities safety order'}).waitFor();await snap(page,role+'-performance');}
}
export async function apTerms(page,f,snap){
 await page.getByText('Record bill terms and cash-planning approval',{exact:true}).click();const bill=page.locator('section.invoice').filter({has:page.getByRole('heading',{name:new RegExp('^FAC-203 ·')})});await bill.getByLabel('Invoice date',{exact:true}).fill('2026-10-21');await bill.getByLabel('Payment term',{exact:true}).selectOption('2/10 Net 30');await bill.getByLabel('Terms evidence',{exact:true}).fill('AP checked the retained supplier original');await bill.getByRole('button',{name:'Save bill terms',exact:true}).click();await bill.getByText(/2% discount through/).waitFor();await bill.getByLabel('Cash-planning approval reason',{exact:true}).fill('Checked receiving and source holds');await bill.getByRole('button',{name:'Approve for cash planning',exact:true}).click();await bill.getByRole('alert').waitFor();await snap(page,'ap-terms-held');
}
