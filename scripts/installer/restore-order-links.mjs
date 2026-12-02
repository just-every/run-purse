import { purchaseChargeParts } from '../../src/purse/po-charge-apportion.mjs';
import { check, same, integer, money, quantity, amount, purchasing } from './restore-validation.mjs';
import { validateConversionVariance, validateSupplierGroups } from './restore-conversion-variance.mjs';

function validateCombinedOrder(order, { get, all }, allocated) {
 const sources = order.sourceRequests;
 check(Array.isArray(sources) && sources.length > 0 && sources.length <= 100 && new Set(sources.map(source => source.request)).size === sources.length, 'combined_po_sources');
 if (sources.length === 1) check(all('order').some(other => other.sourceRequests?.length > 1
  && other.sourceRequests.some(source => source.request === sources[0].request)), 'combined_po_remainder');
 check(['prepared','issued','closed'].includes(order.status) && (order.status === 'prepared' ? !order.issuedAt :
  Number.isFinite(Date.parse(order.issuedAt)) && all('audit').some(event => event.action === 'issue' && event.record === order.id
   && event.revision === order.revision && event.actor === order.issuedBy)), 'combined_po_issue');
 check(!order.imported && !order.adoption && !order.amendedBy && !order.conversionVariance && !order.supplierGroup && !order.recurring, 'combined_po_kind');
 const primary = sources[0], expectedCharges = [];
 check(['request','revision','policy','approvalActor','approvalVersion','approvalOwner','approvalProofs'].every(field => same(order[field] ?? null, primary[field] ?? null)), 'combined_po_primary');
 check(order.lines.every(line => sources.some(source => source.request === line.sourceRequest && source.revision === line.sourceRevision)), 'combined_po_line_source');
 for (const source of sources) {
  const request = get('request', source.request);
  const revision = get('revision', source.request + ':' + source.revision);
  check(request.revision === source.revision && request.status === 'approved' && source.policy === request.policy && !revision.amends && !revision.imported && !revision.adoption
   && !revision.poDetails?.blanket && !revision.poDetails?.deposit && !revision.poDetails?.depositTerms, 'combined_po_revision');
  check(['supplier','supplierSnapshot','currency','terms','entity','entitySnapshot','poDetails'].every(field => same(order[field] ?? null, revision[field] ?? null)), 'combined_po_terms');
  check(all('decision').some(decision => decision.request === source.request && decision.revision === source.revision
   && decision.policy === source.policy && decision.decision === 'approved' && decision.actor === source.approvalActor
   && decision.operatorVersion === source.approvalVersion && (decision.owner === true) === source.approvalOwner), 'combined_po_approval');
  check((source.approvalProofs?.length ?? 0) === (revision.approvalRoute?.length ?? 0), 'combined_po_approval_steps');
  for (const [index, proof] of (source.approvalProofs ?? []).entries()) {
   check(all('decision').some(decision => decision.request === source.request && decision.revision === source.revision &&
    decision.chainStep === revision.approvalRoute?.[index]?.id && decision.decision === 'approved' && decision.actor === proof.actor && decision.operatorVersion === proof.version), 'combined_po_approval_step');
  }
  check(!all('order').some(other => !other.sourceRequests && other.request === source.request), 'combined_po_legacy_overlap');
  check(all('audit').some(event => event.action === 'convert' && event.record === order.id && event.request === source.request && event.revision === source.revision), 'combined_po_audit');
  const { charges, apportioned } = purchaseChargeParts(revision);
  const lines = order.lines.filter(line => line.sourceRequest === source.request);
  const indexes = lines.map(line => revision.lines.findIndex(sourceLine => sourceLine.id === line.sourceLine));
  charges.forEach(({id, ...charge}, at) => {
   const amountMinor = indexes.reduce((sum, index) => sum + apportioned[at][index], 0);
   if (amountMinor) expectedCharges.push({...charge, amountMinor});
  });
  check(lines.length > 0, 'combined_po_missing_lines');
  for (const line of lines) {
   const exact = revision.lines.find(sourceLine => sourceLine.id === line.sourceLine);
   const key = JSON.stringify([source.request, line.sourceLine]);
   check(exact && !exact.service && !allocated.has(key) && money(line.sourceAmountMinor)
    && line.sourceAmountMinor === exact.totalMinor + apportioned.reduce((sum, parts) => sum + parts[revision.lines.indexOf(exact)], 0), 'combined_po_line_once');
   const { id, sourceLine, sourceRequest, sourceRevision, sourceAmountMinor, shipTo, needDate, ...face } = line;
   const { id: approvedId, shipTo: approvedShipTo, needDate: approvedDate, ...approved } = exact;
   check(typeof shipTo === 'string' && shipTo.length > 0 && (!approvedShipTo || shipTo === approvedShipTo)
    && needDate === (approvedDate ?? revision.needDate)
    && same(face, {...approved, costCentre: exact.costCentre ?? revision.costCentre, location: exact.location ?? revision.location,
     ...(exact.glAccount || revision.glAccount ? {glAccount: exact.glAccount || revision.glAccount} : {}),
     ...(exact.class || revision.class ? {class: exact.class || revision.class} : {})}), 'combined_po_line_custody');
   allocated.add(key);
  }
 }
 check(same(order.charges.map(({id, ...charge}) => charge), expectedCharges), 'combined_po_charges');
 check(order.totalMinor === order.lines.reduce((sum, line) => sum + line.sourceAmountMinor, 0), 'combined_po_total');
}

export function validateOrderLinks({get,all}) {
 const allocated = new Set();
 const orders = all('order'), receipts = all('receipt'), closures = all('orderClosure');
 for (const c of closures) {
  const o=get('order',c.order); check(o.issuedAt && !o.imported && typeof c.active === 'boolean' && typeof c.reason === 'string' && c.reason.trim().length,'closure_order');
  check(Array.isArray(c.lines) && c.lines.length > 0 && new Set(c.lines.map(l=>l.line)).size === c.lines.length,'closure_lines');
  for (const l of c.lines) check(o.lines.some(x=>x.id===l.line) && integer(l.q) && l.q>0,'closure_quantity');
 }
 const position = (o,l) => {
  const events = receipts.filter(e => e.order === o.id && e.line === l.id);
  return { accepted:(l.carriedAccepted ?? 0) + events.reduce((n,e) => n + (e.event === 'receive' ? e.q : e.event === 'return' ? -e.q : 0),0), cancelled:(l.carriedCancelled ?? 0) + events.filter(e => e.event === 'cancel').reduce((n,e) => n + e.q,0) };
 };
 for (const o of orders) {
  const request = get('request',o.request);
  if (o.imported) { check((o.adoption ? request.adoption === o.adoption : request.imported) && !Object.hasOwn(o,'conversionVariance'),'import_order_link'); continue; }
  const revision = get('revision',o.request + ':' + o.revision);
  const clean = {...o,lines:o.lines.map(({sourceLine,...l}) => l)};
  if (o.sourceRequests) validateCombinedOrder(o, { get, all }, allocated);
  else {
  check(o.lines.every(l => l.sourceLine === l.id),'order_revision');
  if(o.supplierGroup)validateSupplierGroups(o,revision,all);
  if (Object.hasOwn(o,'conversionVariance')) validateConversionVariance(o,revision,all);
  else if(!o.supplierGroup) check(same(purchasing(clean),purchasing(revision)),'order_revision');
  get('policy',o.policy);
  check(all('decision').some(d => d.request === o.request && d.revision === o.revision && d.decision === 'approved' && d.policy === o.policy && d.actor === o.approvalActor && d.operatorVersion === o.approvalVersion),'order_approval');
  if (o.amendedBy) { const next=get('order',o.amendedBy); check(next.request === o.request && next.revision > o.revision && get('revision',next.request + ':' + next.revision).amends === o.id,'order_amendment'); }
  if (revision.amends) {
   const prior = get('order',revision.amends); check(prior.request === o.request && prior.revision < o.revision,'order_amendment');
   for (const old of prior.lines) { if(old.service)continue; const line=o.lines.find(l => l.id === old.id), carried=position(prior,old); check(line && line.carriedAccepted === carried.accepted && line.carriedCancelled === carried.cancelled,'order_carry'); }
  }
  }
  for (const l of o.lines) { if(l.service)continue; const p=position(o,l), closed=closures.filter(c=>c.order===o.id&&c.active).flatMap(c=>c.lines).filter(c=>c.line===l.id).reduce((n,c)=>n+c.q,0); check(integer(p.accepted) && integer(p.cancelled) && p.accepted+p.cancelled+closed<=l.q,'receipt_position'); }
  if (o.replenishmentStatus) {
   check(['held','reviewed','cancelled'].includes(o.replenishmentStatus),'replenishment_status');
   check(money(o.replenishmentMinor) && (o.replenishmentStatus === 'held' ? o.replenishmentMinor > 0 && ['issued','amendment-pending'].includes(o.status) : o.replenishmentMinor === 0),'replenishment_amount');
  }
 }
 for (const r of receipts) {
  const o=get('order',r.order); check(o.lines.some(l => l.id === r.line),'receipt_line'); check(quantity(r.quantity) === r.q,'receipt_quantity');
  if (r.imported) check(o.imported && r.event === 'historical','import_receipt');
  else check((o.issuedAt || o.adoption) && ['receive','return','reject','cancel'].includes(r.event),'receipt_issue');
  if (r.replenishmentStatus) check(r.replenishmentStatus === 'held' && r.event !== 'receive' && money(r.replenishmentMinor) && r.replenishmentMinor > 0 && typeof r.replenishmentReason === 'string','return_exception');
 }
 const identities = new Set();
 for (const i of all('invoice')) {
  const o = i.nonPo === true ? null : get('order',i.order);
  if (o) check((o.issuedAt || o.adoption || o.imported && i.imported) && i.currency === o.currency && i.supplier === o.supplier,'invoice_order');
  else {
   get('supplier',i.supplier);
   const r=get('invoiceReading',i.confirmedReading), source=get('invoiceSource',r.source), payable=get('payable',i.id);
   const route=i.nonPoApproval;
   check(i.order===null && !i.imported && !i.depositKind && !i.depositAppliedMinor && !i.supplierSubmission && !i.paymentApproval && !i.pantry
    && i.sourceConfirmation==='confirmed' && r.nonPo===true && r.invoice===i.id && r.status==='confirmed' && i.confirmedBy===r.confirmedBy
    && ['supplier','costCentre','location','project','entity'].every(k=>i[k]===source[k]) && i.entity==='main'
    && i.currency===r.currency.value && i.reference===r.reference.value && i.invoiceDate===r.invoiceDate.value && i.totalMinor>0, 'non_po_invoice_source');
   check(route && typeof route.actor==='string' && typeof route.email==='string' && route.actor!==i.confirmedBy
    && money(route.thresholdMinor) && integer(route.policyVersion) && route.policyVersion>0
    && route.band===(i.totalMinor>route.thresholdMinor?'above':'within'), 'non_po_invoice_route');
   const snapshot = i.nonPoSupplierSnapshot;
   check(snapshot === undefined || typeof snapshot.name === 'string' && snapshot.name.trim()
    && (snapshot.contractRef === null || typeof snapshot.contractRef === 'string'), 'non_po_supplier_snapshot');
   if (route.version !== undefined) {
    const changes = all('audit').filter(event => event.action === 'reassign-non-po' && event.record === i.id)
     .sort((a, b) => a.assignment.version - b.assignment.version);
    check(integer(route.version) && route.version > 1 && changes.length === route.version - 1
     && changes.every((event, index) => event.assignment.version === index + 2
      && ['band','thresholdMinor','policyVersion'].every(k => event.assignment[k] === route[k])
      && (index === 0 || same(event.previous, changes[index - 1].assignment)))
     && same(changes.at(-1).assignment, route), 'non_po_reassignment_history');
   }
   check(payable.history?.length===1 && payable.term===r.terms.value && payable.invoiceDate===i.invoiceDate
    && (r.dueDate.value===null || r.dueDate.value===payable.dueDate)
    && (!payable.approvedAt || payable.approvedBy===route.actor), 'non_po_payable');
  }
  const identity = JSON.stringify([i.supplier,i.reference]);
  check(typeof i.reference === 'string' && i.reference.trim() === i.reference && i.reference.length && !identities.has(identity),'invoice_identity');
  identities.add(identity);
  check(Array.isArray(i.allocations) && i.allocations.length > 0 && new Set(i.allocations.map(a=>a.line)).size===i.allocations.length,'invoice_allocations');
  if (!o) {
   const reading=get('invoiceReading',i.confirmedReading), {lines,subtotalMinor,freightMinor,taxMinor,totalMinor}=reading.amounts;
   check(Array.isArray(lines) && lines.length===reading.lines.length && i.allocations.length===lines.length
    && money(subtotalMinor) && subtotalMinor>0 && money(freightMinor) && money(taxMinor)
    && lines.every(l=>money(l.unitMinor)&&money(l.amountMinor)&&quantity(l.quantity)===l.q&&amount(l.q,l.unitMinor)===l.amountMinor)
    && lines.reduce((sum,l)=>sum+l.amountMinor,0)===subtotalMinor && subtotalMinor+freightMinor+taxMinor===totalMinor && totalMinor===i.totalMinor,'non_po_invoice_lines');
   const charges=freightMinor+taxMinor;
   const shares=lines.map(line=>Number(BigInt(charges)*BigInt(line.amountMinor)/BigInt(subtotalMinor)));
   shares[0]+=charges-shares.reduce((sum,share)=>sum+share,0);
   for (const [index,a] of i.allocations.entries()) {
    const line=lines[index], item=reading.lines[index];
    check(a.line===line.id && a.line===item.id && a.description===item.description.value
     && a.quantity===line.quantity && a.q===line.q && a.unitMinor===line.unitMinor && a.amountMinor===line.amountMinor+shares[index]
     && typeof a.glAccount==='string' && a.glAccount.trim()
     && (a.class===undefined || typeof a.class==='string' && a.class.trim()),'non_po_coding');
   }
  }
  else for (const a of i.allocations) { const l=o.lines.find(l=>l.id===a.line); check(l && money(a.amountMinor) && (i.depositKind==='deposit' ? a.quantity==='0' && a.q===0 && a.orderedMinor===a.amountMinor : quantity(a.quantity)===a.q && (i.depositKind==='deposit-final' ? a.q===l.q && a.orderedMinor===a.amountMinor : a.orderedMinor===amount(a.q,l.unitMinor))),'invoice_line'); }
  const gross = i.allocations.reduce((n,a)=>n+a.amountMinor,0), credit = i.depositAppliedMinor ?? 0;
  check(money(credit) && credit <= gross && i.totalMinor === gross - credit && (!credit || i.grossMinor === gross),'invoice_total');
 }
}
