import type { Bindings } from '../auth.server';
import { pantryCall, type PantryCredential } from './pantry-client';
import { all, get, requireThat, type Data, type State } from './types';

type Bill = { invoice: string; reference: string; externalId: string | null; approvedMinor: number };
type Difference = {
    kind: 'missing-bill' | 'bill-amount' | 'missing-payment' | 'unrecorded-payment' | 'payment-amount';
    invoice: string;
    reference: string;
    externalId: string | null;
    paymentId?: string;
    pantryStatus?: 'draft' | 'void';
    purseMinor: number | null;
    pantryMinor: number | null;
};
type PaymentAmounts = Map<string, number>;

function add(left: number, right: number) {
    const total = left + right;
    requireThat(Number.isSafeInteger(right) && right >= 0 && Number.isSafeInteger(total), 'Invalid amount in Pantry tie-out evidence', 502);
    return total;
}

// Pantry uses ascending ID cursors and caps each page at 100. Refuse an
// incomplete scan so a missing page can never look like a clean period.
async function* ledgerRows(env: Bindings, credential: PantryCredential, collection: 'bills' | 'payments') {
    let cursor = '';
    for (let page = 0; page < 100; page++) {
        const query = new URLSearchParams({ limit: '100', cursor });
        const response = await pantryCall(env, credential, `/${collection}?${query}`);
        const rows = response[collection];
        requireThat(Array.isArray(rows) && rows.length <= 100, 'Pantry returned an invalid tie-out page', 502);
        for (const row of rows) {
            requireThat(typeof row?.id === 'string' && row.id > cursor && row.id.length <= 200, 'Pantry returned an invalid tie-out record ID', 502);
            cursor = row.id;
            yield row as Data;
        }
        if (response.nextCursor === null) return;
        requireThat(rows.length > 0 && response.nextCursor === cursor, 'Pantry returned an invalid tie-out cursor', 502);
    }
    requireThat(false, 'Pantry tie-out exceeded the supported ledger size', 502);
}

export async function pantryTieOut(env: Bindings, state: State, credential: PantryCredential, currency: string, from: string, through: string) {
    const inPeriod = (day: string) => from <= day && day <= through;
    const bills: Bill[] = [], differences: Difference[] = [];
    const linked = new Map<string, { bill: Bill; retained: PaymentAmounts; current: PaymentAmounts }>();
    for (const payable of all(state, 'payable')) {
        if (!payable.approvedAt) continue;
        const invoice = get(state, 'invoice', payable.invoice);
        if (invoice.currency !== currency || invoice.imported || invoice.depositKind || invoice.depositAppliedMinor) continue;
        const sync = state.get('pantrySync:' + invoice.id)?.value;
        const externalId = sync?.origin === credential.origin && sync.currency === currency ? sync.externalId ?? null : null;
        const bill: Bill = { invoice: invoice.id, reference: invoice.reference, externalId, approvedMinor: payable.approvedMinor };
        if (inPeriod(payable.invoiceDate)) bills.push(bill);
        if (!externalId) continue;
        requireThat(!linked.has(externalId), 'Multiple Purse bills share a retained Pantry bill ID', 409);
        const retained: PaymentAmounts = new Map();
        for (const payment of sync?.returned?.payments ?? []) {
            if (inPeriod(payment.date)) {
                retained.set(payment.id, payment.allocations.reduce((sum: number, allocation: Data) => add(sum, allocation.amountMinor), 0));
            }
        }
        linked.set(externalId, { bill, retained, current: new Map() });
    }

    const periodIds = new Set(bills.flatMap(bill => bill.externalId ? [bill.externalId] : []));
    const ledgerBills = new Map<string, Data>();
    if (periodIds.size) {
        for await (const bill of ledgerRows(env, credential, 'bills')) {
            if (periodIds.has(bill.id)) ledgerBills.set(bill.id, bill);
        }
    }
    if (linked.size) {
        for await (const payment of ledgerRows(env, credential, 'payments')) {
            if (payment.direction !== 'paid' || payment.reversal_id) continue;
            requireThat(typeof payment.payment_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payment.payment_date), 'Pantry returned an invalid payment date', 502);
            if (!inPeriod(payment.payment_date)) continue;
            requireThat(Array.isArray(payment.allocations), 'Pantry returned invalid payment allocations', 502);
            for (const allocation of payment.allocations as Data[]) {
                requireThat(allocation && typeof allocation.target_id === 'string', 'Pantry returned an invalid payment allocation', 502);
                const target = linked.get(allocation.target_id);
                if (!target || allocation.target_kind !== 'bill' || allocation.voided_on || allocation.voided_by) continue;
                target.current.set(payment.id, add(target.current.get(payment.id) ?? 0, allocation.amount_cents));
            }
        }
    }

    const totals = { bills: { count: bills.length, purseMinor: 0, pantryMinor: 0 }, payments: { purseMinor: 0, pantryMinor: 0 } };
    for (const { invoice, reference, externalId, approvedMinor } of bills) {
        const ledger = externalId ? ledgerBills.get(externalId) : undefined;
        const identity = { invoice, reference, externalId };
        totals.bills.purseMinor = add(totals.bills.purseMinor, approvedMinor);
        if (ledger) requireThat(['posted', 'draft', 'void'].includes(ledger.status), 'Pantry returned an invalid bill status', 502);
        if (ledger?.status !== 'posted') {
            differences.push({ ...identity, kind: 'missing-bill', purseMinor: approvedMinor, pantryMinor: null, ...(ledger ? { pantryStatus: ledger.status } : {}) });
            continue;
        }
        totals.bills.pantryMinor = add(totals.bills.pantryMinor, ledger.total_cents);
        if (approvedMinor !== ledger.total_cents) differences.push({ ...identity, kind: 'bill-amount', purseMinor: approvedMinor, pantryMinor: ledger.total_cents });
    }
    for (const [externalId, { bill: { invoice, reference }, retained, current }] of linked) {
        for (const paymentId of new Set([...retained.keys(), ...current.keys()])) {
            const purseMinor = retained.get(paymentId) ?? null, pantryMinor = current.get(paymentId) ?? null;
            totals.payments.purseMinor = add(totals.payments.purseMinor, purseMinor ?? 0);
            totals.payments.pantryMinor = add(totals.payments.pantryMinor, pantryMinor ?? 0);
            if (purseMinor !== pantryMinor) differences.push({ invoice, reference, externalId, paymentId, purseMinor, pantryMinor,
                kind: purseMinor === null ? 'unrecorded-payment' : pantryMinor === null ? 'missing-payment' : 'payment-amount' });
        }
    }
    differences.sort((left, right) => left.reference.localeCompare(right.reference) || left.invoice.localeCompare(right.invoice) || left.kind.localeCompare(right.kind));
    return { from, through, currency, totals, differences };
}

export type PantryTieOutReport = Awaited<ReturnType<typeof pantryTieOut>>;
