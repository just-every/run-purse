import { entityId } from './entities';
import type { readPantryReturn } from './pantry-return';
import { canonicalSupplier } from './supplier-identity';
import { supplierTaxView } from './supplier-tax';
import { all, get, requireThat, type Actor, type State } from './types';

type PantryReturn = Awaited<ReturnType<typeof readPantryReturn>>;
type TaxPaymentRow = { supplier: string; supplierName: string; box: string; paidMinor: number };
export type SupplierTaxReport = { year: string; currency: 'USD'; rows: TaxPaymentRow[] };

export function supplierTaxReport(s: State, a: Actor, year: string): SupplierTaxReport {
    requireThat(a.owner, 'Current native owner required', 403);
    requireThat(/^[1-9]\d{3}$/.test(year), 'Enter a four-digit calendar year');

    const rows = new Map<string, TaxPaymentRow>();
    const boxes = new Map<string, string | null>();
    const seen = new Set<string>();
    const syncs = all(s, 'pantrySync').filter(sync => sync.currency === 'USD' && entityId(get(s, 'order', sync.order)) === 'main');
    // The same payment can span several bills, whose returns may be refreshed at different times.
    const reversed = new Set(syncs.flatMap(sync => (sync.returned?.reversedPaymentIds ?? [])
        .map((id: string) => JSON.stringify([sync.origin, id]))));
    for (const sync of syncs) {
        // Each sync retains the last successful return, replacing earlier allocations on refresh.
        const returned: PantryReturn | undefined = sync.returned;
        if (returned?.status !== 'posted') continue;
        const payments = returned.payments.filter(payment => payment.date.slice(0, 4) === year &&
            !reversed.has(JSON.stringify([sync.origin, payment.id])));
        if (!payments.length) continue;

        const supplier = canonicalSupplier(s, sync.supplier);
        if (!boxes.has(supplier)) {
            const review = supplierTaxView(s, a, supplier);
            boxes.set(supplier, review.eligibility === 'eligible' ? review.box : null);
        }
        const box = boxes.get(supplier);
        if (!box) continue;

        for (const payment of payments) {
            for (const allocation of payment.allocations) {
                // A payment can span multiple bills. Count each allocation once, never the payment face amount.
                const key = JSON.stringify([sync.origin, allocation.id]);
                if (!allocation.amountMinor || seen.has(key)) continue;
                seen.add(key);
                const row = rows.get(supplier) ?? { supplier, supplierName: get(s, 'supplier', supplier).name, box, paidMinor: 0 };
                row.paidMinor += allocation.amountMinor;
                requireThat(Number.isSafeInteger(row.paidMinor), '1099 payment total exceeds the supported range', 409);
                rows.set(supplier, row);
            }
        }
    }
    return { year, currency: 'USD', rows: [...rows.values()].sort((a, b) =>
        a.supplierName.localeCompare(b.supplierName) || a.supplier.localeCompare(b.supplier)) };
}
