import { receivedDates } from './received-dates';
import { operationalOrder, orderAdoption } from './adoption-position';
import { mayReceive, receiptVersion } from './receipt-routing';
import { all, audit, date, qty, requirePermission, get, put, requireThat, text, quantity, uid, type Actor, type Data, type State } from './types';
import { linePosition, commitment, requestRemainingValue, allocatedCommitment } from './orders';
import { ledger, reservationAvailable } from './requests';
import { receiptBarcodeKey } from './receipt-barcode';

export function receipt(s: State, a: Actor, b: Data) {
    const o = get(s, 'order', b.order);
    requireThat(mayReceive(s,a,o), 'Receipt outside your receiver assignment',403);
    requireThat(['issued', 'adopted'].includes(o.status) && !o.amendedBy && operationalOrder(s, o), 'Only an issued or explicitly adopted PO can be received', 409);
    const l = o.lines.find((l: Data) => l.id === b.line);
    requireThat(l, 'PO line not found', 404);
    requireThat(!l.service, 'Record structured service value through service receiving', 409);
    const q = quantity(b.quantity), event = b.event;
    requireThat(['receive', 'return', 'reject', 'cancel'].includes(event), 'Choose a receipt event');
    if (event === 'cancel') requirePermission(s, a, 'procurement.manage', o);
    const attempt = b.attempt === undefined ? undefined : text(b.attempt, 'Receipt capture identifier', 100);
    const reason = text(b.reason, 'Receipt reason or milestone');
    // A lost reply leaves the first save's position obsolete. Only that same
    // operator and capture can read it back before the fresh-position check.
    if (attempt) {
        requireThat(typeof b.receiptVersion === 'string' && b.receiptVersion, 'Reload the order before recording a receipt', 409);
        const prior = all(s, 'receipt').find(r => r.receiptAttempt === attempt);
        if (prior) {
            const effective = b.effectiveDate === undefined || b.effectiveDate === '' ? prior.recordedDate : date(b.effectiveDate, 'Effective received date');
            requireThat(prior.actor === a.id && prior.order === o.id && prior.line === l.id && prior.event === event &&
                prior.q === q && prior.reason === reason && prior.effectiveDate === effective &&
                prior.barcode === (b.barcode === undefined ? undefined : text(b.barcode, 'Barcode')),
                'This save already recorded different details. Reload the order and check Receipt history.', 409);
            return { ...prior, replayed: true };
        }
    }
    if (b.barcode !== undefined || b.receiptVersion !== undefined)
        requireThat(b.receiptVersion === receiptVersion(s, o), 'Receipt position changed. Reload the order and check Receipt history before recording more.', 409);
    let barcode: string | undefined;
    if (b.barcode !== undefined) {
        requireThat(event === 'receive', 'A barcode can only be recorded when receiving goods');
        const key = receiptBarcodeKey(b.barcode);
        requireThat(key, 'Enter a valid UPC-A or GTIN (8, 12, 13 or 14 digits, including the check digit)');
        // Catalogue part numbers are copied to the PO line when the order is built.
        requireThat(key === receiptBarcodeKey(l.partNumber), 'Barcode does not match the selected PO line', 409);
        barcode = b.barcode.trim();
    }
    const position = linePosition(s, o.id, l);
    if (event === 'return')
        requireThat(q <= position.accepted, `Only ${qty(position.accepted)} accepted on this line. Return at most that quantity.`, 409);
    else
        requireThat(q <= position.outstanding, `Only ${qty(position.outstanding)} outstanding on this line. Check Receipt history before recording more.`, 409);
    requireThat(event !== 'receive' || o.replenishmentStatus !== 'held', 'Replenishment is held for review; amend the request and obtain new approval before receiving replacements', 409);
    if (event === 'cancel' && orderAdoption(s, o)) requireThat(false, 'An adopted PO cancellation needs a native approved amendment; record physical receiving separately', 409);
    requireThat(event !== 'cancel' || !o.poDetails?.deposit, 'Deposit cancellation needs a reviewed supplier credit or refund disposition', 409);
    const id = uid();
    const scan = barcode === undefined ? {} : { barcode };
    const record = { order: o.id, line: l.id, event, q, quantity: b.quantity, ...scan, ...(attempt ? { receiptAttempt: attempt } : {}),
        reason, actor: a.id, ...receivedDates(s, o, b.effectiveDate) };
    put(s, 'receipt', id, record);
    const allocated = o.sourceRequests ? (event === 'reject' ? { request: get(s, 'request', l.sourceRequest), delta: 0, shares: [] } : allocatedCommitment(s, l.sourceRequest)) : undefined;
    const r = allocated?.request ?? get(s, 'request', o.request);
    const delta = allocated?.delta ?? requestRemainingValue(s, o) - commitment(s, r);
    const held = delta > 0 && (o.replenishmentStatus === 'held' || !reservationAvailable(s, r, delta));
    if (held) {
        const reason = 'Replenishment held for review: current purchasing policy or available budget does not authorize the reservation. Amend the request and obtain new approval.';
        put(s, 'receipt', id, { ...record, replenishmentStatus: 'held', replenishmentMinor: delta, replenishmentReason: reason });
        put(s, 'order', o.id, { ...o, replenishmentStatus: 'held', replenishmentMinor: delta, replenishmentReason: reason });
    } else {
        if (delta || allocated?.shares.length) ledger(s, a, r, delta, event === 'return' ? 'return-reservation' : `${event}-release`, o.supplierGroup?o:r, allocated?.shares);
        if (o.replenishmentStatus === 'held') put(s, 'order', o.id, { ...o, replenishmentStatus: 'cancelled', replenishmentMinor: 0 });
    }
    audit(s, a, 'receipt', o.id, { event, line: l.id, quantity: b.quantity, ...scan, effectiveDate: record.effectiveDate, recordedDate: record.recordedDate, ownerOverride: a.owner, replenishmentStatus: held ? 'held' : 'authorized' });
    return get(s, 'receipt', id);
}

/** Corrections are signed deltas against one retained native receive event.
 * They are physical evidence only and never invoice or payment approval. */
export function correctReceipt(s: State, a: Actor, b: Data) {
    const original = get(s, 'receipt', text(b.receipt, 'Original receipt', 200)), o = get(s, 'order', original.order);
    requireThat(mayReceive(s, a, o), 'Receipt outside your receiver assignment', 403);
    requireThat(['issued', 'adopted'].includes(o.status) && operationalOrder(s, o) && !o.amendedBy,
        'Correct the current issued PO receipt only', 409);
    const line = o.lines.find((l: Data) => l.id === original.line);
    requireThat(line && !line.service && original.event === 'receive' && !original.imported && !original.correctionOf,
        'Choose an original native goods receipt', 409);
    requireThat(b.receiptVersion === receiptVersion(s, o), 'Receipt position changed; reload before correcting', 409);
    const corrections = [...s.values()].filter(r => r.kind === 'receipt' && r.value.correctionOf === original.id).map(r => r.value);
    const beforeQ = original.q + corrections.reduce((n, r) => n + r.correctionDelta, 0);
    requireThat(b.expectedQ === beforeQ, 'Original receipt correction changed; reload', 409);
    const correctedQ = b.quantity === '0' ? 0 : quantity(b.quantity), delta = correctedQ - beforeQ;
    const position = linePosition(s, o.id, line);
    // Returns remain separate evidence: bound the corrected net position, not
    // the gross quantity on the original delivery.
    requireThat(delta !== 0 && position.accepted + delta >= 0 && position.outstanding - delta >= 0,
        'Correction exceeds current received or outstanding quantity, or changes nothing', 409);
    const attempt = text(b.attempt, 'Correction capture identifier', 100);
    requireThat(![...s.values()].some(r => r.kind === 'receipt' && r.value.correctionAttempt === attempt),
        'Receipt correction capture already recorded', 409);
    const id = uid(), record = { order: o.id, line: line.id, event: delta > 0 ? 'receive' : 'return',
        q: Math.abs(delta), quantity: String(Math.abs(delta) / 1000), correctionOf: original.id,
        correctionAttempt: attempt, correctionSequence: corrections.length + 1, correctionBeforeQ: beforeQ, correctedQ, correctionDelta: delta,
        reason: text(b.reason, 'Receiver correction reason'), actor: a.id, at: new Date().toISOString() };
    put(s, 'receipt', id, record);
    const allocated = o.sourceRequests ? allocatedCommitment(s, line.sourceRequest) : undefined;
    const request = allocated?.request ?? get(s, 'request', o.request);
    const difference = allocated?.delta ?? requestRemainingValue(s, o) - commitment(s, request);
    const held = difference > 0 && (o.replenishmentStatus === 'held' || !reservationAvailable(s, request, difference));
    if (held) {
        const reason = 'Receipt correction replenishment held; amend the request and obtain renewed approval.';
        put(s, 'receipt', id, { ...record, replenishmentStatus: 'held', replenishmentMinor: difference, replenishmentReason: reason });
        put(s, 'order', o.id, { ...o, replenishmentStatus: 'held', replenishmentMinor: difference, replenishmentReason: reason });
    } else if (difference || allocated?.shares.length) ledger(s, a, request, difference, 'receipt-correction',o.supplierGroup?o:request, allocated?.shares);
    audit(s, a, 'receipt-correction', o.id, { receipt: id, originalReceipt: original.id, line: line.id,
        beforeQ, correctedQ, delta, reason: record.reason, replenishmentStatus: held ? 'held' : 'authorized' });
    return get(s, 'receipt', id);
}
