import { canonicalSupplier } from './supplier-identity';
import { all, audit, can, get, put, quantity, requireThat, text, uid, type Actor, type Data, type State } from './types';
import { requireAllocationApproval } from './combined-orders';
import { commitment, allocatedCommitment, linePosition, requestRemainingValue } from './orders';
import { receiptVersion } from './receipt-routing';
import { ledger } from './requests';
import { currentDecision } from './approval';
import { supplier } from './admin';

/** Closing changes local receiving authority; it never cancels supplier terms. */
export function orderClosure(s: State, a: Actor, op: string, b: Data): Data | undefined {
    if (!['close-order', 'reopen-order'].includes(op)) return;
    can(s, a, 'buyer');
    const o = get(s, 'order', b.id), r = get(s, 'request', o.request);
    requireThat(!o.poDetails?.deposit, 'Deposit PO closure needs a reviewed supplier credit or refund disposition', 409);
    requireThat(o.issuedAt && !o.imported && ['issued', 'closed'].includes(o.status), 'An issued current PO is required', 409);
    requireThat(b.version === (o.closureVersion ?? 0), 'PO closure changed; reload', 409);
    // A physical return can increase the amount "close the rest" would cover
    // without changing closureVersion.
    if (b.receiptVersion !== undefined)
        requireThat(b.receiptVersion === receiptVersion(s, o), 'Receiving changed. Reload the order and review the outstanding quantities before changing a balance.', 409);
    const reason = text(b.reason, op === 'close-order' ? 'Closure reason' : 'Reopen reason');
    if (op === 'close-order') {
        requireThat(o.status === 'issued', 'PO is already closed', 409);
        const selected = b.line ? o.lines.filter((l: Data) => l.id === b.line) : o.lines;
        requireThat(selected.length, 'PO line not found', 404);
        requireThat(!b.quantity || b.line, 'Choose a line for a partial balance');
        const lines = selected.map((l: Data) => {
            const outstanding = linePosition(s, o.id, l).outstanding;
            const q = b.quantity ? quantity(b.quantity) : outstanding;
            requireThat(q >= 0 && q <= outstanding, 'Closure exceeds the outstanding balance', 409);
            return { line: l.id, q };
        }).filter((l: Data) => l.q > 0);
        requireThat(lines.length, 'No outstanding balance to close', 409);
        const id = uid();
        put(s, 'orderClosure', id, { order: o.id, lines, reason, actor: a.id, at: new Date().toISOString(), active: true });
        audit(s, a, op, o.id, { closure: id, reason, lines });
    } else {
        requireThat(r.status === 'approved' && r.revision === o.revision, 'Current request approval required', 409);
        for (const source of o.sourceRequests ?? [])
            requireAllocationApproval(s, get(s, 'request', source.request));
        supplier(s, canonicalSupplier(s, o.supplier));
        const approval = currentDecision(s, r);
        requireThat(o.replenishmentStatus !== 'held', 'Replenishment is held; renew approval', 409);
        const closures = all(s, 'orderClosure').filter(c => c.order === o.id && c.active && (!b.closure || c.id === b.closure));
        requireThat(closures.length, 'No closed balance to reopen', 409);
        for (const c of closures) put(s, 'orderClosure', c.id, { ...c, active: false, reopenedBy: a.id, reopenedAt: new Date().toISOString(), reopenReason: reason });
        put(s, 'order', o.id, { ...o, approvalActor: approval.actor, approvalVersion: approval.operatorVersion, reopenedAt: new Date().toISOString(), reopenedBy: a.id });
        audit(s, a, op, o.id, { closures: closures.map(c => c.id), reason });
    }
    const kind = op === 'close-order' ? 'close-release' : 'reopen-reservation';
    if (o.sourceRequests) {
        for (const source of o.sourceRequests) {
            const { request, delta, shares } = allocatedCommitment(s, source.request);
            if (shares.length) ledger(s, a, request, delta, kind, request, shares);
        }
    } else {
        const delta = requestRemainingValue(s, o) - commitment(s, r);
        if (delta) ledger(s, a, r, delta, kind, o.supplierGroup ? o : r);
    }
    const current = get(s, 'order', o.id);
    put(s, 'order', o.id, { ...current, closureVersion: (o.closureVersion ?? 0) + 1,
        status: o.lines.some((l: Data) => linePosition(s, o.id, l).outstanding > 0) ? 'issued' : 'closed' });
    return get(s, 'order', o.id);
}

/** A later reopening does not erase the closed balance at an earlier cutoff. */
export function closureAt(s: State, order: string, line: string, cutoff: string, day: (at: string) => string) {
    return all(s, 'orderClosure').filter(c => c.order === order && day(c.at) <= cutoff && (!c.reopenedAt || day(c.reopenedAt) > cutoff))
        .flatMap(c => c.lines).filter((c: Data) => c.line === line).reduce((sum: number, c: Data) => sum + c.q, 0);
}
