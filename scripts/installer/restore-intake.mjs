import { splitAmounts } from '../../src/purse/split-amounts.mjs';
import { containsProtectedInput } from '../../src/purse/protected-context-fields.mjs';
/** Drafts are private content, never restored authentication or purchasing authority. */
export function validateIntake(all,get,check) {
 const object=v=>v&&typeof v==='object'&&!Array.isArray(v),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 const fieldValue=(f,value)=>typeof value==='string'&&(f.type!=='choice'||f.options.includes(value)&&!(f.inactiveOptions??[]).includes(value))&&(f.type!=='number'||/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)&&Number.isFinite(Number(value))&&Math.abs(Number(value))<=Number.MAX_SAFE_INTEGER)&&(f.type!=='date'||/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value)&&(f.type!=='boolean'||['Yes','No'].includes(value));
 const defaults=(f,allowed)=>f.defaults===undefined||allowed&&Array.isArray(f.defaults)&&f.defaults.length<=50&&
  f.defaults.every(rule=>object(rule)&&['department','supplier','catalogue'].includes(rule.source)&&typeof rule.match==='string'&&rule.match.length<=200&&rule.match.trim().length>0&&fieldValue(f,rule.value)&&rule.value.length<=2000&&rule.value.trim().length>0)&&
  new Set(f.defaults.map(rule=>rule.source+':'+rule.match)).size===f.defaults.length;
 const fields=(list,allowDefaults=false)=>Array.isArray(list)&&list.length<=30&&new Set(list.map(f=>f.id)).size===list.length&&list.every((f,index)=>/^[a-z][a-z0-9_]*$/.test(f.id)&&typeof f.label==='string'&&!containsProtectedInput({field:f.id})&&!containsProtectedInput({field:f.label})&&['text','choice','number','date','boolean'].includes(f.type)&&typeof f.active==='boolean'&&Array.isArray(f.options)&&(f.inactiveOptions===undefined||Array.isArray(f.inactiveOptions)&&f.inactiveOptions.every(value=>f.options.includes(value)))&&defaults(f,allowDefaults)&&(!f.when||list.slice(0,index).some(prior=>prior.id===f.when.field&&prior.type==='choice'&&prior.options.includes(f.when.equals))));
 const shares=(list,line)=>{
  check(Array.isArray(list)&&list.length<=20,'intake_splits');if(!list.length)return;
  const methodOf=part=>part.method===undefined?'percentage':part.method;
  const method=methodOf(list[0]);
  check(['percentage','amount','quantity','equal'].includes(method)&&list.every(x=>typeof x.costCentre==='string'&&typeof x.project==='string'&&methodOf(x)===method),'intake_split_coding');
  if(method==='percentage'){
   check(list.every(x=>Number.isInteger(x.basisPoints)&&x.basisPoints>0)&&list.reduce((n,x)=>n+x.basisPoints,0)===10000,'intake_split_shares');
  }else check(line,'intake_split_line');
  if(!line)return;
  const total=line.totalMinor, exact=amounts=>list.every((x,index)=>x.amountMinor===amounts[index]);
  check(list.every(x=>Number.isSafeInteger(x.amountMinor)&&x.amountMinor>=0)&&list.reduce((n,x)=>n+x.amountMinor,0)===total,'intake_split_amounts');
  if(method==='quantity'){
   const weights=list.map(x=>x.quantityMilli);
   check(weights.every(q=>Number.isSafeInteger(q)&&q>0)&&weights.reduce((n,q)=>n+q,0)===line.q,'intake_split_quantities');
   check(exact(splitAmounts(total,weights)),'intake_split_amounts');
  }
  if(method==='equal')check(exact(splitAmounts(total,list.map(()=>1))),'intake_split_amounts');
  if(method==='percentage'){
   const amounts=list.map(x=>Number(BigInt(total)*BigInt(x.basisPoints)/10000n));
   const remainder=total-amounts.reduce((n,x)=>n+x,0);
   const first=amounts.map((amount,index)=>index===0?amount+remainder:amount);
   // Retain archives made with the earlier largest-remainder rule as well.
   const ranked=list.map((x,index)=>({index,remainder:BigInt(total)*BigInt(x.basisPoints)%10000n})).sort((a,b)=>Number(b.remainder-a.remainder)||a.index-b.index);
   ranked.slice(0,remainder).forEach(x=>amounts[x.index]++);
   check(exact(first)||exact(amounts),'intake_split_amounts');
  }
 };
 const events=all('audit');
 const firstRun=events.find(event=>event.id==='company-first-run'&&event.action==='company-first-run'&&event.actor==='installer'&&event.record==='main'&&Array.isArray(event.forms));
 const published=all('intakeForm');
 const drafts=all('intakeFormDraft');
 for(const form of [...published,...drafts]){
  check(Number.isSafeInteger(form.version)&&form.version>0&&typeof form.name==='string'&&['goods','software','services','contractors','equipment'].includes(form.purchaseType),'intake_form');
  check(fields(form.questions)&&fields(form.headerFields,true)&&fields(form.lineFields,true)&&Array.isArray(form.requiredFiles)&&form.requiredFiles.every(x=>typeof x==='string')&&object(form.defaults),'intake_form_fields');shares(form.defaults.allocations);
  if(drafts.includes(form)){
   check(form.active===false&&form.version===1&&form.updatedBy==='installer'&&firstRun?.forms.includes(form.id)
    &&!published.some(row=>row.id===form.id)&&[form.questions,form.headerFields,form.lineFields,form.reviews,form.requiredFiles,form.defaults.allocations].every(list=>Array.isArray(list)&&list.length===0),'intake_setup_draft');
  }else check(events.some(e=>e.action==='intake-form'&&e.record===form.id&&e.version===form.version&&e.actor!=='installer'&&e.consent===true),'intake_form_publication');
 }
 for(const invoice of all('invoice'))if(invoice.intakeForm){
  const order=get('order',invoice.order);
  check(invoice.sourceOrderRevision===order.revision,'invoice_custom_source');
  for(const key of ['intakeForm','intakeFormVersion','intakeFormSnapshot','customFields'])check(same(invoice[key],order[key]),'invoice_custom_header');
  for(const allocation of invoice.allocations)check(allocation.sourceOrderRevision===order.revision&&same(allocation.customFields,order.lines.find(line=>line.id===allocation.line)?.customFields),'invoice_custom_line');
 }
 for(const draft of all('intakeDraft')){
  if(!draft.assistance || draft.fields?.intakeForm)get('intakeForm',draft.fields?.intakeForm);
  if(draft.assistance) {
   const {references,controls}=draft.assistance;
   check(!draft.emailIntake&&Array.isArray(references)&&references.length<=4&&references.every(ref=>ref&&['catalogue','order','request'].includes(ref.kind)&&
    typeof ref.id==='string'&&typeof ref.version==='string'&&(ref.kind==='catalogue'||typeof ref.line==='string')),'intake_drafting_references');
   check(Array.isArray(controls)&&controls.length===1&&controls.every(ref=>get('agentPolicy',ref.id).history.some(entry=>entry.agent==='AGENT-001'&&entry.version===ref.version&&entry.enabled)),'intake_drafting_controls');
   if(draft.assistance.run)check(draft.assistance.run===draft.id&&get('agentRun',draft.id).agent==='AGENT-001','intake_drafting_run_link');
  }
  check(typeof draft.requester==='string'&&typeof draft.requesterEmail==='string'&&object(draft.fields)&&Array.isArray(draft.fields.lines)&&Number.isSafeInteger(draft.version)&&draft.version>0&&['draft','completed'].includes(draft.status),'intake_draft');
  check(!containsProtectedInput(draft.fields),'intake_draft_protected');
  check(!['policy','decision','integration','emailIntake','id','status','revision'].some(key=>Object.hasOwn(draft.fields,key)),'intake_draft_authority');
  if(draft.emailIntake)check(get('emailIntake',draft.emailIntake).requester===draft.requester&&Number.isSafeInteger(draft.emailIntakeVersion)&&draft.emailIntakeVersion>0&&draft.emailIntakeVersion<=get('emailIntake',draft.emailIntake).version,'intake_email_assignment');
  if(draft.status==='completed')check(get('request',draft.request).requester===draft.requester&&all('audit').some(e=>e.action==='intake-complete'&&e.record===draft.request&&e.draft===draft.id&&e.consent===true),'intake_completion');
 }
 for(const run of all('agentRun').filter(row=>row.agent==='AGENT-001')){
  const draft=get('intakeDraft',run.id);
  check(draft.assistance?.run===run.id&&run.workflow==='request-drafting'&&run.actor===draft.requester&&run.version===1
   &&run.mode==='deterministic v1'&&run.model==='none'&&run.provider==='none'&&same(run.messages,[])
   &&typeof run.inputs?.description==='string'&&typeof run.inputs.quantity==='string'
   &&same(run.controls,draft.assistance.controls)&&same(run.references,draft.assistance.references)
   &&same(run.outcomes,[{status:'draft-saved',draft:draft.id,version:1}])&&run.proposals?.length===1,'intake_drafting_run');
  const proposal=get('proposedAction',run.proposals[0].id);
  check(proposal.action==='intake-assist'&&run.proposals[0].action===proposal.action&&proposal.run===run.id&&proposal.runVersion===run.version
   &&proposal.actor===run.actor&&proposal.executedBy===run.actor&&proposal.status==='executed'&&proposal.outcome===draft.id
   &&same(proposal.references,run.references)&&same(proposal.input,run.proposals[0].input),'intake_drafting_proposal');
 }
 for(const proposal of all('supplierProposal')){
  get('supplier',proposal.supplier);
  check(proposal.id===proposal.supplier&&['pending','rejected'].includes(proposal.status)&&proposal.consent===true&&typeof proposal.requester==='string'&&typeof proposal.contactEmail==='string'&&typeof proposal.reason==='string','intake_supplier_proposal');
  check(all('audit').some(e=>e.action==='supplier-proposal'&&e.record===proposal.id&&e.consent===true),'intake_supplier_proposal_audit');
 }
 for(const kind of ['request','revision','order'])for(const request of all(kind)){
  for(const line of request.lines??[])if(line.allocations)shares(line.allocations,line);
  if(!request.intakeForm)continue;
  get('intakeForm',request.intakeForm);const snapshot=request.intakeFormSnapshot;
  check(snapshot?.id===request.intakeForm&&snapshot.version===request.intakeFormVersion&&fields(snapshot.questions)&&fields(snapshot.headerFields)&&fields(snapshot.lineFields)&&object(request.answers)&&object(request.customFields),'intake_revision_fields');
  for(const [values,defs]of [[request.answers,snapshot.questions],[request.customFields,snapshot.headerFields],...request.lines.map(line=>[line.customFields,snapshot.lineFields])])check(object(values)&&Object.entries(values).every(([key,value])=>defs.some(f=>f.id===key&&f.active&&fieldValue(f,value))),'intake_revision_answers');
  if(kind==='request'){
   const revision=get('revision',request.id+':'+request.revision);
   for(const key of ['intakeForm','intakeFormVersion','intakeFormSnapshot','answers','customFields','attachmentIds'])check(same(request[key],revision[key]),'intake_revision_snapshot');
  }
  for(const id of request.attachmentIds??[])check(get('attachment',id).record===(kind==='revision'?request.request:request.id),'intake_revision_files');
 }
}
