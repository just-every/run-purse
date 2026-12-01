import { orderHasRequest, sourceLineRemaining, sourceOrderFace } from './order-sources';
import { supplierLineRemaining } from './po-supplier-groups';
import { checkBudgetDisposition, dispositionOwnerSteps } from './budget-disposition';
import { budgetPositionDimensions } from './budget-dimensions';
import { budgetPortion, eventBudgetPortion, requestBudgetShares } from './budget-allocations';
import { all, date, get, requireThat, type Data, type State } from './types';

/** Financial exposure keeps received-but-unbilled value committed. It is
 * separate from the physical outstanding-authority ledger used by REPORT-001. */
export function periodBudgetPosition(s: State, policy: Data) {
 const requests=all(s,'request'),allOrders=all(s,'order'),invoices=all(s,'invoice'),events=all(s,'commitment'),sources:Data[]=[];
 for(const request of requests) {
  const ledger=events.filter(event=>event.request===request.id&&event.currency===policy.currency).reduce((sum,event)=>sum+eventBudgetPortion(event,policy.id),0);
  const orders=allOrders.filter(order=>orderHasRequest(order,request.id)).map(order=>order.sourceRequests
   ? sourceOrderFace(order,request,order.sourceRequests.find((source:Data)=>source.request===request.id)) : order);
  const allocations = orders.filter(order => order.sourceRequests && order.issuedAt);
  const faceBudget = (order: Data) => {
   if (!order.sourceRequests) return budgetPortion(s,order,order.totalMinor,policy.id);
   const lines = order.lines.map((line: Data) => ({ ...line, totalMinor: line.sourceBudgetMinor }));
   const totalMinor = lines.reduce((sum: number,line: Data) => sum + line.totalMinor, 0);
   return budgetPortion(s,{...order,lines},totalMinor,policy.id);
  };
  const candidates=orders.filter(order=>order.currency===policy.currency&&faceBudget(order)>0&&(order.issuedAt||order.adoption)&&['issued','adopted','amendment-pending','closed','cancelled'].includes(order.status)).sort((a,b)=>b.revision-a.revision);
  const latest=candidates[0],issuedOrders=latest?.sourceRequests?candidates:latest?.supplierGroup?candidates.filter(order=>order.supplierGroup?.key===latest.supplierGroup.key):latest?[latest]:[];
  const scopes=issuedOrders.length?issuedOrders:[undefined];
  let exposure=0;const start=sources.length;
  for(const issued of scopes) {
  const sourceOrders=orders.filter(order=>(!issued?.sourceRequests||order.id===issued.id)&&(!issued?.supplierGroup||order.supplierGroup?.key===issued.supplierGroup.key&&order.supplier===issued.supplier)&&order.currency===policy.currency&&faceBudget(order)>0&&(order.issuedAt||order.adoption)),ids=new Set(sourceOrders.map(order=>order.id));
  const billPart=(bill:Data)=>{
   const order=orders.find(order=>order.id===bill.order)!;
   const lines=bill.allocations.flatMap((allocation:Data)=>{
    const line=order.lines.find((line:Data)=>line.id===allocation.line);
    return line?[{...line,totalMinor:allocation.amountMinor}]:[];
   });
   const totalMinor=order.sourceRequests?lines.reduce((sum:number,line:Data)=>sum+line.totalMinor,0):bill.totalMinor;
   return budgetPortion(s,{...order,lines,supplierGroup:undefined,charges:[],freightMinor:0,taxMinor:0,otherChargesMinor:0,totalMinor},totalMinor,policy.id);
  };
  const bills=invoices.filter(invoice=>ids.has(invoice.order)&&invoice.currency===policy.currency&&(!invoice.depositKind || invoice.paymentApproval)&&billPart(invoice)>0);
  const deposits=all(s,'deposit').filter(deposit=>ids.has(deposit.order));
  const actualMinor=bills.reduce((sum,bill)=>sum+billPart(bill),0)+deposits.reduce((sum,deposit)=>sum+budgetPortion(s,get(s,'order',deposit.order),deposit.amountMinor,policy.id),0)+all(s,'travelExpense').filter(expense=>expense.request===request.id&&expense.policy===policy.id&&expense.currency===policy.currency).reduce((sum,expense)=>sum+expense.totalMinor,0);
  if(!ledger&&!issued&&!actualMinor)continue;
  let faceMinor=0;
  if(issued) {
   const groupValues=new Map<string,number>();
   const base=issued.lines.reduce((sum:number,line:Data)=>sum+line.totalMinor,0);
   const remaining=issued.lines.reduce((sum:number,line:Data)=>{
    if(line.service){const cancelled=(line.carriedCancelledMinor??0)+all(s,'receipt').filter(event=>event.order===issued.id&&event.line===line.id&&event.event==='cancel').reduce((n,event)=>n+(event.valueMinor??0),0);const closed=all(s,'orderClosure').filter(event=>event.order===issued.id&&event.active).flatMap(event=>event.lines).filter((event:Data)=>event.line===line.id).reduce((n:number,event:Data)=>n+(event.valueMinor??0),0);return sum+Math.max(0,line.totalMinor-cancelled-closed);}
    const cancelled=(line.carriedCancelled??0)+all(s,'receipt').filter(event=>event.order===issued.id&&event.line===line.id&&event.event==='cancel').reduce((n,event)=>n+event.q,0),closed=all(s,'orderClosure').filter(event=>event.order===issued.id&&event.active).flatMap(event=>event.lines).filter((event:Data)=>event.line===line.id).reduce((n:number,event:Data)=>n+event.q,0);
    if(issued.supplierGroup||issued.sourceRequests){const value=issued.sourceRequests?sourceLineRemaining(line,line.q-cancelled-closed,line.sourceBudgetMinor):supplierLineRemaining(issued,line,line.q-cancelled-closed);groupValues.set(line.id,value);return sum+value;}
    return sum+Number((BigInt(Math.max(0,line.q-cancelled-closed))*BigInt(line.unitMinor)+500n)/1000n);
   },0);
   const hasLineExposure=issued.supplierGroup||issued.sourceRequests;
   const face=hasLineExposure?{...issued,lines:issued.lines.map((line:Data)=>({...line,totalMinor:groupValues.get(line.id)})),supplierGroup:undefined,charges:[],freightMinor:0,taxMinor:0,otherChargesMinor:0,totalMinor:remaining}:issued;
   faceMinor=budgetPortion(s,face,hasLineExposure?remaining:base?Number((BigInt(issued.totalMinor)*BigInt(remaining)+BigInt(base)/2n)/BigInt(base)):issued.totalMinor,policy.id);
  }
  exposure+=Math.max(faceMinor,actualMinor);
  const committedMinor=Math.max(0,faceMinor-actualMinor),reservedMinor=0;
  if(!issued) sources.push({request:request.id,title:request.title,order:null,number:null,reservedMinor:0,committedMinor:0,actualMinor,invoiceIds:bills.map(bill=>bill.id),depositIds:deposits.map(deposit=>deposit.id)});
  else sources.push({request:request.id,title:request.title,order:issued.id,number:issued.number,reservedMinor,committedMinor,actualMinor,invoiceIds:bills.map(bill=>bill.id),depositIds:deposits.map(deposit=>deposit.id)});
  }
  if (allocations.length) {
   // Goods already received are still a financial exposure until billed. They
   // must not absorb the independently reserved share of unissued source lines.
   const issuedLines = new Set(allocations.flatMap(order => order.lines.map((line: Data) => line.sourceLine)));
   const amounts = budgetApportion(request.totalMinor, request.lines.map((line: Data) => line.totalMinor));
   const reservedMinor = request.lines.reduce((sum: number, line: Data, index: number) => sum + (issuedLines.has(line.id)
    ? 0 : budgetPortion(s, { ...request, lines: [line] }, amounts[index], policy.id)), 0);
   if (reservedMinor) sources.push({
    request:request.id,title:request.title,order:null,number:null,reservedMinor,committedMinor:0,actualMinor:0,invoiceIds:[],depositIds:[],
   });
  } else if (sources.length > start) sources[start].reservedMinor = Math.max(0, ledger - exposure);
 }
 const total=(field:string)=>sources.reduce((sum,source)=>sum+source[field],0);
 const reservedMinor=total('reservedMinor'),committedMinor=total('committedMinor'),actualMinor=total('actualMinor');
 return {id:policy.id,name:policy.name,currency:policy.currency,from:policy.budgetPeriod?.from,through:policy.budgetPeriod?.through,...budgetPositionDimensions(policy),amountMinor:policy.budgetMinor,reservedMinor,committedMinor,actualMinor,availableMinor:policy.budgetMinor-reservedMinor-committedMinor-actualMinor,sources,basis:'Recorded invoice, imported deposit and approved trip expense evidence; not a matched, synced or paid claim'};
}
export function budgetPeriod(input: Data, prior?: Data) {
 const value=input.budgetPeriod===undefined?prior?.budgetPeriod:input.budgetPeriod;
 if(value===undefined||value===null)return undefined;
 const from=date(value.from,'Budget period start'),through=date(value.through,'Budget period end');
 requireThat(from<=through&&Date.parse(through)-Date.parse(from)<367*86400000,'Budget period must be at most one fiscal year');
 return {from,through};
}
export function budgetRoom(s: State, request: Data, policy: Data, delta: number) {
 checkBudgetDisposition(s,request);
 if(request.budgetDisposition)return true;
 if(delta<=0)return true;
 if(!policy.budgetPeriod)return undefined;
 const events=all(s,'commitment').filter(event=>event.request===request.id&&event.currency===request.currency);
 const balance=events.reduce((sum,event)=>sum+event.amountMinor,0);
 return requestBudgetShares(s,request,balance+delta).every(share=>{
  const target=get(s,'policy',share.policy),current=events.reduce((sum,event)=>sum+eventBudgetPortion(event,target.id),0);
  const shortage=share.amountMinor-current-periodBudgetPosition(s,target).availableMinor;
  if(shortage<=0)return true;
  const step=target.id===request.policy?'budget-owner':'budget-owner:'+target.id;
  return target.overBudget==='owner'&&request.budgetOwnerReview&&all(s,'decision').some(decision=>decision.request===request.id&&decision.revision===request.revision&&(!request.approvalRoute||decision.approvalAttempt===request.approvalAttempt)&&decision.decision==='approved'&&decision.chainStep===step&&decision.email===target.budgetOwner&&decision.policyVersion===request.approvalPolicyVersion);
 });
}
export function budgetOwnerSteps(s: State, request: Data, amount: number) {
 if(request.budgetDisposition)return dispositionOwnerSteps(s,request);
 const events=all(s,'commitment').filter(event=>event.request===request.id&&event.currency===request.currency);
 return requestBudgetShares(s,request,amount).flatMap(share=>{
  const policy=get(s,'policy',share.policy);if(!policy.budgetPeriod)return [];
  const current=events.reduce((sum,event)=>sum+eventBudgetPortion(event,policy.id),0);
  if(share.amountMinor-current<=periodBudgetPosition(s,policy).availableMinor)return [];
  requireThat(policy.overBudget==='owner','An allocation budget is exhausted',409);
  return [{id:policy.id===request.policy?'budget-owner':'budget-owner:'+policy.id,email:policy.budgetOwner,dependsOn:['costCentre','project','location','glAccount'],budgetPolicy:policy.id}];
 });
}
