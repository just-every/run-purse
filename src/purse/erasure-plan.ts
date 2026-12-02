import type { AgentArtifactErasure } from './erasure-agent-artifacts';
import { createHash } from 'node:crypto';
import { all, get, key, put, requireThat, type Data, type State } from './types';
import { erasureDigest, erasedText } from './erasure-journal.mjs';
import { diffValue } from './erasure-diff';
import type { ErasureSubject } from './erasure-subject';

const structural = /^(?:sha256|evidenceHash|retainedDigest|attestation|bankBinding|secret|fingerprint|sourceFingerprint|mediaType|action|status|event|kind|provider|providerSenderLabel|senderVerified|currency|representation|state|method|code|comparison|authentication|at|.*At|.*Date|.*Version)$/;
const privateNotes = new Set(['body','sourceText','sourceHtml','messageId','notes','note','personalNotes']);
export type ErasurePlan = { state:State; agentArtifacts?:AgentArtifactErasure; fields:Data[]; blobs:string[]; affected:Data[]; fingerprint:string; alias:string; email:string; subject:ErasureSubject; id:string; scrub:(value:any)=>any };
export function planErasure(before:State,subject:ErasureSubject,id:string,revision:number):ErasurePlan {
 requireThat(/^[a-f0-9-]{36}$/.test(id),'Review identifier invalid');
 const alias='erased-'+id,email=alias+'@erased.invalid',state=structuredClone(before),fields:Data[]=[],blobs=new Set<string>();
 const travelerNames=[...before.values()].filter(row=>row.value.travel?.travelerEmail===subject.email).map(row=>row.value.travel.traveler).filter((value):value is string=>typeof value==='string'&&value.length>0);
 const replacements=new Map([...subject.values,...travelerNames].map(v=>[v.toLowerCase(),v.includes('@')?email:v===subject.operator?alias:erasedText]));
 // A separate opaque pseudonym preserves joins while removing native identity.
 const replace=(value:string,field='')=>{
  const exact=replacements.get(value.toLowerCase());if(exact)return exact;
  if(structural.test(field))return value;
  let result=value;
  for(const [token,replacement]of [...replacements].sort((a,b)=>b[0].length-a[0].length)) {
   if(token.length<3)continue;
   result=result.replace(new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'gi'),()=>replacement);
  }
  return result;
 };
 const contains=(value:unknown):boolean=>typeof value==='string'?replace(value)!==value:Array.isArray(value)?value.some(contains):!!value&&typeof value==='object'&&Object.values(value).some(contains);
 const linked=new Set<string>();
 for(const row of before.values()) {
  if(['supplierMatchingKey','invoiceEvidenceKey','erasureReceipt'].includes(row.kind))continue;
  // Reviewer metadata is scrubbed below. It does not identify the supplier or its contact.
  const value=row.kind==='supplierProposal'?{...row.value,vendorRoute:undefined}:row.value;
  if(contains(value))linked.add(row.id);
 }
 // Remove opaque source bytes on the affected purchasing lineage: extraction
 // cannot prove the absence of identity in a PDF, image or provider attachment.
 let changed=true;
 while(changed){changed=false;for(const row of before.values()){
  // A retained PO and its exact purchasing revision share the same private
  // notes. Erasing an approver on the PO must redact both copies together.
  if(row.kind==='order') {
   const sources = (row.value.sourceRequests ?? [row.value]).map((source: Data) => source.request);
   if (linked.has(row.id)) for (const source of sources) {
    if (!linked.has(source)) { linked.add(source); changed=true; }
   }
   if (!linked.has(row.id) && sources.some((source: string) => linked.has(source))) { linked.add(row.id); changed=true; }
  }

  if(['depositRule','depositApplication','supplierProposal','supplierProposalReview'].includes(row.kind) && linked.has(row.value.supplier) && !linked.has(row.id)){linked.add(row.id);changed=true;}
  if(row.kind==='supplierTaxReview' && linked.has(row.value.supplier) && !linked.has(row.id)){linked.add(row.id);changed=true;}
  if(!['notificationRequestHead','notificationMailEvent','notificationPreference','notificationDelivery','notification','shipmentReference','depositRule','depositApplication','supplierProposal','supplierProposalReview','invoiceException','supplierTaxReview','supplierRma','supplierCredit','supplierCreditApplication','crossTeamReview','audit','comment','commentNotice','agentRun','orderChaseEvent','orderThreadMessage','supplierInvoiceSubmission','orderSupplierResponse','orderSend','orderAcknowledgment','travelExpense','intakeDraft','attachment','invoiceSource','invoiceReading','invoiceReadingEvent','quoteReading','quoteReadingEvent','agreementReading','agreementReadingEvent','emailIntake','apInvoiceEmail','rfqResponse','invoice','order','revision','quote','valueSeatImport'].includes(row.kind))continue;
  const v=row.value;
  const shipmentLinked=(row.kind==='shipmentReference'||row.kind==='audit'&&v.action==='shipment-reference-recorded')
   && [v.send,v.response].some(ref=>linked.has(ref));
  // RMA-only participants can be identified inside the linked credit original.
  // Withdraw that source and retain its applications as anonymous history.
  if((shipmentLinked||[v.notification,v.comment,v.request,v.order,v.record,v.source,v.reading,v.emailIntake,v.apInvoiceEmail,v.attachment,v.rfq,v.rma,v.credit].some(ref=>linked.has(ref)))&&!linked.has(row.id)){linked.add(row.id);changed=true;}
 }}
 const eraseFile=(value:Data):Data=>{
  if(typeof value.base64!=='string'&&!value.key)return value;
  const file:Data={...value,name:erasedText,erasure:id};
  if(typeof value.base64==='string') {
   if(!file.sha256)file.sha256=createHash('sha256').update(Buffer.from(value.base64,'base64')).digest('hex');
   file.base64='';
  }
  if(value.key)blobs.add(value.key);
  return file;
 };
 const visit=(value:any,field:string,affected:boolean,content=false):any=>{
  if(typeof value==='string')return affected&&privateNotes.has(field)?erasedText:replace(value,content?'':field);
  if(Array.isArray(value))return value.map(item=>visit(item,field,affected,content));
  if(value&&typeof value==='object') {
   const result=Object.fromEntries(Object.entries(value).map(([name,item])=>[replace(name),name==='logo'&&!content?item:visit(item,name,affected,content)]));
   if (subject.kind === 'member' && value.procurify && typeof value.procurify === 'object' && value.email?.toLowerCase?.() === subject.email) {
    for (const field of ['firstName', 'lastName', 'phone', 'position']) result.procurify[field] = erasedText;
   }
   if(affected&&typeof value.trackingNumber==='string'&&(value.source==='supplier-reported'||value.action==='shipment-reference-recorded')){result.trackingNumber=erasedText;if(value.reason)result.reason=erasedText;}
   if(affected&&value.document&&value.documentVersion&&value.reviewed&&value.eligibility)result.reason=erasedText;
   if(affected&&value.sha256&&typeof value.size==='number')result.name=erasedText;
   return affected&&(typeof value.base64==='string'||typeof value.key==='string'&&value.sha256)?eraseFile(result):result;
  }
  return value;
 };
 for(const [oldKey,row]of before) {
  if(['nativeReviewAuthority','nativeTaxAuthority','nativeDepositAuthority','nativeBudgetAuthority','nativeApprovalOperator'].includes(row.kind))continue;
  if(row.kind==='erasureReceipt'&&row.value.actor===subject.operator){const value={...row.value,actor:alias};state.set(oldKey,{...row,value});fields.push({kind:row.kind,id:row.id,path:['actor'],before:erasureDigest(row.value.actor),after:erasureDigest(alias)});continue;}
  if(['supplierMatchingKey','invoiceEvidenceKey','erasureReceipt'].includes(row.kind))continue;
  const affected=linked.has(row.id),value=visit(row.value,'',affected,row.kind==='agentRun'&&row.value.mode==='human-preparation');
  if(row.kind==='approvalAbsence' && contains(row.value)) {
   for(const field of Object.keys(value)) if(!['enabled','version','id'].includes(field)) delete value[field];
   value.enabled=false;
  }
  if(['notificationMailEvent','notificationPreference','notificationDelivery','notification','shipmentReference','depositRule','depositApplication','supplierProposal','supplierProposalReview','supplierTaxReview','supplierRma','supplierCredit','supplierCreditApplication','crossTeamReview','comment','orderThreadMessage','orderSend','recurringNoticeSend'].includes(row.kind)&&affected)value.erasure=id;
  if(row.kind==='travelExpense'&&affected)Object.assign(value,{erasure:id,originalStatus:'withdrawn',originalSourceVerified:false,sourceBasis:'Original withdrawn by personal-data erasure; normalized financial evidence retained. The original source cannot be reverified.'});
  if(row.kind==='attachment'&&affected)Object.assign(value,eraseFile(value));
  if(row.kind==='emailIntakeMailEvent'&&value.status==='pending'&&contains(row.value)){value.status='suppressed';}
  if(row.kind==='rfq')for(let index=0;index<value.suppliers.length;index++)if(contains(row.value.suppliers[index]))value.suppliers[index].contactErased=id;
  if((['recurringScenario','recurringScenarioDraft','recurringDiscoveryNotice'].includes(row.kind)||row.kind==='agentRun'&&row.value.workflow==='recurring-discovery')&&JSON.stringify(value)!==JSON.stringify(row.value))value.sourceValuesErased=id;
  if(row.kind==='agentRun'&&['AGENT-008','AGENT-004'].includes(row.value.agent)&&JSON.stringify(value)!==JSON.stringify(row.value))value.sourceValuesErased=id;
  if(row.kind==='invoice'&&row.value.evidenceHash&&JSON.stringify(value)!==JSON.stringify(row.value)) {
   requireThat(row.value.evidence,'Migrate legacy invoice evidence before erasure',409);
   value.sourceValuesErased=id;
  }
  const newId=['member','catalogueGrant','scimUser','approvalAbsence'].includes(row.kind)?replace(row.id):row.id;
  value.id=newId;
  if(JSON.stringify(value)===JSON.stringify(row.value)&&newId===row.id)continue;
  state.delete(oldKey);state.set(key(row.kind,newId),{...row,id:newId,value});
  diffValue(row.value,value,[],row.kind,newId,fields);
 }
 const affected=[...new Map(fields.map(f=>[key(f.kind,f.id),{kind:f.kind,id:f.id}])).values()];
 const fingerprint=erasureDigest({revision,id,subject:subject.kind,values:subject.values,fields,blobs:[...blobs].sort()});
 return {state,fields,blobs:[...blobs],affected,fingerprint,alias,email,subject,id,scrub:value=>visit(value,'',false)};
}
