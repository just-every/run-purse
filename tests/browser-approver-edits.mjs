import assert from 'node:assert/strict';
import {join} from 'node:path';
export async function pendingApprovalJourney({h,context,width,evidence}) {
 const cmd=h.command;
 await cmd('business',{...(await h.state()).data.business[0],costCentres:['Operations','Research']});
 const requester=await h.member('synthetic-purse-1701@example.test',['requester']);
 const manager=await h.member('synthetic-purse-1702@example.test',['approver']);
 const finance=await h.member('synthetic-purse-1703@example.test',['approver']);
 await h.member('synthetic-purse-1704@example.test',['approver']);
 const supplier=await cmd('supplier',{name:'synthetic-purse-1705',status:'preferred',reason:'Reviewed source'});
 const policy={name:'Equipment approvals',currency:'USD',category:'Equipment',project:'Office',costCentre:'Operations',approver:'synthetic-purse-1702@example.test',limitMinor:1000000,budgetMinor:2000000,approvalSteps:[{email:'synthetic-purse-1703@example.test',minMinor:200000}],editRules:{'*':{allowed:['class','needDate','costCentre','supplier','glAccount','location','project','shipTo','notes'],material:['costCentre','supplier','glAccount']}}};
 const operations=await cmd('policy',policy);
 const research=await cmd('policy',{...policy,name:'Research equipment',costCentre:'Research',approvalSteps:[{email:'synthetic-purse-1703@example.test'},{email:'synthetic-purse-1704@example.test'}]});
 const create=async title=>{let r=await cmd('request',{title,supplier:supplier.id,currency:'USD',needDate:'2026-11-02',location:'Denver',costCentre:'Operations',terms:'Net 30',lines:[{description:'Equipment',quantity:'1',unitMinor:400000,category:'Equipment',project:'Office'}]},requester);await cmd('submit',{id:r.id,revision:1},requester);await cmd('decision',{id:r.id,revision:1,decision:'approved',reason:'Exact equipment reviewed'},manager);return r;};
 const ctx=await context(finance,width),page=await ctx.newPage(),snap=async name=>{await page.screenshot({path:join(evidence,`APPROVAL-004-${width}-${name}.png`),fullPage:true});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No horizontal page overflow');};
 const first=await create('Pending class and date correction');
 await page.goto(h.origin+'/app?tab=Requests&request='+first.id);
 await page.getByText('Correct header and coding',{exact:true}).click();
 await page.getByLabel('Correct Class',{exact:true}).fill('Equipment renewal');
 await page.getByLabel('Correct Need date',{exact:true}).fill('2026-11-06');
 await page.getByLabel('Correction reason',{exact:true}).fill('Classification and delivery date clarified');
 await page.getByRole('button',{name:'Save approver corrections',exact:true}).click();
 await page.getByRole('heading',{name:'Pending class and date correction · revision 2',exact:true}).waitFor();
 await page.getByRole('region',{name:'Approver revision changes'}).getByText('Equipment renewal',{exact:true}).waitFor();
 assert.ok(await page.getByText('1 earlier approval(s) carried forward; 0 asked again.',{exact:false}).count());
 await snap('nonmaterial');
 const requesterCtx=await context(requester,width),requesterPage=await requesterCtx.newPage();await requesterPage.goto(h.origin+'/app?tab=Requests&request='+first.id);await requesterPage.getByRole('region',{name:'Approver revision changes'}).waitFor();assert.equal(await requesterPage.getByText('Correct header and coding',{exact:true}).count(),0);await requesterPage.screenshot({path:join(evidence,`APPROVAL-004-${width}-requester-differences.png`),fullPage:true});
 const article=page.locator('#request-'+first.id);await article.getByLabel('Decision',{exact:true}).selectOption('approved');await article.getByLabel('Decision reason',{exact:true}).fill('Reviewed corrected revision');await article.getByRole('button',{name:'Record decision',exact:true}).click();await page.getByText('Saved.',{exact:true}).waitFor();assert.equal((await h.state()).data.request.find(r=>r.id===first.id).status,'approved');
 const second=await create('Department correction renews approval');await page.goto(h.origin+'/app?tab=Requests&request='+second.id);await page.getByText('Correct header and coding',{exact:true}).click();await page.getByLabel('Correct Department',{exact:true}).selectOption('Research');await page.getByLabel('Correction reason',{exact:true}).fill('Research owns the equipment');await page.getByRole('button',{name:'Save approver corrections',exact:true}).click();await page.getByRole('heading',{name:'Department correction renews approval · revision 2',exact:true}).waitFor();await page.getByRole('region',{name:'Approver revision changes'}).getByText('Research',{exact:true}).waitFor();await snap('material-renewal');
 const state=(await h.state()).data,balance=id=>state.commitment.filter(e=>e.policy===id).reduce((n,e)=>n+e.amountMinor,0);assert.equal(balance(operations.id),400000);assert.equal(balance(research.id),400000);assert.equal(state.request.find(r=>r.id===second.id).approverEdit.renewed.length,1);
 for(const [email,cookie,role]of [['synthetic-purse-1701@example.test',requester,'requester'],['synthetic-purse-1702@example.test',manager,'approver']]) {
  await cmd('member',{email,name:email,active:true,grants:[{role,scope:{departments:['Operations']}}]});
  const former=await context(cookie,width),formerPage=await former.newPage();await formerPage.goto(h.origin+'/app?tab=Requests');
  const notice=formerPage.getByRole('region',{name:'Changes to requests you approved'}).locator('details').filter({hasText:second.id});await notice.locator('summary').click();await notice.locator('td[data-label="After"] .cell-value').getByText('Research',{exact:true}).waitFor();assert.equal(await formerPage.locator('#request-'+second.id).count(),0);assert.equal(await notice.locator('td[data-label="Before"] .cell-value').getByText('Operations',{exact:true}).count(),1);await notice.screenshot({path:join(evidence,`APPROVAL-004-${width}-${role}-field-only-notice.png`)});
 }
 const settings=await context(h.owner,width),settingsPage=await settings.newPage();await settingsPage.goto(h.origin+'/app?tab=Settings');await settingsPage.getByRole('heading',{name:'Approval policies',exact:true}).waitFor();await settingsPage.getByRole('row').filter({hasText:'Equipment approvals'}).getByRole('button',{name:'Edit policy',exact:true}).click();await settingsPage.getByLabel('Additional approvers (one email per line)',{exact:true}).waitFor();assert.equal(await settingsPage.getByLabel('Additional approvers (one email per line)',{exact:true}).inputValue(),'synthetic-purse-1703@example.test | all | 2000.00 |  | ');await settingsPage.getByRole('heading',{name:'Approval policies',exact:true}).locator('..').screenshot({path:join(evidence,`APPROVAL-004-${width}-policy-controls.png`)});
 await settingsPage.getByRole('checkbox',{name:'Class is material',exact:true}).check();
 await settingsPage.getByRole('button',{name:'Save policy',exact:true}).click();await settingsPage.getByText('Saved.',{exact:true}).waitFor();
 const updated=(await h.state()).data.policy.find(p=>p.id===operations.id);assert.ok(updated.editRules['*'].material.includes('class'));assert.ok(updated.editRules['*'].allowed.includes('supplier'));assert.deepEqual(updated.approvalSteps,operations.approvalSteps,'Editing material controls preserves every configured approval stage');await settingsPage.getByRole('heading',{name:'Approval policies',exact:true}).locator('..').screenshot({path:join(evidence,`APPROVAL-004-${width}-saved-material-controls.png`)});
 const alternate=await cmd('supplier',{name:'synthetic-purse-1706',status:'active',reason:'Reviewed replacement supplier'});
 const coding=await create('Supplier and line coding correction');await page.goto(h.origin+'/app?tab=Requests&request='+coding.id);await page.getByText('Correct header and coding',{exact:true}).click();
 await page.getByLabel('Correct Supplier',{exact:true}).selectOption(alternate.id);await page.getByLabel('Correct line 1 GL account',{exact:true}).fill('synthetic-purse-1707');await page.getByLabel('Correct line 1 Class',{exact:true}).fill('Capital equipment');await page.getByLabel('Correct line 1 Ship to',{exact:true}).fill('Research receiving');await page.getByLabel('Correct line 1 Notes to supplier',{exact:true}).fill('Label each package');await page.getByLabel('Correction reason',{exact:true}).fill('Replacement source and line coding confirmed');await page.getByRole('button',{name:'Save approver corrections',exact:true}).click();
 await page.getByRole('heading',{name:'Supplier and line coding correction · revision 2',exact:true}).waitFor();const changes=page.getByRole('region',{name:'Approver revision changes'});await changes.getByText('synthetic-purse-1707',{exact:true}).waitFor();assert.ok((await changes.textContent()).includes('1 asked again'));await snap('supplier-line-coding');
 const revised=(await h.state()).data.request.find(r=>r.id===coding.id);assert.equal(revised.supplier,alternate.id);assert.equal(revised.lines[0].glAccount,'synthetic-purse-1707');assert.equal(revised.lines[0].quantity,'1');assert.equal(revised.totalMinor,400000);assert.equal(revised.approverEdit.renewed.length,1);
 await requesterPage.goto(h.origin+'/app?tab=Requests&request='+coding.id);await requesterPage.getByRole('region',{name:'Approver revision changes'}).getByText('synthetic-purse-1707',{exact:true}).waitFor();await requesterPage.screenshot({path:join(evidence,`APPROVAL-004-${width}-requester-line-differences.png`),fullPage:true});

}

export async function conversionChargeJourney({h,context,width,evidence}) {
 const cmd=h.command,requester=await h.member('synthetic-purse-2101@example.test',['requester']),approver=await h.member('synthetic-purse-2102@example.test',['approver']),buyer=await h.member('synthetic-purse-2103@example.test',['buyer']);
 const supplier=await cmd('supplier',{name:'synthetic-purse-2104',status:'preferred',reason:'Reviewed conversion supplier'});
 await cmd('policy',{name:'Conversion authority',currency:'USD',category:'Conversion',project:'Office',approver:'synthetic-purse-2102@example.test',limitMinor:500000,budgetMinor:2000000,approvalSteps:[]});
 await cmd('buyer-role-limit',{role:'buyer',entity:'main',limits:{percent:10,quantityPercent:0}});
 const create=async(title='Buyer corrected supplier price and freight',extra={})=>{const r=await cmd('request',{title,supplier:supplier.id,currency:'USD',needDate:'2026-11-01',location:'Denver',costCentre:'Operations',terms:'Net 30',lines:[{description:'Conversion item',quantity:'1',unitMinor:100000,category:'Conversion',project:'Office'}],...extra},requester);await cmd('submit',{id:r.id,revision:1},requester);await cmd('decision',{id:r.id,revision:1,decision:'approved',reason:'Reviewed exact supplier terms'},approver);return r;};
 const r=await create(),ctx=await context(buyer,width),page=await ctx.newPage(),snap=async name=>{await page.screenshot({path:join(evidence,`PO-012-${width}-${name}.png`),fullPage:true});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));};
 const edit=async(request,price,reason)=>{await page.goto(h.origin+'/app?tab=Requests&request='+request.id);await page.getByText('Adjust price or quantity at conversion',{exact:true}).click();await page.getByLabel('Conversion unit price for line 1',{exact:true}).fill(price);await page.getByLabel('Conversion edit reason',{exact:true}).fill(reason);};
 await edit(r,'1040.00','Supplier confirmed price, SKU, unit and freight');await page.getByLabel('Conversion unit of measure for line 1',{exact:true}).fill('box');await page.getByLabel('Conversion SKU for line 1',{exact:true}).fill('synthetic-purse-2105');await page.getByLabel('Conversion freight',{exact:true}).fill('25.00');await page.getByRole('button',{name:'Generate purchase order with conversion edits',exact:true}).click();await page.getByText('Saved.',{exact:true}).waitFor();const order=(await h.state()).data.order.find(order=>order.request===r.id);assert.equal(order.totalMinor,106500);assert.equal(order.freightMinor,2500);assert.equal(order.charges[0].kind,'freight');assert.equal(order.status,'issued');assert.equal(order.revision,2);await page.getByRole('region',{name:'Buyer conversion changes '+order.number,exact:true}).waitFor();await snap('buyer-conversion');
 const legacy=await create('Preserved long source SKU',{lines:[{description:'Unchanged source identifier',quantity:'1',unitMinor:100000,partNumber:'synthetic-purse-'+('source'.repeat(60)),category:'Conversion',project:'Office'}]});const preserved=await cmd('convert',{id:legacy.id,revision:1,conversionEdits:{lines:[{id:legacy.lines[0].id,unitMinor:99000}],reason:'Only price changed; retain source identifier'}},buyer);assert.equal(preserved.lines[0].partNumber,legacy.lines[0].partNumber);
 const own=await context(requester,width),ownPage=await own.newPage();await ownPage.goto(h.origin+'/app?tab=Requests&request='+r.id);const history=ownPage.getByRole('region',{name:'Buyer conversion changes '+order.number,exact:true});await history.waitFor();assert.ok((await history.textContent()).includes('$1,065.00'));assert.ok((await history.textContent()).includes('synthetic-purse-2105'));await history.evaluate(element=>element.scrollIntoView({block:'center'}));await history.screenshot({path:join(evidence,`PO-012-${width}-requester-differences.png`)});
 const over=await create('Buyer increase requires renewed approval');await edit(over,'1150.00','Price changed beyond ten percent');await page.getByRole('button',{name:'Generate purchase order with conversion edits',exact:true}).click();const pending=page.getByRole('region',{name:'Buyer conversion awaiting approval',exact:true});await pending.waitFor();assert.ok((await pending.textContent()).includes('$1,150.00'));assert.equal((await h.state()).data.order.filter(order=>order.request===over.id).length,0);await snap('over-limit-renewal');
 const approveContext=await context(approver,width),approvePage=await approveContext.newPage();await approvePage.goto(h.origin+'/app?tab=Requests&request='+over.id);await approvePage.getByRole('region',{name:'Buyer conversion awaiting approval',exact:true}).waitFor();const approval=approvePage.locator('#request-'+over.id);await approval.getByLabel('Decision',{exact:true}).selectOption('approved');await approval.getByLabel('Decision reason',{exact:true}).fill('Reviewed exact higher price');await approval.getByRole('button',{name:'Record decision',exact:true}).click();await approvePage.getByText('Saved.',{exact:true}).waitFor();await cmd('convert',{id:over.id,revision:2,issue:true},buyer);
 await ownPage.reload();await ownPage.getByText('Correct need date',{exact:true}).click();await ownPage.getByLabel('Corrected need date',{exact:true}).fill('2026-11-08');await ownPage.getByLabel('Need date correction reason',{exact:true}).fill('Requester moved the date after issue');await ownPage.getByRole('button',{name:'Save need date correction',exact:true}).click();await ownPage.getByRole('region',{name:'Need date correction',exact:true}).waitFor();const correctedRequest=(await h.state(requester)).data.request.find(request=>request.id===r.id);assert.equal(correctedRequest.status,'approved');assert.equal(correctedRequest.needDateEdit.supplierDelivery,'not-sent');const delivery=await h.send('/api/purse/order-send/'+correctedRequest.needDateEdit.order,undefined,requester);assert.equal(delivery.status,200);assert.equal(delivery.value.event,null);await ownPage.getByRole('region',{name:'Supplier change order',exact:true}).getByText('This order revision has not been sent to the supplier.',{exact:true}).waitFor();await ownPage.screenshot({path:join(evidence,`PO-012-${width}-need-date-unsent.png`),fullPage:true});assert.ok(await ownPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 const pendingSupplier=(await h.state()).data.supplier.find(supplier=>supplier.status==='proposed');if(!pendingSupplier)throw new Error('Guided intake must create the pending supplier fixture');const switchSource=await create('Pending supplier switch refused');await edit(switchSource,'1000.00','Pending supplier is not eligible');await page.getByLabel('Conversion supplier',{exact:true}).selectOption(pendingSupplier.id);await page.getByRole('button',{name:'Generate purchase order with conversion edits',exact:true}).click();await page.getByText('Supplier pending vendor approval',{exact:true}).waitFor();assert.equal((await h.state()).data.request.find(request=>request.id===switchSource.id).revision,1);await snap('pending-supplier-refused');
 const budgetOwner=await h.member('synthetic-purse-2110@example.test',['approver']);await cmd('policy',{name:'Conversion budget owner review',currency:'USD',category:'Conversion budget',project:'Office',costCentre:'Operations',approver:'synthetic-purse-2102@example.test',limitMinor:300000,budgetMinor:100000,approvalSteps:[],overBudget:'owner',budgetOwner:'synthetic-purse-2110@example.test',budgetPeriod:{from:'2026-10-01',through:'2026-12-31'}});const overBudget=await create('In-limit buyer correction needs budget owner',{lines:[{description:'Budget conversion item',quantity:'1',unitMinor:100000,category:'Conversion budget',project:'Office'}]});await edit(overBudget,'1040.00','Budget owner must authorize the overage');await page.getByRole('button',{name:'Generate purchase order with conversion edits',exact:true}).click();await page.getByRole('region',{name:'Buyer conversion awaiting approval',exact:true}).getByText('Budget-owner review required.',{exact:false}).waitFor();await snap('budget-owner-route');await cmd('decision',{id:overBudget.id,revision:2,decision:'approved',reason:'Primary overage reviewed'},approver);await cmd('decision',{id:overBudget.id,revision:2,decision:'approved',reason:'Budget owner approved exact overage'},budgetOwner);await cmd('convert',{id:overBudget.id,revision:2,issue:true},buyer);
 const splitPolicies=[];for(const costCentre of ['Operations','Research'])splitPolicies.push(await cmd('policy',{name:'Conversion split '+costCentre,currency:'USD',category:'Conversion split',project:'Office',costCentre,approver:'synthetic-purse-2102@example.test',limitMinor:300000,budgetMinor:1000000,approvalSteps:[],budgetPeriod:{from:'2026-10-01',through:'2026-12-31'}}));const split=await create('Split conversion commits each share',{lines:[{description:'Split conversion item',quantity:'1',unitMinor:100000,category:'Conversion split',project:'Office',allocations:[{costCentre:'Operations',project:'Office',basisPoints:6000},{costCentre:'Research',project:'Office',basisPoints:4000}]}]});await edit(split,'1040.00','Retain the sixty forty split');await page.getByRole('button',{name:'Generate purchase order with conversion edits',exact:true}).click();await page.getByText('Saved.',{exact:true}).waitFor();await page.goto(h.origin+'/app?tab=Reports');const positions=page.getByRole('region',{name:'Dated financial budget positions',exact:true});await positions.waitFor();for(const [index,policy]of splitPolicies.entries()){const row=positions.getByRole('row').filter({hasText:policy.name});await row.waitFor();assert.ok((await row.textContent()).includes(['$624.00','$416.00'][index]));}await snap('split-budget-commitments');
 const zero=await create('Zero variance refuses increases');await cmd('member',{email:'synthetic-purse-2103@example.test',name:'synthetic-purse-2103',active:true,grants:[{role:'buyer',scope:{},limits:{absoluteMinor:0,percent:0,quantityPercent:0}}]});await edit(zero,'1000.01','Personal zero must refuse');await page.getByRole('button',{name:'Generate purchase order with conversion edits',exact:true}).click();await page.getByText('Your buyer price variance limit is zero; price increases are refused',{exact:true}).waitFor();await snap('zero-limit-refused');await page.getByLabel('Conversion unit price for line 1',{exact:true}).fill('990.00');await page.getByRole('button',{name:'Generate purchase order with conversion edits',exact:true}).click();await page.getByText('Saved.',{exact:true}).waitFor();assert.equal((await h.state()).data.order.find(order=>order.request===zero.id).totalMinor,99000);
 await cmd('member',{email:'synthetic-purse-2103@example.test',name:'synthetic-purse-2103',active:true,roles:['buyer']});
}

export async function periodBudgetJourney({h,context,width,evidence}) {
 const cmd=h.command,requester=await h.member('synthetic-purse-2301@example.test',['requester']),approver=await h.member('synthetic-purse-2302@example.test',['approver']),buyer=await h.member('synthetic-purse-2303@example.test',['buyer']);
 const supplier=await cmd('supplier',{name:'synthetic-purse-2304',status:'preferred',reason:'Reviewed budget supplier'});
 const policy=await cmd('policy',{name:'Q4 Operations budget',currency:'USD',category:'Budget example',project:'Office',costCentre:'Operations',approver:'synthetic-purse-2302@example.test',limitMinor:500000,budgetMinor:200000,approvalSteps:[],budgetPeriod:{from:'2026-10-01',through:'2026-12-31'}});
 const r=await cmd('request',{title:'Quarterly budget purchase',supplier:supplier.id,currency:'USD',needDate:'2026-11-01',location:'Denver',costCentre:'Operations',terms:'Net 30',lines:[{description:'Budgeted item',quantity:'1',unitMinor:100000,category:'Budget example',project:'Office'}]},requester);await cmd('submit',{id:r.id,revision:1},requester);
 const ctx=await context(buyer,width),page=await ctx.newPage();const show=async(name,expected)=>{await page.goto(h.origin+'/app?tab=Reports');const panel=page.getByRole('region',{name:'Dated financial budget positions',exact:true});await panel.waitFor();const row=panel.getByRole('row').filter({hasText:'Q4 Operations budget'});await row.waitFor();for(const text of expected)assert.ok((await row.textContent()).includes(text),text);await panel.getByRole('button',{name:'Q4 Operations budget',exact:true}).click();await panel.getByRole('region',{name:'Financial budget source records',exact:true}).getByRole('link',{name:'Quarterly budget purchase',exact:true}).waitFor();await panel.screenshot({path:join(evidence,`BUDGET-001-${width}-${name}.png`)});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));};
 await show('reserved',['$2,000.00','$1,000.00']);await cmd('decision',{id:r.id,revision:1,decision:'approved',reason:'Reviewed quarter'},approver);const order=await cmd('convert',{id:r.id,revision:1},buyer);await cmd('issue',{id:order.id,revision:1,reason:'Issue quarter purchase'},buyer);await show('committed',['$1,000.00']);
 await cmd('receipt',{order:order.id,line:order.lines[0].id,event:'receive',quantity:'1',reason:'Goods received',ownerOverride:true});await show('received-unbilled',['$1,000.00']);
 await cmd('invoice',{order:order.id,reference:'synthetic-purse-2305',source:'Recorded invoice',allocations:[{line:order.lines[0].id,quantity:'1',amountMinor:100000}]},buyer);await show('recorded-actual',['$1,000.00']);
 const state=(await h.state()).data.periodBudgets.find(p=>p.id===policy.id);assert.equal(state.committedMinor,0);assert.equal(state.actualMinor,100000);assert.equal(state.availableMinor,100000);
 await h.member('synthetic-purse-2306@example.test',['approver']);await cmd('policy',{...policy,overBudget:'owner',budgetOwner:'synthetic-purse-2306@example.test'});const overage=await cmd('request',{title:'Budget owner must review the overage',supplier:supplier.id,currency:'USD',needDate:'2026-11-02',location:'Denver',costCentre:'Operations',terms:'Net 30',lines:[{description:'Over-budget item',quantity:'1',unitMinor:110000,category:'Budget example',project:'Office'}]},requester);await cmd('submit',{id:overage.id,revision:1},requester);await page.goto(h.origin+'/app?tab=Requests&request='+overage.id);const article=page.locator('#request-'+overage.id);await article.getByText('over-budget owner route',{exact:true}).waitFor();assert.equal(await article.getByText('in budget ✓',{exact:true}).count(),0);const current=page.getByRole('region',{name:'Current financial budget position',exact:true});await current.waitFor();assert.ok((await current.textContent()).includes('available $1,000.00'));await article.screenshot({path:join(evidence,`BUDGET-001-${width}-overage-request-review.png`)});for(const [role,cookie]of [['requester',requester],['approver',approver]]){const reviewContext=await context(cookie,width),reviewPage=await reviewContext.newPage();await reviewPage.goto(h.origin+'/app?tab=Requests&request='+overage.id);const position=reviewPage.getByRole('region',{name:'Current financial budget position',exact:true});await position.waitFor();assert.ok((await position.textContent()).includes('available $1,000.00'));assert.ok((await position.textContent()).includes('recorded actual $1,000.00'));await position.screenshot({path:join(evidence,`BUDGET-001-${width}-${role}-current-position.png`)});}

 const hiddenRequester=await h.member('synthetic-purse-2307@example.test',['requester']);
 const hidden=await cmd('request',{title:'Private research purchase',supplier:supplier.id,currency:'USD',needDate:'2026-11-03',location:'Denver',costCentre:'Operations',terms:'Net 30',lines:[{description:'Private purchase detail',quantity:'1',unitMinor:50000,category:'Budget example',project:'Office'}]},hiddenRequester);await cmd('submit',{id:hidden.id,revision:1},hiddenRequester);
 const scopedContext=await context(requester,width),scopedPage=await scopedContext.newPage();await scopedPage.goto(h.origin+'/app?tab=Reports');const budgets=scopedPage.getByRole('region',{name:'Dated financial budget positions',exact:true});const budgetRow=budgets.getByRole('row').filter({hasText:'Q4 Operations budget'});assert.ok((await budgetRow.textContent()).includes('$500.00'));await budgets.getByRole('button',{name:'Q4 Operations budget',exact:true}).click();const other=budgets.getByRole('row').filter({hasText:'Other purchases you cannot see'});await other.waitFor();assert.equal(await other.getByRole('link').count(),0);assert.ok((await other.textContent()).includes('$500.00'));assert.equal(await scopedPage.getByText('Private research purchase',{exact:true}).count(),0);await budgets.screenshot({path:join(evidence,`BUDGET-001-${width}-complete-private-aggregate.png`)});

}

export async function lineSupplierJourney({h,context,width}) {
 const firstEmail='line-reviewer@example.test', finalEmail='line-finance@example.test';
 const requester=await h.member('line-requester@example.test',['requester']);
 const first=await h.member(firstEmail,['approver']), final=await h.member(finalEmail,['approver']);
 const buyer=await h.member('line-buyer@example.test',['buyer']);
 const supplier=await h.command('supplier',{name:'Office hardware',status:'preferred',reason:'Approved source'});
 const alternate=await h.command('supplier',{name:'Monitor warehouse',status:'active',reason:'Approved source'});
 const policy=await h.command('policy',{name:'Hardware purchase review',category:'Hardware',project:'Office',currency:'USD',
  approver:firstEmail,approvalSteps:[{email:finalEmail}],editRules:{'*':{allowed:['supplier']}},
  limitMinor:100000,budgetMinor:100000});
 const lines=[
  {description:'Docking station',quantity:'2',unitMinor:12500,category:'Hardware',project:'Office'},
  {description:'Monitor stand',quantity:'3',unitMinor:7400,category:'Hardware',project:'Office'},
 ];
 const request=await h.command('request',{title:'Order desktop hardware',currency:'USD',supplier:supplier.id,
  terms:'Net 30',location:'Denver',costCentre:'Operations',needDate:'2026-11-02',lines},requester);
 await h.command('submit',{id:request.id,revision:1},requester);
 await h.command('decision',{id:request.id,revision:1,decision:'approved',reason:'Reviewed the original supplier'},first);
 const original=(await h.state()).data.decision.find(decision=>decision.request===request.id);
 const url=h.origin+'/app?tab=Requests&request='+request.id;
 const open=async cookie=>{
  const ctx=await context(cookie,width),page=await ctx.newPage();
  await page.goto(url);
  return page;
 };
 const editor=await open(final);
 await editor.getByText('Correct header and coding',{exact:true}).click();
 const selection=editor.getByLabel('Correct line 2 Supplier',{exact:true});
 assert.equal(await selection.inputValue(),supplier.id);
 await selection.selectOption({label:alternate.name});
 const reason='Monitor warehouse can deliver the stands on time';
 await editor.getByLabel('Correction reason',{exact:true}).fill(reason);
 await editor.getByRole('button',{name:'Save approver corrections',exact:true}).click();
 await editor.getByRole('heading',{name:request.title+' · revision 2',exact:true}).waitFor();
 const changes=editor.getByRole('region',{name:'Approver revision changes'});
 const row=changes.getByRole('row').filter({hasText:'Monitor stand'});
 await row.getByText(supplier.name,{exact:true}).waitFor();
 await row.getByText(alternate.name,{exact:true}).waitFor();
 await changes.getByText('1 asked again',{exact:false}).waitFor();
 const audit=await h.send('/api/purse/audit?subject='+request.id,undefined,h.owner);
 assert.equal(audit.status,200);
 const edit=audit.value.events.find(event=>event.action==='approver-edit');
 assert.equal(edit.revision,2);
 assert.equal(edit.email,finalEmail);
 assert.equal(edit.policy.id,policy.id);
 assert.equal(edit.reason,reason);
 assert.deepEqual(edit.carried,[]);
 assert.deepEqual(edit.renewed,[original.id]);
 assert.deepEqual(edit.differences,[{field:'lines.'+request.lines[1].id+'.supplier',line:request.lines[1].id,
  lineDescription:'Monitor stand',codingField:'supplier',before:supplier.id,after:alternate.id}]);
 const csv=await h.send('/api/purse/audit.csv?subject='+request.id,undefined,h.owner);
 assert.equal(csv.status,200);
 for (const value of [edit.differences[0].field,supplier.id,alternate.id,finalEmail,reason]) assert.ok(csv.value.includes(value));
 await h.command('decision',{id:request.id,revision:2,decision:'approved',reason:'Tried before the renewed first review'},final,403);
 await h.command('convert',{id:request.id,revision:2},buyer,409);
 const approve=async(page,reason)=>{
  const article=page.locator('#request-'+request.id);
  await article.getByLabel('Decision',{exact:true}).selectOption('approved');
  await article.getByLabel('Decision reason',{exact:true}).fill(reason);
  await article.getByRole('button',{name:'Record decision',exact:true}).click();
  await page.getByText('Saved.',{exact:true}).waitFor();
 };
 const reviewer=await open(first);
 await reviewer.getByRole('region',{name:'Approver revision changes'}).getByText(reason,{exact:false}).waitFor();
 await approve(reviewer,'Reviewed both suppliers on revision 2');
 await editor.reload();
 await approve(editor,'Confirmed the revised supply');
 const buying=await open(buyer);
 await buying.getByRole('button',{name:'Generate purchase order',exact:true}).click();
 await buying.getByText('Saved.',{exact:true}).waitFor();
 const orders=(await h.state(buyer)).data.order.filter(order=>order.request===request.id);
 assert.equal(orders.length,2);
 for(const [index,expected] of [supplier,alternate].entries()) {
  const order=orders.find(order=>order.supplier===expected.id);
  assert.equal(order.revision,2);
  assert.equal(order.lines.length,1);
  const [line]=order.lines,source=request.lines[index];
  assert.deepEqual([line.sourceLine,line.quantity,line.unitMinor,order.totalMinor],[source.id,source.quantity,source.unitMinor,source.totalMinor]);
  await buying.goto(h.origin+'/app?receipt='+order.id);
  await buying.getByRole('heading',{name:order.number+' · prepared',exact:true}).waitFor();
  await buying.getByText('Supplier: '+expected.name,{exact:true}).waitFor();
  await buying.getByRole('region',{name:'Supplier purchase order group',exact:true}).waitFor();
 }
}
