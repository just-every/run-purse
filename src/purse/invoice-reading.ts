import type { Bindings } from '../auth.server';
import { supplier } from './admin';
import { recordNonPoTerms, routeNonPoBill } from './payables';
import { operationalOrder, orderAdoption } from './adoption-position';
import { purchasingSearchText } from './search-text';
import { confirmNonPoInvoice, invoice } from './invoices';
import { documentMetadata } from './invoice-risk';
import { allocateInvoiceCharges, readingAmounts } from './invoice-amounts';
import { invoiceHeaders, invoiceItems, invoiceEmailSender, parseInvoiceFields } from './invoice-reading-fields';
import { invoiceReadingText, postalRemit } from './invoice-reading-values';
import { invoiceInstructions, proposedInvoice } from './invoice-reading-proposal';
import { invoiceXmlFields, invoiceXmlKind } from './invoice-xml';
import { quoteSourceDescriptor } from './quote-reading-proposal';
import { readQuoteSource } from './quote-reading-source';
import { normalizedSupplierText } from './supplier-matching';
import { isInvoiceMatchPurchase } from './invoice-match-policy';
import { all, audit, date, get, put, requireThat, text, uid, type Actor, type Data, type State } from './types';
import { allowed, requirePermission } from './access';
import { mayChooseSupplier } from './supplier-proposals';

function event(s: State, a: Actor, reading: Data, action: string, detail: Data = {}) {
    const id = uid(); put(s,'invoiceReadingEvent',id,{ reading:reading.id, source:reading.source, order:reading.order, ...(reading.nonPo ? { nonPo: true } : {}), version:reading.version, action, actor:a.id, at:new Date().toISOString(), ...detail });
    audit(s,a,action,reading.order ?? reading.id,{ reading:reading.id, source:reading.source, version:reading.version });
}
export function visibleInvoiceReadings(s: State, a: Actor) {
    return Object.fromEntries(['invoiceSource','invoiceReading','invoiceReadingEvent'].map(kind=>[kind,
        all(s,kind).filter(record => allowed(s, a, 'invoice.read', record.nonPo ? record : get(s, 'order', record.order)))
            .map(record => ({ ...record, mayCapture: allowed(s, a, 'invoice.capture', record.nonPo ? record : get(s, 'order', record.order)) }))]));
}
export async function invoiceReading(s: State, a: Actor, op: string, b: Data, env?: Bindings): Promise<Data | undefined> {
    if (!['invoice-source','invoice-extract','invoice-reading-instructions','invoice-reading-propose','invoice-reading-edit','invoice-reading-confirm'].includes(op)) return;
    const permission = op === 'invoice-reading-instructions' ? 'invoice.read' : 'invoice.capture';
    requirePermission(s, a, permission);
    if (op === 'invoice-source') {
        if (b.nonPo === true) {
            requireThat(!b.order && !b.invoice, 'Start a non-PO original without a purchase order or prior invoice');
            const business = get(s, 'business', 'main');
            const scope = { costCentre: text(b.costCentre, 'Department'), location: text(b.location, 'Location'), project: text(b.project, 'Project'), entity: 'main' };
            requireThat(business.costCentres.includes(scope.costCentre) && business.locations.includes(scope.location) && business.projects.includes(scope.project),
                'Choose a configured department, location and project');
            requirePermission(s, a, 'invoice.capture', scope);
            requirePermission(s, a, 'invoice.read', scope);
            const vendor = get(s, 'supplier', text(b.supplier, 'Supplier'));
            requireThat(mayChooseSupplier(s, a, vendor), 'Supplier outside your scope', 403);
            supplier(s, vendor.id);
            return stageOriginal(s, a, { ...scope, nonPo: true, order: null, supplier: vendor.id }, b.document);
        }
        const order = get(s,'order',b.order); requirePermission(s, a, permission, order); requireThat(operationalOrder(s, order) && ['issued','adopted','closed','cancelled'].includes(order.status),'Use a current issued native PO',409);
        let document = b.document;
        if (b.invoice) {
            const historical = get(s, 'invoice', b.invoice);
            if(historical.supplierSubmission){
                requireThat(historical.order===order.id && historical.sourceConfirmation==='pending','Choose a pending supplier invoice on this PO',409);
                const source=get(s,'invoiceSource',historical.supplierSource),retained=get(s,'attachment',source.attachment);
                requireThat(source.order===order.id && source.orderRevision===order.revision && retained.kind==='invoiceSource' && retained.record===source.id && retained.sha256===historical.document?.sha256 && !retained.erasure && retained.base64,'Supplier invoice original is unavailable',409);
                audit(s,a,op,order.id,{source:source.id,invoice:historical.id});return source;
            }
            requireThat(historical.imported && historical.adoptedVia && historical.order === order.id, 'Choose a historical bill on this adopted PO', 409);
            const retained = all(s, 'attachment').find(file => file.kind === 'invoice' && file.record === historical.id && file.sha256 === historical.document?.sha256);
            requireThat(retained && !retained.erased, 'Retained private original is unavailable; stage the actual original for source confirmation', 409);
            document = retained;
        }
        return stageOriginal(s, a, { order: order.id, orderRevision: order.revision }, document, Boolean(order.poDetails?.deposit));
    }
    const prior = ['invoice-reading-edit','invoice-reading-confirm'].includes(op)?get(s,'invoiceReading',b.id):null;
    const source = get(s,'invoiceSource',prior?.source ?? (typeof b.source==='string'?b.source:b.source?.id));
    const order = source.nonPo ? null : get(s,'order',source.order);
    requirePermission(s, a, permission, order ?? source);
    if (source.nonPo) requirePermission(s, a, 'invoice.read', source);
    if (order) requireThat(operationalOrder(s, order) && order.revision===source.orderRevision && ['issued','adopted','closed','cancelled'].includes(order.status),'Invoice source belongs to a superseded or unavailable PO',409);
    const attachment = get(s,'attachment',source.attachment), descriptor: Data = { id:source.id, ...await quoteSourceDescriptor(attachment,s.get('attachment:'+attachment.id)!.revision) };
    requireThat(attachment.kind==='invoiceSource'&&attachment.record===source.id,'Invoice original is outside this source',409);
    if (op==='invoice-reading-instructions') return invoiceInstructions(descriptor);
    if (prior) requireThat(prior.version===b.version&&prior.status==='review'&&prior.sourceDescriptor.sha256===descriptor.sha256&&prior.sourceDescriptor.attachmentRevision===descriptor.attachmentRevision,'Reading/source changed or was already confirmed; reload',409);
    if (op==='invoice-extract'||op==='invoice-reading-propose') {
        const reading: Data = { id:uid(), source:source.id, order:order?.id ?? null, ...(source.nonPo ? { nonPo: true } : {}), sourceDescriptor:descriptor, version:1, status:'review', actor:a.id, at:new Date().toISOString(), parser:op==='invoice-extract'?'deterministic labelled invoice parser':'externally prepared invoice reading; declared reader not verified', lines:[] };
        if (op==='invoice-reading-propose') Object.assign(reading,proposedInvoice(b,descriptor));
        else {
            try {
                const bytes=Uint8Array.from(atob(attachment.base64),c=>c.charCodeAt(0));
                if(invoiceXmlKind(bytes)){ Object.assign(reading,invoiceXmlFields(bytes,attachment.id,order)); reading.searchText=purchasingSearchText([...invoiceHeaders.map(key=>reading[key]),...reading.lines.flatMap((line:Data)=>invoiceItems.map(key=>line[key]))].filter(field=>field.value!==null).map(field=>({text:field.value}))); }
                else { const rows=await readQuoteSource(attachment); reading.searchText=purchasingSearchText(rows); Object.assign(reading,parseInvoiceFields(rows,attachment.id));const sender=invoiceEmailSender(attachment);if(sender)reading.senderEmail=sender; }
                const fields=[...invoiceHeaders.map(key=>reading[key]),...reading.lines.flatMap((line:Data)=>invoiceItems.map(key=>line[key]))];
                requireThat(reading.lines.length>0&&reading.lines.length<=100&&fields.every(field=>field.value===null||field.value.length<=2000),'Invoice needs 1–100 recognizable items and fields of at most 2,000 characters');
            } catch(error) { reading.status='unsupported'; reading.reason=(error as Error).message.replace(/quotes?/gi,'invoices'); reading.lines=[]; }
        }
        put(s,'invoiceReading',reading.id,reading); event(s,a,reading,op,{snapshot:structuredClone(reading)}); return reading;
    }
    const reading=structuredClone(prior!);
    if(op==='invoice-reading-edit') {
        requireThat(Array.isArray(b.changes)&&b.changes.length>0&&b.changes.length<=500,'Provide 1–500 corrections'); const changes: Data[]=[];
        for(const change of b.changes) {
            const target=change.line?reading.lines.find((line:Data)=>line.id===change.line):reading;
            requireThat(target&&(change.line?invoiceItems:invoiceHeaders).includes(change.field),'Correction is outside the invoice reading');
            requireThat(change.value===null||typeof change.value==='string','Correction must be text or missing');
            const value=change.value?.trim()?change.field==='remitTo'?postalRemit(change.value):invoiceReadingText(change.value,'Correction'):null;
            const before=structuredClone(target[change.field]); if(before.value===value) continue;
            target[change.field]={value,confidence:value===null?0:1,source:value===null?null:{attachment:attachment.id,method:'human correction',actor:a.id,at:new Date().toISOString(),original:before.source}};
            changes.push({line:change.line??null,field:change.field,before,after:structuredClone(target[change.field])});
        }
        requireThat(changes.length,'No changed fields'); reading.version++;put(s,'invoiceReading',reading.id,reading);event(s,a,reading,op,{changes});return reading;
    }
    requireThat(b.reviewed===true,'Review every value, confidence, missing field and original before confirming');
    const reason=invoiceReadingText(b.reason,'Confirmation reason'), value=(key:string)=>text(reading[key]?.value,key);
    const invoiceDate=date(value('invoiceDate'),'Invoice document date');
    if(reading.dueDate.value!==null) date(reading.dueDate.value,'Document due date');
    for(const line of reading.lines) text(line.description?.value,'Invoice item description');
    const amounts=readingAmounts(reading);
    const evidence = { reference: value('reference'), invoiceDate,
        ...(source.apSender ? { senderEmail: source.apSender } : reading.senderEmail.value ? { senderEmail: reading.senderEmail.value } : {}),
        ...(reading.remitTo.value ? { remitTo: reading.remitTo.value } : {}), ...(b.remit ? { remit: b.remit } : {}),
        document: { name: attachment.name, mediaType: attachment.mediaType, base64: attachment.base64 } };
    const named=normalizedSupplierText(value('supplier'));
    let result: Data;
    if (!order) {
        requireThat(reading.poNumber.value === null && !b.order && !b.invoiceKind && b.depositAppliedAmount === undefined,
            'A non-PO bill cannot reference a PO or a deposit');
        const vendor = supplier(s, source.supplier);
        requireThat(mayChooseSupplier(s, a, vendor), 'Supplier outside your scope', 403);
        requireThat([vendor.name, vendor.dba].some(name => normalizedSupplierText(name) === named), 'Invoice supplier must match the selected supplier');
        const business = get(s, 'business', 'main');
        requireThat(business.currencies.includes(value('currency')), 'Invoice currency must be enabled for this business');
        const route = await routeNonPoBill(s, a, source, value('currency'), amounts.totalMinor, env);
        result = confirmNonPoInvoice(s, a, source, vendor, reading, amounts, b, evidence, route);
        recordNonPoTerms(s, a, result, reading, reason);
    } else {
        requireThat(value('currency')===order.currency,'Invoice currency must match the selected PO');
        requireThat([order.number, orderAdoption(s, order)?.sourceOrder.number].includes(value('poNumber')),'Invoice PO number must match the selected order or its original adopted reference');
        requireThat([order.supplierSnapshot.name,order.supplierSnapshot.dba].some(name=>normalizedSupplierText(name)===named),'Invoice supplier must match the immutable PO supplier; correct or review the source');
        requireThat(Array.isArray(b.lines)&&b.lines.length===amounts.lines.length&&new Set(b.lines.map((line:Data)=>line.id)).size===amounts.lines.length,'Map every invoice item once');
        const used=new Set<string>();
        const mapped=amounts.lines.map((line:Data)=>{ const map=b.lines.find((item:Data)=>item.id===line.id);requireThat(map&&order.lines.some((item:Data)=>item.id===map.orderLine)&&!used.has(map.orderLine),'Map each invoice item to a unique line of this PO');used.add(map.orderLine);return{...line,line:map.orderLine}; });
        // The current invoice door stores inclusive allocation amounts; retain the exact breakdown here.
        const allocations=allocateInvoiceCharges(mapped,amounts.freightMinor+amounts.taxMinor).map(line=>({line:line.line,quantity:line.quantity,amountMinor:line.amountMinor}));
        result=invoice(s,a,{...evidence,order:order.id,source:'Confirmed invoice reading '+reading.id,allocations,
            ...(b.depositAppliedAmount !== undefined ? { depositAppliedAmount: b.depositAppliedAmount } : {}), ...(b.invoiceKind ? {invoiceKind:b.invoiceKind} : {})}, { reading: reading.id, taxMinor: amounts.taxMinor });
        if (source.apInvoiceEmail && !a.agent && result.confirmedReading === reading.id &&
            isInvoiceMatchPurchase(result, order) && amounts.freightMinor === 0 && amounts.taxMinor === 0 && allowed(s, a, 'payable.approve', result)) {
            reading.autoMatchAuthorized = true;
            amounts.lines = mapped;
        }
    }
    reading.status='confirmed';reading.version++;reading.invoice=result.id;reading.confirmedBy=a.id;reading.confirmedAt=new Date().toISOString();reading.amounts=amounts;
    put(s,'invoiceReading',reading.id,reading);event(s,a,reading,op,{invoice:result.id,reason,snapshot:structuredClone(reading)});return reading;
}

function stageOriginal(s: State, a: Actor, source: Data, document: Data, checkWithdrawal = Boolean(source.nonPo)) {
    const metadata = documentMetadata(document), id = uid(), attachment = uid(), at = new Date().toISOString();
    if (checkWithdrawal) requireThat(!all(s, 'attachment').some(file => file.erasure && file.sha256 === metadata.sha256),
        source.nonPo ? 'Invoice original was withdrawn by erasure; capture replay is refused' : 'Deposit original was withdrawn by erasure; capture replay is refused', 409);
    put(s, 'invoiceSource', id, { ...source, attachment, actor: a.id, at });
    put(s, 'attachment', attachment, { ...metadata, kind: 'invoiceSource', record: id, base64: document.base64, actor: a.id, at });
    audit(s, a, 'attachment', id, { attachment });
    audit(s, a, 'invoice-source', source.order ?? id, { source: id });
    return get(s, 'invoiceSource', id);
}
