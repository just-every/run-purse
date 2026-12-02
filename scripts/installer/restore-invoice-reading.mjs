import { originalDigest } from '../../src/purse/erasure-journal.mjs';
import {createHash} from 'node:crypto';
const headers=['supplier','reference','invoiceDate','dueDate','terms','poNumber','currency','senderEmail','remitTo','subtotalAmount','freightAmount','taxAmount','totalAmount'];
const items=['description','quantity','unitAmount','amount'];
export function validateInvoiceReadings(all,get,check) {
 const field=(f,attachment)=>{check(f&&(f.value===null||typeof f.value==='string'&&f.value.trim().length>0&&f.value.length<=2000)&&Number.isFinite(f.confidence)&&f.confidence>=0&&f.confidence<=1,'invoice_reading_field');check(f.value===null?f.confidence===0:!!f.source,'invoice_reading_field_source');if(f.source){check(f.source.attachment===attachment&&typeof f.source.method==='string','invoice_reading_field_source');if(f.source.method!=='human correction')check(Number.isSafeInteger(f.source.page)&&f.source.page>0,'invoice_reading_page');}};
 for(const source of all('invoiceSource')){
  const a=get('attachment',source.attachment);
  if(source.nonPo===true){
   get('supplier',source.supplier);
   check(source.order===null && source.entity==='main' && ['costCentre','location','project'].every(k=>typeof source[k]==='string'&&source[k].trim()),'non_po_invoice_source_scope');
  }else{
   const o=get('order',source.order);
   check((o.issuedAt||o.adoption)&&o.revision===source.orderRevision,'invoice_source_order');
  }
  check(a.kind==='invoiceSource'&&a.record===source.id&&typeof source.actor==='string'&&Number.isFinite(Date.parse(source.at)),'invoice_source');
 }
 for(const r of all('invoiceReading')){
  const source=get('invoiceSource',r.source),a=get('attachment',source.attachment),descriptor=r.sourceDescriptor;
  check(r.order===source.order&&r.nonPo===source.nonPo&&descriptor.id===source.id&&descriptor.attachment===a.id&&descriptor.sha256===originalDigest(all,a)&&descriptor.name===a.name&&descriptor.mediaType===a.mediaType&&descriptor.size===a.size&&descriptor.url==='/api/purse/download/attachment/'+a.id&&typeof descriptor.attachmentRevision==='string','invoice_reading_digest');
  check(Number.isSafeInteger(r.version)&&r.version>0&&['review','unsupported','confirmed'].includes(r.status)&&Array.isArray(r.lines)&&r.lines.length<=100&&typeof r.actor==='string'&&Number.isFinite(Date.parse(r.at)),'invoice_reading');
  if(r.reader)check(r.reader.verified===false&&['provider','model','runReference'].every(key=>typeof r.reader[key]==='string'&&r.reader[key].trim()),'invoice_reading_reader');
  if(r.status==='unsupported')check(typeof r.reason==='string'&&r.reason.length,'invoice_reading_unsupported');
  else {for(const key of headers)field(r[key],a.id);check(r.lines.length>0&&new Set(r.lines.map(l=>l.id)).size===r.lines.length,'invoice_reading_lines');for(const line of r.lines)for(const key of items)field(line[key],a.id);}
  const history=all('invoiceReadingEvent').filter(e=>e.reading===r.id);check(history.some(e=>['invoice-extract','invoice-reading-propose'].includes(e.action)&&e.version===1)&&history.some(e=>e.version===r.version),'invoice_reading_history');
  if(r.status==='confirmed'){
   const i=get('invoice',r.invoice);
   check(i.order===r.order&&i.document?.sha256===descriptor.sha256&&typeof r.confirmedBy==='string'&&Number.isFinite(Date.parse(r.confirmedAt))&&r.amounts?.totalMinor===(i.grossMinor??i.totalMinor),'invoice_reading_confirmation');
   const confirmation=history.find(e=>e.action==='invoice-reading-confirm'&&e.version===r.version&&e.invoice===i.id);
   const tax=r.taxAmount.value, untaxed=typeof tax==='string'&&/^0+(?:\.0{1,2})?$/.test(tax.trim());
   const taxMinor=r.amounts.taxMinor;
   check(Number.isSafeInteger(taxMinor)&&taxMinor>=0&&(taxMinor===0)===untaxed
    &&confirmation?.snapshot?.taxAmount?.value===tax&&confirmation?.snapshot?.amounts?.taxMinor===taxMinor,'invoice_reading_tax');
  }
 }
 for(const e of all('invoiceReadingEvent')){const r=get('invoiceReading',e.reading);check(e.source===r.source&&e.order===r.order&&e.nonPo===r.nonPo&&Number.isSafeInteger(e.version)&&e.version>0&&e.version<=r.version&&typeof e.actor==='string'&&Number.isFinite(Date.parse(e.at))&&['invoice-extract','invoice-reading-propose','invoice-reading-edit','invoice-reading-confirm'].includes(e.action),'invoice_reading_event');if(e.snapshot)check(e.snapshot.id===r.id&&e.snapshot.sourceDescriptor?.sha256===r.sourceDescriptor.sha256&&e.snapshot.version===e.version,'invoice_reading_snapshot');if(e.action==='invoice-reading-edit'){check(Array.isArray(e.changes)&&e.changes.length>0,'invoice_reading_corrections');for(const c of e.changes){check((c.line?items:headers).includes(c.field),'invoice_reading_correction');field(c.before,r.sourceDescriptor.attachment);field(c.after,r.sourceDescriptor.attachment);}}}
}
