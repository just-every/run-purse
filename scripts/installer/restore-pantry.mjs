import { createHash } from 'node:crypto';
import { erasedField } from '../../src/purse/erasure-journal.mjs';
export function validatePantry(all,get,check) {
 for(const config of all('pantryConfig'))check(config.id==='main'&&/^https?:\/\//.test(config.origin)&&/^[A-Z]{3}$/.test(config.currency),'pantry_config');
 for(const sync of all('pantrySync')) {
  const invoice=get('invoice',sync.invoice),order=get('order',sync.order);get('supplier',sync.supplier);
  check(sync.id===invoice.id&&invoice.order===order.id&&sync.supplier===order.supplier&&sync.currency===invoice.currency&&['attempting','held','synced'].includes(sync.status),'pantry_source');
  const source=Object.fromEntries(['invoice','order','supplier','supplierName','currency','payableVersion','term','discountDate','discountPercent','origin','vendorId','accountId','payload'].map(key=>[key,sync[key]]));
  // A contact value erased from the bill source cannot be hashed again; the sealed receipt vouches for exactly that leaf, as for other erased sources.
  check(erasedField(all,'pantrySync',sync.id,['supplierName'],sync.supplierName)||createHash('sha256').update(JSON.stringify(source)).digest('hex')===sync.fingerprint,'pantry_source_digest');
  check(sync.payload.lines.reduce((sum,line)=>sum+Math.round(Number(line.amount)*100),0)===invoice.totalMinor,'pantry_source_total');
  if(sync.returned){const returned=sync.returned;
   check(sync.externalId===returned.externalId&&sync.externalVendorId===returned.vendorId&&returned.reference===invoice.reference&&returned.totalMinor===invoice.totalMinor,'pantry_return_identity');
   check(Number.isSafeInteger(returned.openMinor)&&returned.openMinor>=0&&returned.openMinor<=invoice.totalMinor&&Number.isSafeInteger(returned.paidMinor)&&returned.paidMinor>=0&&returned.paidMinor<=invoice.totalMinor,'pantry_return_amount');
   check(['paid','partially-paid','unpaid','settled-without-payment','void'].includes(returned.paymentStatus)&&returned.reconciliationStatus==='unknown','pantry_return_status');
   check(returned.paidMinor===returned.payments.reduce((sum,payment)=>sum+payment.allocations.reduce((n,a)=>n+a.amountMinor,0),0),'pantry_payment_allocations');
   check(invoice.pantry?.externalId===sync.externalId&&invoice.pantry.openMinor===returned.openMinor&&invoice.pantry.paidMinor===returned.paidMinor,'pantry_invoice_return');
  }
 }
 for(const invoice of all('invoice'))if(invoice.pantry)check(all('pantrySync').some(sync=>sync.invoice===invoice.id&&sync.returned),'pantry_invoice_link');
 const creditApplications = all('supplierCreditApplication').filter(row => row.pantry);
 const externalAllocations = new Set(), anchors = new Map(), externalCredits = new Set();
 for (const application of creditApplications) {
  const posting = application.pantry, bill = get('pantrySync', application.invoice);
  const credit = get('supplierCredit', application.credit);
  check(posting.origin === bill.origin && posting.vendorId === bill.externalVendorId && posting.billId === bill.externalId
   && credit.currency === 'USD' && typeof posting.accountId === 'string' && posting.accountId.length > 0
   && /^[a-f0-9]{64}$/.test(posting.fingerprint) && ['attempting', 'held', 'synced'].includes(posting.status)
   && typeof posting.createsCredit === 'boolean' && Number.isFinite(Date.parse(posting.at)), 'pantry_credit_source');
  if (posting.createsCredit) {
   check(!anchors.has(credit.id), 'pantry_credit_duplicate');
   anchors.set(credit.id, posting);
  }
  if (posting.status === 'synced') {
   const identity = posting.origin + ':' + posting.externalAllocationId;
   check(typeof posting.externalId === 'string' && posting.externalId.length > 0 && typeof posting.externalAllocationId === 'string'
    && posting.externalAllocationId.length > 0 && !externalAllocations.has(identity), 'pantry_credit_identity');
   externalAllocations.add(identity);
   if (posting.createsCredit) {
    const memo = posting.origin + ':' + posting.externalId;
    check(!externalCredits.has(memo), 'pantry_credit_duplicate_identity');
    externalCredits.add(memo);
   }
   check(all('audit').some(row => row.action === 'pantry-credit-result' && row.outcome === 'synced' && row.record === credit.id
    && row.application === application.id && row.attachment === credit.attachment && row.sourceHash === application.sourceHash
    && row.externalId === posting.externalId && row.externalAllocationId === posting.externalAllocationId), 'pantry_credit_audit');
  }
 }
 for (const { credit, pantry } of creditApplications.filter(row => !row.pantry.createsCredit)) {
  const anchor = anchors.get(credit);
  check(anchor?.status === 'synced' && anchor.origin === pantry.origin && anchor.vendorId === pantry.vendorId
   && anchor.accountId === pantry.accountId && (pantry.status !== 'synced' || anchor.externalId === pantry.externalId), 'pantry_credit_anchor');
 }
}
