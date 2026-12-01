import { createHash } from 'node:crypto';
import { erasedField } from '../../src/purse/erasure-journal.mjs';

const positiveMinor = amount => Number.isSafeInteger(amount) && amount > 0;
const nonempty = value => typeof value === 'string' && value.length > 0;

function validateAccrualPostings(all, check) {
 const events = all('audit');
 for (const posting of all('accrualPosting')) {
  const { id, plan, reference, journalId, reversalId, approvedBy } = posting;
  const end = new Date(id + 'T00:00:00Z');
  check(/^\d{4}-\d{2}-\d{2}$/.test(id) && Number.isFinite(end.getTime()) && end.toISOString().slice(0,10) === id,'accrual_period');
  end.setUTCDate(end.getUTCDate() + 1);
  check(plan?.entity === 'main' && plan.currency === 'USD' && plan.period === id && end.getUTCDate() === 1
   && end.toISOString().slice(0,10) === plan.reversalDate && /^https?:\/\//.test(plan.origin)
   && nonempty(reference) && reference.startsWith('purse-accrual:' + id + ':') && nonempty(approvedBy),'accrual_source');
  check(positiveMinor(plan.amountMinor) && nonempty(plan.liability?.id) && nonempty(plan.liability?.code)
   && Array.isArray(plan.debits) && plan.debits.length > 0 && plan.debits.every(debit => positiveMinor(debit.amountMinor)
   && nonempty(debit.account?.id) && debit.account.id !== plan.liability.id && debit.coding?.glAccount === debit.account.code)
   && plan.debits.reduce((sum,debit) => sum + debit.amountMinor,0) === plan.amountMinor,'accrual_balance');
  check((!journalId || nonempty(journalId)) && (!reversalId || nonempty(reversalId) && journalId && journalId !== reversalId),'accrual_identity');
  const history = events.filter(event => event.record === id && event.entity === 'main' && event.period === id
   && event.currency === plan.currency && event.amountMinor === plan.amountMinor);
  check(history.filter(event => event.action === 'accrual-post-attempt' && event.reference === reference && event.reversalDate === plan.reversalDate).length === 1,'accrual_attempt_audit');
  for (const [action, externalId, day, key] of [['accrual-posted', journalId, id, reference],
   ['accrual-reversed', reversalId, plan.reversalDate, reference + ':reversal']]) {
   const outcomes = history.filter(event => event.action === action);
   check(externalId ? outcomes.length === 1 && outcomes[0].externalId === externalId && outcomes[0].date === day
    && outcomes[0].reference === key : outcomes.length === 0,'accrual_outcome_audit');
  }
 }
}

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
 validateAccrualPostings(all, check);
}
