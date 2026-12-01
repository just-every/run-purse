import { audit, get, put, requireThat, text, type Actor, type Data, type State } from './types';

export function invoiceMatchSettings(s: State) {
    const policy = s.get('invoiceMatchPolicy:main')?.value;
    if (!policy) return { version: 0, enabled: false, priceBps: 0, quantityBps: 0 };
    if (policy.enabled && !s.has('nativeInvoiceMatchAuthority:main')) return { ...policy, enabled: false, needsRenewal: true };
    return policy;
}

export function saveInvoiceMatchPolicy(s: State, a: Actor, b: Data) {
    requireThat(a.owner && !a.agent, 'Current native owner required', 403);
    get(s, 'business', 'main');
    const previous = invoiceMatchSettings(s);
    requireThat(b.version === previous.version, 'Invoice matching policy changed; reload', 409);
    requireThat(typeof b.enabled === 'boolean', 'Choose whether to enable automatic matching');
    for (const value of [b.priceBps, b.quantityBps]) {
        requireThat(Number.isInteger(value) && value >= 0 && value <= 10000, 'Use whole basis points from 0 to 10000 for each tolerance');
    }
    const entry = {
        version: previous.version + 1, enabled: b.enabled, priceBps: b.priceBps, quantityBps: b.quantityBps,
        reason: text(b.reason, 'Matching policy reason'), actor: a.id, operatorVersion: a.version, at: new Date().toISOString(),
    };
    put(s, 'invoiceMatchPolicy', 'main', entry);
    audit(s, a, 'invoice-match-policy', 'main', entry);
    return get(s, 'invoiceMatchPolicy', 'main');
}

export function isInvoiceMatchPurchase(invoice: Data, order: Data) {
    return !(invoice.imported || invoice.supplierSubmission || invoice.depositKind || invoice.erasure || invoice.sourceValuesErased ||
        (order.entity ?? 'main') !== 'main' || order.imported || order.adoption || order.poDetails?.blanket || order.poDetails?.deposit ||
        order.lines.some((line: Data) => line.service) || order.freightMinor || order.taxMinor || order.otherChargesMinor);
}

/** Only a native goods bill confirmed from an AP inbox original enters this rule. */
export function invoiceMatchEvidence(s: State, invoice: Data, order: Data) {
    if (!isInvoiceMatchPurchase(invoice, order) || invoice.sourceConfirmation !== 'confirmed' || !invoice.document?.sha256) return;
    const reading = s.get('invoiceReading:' + invoice.confirmedReading)?.value;
    if (reading?.autoMatchAuthorized !== true || reading.status !== 'confirmed' || reading.invoice !== invoice.id || reading.order !== order.id ||
        reading.erasure || reading.sourceDescriptor?.sha256 !== invoice.document.sha256 ||
        !reading.amounts || reading.amounts.freightMinor !== 0 || reading.amounts.taxMinor !== 0) return;
    const source = s.get('invoiceSource:' + reading.source)?.value;
    if (!source?.apInvoiceEmail || source.erasure || source.order !== order.id || source.orderRevision !== order.revision) return;
    const original = s.get('attachment:' + source.attachment);
    if (!original || original.revision !== reading.sourceDescriptor.attachmentRevision || original.value.erasure || original.value.erased ||
        original.value.sha256 !== invoice.document.sha256 || !original.value.base64) return;
    return reading;
}

export function invoiceMatchPosition(s: State, invoice: Data, order: Data, payable?: Data) {
    const policy = invoiceMatchSettings(s);
    const tolerance = payable?.approvedAt ? payable.automaticMatch : policy.enabled && policy;
    if (!tolerance) return;
    const reading = invoiceMatchEvidence(s, invoice, order);
    if (reading) return { priceBps: tolerance.priceBps, quantityBps: tolerance.quantityBps, lines: reading.amounts.lines as Data[] };
}

export function withinMatchTolerance(expected: number, actual: number, bps: number) {
    return BigInt(Math.abs(actual - expected)) * 10000n <= BigInt(Math.max(0, expected)) * BigInt(bps);
}
