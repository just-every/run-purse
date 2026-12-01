import { termDates } from './payment-terms';
import type { readPantryReturn } from './pantry-return';
import { audit, get, put, requireThat, type Actor, type Data, type State } from './types';

export function retainPantryReturn(state: State, a: Actor, sync: Data, returned: Awaited<ReturnType<typeof readPantryReturn>>, generation: number) {
    const invoice=get(state,'invoice',sync.invoice),payable=get(state,'payable',sync.invoice);
    requireThat(returned.externalId===sync.externalId&&returned.vendorId===sync.externalVendorId&&returned.reference===invoice.reference&&returned.totalMinor===invoice.totalMinor,'Returned Pantry bill differs from the retained source identity or amount',409);
    const dates=termDates(returned.invoiceDate,payable.term);
    requireThat(dates.dueDate===returned.dueDate,'Pantry dates differ from the confirmed payment terms; review terms before applying the return',409);
    const at=new Date().toISOString(),url=sync.origin+'/app/sales/bill/'+encodeURIComponent(sync.externalId);
    // A journal reversal remains evidence even if later queries omit the reversed payment.
    const { reversedPaymentIds, ...activeReturn } = returned;
    const reversals = new Set<string>([...(sync.returned?.reversedPaymentIds ?? []), ...reversedPaymentIds]);
    requireThat(!returned.payments.some(payment => reversals.has(payment.id)), 'Pantry returned a previously reversed payment as active', 409);
    const invoiceReturn = {...activeReturn, discountDate:dates.discountDate, discountPercent:dates.discountPercent};
    const next={...sync,status:'synced',returned:{...invoiceReturn,reversedPaymentIds:[...reversals]},url,at};
    put(state,'pantrySync',sync.invoice,next);
    put(state,'invoice',invoice.id,{...invoice,pantry:{origin:sync.origin,url,...invoiceReturn,returnedAt:at}});
    audit(state,a,'pantry-sync-result',sync.invoice,{externalId:sync.externalId,origin:sync.origin,outcome:'synced',paymentStatus:returned.paymentStatus,paidMinor:returned.paidMinor,openMinor:returned.openMinor,paymentIds:returned.payments.map((payment:Data)=>payment.id),generation});
    return next;
}
