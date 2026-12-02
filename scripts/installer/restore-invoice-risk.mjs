import { originalDigest } from '../../src/purse/erasure-journal.mjs';
import { validateInvoiceEvidence } from './restore-invoice-evidence.mjs';
import { createHash } from 'node:crypto';
export function validateInvoiceRisk(all,get,check) {
 validateInvoiceEvidence(all,check);
 const codes=new Set(['deposit-balance','source-date-missing','near-duplicate','duplicate-document','remit-baseline-missing','remit-mismatch','remit-details-changed','sender-domain','po-balance','blanket-validity','release-balance','release-allocation']);
 const useTaxAudit = Map.groupBy(all('audit').filter(event => event.action === 'invoice-use-tax-review'), event => event.record);
 for(const invoice of all('invoice')){
  const useTaxHistory = useTaxAudit.get(invoice.id);
  if (useTaxHistory || invoice.useTaxVersion !== undefined || invoice.useTaxReviews !== undefined) {
   const reading = get('invoiceReading', invoice.confirmedReading);
   check(invoice.sourceConfirmation === 'confirmed' && invoice.depositKind !== 'deposit'
    && reading.status === 'confirmed' && reading.invoice === invoice.id && reading.amounts?.taxMinor === 0, 'invoice_use_tax_source');
   check(Array.isArray(invoice.useTaxReviews) && useTaxHistory?.length > 0 && invoice.useTaxVersion === useTaxHistory.length, 'invoice_use_tax_history');
   const latest = new Map();
   useTaxHistory.sort((a, b) => a.version - b.version).forEach((event, index) => {
    check(event.version === index + 1 && invoice.allocations.some(line => line.line === event.line)
     && (event.accrue === true ? typeof event.jurisdiction === 'string' && event.jurisdiction.trim()
         : event.accrue === false && event.jurisdiction === null && latest.get(event.line)?.accrue)
     && typeof event.reason === 'string' && event.reason.trim() && typeof event.actor === 'string'
     && Number.isFinite(Date.parse(event.at)), 'invoice_use_tax_event');
    latest.set(event.line, event);
   });
   check(invoice.useTaxReviews.length === latest.size
    && invoice.useTaxReviews.every(review => review && latest.has(review.line)
     && ['version', 'accrue', 'jurisdiction', 'reason', 'actor', 'at'].every(field => review[field] === latest.get(review.line)[field]))
    && new Set(invoice.useTaxReviews.map(review => review.line)).size === latest.size, 'invoice_use_tax_current');
   useTaxAudit.delete(invoice.id);
  }
  if(invoice.disputeVersion!==undefined) {
   const history=invoice.disputeHistory;
   check(Array.isArray(history)&&history.length>0&&invoice.disputeVersion===history.length,'invoice_dispute_history');
   history.forEach((entry,index)=>{
    check(entry.version===index+1&&typeof entry.disputed==='boolean'&&entry.disputed===(index%2===0)&&typeof entry.reason==='string'&&entry.reason.trim()&&typeof entry.actor==='string'&&Number.isFinite(Date.parse(entry.at)),'invoice_dispute_decision');
    check(all('audit').some(event=>event.action==='invoice-dispute'&&event.record===invoice.id&&event.version===entry.version&&event.disputed===entry.disputed&&event.reason===entry.reason&&event.actor===entry.actor&&event.at===entry.at),'invoice_dispute_audit');
   });
   check(invoice.disputed===history.at(-1).disputed,'invoice_dispute_current');
  }
  if(invoice.flags===undefined)continue;
  check(Array.isArray(invoice.flags)&&Array.isArray(invoice.riskReviews)&&Number.isSafeInteger(invoice.riskVersion)&&invoice.riskVersion>=1+invoice.riskReviews.length,'invoice_risk');
  check(invoice.imported&&invoice.invoiceDate===null&&invoice.invoiceDateSource==='not-recorded'||/^\d{4}-\d{2}-\d{2}$/.test(invoice.invoiceDate)&&new Date(invoice.invoiceDate).toISOString().slice(0,10)===invoice.invoiceDate,'invoice_source_date');
  check(invoice.evidenceHash===null||/^[a-f0-9]{64}$/.test(invoice.evidenceHash),'invoice_evidence_digest');
  check(invoice.remit?.verified===false&&Object.keys(invoice.remit).every(k=>['supplied','baseline','comparison','verified'].includes(k)),'invoice_remit_safe');
  check(invoice.sender?.authentication==='unverified','invoice_sender');
  if(invoice.remitPostal)check(invoice.remitPostal.verified===false&&typeof invoice.remitPostal.value==='string'&&Object.keys(invoice.remitPostal).every(key=>['value','baseline','comparison','verified'].includes(key)),'invoice_postal_remit');
  const flags=new Map(invoice.flags.map(f=>[f.id,f]));check(flags.size===invoice.flags.length,'invoice_flag_unique');
  for(const flag of invoice.flags){check(typeof flag.id==='string'&&codes.has(flag.code)&&typeof flag.reason==='string'&&flag.reason.trim(),'invoice_flag');if(flag.relatedInvoice)get('invoice',flag.relatedInvoice);if(flag.documentHash)check(/^[a-f0-9]{64}$/.test(flag.documentHash),'invoice_document_digest');}
  check(new Set(invoice.riskReviews.map(r=>r.flag)).size===invoice.riskReviews.length,'invoice_review_unique');
  for(const review of invoice.riskReviews){check(flags.get(review.flag)?.code===review.code&&typeof review.reason==='string'&&review.reason.trim()&&typeof review.actor==='string'&&Number.isFinite(Date.parse(review.at)),'invoice_review');check(all('audit').some(e=>e.action==='invoice-risk-review'&&e.record===invoice.id&&e.flag===review.flag&&e.actor===review.actor&&e.reason===review.reason&&e.at===review.at),'invoice_review_audit');}
  if(invoice.document){
   const doc=invoice.document, original=invoice.nonPo
    ? [get('attachment',get('invoiceSource',get('invoiceReading',invoice.confirmedReading).source).attachment)]
    : all('attachment').filter(a=>a.kind==='invoice'&&a.record===invoice.id);
   check(/^[a-f0-9]{64}$/.test(doc.sha256)&&original.some(a=>a.name===doc.name&&a.size===doc.size&&originalDigest(all,a)===doc.sha256),'invoice_original');
  }
  for(const hash of invoice.documentHashes??[])check(/^[a-f0-9]{64}$/.test(hash)&&all('attachment').some(a=>a.kind==='invoice'&&a.record===invoice.id&&originalDigest(all,a)===hash),'invoice_later_original');
 }
 check(useTaxAudit.size === 0, 'invoice_use_tax_subject');
}
