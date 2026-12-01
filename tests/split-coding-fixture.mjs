export async function splitCodingFixture(h) {
 const cmd=h.command,departments=['Engineering','Sales','Marketing'],project='Split coding',category='Shared equipment';
 await cmd('business',{name:'Split coding company',currencies:['USD'],locations:['Denver'],costCentres:departments,projects:[project]});
 const requester=await h.member('synthetic-purse-5411@example.test',['requester']);
 const approverEmail='synthetic-purse-5412@example.test';
 const approver=await h.member(approverEmail,['approver']);
 const supplier=await cmd('supplier',{name:'Split coding supplier',status:'preferred',reason:'Reviewed supplier'});
 const policies=[];
 for(const costCentre of departments) {
  policies.push(await cmd('policy',{name:costCentre+' shared equipment budget',costCentre,project,category,currency:'USD',approver:approverEmail,
   limitMinor:1000000,budgetMinor:200000,approvalSteps:[],budgetPeriod:{from:'2027-01-01',through:'2027-12-31'}}));
 }
 const line={description:'Shared equipment line',quantity:'1',unitAmount:'1000.00',category,project};
 const input={title:'Shared equipment purchase',supplier:supplier.id,currency:'USD',location:'Denver',costCentre:departments[0],needDate:'2027-06-30',terms:'Net 30',lines:[line]};
 const allocations=(method,shares)=>departments.map((costCentre,index)=>({costCentre,project,method,...shares?.[index]}));
 const balances=async()=>{
  const budgets=(await h.state()).data.periodBudgets;
  return policies.map(policy=>{
   const {reservedMinor,committedMinor,actualMinor,availableMinor}=budgets.find(budget=>budget.id===policy.id);
   return {reservedMinor,committedMinor,actualMinor,availableMinor};
  });
 };
 return {requester,approver,policies,departments,project,input,line,allocations,balances};
}
