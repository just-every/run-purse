import { nativeDepositInvoice } from './deposit-position';
import { operationalOrder } from './adoption-position';
import { openInvoiceFlags } from './invoice-status';
import { all, audit, date, get, put, requireThat, text, type Actor, type Data, type State } from './types';
import { discrepancies } from './orders';
import { paymentTerms, termDates } from './payment-terms';
import { requirePermission } from './access';
import { invoiceMatchEvidence, invoiceMatchSettings, saveInvoiceMatchPolicy } from './invoice-match-policy';
import { receiptMatch } from './receipt-routing';

const automaticApprover = 'automatic-po-match';

function approveMatchedPayable(s: State, a: Actor, invoice: Data, receipt?: string) {
    const policy = invoiceMatchSettings(s);
    if (!policy.enabled) return;
    const order = get(s, 'order', invoice.order), old = s.get('payable:' + invoice.id)?.value;
    if (old?.approvedAt || order.status !== 'issued' || !order.issuedAt || order.amendedBy || invoice.disputed || openInvoiceFlags(invoice).length) return;
    const reading = invoiceMatchEvidence(s, invoice, order);
    if (!reading || receiptMatch(s, invoice) !== 'Ready for matching') return;
    const term = reading.terms.value ?? order.terms;
    if (!paymentTerms.includes(term)) return;
    const dates = termDates(invoice.invoiceDate, term);
    if (reading.dueDate.value !== null && reading.dueDate.value !== dates.dueDate) return;
    if (old && (old.invoiceDate !== dates.invoiceDate || old.term !== term)) return;
    const at = new Date().toISOString();
    const terms = { ...dates, version: 1, at, actor: automaticApprover, reason: 'Terms from confirmed AP invoice or issued PO' };
    const payable = old ?? { invoice: invoice.id, ...terms, history: [terms] };
    const automaticMatch = {
        version: policy.version, priceBps: policy.priceBps, quantityBps: policy.quantityBps,
        reading: reading.id, documentSha256: invoice.document.sha256,
    };
    const approved = {
        ...payable, version: payable.version + 1, approvedAt: at, approvedBy: automaticApprover,
        approvalReason: 'Confirmed AP invoice matched its PO and receipts', approvedMinor: invoice.totalMinor, automaticMatch,
    };
    put(s, 'payable', invoice.id, approved);
    audit(s, a, 'automatic-po-match', invoice.id, { ...automaticMatch, approvedMinor: approved.approvedMinor,
        term: dates.term, dueDate: dates.dueDate, ...(receipt ? { receipt } : {}) });
    return get(s, 'payable', invoice.id);
}

/** Apply the standing rule in the same native state write as confirmation or receiving. */
export function approveMatchedPayables(s: State, a: Actor, op: string, result: Data) {
    if (!invoiceMatchSettings(s).enabled) return;
    if (op === 'invoice-reading-confirm') {
        approveMatchedPayable(s, a, get(s, 'invoice', result.invoice));
    } else if (op === 'receipt' && result.event === 'receive' || op === 'receipt-correction' && result.correctionDelta > 0) {
        for (const invoice of all(s, 'invoice').filter(invoice => invoice.order === result.order)) {
            approveMatchedPayable(s, a, invoice, result.id);
        }
    }
}

export function payables(s: State, a: Actor, op: string, b: Data): Data | undefined {
    if (op === 'invoice-match-policy') return saveInvoiceMatchPolicy(s, a, b);
    if (op === 'invoice-match-evaluate') {
        requireThat(!a.agent, 'Current native approver required', 403);
        requirePermission(s, a, 'payable.approve');
        const invoice = get(s, 'invoice', b.invoice);
        requirePermission(s, a, 'payable.approve', invoice);
        requirePermission(s, a, 'invoice.read', invoice);
        requireThat(b.reading && b.reading === invoice.confirmedReading, 'Review the current confirmed invoice reading', 409);
        const approved = approveMatchedPayable(s, a, invoice);
        requireThat(approved, 'Current automatic policy, reconciled terms and a match without holds required', 409);
        return approved;
    }
    if (!['payable-terms', 'approve-payable', 'cash-expectation'].includes(op)) return;
    const permission = op === 'approve-payable' ? 'payable.approve' : 'payable.terms';
    requirePermission(s, a, permission);
    if (op === 'cash-expectation') {
        const order = get(s, 'order', b.order), old = s.get('cashExpectation:' + order.id)?.value;
        requirePermission(s, a, permission, order);
        requireThat(operationalOrder(s, order) && ['issued', 'adopted', 'amendment-pending'].includes(order.status), 'Current native issued PO required', 409);
        requireThat(b.version === (old?.version ?? 0), 'Cash expectation changed; reload', 409);
        const entry = { expectedDate: date(b.expectedDate, 'Expected invoice date'), reason: text(b.reason, 'Forecast reason'), actor: a.id, at: new Date().toISOString(), version: (old?.version ?? 0) + 1 };
        put(s, 'cashExpectation', order.id, { order: order.id, ...entry, history: [...(old?.history ?? []), entry] });
        audit(s, a, op, order.id, entry);
        return get(s, 'cashExpectation', order.id);
    }
    const invoice = get(s, 'invoice', b.invoice), order = get(s, 'order', invoice.order), old = s.get('payable:' + invoice.id)?.value;
    requirePermission(s, a, permission, invoice);
    requireThat(!nativeDepositInvoice(invoice), 'Deposit bill terms and approval require the current exact-term owner rule and confirmed original', 409);
    requireThat(operationalOrder(s, order) && (!invoice.imported || invoice.adoptedVia), 'Native or explicitly adopted invoice evidence required', 409);
    if (invoice.imported || invoice.supplierSubmission) requireThat(invoice.sourceConfirmation === 'confirmed', 'Confirm the private invoice original through a source-bound invoice reading before new cash-planning terms or approval', 409);
    requireThat(b.version === (old?.version ?? 0), 'Payable changed; reload', 409);
    requireThat(!old?.approvedAt, 'Approved cash-planning terms are immutable', 409);
    if (op === 'payable-terms') {
        if (invoice.imported || invoice.supplierSubmission) requireThat(b.invoiceDate === invoice.invoiceDate, 'Use the confirmed source invoice date for imported bill terms', 409);
        const entry = { ...termDates(b.invoiceDate, b.term), reason: text(b.reason, 'Terms evidence'), actor: a.id, at: new Date().toISOString(), version: (old?.version ?? 0) + 1 };
        put(s, 'payable', invoice.id, { invoice: invoice.id, ...entry, history: [...(old?.history ?? []), entry] });
        audit(s, a, op, invoice.id, entry);
    } else {
        requireThat(old, 'Record invoice date and payment terms first', 409);
        requireThat(!invoice.disputed, 'Resolve the invoice dispute before cash-planning approval', 409);
        requireThat(!openInvoiceFlags(invoice).length, 'Resolve invoice risk flags before cash-planning approval', 409);
        requireThat(!invoice.exception && !discrepancies(s, invoice.id, true).some(d => d.priceMismatch || d.quantityMismatch || d.receiptShortfall || d.closedBalance || d.exception), 'Resolve invoice discrepancies before cash-planning approval', 409);
        const entry: Data = { ...old, version: old.version + 1, approvedAt: new Date().toISOString(), approvedBy: a.id, approvalReason: text(b.reason, 'Approval reason'), approvedMinor: invoice.totalMinor };
        put(s, 'payable', invoice.id, entry);
        audit(s, a, op, invoice.id, { version: entry.version, reason: entry.approvalReason, term: entry.term, dueDate: entry.dueDate, approvedMinor: entry.approvedMinor });
    }
    return get(s, 'payable', invoice.id);
}
