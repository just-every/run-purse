/** Assignment and AP decisions retain their history across installations. */
export function validateInvoiceExceptions(all, get, check, same) {
    const limits = get('business', 'main').invoiceVarianceLimits;
    if (limits !== undefined) {
        check(limits && typeof limits === 'object' && !Array.isArray(limits), 'invoice_variance_limits');
        for (const [currency, limit] of Object.entries(limits)) {
            check(/^[A-Z]{3}$/.test(currency) && limit && validLimit(limit.limitMinor)
                && Number.isSafeInteger(limit.version) && limit.version > 0, 'invoice_variance_limit');
        }
    }
    for (const record of all('invoiceException')) {
        const invoice = get('invoice', record.invoice);
        check(record.id === invoice.id && record.order === invoice.order && (record.openedAt === null || Number.isFinite(Date.parse(record.openedAt))), 'invoice_exception_source');
        check(Number.isInteger(record.version) && record.version >= 0 && Array.isArray(record.history) && record.history.length === record.version, 'invoice_exception_history');
        for (const [index, event] of record.history.entries()) {
            check(event.version === index + 1 && typeof event.assignee === 'string' && Number.isInteger(event.assigneeVersion)
                && typeof event.actor === 'string' && typeof event.reason === 'string' && event.reason.trim() && Number.isFinite(Date.parse(event.at)), 'invoice_exception_assignment');
            check(all('audit').some(a => a.action === 'assign-invoice-exception' && a.record === invoice.id && a.version === event.version
                && a.assignee === event.assignee && a.reason === event.reason), 'invoice_exception_audit');
        }
        if (record.version) check(Object.keys(record.history.at(-1)).every(key => same(record[key], record.history.at(-1)[key])), 'invoice_exception_snapshot');
        if (record.priceVarianceHistory !== undefined) validatePriceVariance(record, invoice, all, get, check, same);
    }
    // validateOrderLinks checks the net position including returns and deltas.
    // A corrected gross delivery can exceed the PO after a physical return.
    const attempts = new Set();
    for (const original of all('receipt').filter(r => r.event === 'receive' && !r.correctionOf)) {
        const corrections = all('receipt').filter(r => r.correctionOf === original.id);
        let before = original.q;
        for (const correction of corrections.sort((a, b) => a.correctionSequence - b.correctionSequence)) {
            const order = get('order', correction.order), line = order.lines.find(l => l.id === correction.line);
            check(correction.order === original.order && correction.line === original.line && line && !line.service && !original.imported
                && correction.correctionSequence === corrections.indexOf(correction) + 1, 'receipt_correction_source');
            check(correction.correctionBeforeQ === before && Number.isSafeInteger(correction.correctedQ) && correction.correctedQ >= 0
                && correction.correctionDelta === correction.correctedQ - before && correction.correctionDelta !== 0
                && correction.q === Math.abs(correction.correctionDelta) && correction.event === (correction.correctionDelta > 0 ? 'receive' : 'return'), 'receipt_correction_quantity');
            check(typeof correction.reason === 'string' && correction.reason.trim() && typeof correction.actor === 'string' && Number.isFinite(Date.parse(correction.at)), 'receipt_correction_reason');
            check(typeof correction.correctionAttempt === 'string' && correction.correctionAttempt.length && !attempts.has(correction.correctionAttempt), 'receipt_correction_capture');
            attempts.add(correction.correctionAttempt);
            check(all('audit').some(a => a.action === 'receipt-correction' && a.receipt === correction.id && a.originalReceipt === original.id
                && a.correctedQ === correction.correctedQ && a.reason === correction.reason), 'receipt_correction_audit');
            before = correction.correctedQ;
        }
    }
    for (const correction of all('receipt').filter(r => r.correctionOf)) {
        const original = get('receipt', correction.correctionOf);
        check(original.event === 'receive' && !original.correctionOf, 'receipt_correction_original');
    }
}

const validLimit = value => Number.isSafeInteger(value) && value >= 0 && value <= 1e12;

function validatePriceVariance(record, invoice, all, get, check, same) {
    const history = record.priceVarianceHistory, order = get('order', invoice.order);
    const varianceMinor = invoice.allocations.filter(line => !order.lines.find(source => source.id === line.line)?.service)
        .reduce((sum, line) => sum + Math.abs(line.amountMinor - line.orderedMinor), 0);
    check(Array.isArray(history) && history.length > 0 && varianceMinor > 0, 'invoice_variance_history');
    for (const [index, event] of history.entries()) {
        check(event.priceVarianceVersion === index + 1 && event.currency === invoice.currency && event.varianceMinor === varianceMinor
            && validLimit(event.limitMinor) && Number.isSafeInteger(event.limitVersion) && event.limitVersion >= 0
            && (event.limitVersion > 0 || event.limitMinor === 0) && /^[0-9a-f]{64}$/.test(event.contextVersion)
            && typeof event.actor === 'string' && Number.isSafeInteger(event.operatorVersion)
            && typeof event.reason === 'string' && event.reason.trim() && Number.isFinite(Date.parse(event.at)), 'invoice_variance_decision');
        check(all('audit').some(a => a.action === 'accept-invoice-price-variance' && a.record === invoice.id
            && Object.keys(event).every(key => same(a[key], event[key]))), 'invoice_variance_audit');
        if (event.stage === 'first') {
            check(event.varianceMinor > event.limitMinor, 'invoice_variance_threshold');
            continue;
        }
        const first = history[index - 1];
        check(event.stage === 'single' && event.varianceMinor <= event.limitMinor
            || event.stage === 'second' && event.varianceMinor > event.limitMinor && first?.stage === 'first'
                && first.actor !== event.actor && first.contextVersion === event.contextVersion
                && first.limitMinor === event.limitMinor && first.limitVersion === event.limitVersion, 'invoice_variance_independence');
        const payable = get('payable', invoice.id);
        check(index === history.length - 1 && payable.approvedAt && payable.approvedBy === event.actor
            && payable.approvalReason === event.reason, 'invoice_variance_payable');
    }
}
