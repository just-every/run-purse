const validDate = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10) === d;
const add = (d,n) => new Date(Date.parse(d+'T12:00:00Z')+n*86400000).toISOString().slice(0,10);
const terms = ['Net 15','Net 30','Net 60','2/10 Net 30','Due on receipt'];
const tolerances = p => Number.isSafeInteger(p.version) && p.version > 0 &&
 ['priceBps','quantityBps'].every(key => Number.isInteger(p[key]) && p[key] >= 0 && p[key] <= 10000);
export function validatePayables(all,get,check) {
 const policyEvents = all('audit').filter(event => event.action === 'invoice-match-policy' && event.record === 'main');
 for (const p of all('invoiceMatchPolicy')) {
  check(p.id==='main' && tolerances(p) && typeof p.enabled==='boolean' && typeof p.actor==='string' &&
   (p.operatorVersion===undefined || Number.isSafeInteger(p.operatorVersion) && p.operatorVersion>0) &&
   typeof p.reason==='string' && p.reason.trim() && Number.isFinite(Date.parse(p.at)), 'invoice_match_policy');
  check(policyEvents.some(event => ['version','enabled','priceBps','quantityBps','operatorVersion'].every(key => event[key]===p[key])), 'invoice_match_policy_history');
 }
 for (const reading of all('invoiceReading').filter(reading => reading.autoMatchAuthorized === true)) {
  const invoice = get('invoice',reading.invoice), source = get('invoiceSource',reading.source), amounts = reading.amounts;
  check(reading.status==='confirmed' && invoice.confirmedReading===reading.id && source.apInvoiceEmail &&
   Number.isSafeInteger(amounts?.freightMinor) && amounts.freightMinor>=0 && Number.isSafeInteger(amounts.taxMinor) && amounts.taxMinor>=0,
   'invoice_match_reading');
  if (amounts.freightMinor || amounts.taxMinor) continue;
  check(Array.isArray(amounts.lines) && amounts.lines.length===invoice.allocations.length &&
   invoice.allocations.every((allocation,index) => {
    const line=amounts.lines[index], field=reading.lines[index];
    const unit=field?.unitAmount?.value;
    return line?.line===allocation.line && line.id===field?.id && line.quantity===allocation.quantity &&
     line.q===allocation.q && line.amountMinor===allocation.amountMinor &&
     Number.isSafeInteger(line.unitMinor) && line.unitMinor>=0 &&
     (reading.erasure || typeof unit==='string' && Math.round(Number(unit.replaceAll(',',''))*100)===line.unitMinor) &&
     (BigInt(line.q)*BigInt(line.unitMinor)+500n)/1000n===BigInt(line.amountMinor);
   }), 'invoice_match_reading_lines');
 }
 for (const policy of all('nonPoPolicy')) {
  check(policy.id===policy.currency && /^[A-Z]{3}$/.test(policy.currency) && Number.isSafeInteger(policy.version) && policy.version>0
   && Number.isSafeInteger(policy.thresholdMinor) && policy.thresholdMinor>=0 && typeof policy.actor==='string' && Number.isFinite(Date.parse(policy.at))
   && [policy.within,policy.above].every(assigned=>assigned && typeof assigned.actor==='string' && typeof assigned.email==='string' && assigned.email.includes('@')), 'non_po_policy');
 }
 for (const p of all('payable')) {
  const i=get('invoice',p.invoice);check(p.id===i.id && (!i.imported || i.adoptedVia && i.sourceConfirmation==='confirmed') && (!i.supplierSubmission || i.sourceConfirmation==='confirmed') && Array.isArray(p.history) && p.history.length>0,'payable_link');
  for(const [index,h] of p.history.entries()) {
   check(h.version===index+1 && validDate(h.invoiceDate) && terms.includes(h.term),'payable_terms');
   check(h.dueDate===add(h.invoiceDate,h.term==='Due on receipt'?0:h.term==='Net 15'?15:h.term==='Net 60'?60:30) && h.discountDate===(h.term==='2/10 Net 30'?add(h.invoiceDate,10):null) && h.discountPercent===(h.term==='2/10 Net 30'?2:0),'payable_dates');
   check(typeof h.actor==='string' && typeof h.reason==='string' && h.reason.trim() && Number.isFinite(Date.parse(h.at)),'payable_history');
  }
  const last=p.history.at(-1);check(['invoiceDate','term','dueDate','discountDate','discountPercent','reason','actor','at'].every(k=>p[k]===last[k]),'payable_snapshot');
  check(p.version===p.history.length+(p.approvedAt?1:0),'payable_version');
  if(p.approvedAt)check(Number.isFinite(Date.parse(p.approvedAt)) && typeof p.approvedBy==='string' && typeof p.approvalReason==='string' && p.approvalReason.trim() && p.approvedMinor===i.totalMinor,'payable_approval');
  if (p.automaticMatch) {
   const m=p.automaticMatch, reading=get('invoiceReading',m.reading);
   check(p.approvedAt && p.approvedBy==='automatic-po-match' && tolerances(m) &&
    i.confirmedReading===reading.id && i.id===reading.invoice && reading.autoMatchAuthorized===true &&
    m.documentSha256===reading.sourceDescriptor?.sha256 && reading.amounts?.freightMinor===0 && reading.amounts.taxMinor===0 &&
    policyEvents.some(event => event.enabled && ['version','priceBps','quantityBps'].every(key => event[key]===m[key])),
    'payable_automatic_match');
  }
 }
 for(const e of all('cashExpectation')) {
  const o=get('order',e.order);check(e.id===o.id && (o.issuedAt || o.adoption) && Array.isArray(e.history) && e.history.length===e.version && e.version>0,'cash_expectation');
  for(const [index,h] of e.history.entries())check(h.version===index+1 && validDate(h.expectedDate) && typeof h.reason==='string' && h.reason.trim() && typeof h.actor==='string' && Number.isFinite(Date.parse(h.at)),'cash_expectation_history');
  check(['expectedDate','reason','actor','at','version'].every(k=>e[k]===e.history.at(-1)[k]),'cash_expectation_snapshot');
 }
}
