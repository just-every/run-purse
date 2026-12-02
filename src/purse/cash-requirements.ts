import { depositApprovalEligible } from './deposit-position';
import { invoiceCreditApplied } from './invoices';
import { adoptionDeposits, currentOperationalOrder, operationalOrder } from './adoption-position';
import { confirmedInvoiceSource, openInvoiceFlags } from './invoice-status';
import { all, extended, get, type Actor, type Data, type State } from './types';
import { sameOrderLineage } from './order-sources';
import { discrepancies, hasMatchingException, linePosition } from './orders';
import { weekOf } from './payment-terms';
import { allowed, requirePermission } from './access';
export function cashRequirements(s: State, a: Actor) {
    requirePermission(s, a, 'cash.read');
    return cashRequirementsFromRecords(s,record=>allowed(s,a,'cash.read',record));
}

function poFaceShare(order: Data, lineMinor: number) {
    const base = order.lines.reduce((sum: number, line: Data) => sum + line.totalMinor, 0);
    return base ? Number((BigInt(order.totalMinor) * BigInt(lineMinor) + BigInt(base) / 2n) / BigInt(base)) : 0;
}

/** Arithmetic over an explicitly selected source set; callers authorize that set first. */
export function cashRequirementsFromRecords(s:State,accepts:(record:Data)=>boolean) {
    const matches = discrepancies(s);
    const heldInvoices = new Set(matches.filter(hasMatchingException).map(d => d.invoiceId));
    const acceptedDifferences = new Map<string, number>();
    for (const row of matches.filter(d => d.priceAccepted)) {
        acceptedDifferences.set(row.invoiceId, (acceptedDifferences.get(row.invoiceId) ?? 0) + row.invoiceMinor - row.expectedMinor);
    }
    const payables = all(s, 'payable').filter(p => accepts(get(s, 'invoice', p.invoice)));
    const eligibleBills = payables.filter(p => p.approvedAt && depositApprovalEligible(s, get(s, 'invoice', p.invoice)) && !heldInvoices.has(p.invoice) && !get(s, 'invoice', p.invoice).disputed && !openInvoiceFlags(get(s, 'invoice', p.invoice)).length).flatMap((p): Data[] => {
        const invoice = get(s, 'invoice', p.invoice);
        if (invoice.nonPo && !confirmedInvoiceSource(s, invoice)) return [];
        const order = invoice.nonPo ? null : get(s, 'order', invoice.order);
        const amountMinor = invoice.pantry?.status === 'posted' ? invoice.pantry.openMinor : Math.max(0, p.approvedMinor - invoiceCreditApplied(s, invoice.id));
        return [{ ...p, reference: invoice.reference, order: order?.id ?? null, number: order?.number ?? null, currency: invoice.currency, amountMinor, dueDate: invoice.pantry?.dueDate ?? p.dueDate, discountDate: invoice.pantry?.discountDate ?? p.discountDate, week: weekOf(invoice.pantry?.dueDate ?? p.dueDate), discountMinor: Number((BigInt(amountMinor) * BigInt(p.discountPercent) + 50n) / 100n) }];
    }).sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.reference.localeCompare(b.reference));
    const coverage = new Map<string, { approvedMinor: number; orderedMinor: number }>();
    for (const bill of eligibleBills) {
        const current = coverage.get(bill.order) ?? { approvedMinor: 0, orderedMinor: 0 };
        const difference = acceptedDifferences.get(bill.invoice);
        if (difference === undefined) {
            current.approvedMinor += bill.approvedMinor;
        } else {
            const appliedDeposit = get(s, 'invoice', bill.invoice).depositAppliedMinor ?? 0;
            current.orderedMinor += bill.approvedMinor + appliedDeposit - difference;
            // The forecast deducts the full prepaid deposit separately.
            current.approvedMinor -= appliedDeposit;
        }
        coverage.set(bill.order, current);
    }
    const bills = eligibleBills.filter(bill => !get(s, 'invoice', bill.invoice).sourcePayment && bill.amountMinor > 0);
    const orders = all(s, 'order').filter(o => currentOperationalOrder(s, o) && ['issued', 'adopted', 'amendment-pending', 'cancelled'].includes(o.status)
        && accepts(o));
    const commitments = orders.map(o => {
        const active = o.lines.reduce((n: number, l: Data) => { const p = linePosition(s, o.id, l); return n + extended(Math.max(0, l.q - p.cancelled - p.closed), l.unitMinor); }, 0);
        const liability = poFaceShare(o, active);
        // Supplier groups are independent POs. Other POs can carry bills from earlier revisions.
        const lineage = o.supplierGroup ? [o] : all(s, 'order').filter(p => sameOrderLineage(o, p)
            && p.currency === o.currency && operationalOrder(s, p) && accepts(p));
        const billed = lineage.reduce((total, source) => {
            const amounts = coverage.get(source.id);
            // Apportion the source PO's charges after summing the accepted shares to round once.
            return amounts ? total + amounts.approvedMinor + poFaceShare(source, amounts.orderedMinor) : total;
        }, 0);
        const expectedDate = s.get('cashExpectation:' + o.id)?.value.expectedDate ?? o.needDate;
        return { order: o.id, number: o.number, currency: o.currency, expectedDate, week: weekOf(expectedDate), amountMinor: Math.max(0, liability - billed - adoptionDeposits(s, o).amountMinor), basis: s.has('cashExpectation:' + o.id) ? 'Recorded forecast' : 'PO need date' };
    }).filter(o => o.amountMinor > 0);
    const weeks = new Map<string, Data>();
    for (const [kind, records] of [['billsMinor', bills], ['commitmentsMinor', commitments]] as const) for (const r of records) {
        const key = r.week + ':' + r.currency, row = weeks.get(key) ?? { week: r.week, currency: r.currency, billsMinor: 0, commitmentsMinor: 0 };
        row[kind] += r.amountMinor; row.totalMinor = row.billsMinor + row.commitmentsMinor; weeks.set(key, row);
    }
    return { bills, commitments, weeks: [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week) || a.currency.localeCompare(b.currency)) };
}
