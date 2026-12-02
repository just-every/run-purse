import type { Bindings } from '../auth.server';
import { currency } from './admin';
import { moneyInput } from './money';
import { invoiceReadingText } from './invoice-reading-values';
import { nativeDepositInvoice } from './deposit-position';
import { operationalOrder } from './adoption-position';
import { confirmedInvoiceSource, openInvoiceFlags } from './invoice-status';
import { all, audit, date, get, put, requireThat, text, type Actor, type Data, type State } from './types';
import { discrepancies } from './orders';
import { paymentTerms, termDates } from './payment-terms';
import { allowed, requirePermission } from './access';
import { invoiceMatchEvidence, invoiceMatchSettings, saveInvoiceMatchPolicy } from './invoice-match-policy';
import { receiptMatch } from './receipt-routing';

function payableEvidenceHold(s: State, invoice: Data, order: Data) {
    if (nativeDepositInvoice(invoice)) return 'Deposit bill terms and approval require the current exact-term owner rule and confirmed original';
    if (!operationalOrder(s, order) || invoice.imported && !invoice.adoptedVia) return 'Native or explicitly adopted invoice evidence required';
    if ((invoice.imported || invoice.supplierSubmission) && invoice.sourceConfirmation !== 'confirmed') return 'Confirm the private invoice original through a source-bound invoice reading before new cash-planning terms or approval';
}

export function payableApprovalHold(s: State, invoice: Data, payable: Data | undefined, rows: Data[], acceptPrice = false) {
    return payableEvidenceHold(s, invoice, get(s, 'order', invoice.order))
        ?? (payable?.approvedAt ? 'Approved cash-planning terms are immutable' : undefined)
        ?? (!payable ? 'Record invoice date and payment terms first' : undefined)
        ?? (invoice.disputed ? 'Resolve the invoice dispute before cash-planning approval' : undefined)
        ?? (openInvoiceFlags(invoice).length ? 'Resolve invoice risk flags before cash-planning approval' : undefined)
        ?? (invoice.exception || rows.some(d => (!acceptPrice && d.priceMismatch) || d.quantityMismatch || d.receiptShortfall || d.closedBalance || d.exception)
            ? 'Resolve invoice discrepancies before cash-planning approval' : undefined);
}

export function recordPayableApproval(s: State, a: Actor, invoice: Data, payable: Data, reason: string) {
    return recordApproval(s, a, 'approve-payable', invoice, payable, reason);
}

const automaticApprover = 'automatic-po-match';

function approveMatchedPayable(s: State, a: Actor, invoice: Data, receipt?: string) {
    const policy = invoiceMatchSettings(s);
    if (!policy.enabled || invoice.nonPo) return;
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

export async function payables(s: State, a: Actor, op: string, b: Data, env?: Bindings): Promise<Data | undefined> {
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
    if (op === 'non-po-policy') return saveNonPoPolicy(s, a, b, env);
    if (op === 'approve-non-po') return approveNonPoBill(s, a, b);
    if (op === 'reassign-non-po') return reassignNonPoBill(s, a, b, env);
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
    const invoice = get(s, 'invoice', b.invoice), old = s.get('payable:' + invoice.id)?.value;
    requirePermission(s, a, permission, invoice);
    requireThat(!invoice.nonPo, 'Non-PO bill terms come from the reviewed original and require the assigned approver', 409);
    const order = get(s, 'order', invoice.order);
    const evidenceHold = payableEvidenceHold(s, invoice, order);
    requireThat(!evidenceHold, evidenceHold!, 409);
    requireThat(b.version === (old?.version ?? 0), 'Payable changed; reload', 409);
    requireThat(!old?.approvedAt, 'Approved cash-planning terms are immutable', 409);
    if (op === 'payable-terms') {
        if (invoice.imported || invoice.supplierSubmission) requireThat(b.invoiceDate === invoice.invoiceDate, 'Use the confirmed source invoice date for imported bill terms', 409);
        const entry = { ...termDates(b.invoiceDate, b.term), reason: text(b.reason, 'Terms evidence'), actor: a.id, at: new Date().toISOString(), version: (old?.version ?? 0) + 1 };
        put(s, 'payable', invoice.id, { invoice: invoice.id, ...entry, history: [...(old?.history ?? []), entry] });
        audit(s, a, op, invoice.id, entry);
    } else {
        const hold = payableApprovalHold(s, invoice, old, discrepancies(s, invoice.id, true));
        requireThat(!hold, hold!, 409);
        recordPayableApproval(s, a, invoice, old!, text(b.reason, 'Approval reason'));
    }
    return get(s, 'payable', invoice.id);
}

function recordApproval(s: State, a: Actor, op: string, invoice: Data, payable: Data, reason: string) {
    const entry: Data = { ...payable, version: payable.version + 1, approvedAt: new Date().toISOString(), approvedBy: a.id,
        approvalReason: reason, approvedMinor: invoice.totalMinor };
    put(s, 'payable', invoice.id, entry);
    audit(s, a, op, invoice.id, { version: entry.version, reason, term: entry.term, dueDate: entry.dueDate, approvedMinor: entry.approvedMinor });
    return entry;
}

async function saveNonPoPolicy(s: State, a: Actor, input: Data, env?: Bindings) {
    requireThat(a.owner && !a.agent, 'Current native owner required', 403);
    requireThat(env, 'Native approval policy requires the installation runtime', 503);
    const code = text(input.currency, 'Currency', 3);
    currency(s, code);
    const previous = s.get('nonPoPolicy:' + code)?.value;
    requireThat(input.version === (previous?.version ?? 0), 'Invoice approval policy changed; reload', 409);
    const thresholdMinor = moneyInput(input, 'threshold', 'thresholdMinor', 'Non-PO approval threshold');
    async function assignee(value: unknown) {
        const email = text(value, 'Approver email', 254).toLowerCase();
        const operator = await env!.DB.prepare("SELECT id,role,version FROM oa_operators WHERE lower(email)=? AND status='active'").bind(email).first<{ id: string; role: string; version: number }>();
        requireThat(operator && allowed(s, { ...a, id: operator.id, email, owner: operator.role === 'owner' }, 'request.approve'), 'Choose a current native approver', 409);
        return { actor: operator.id, email, operatorVersion: operator.version };
    }
    const [within, above] = await Promise.all([assignee(input.within), assignee(input.above)]);
    const entry = { currency: code, version: (previous?.version ?? 0) + 1, thresholdMinor, within, above, actor: a.id, at: new Date().toISOString() };
    put(s, 'nonPoPolicy', code, entry);
    audit(s, a, 'non-po-policy', code, entry);
    return get(s, 'nonPoPolicy', code);
}

export async function routeNonPoBill(s: State, a: Actor, scope: Data, currency: string, amountMinor: number, env?: Bindings) {
    const policy = s.get('nonPoPolicy:' + currency)?.value;
    requireThat(policy, 'Ask the owner to configure non-PO bill approval for ' + currency, 409);
    const band = amountMinor > policy.thresholdMinor ? 'above' : 'within';
    const assigned = await currentNonPoAssignee(s, a, scope, policy[band], a.id, env);
    return { ...assigned, band, thresholdMinor: policy.thresholdMinor, policyVersion: policy.version };
}

async function currentNonPoAssignee(s: State, a: Actor, scope: Data, assigned: Data, confirmer: string, env?: Bindings) {
    requireThat(env, 'Native non-PO approval requires the installation runtime', 503);
    const operator = await env.DB.prepare("SELECT role,version FROM oa_operators WHERE id=? AND lower(email)=? AND status='active'").bind(assigned.actor, assigned.email).first<{ role: string; version: number }>();
    requireThat(operator && assigned.actor !== confirmer && allowed(s, { ...a, id: assigned.actor, email: assigned.email, owner: operator.role === 'owner' }, 'request.approve', scope),
        'The selected threshold needs an independent current approver with access to this coding', 409);
    return { actor: assigned.actor, email: assigned.email, operatorVersion: operator.version };
}

async function reassignNonPoBill(s: State, a: Actor, input: Data, env?: Bindings) {
    requireThat(a.owner && !a.agent, 'Current native owner required', 403);
    const invoice = get(s, 'invoice', input.invoice);
    requireThat(invoice.nonPo && !get(s, 'payable', invoice.id).approvedAt, 'Choose an unapproved non-PO bill', 409);
    const prior = invoice.nonPoApproval, version = prior.version ?? 1;
    requireThat(input.routeVersion === version, 'Bill assignment changed; reload', 409);
    const policy = s.get('nonPoPolicy:' + invoice.currency)?.value;
    requireThat(policy, 'Configure a current approval threshold for ' + invoice.currency, 409);
    const assignee = await currentNonPoAssignee(s, a, invoice, policy[prior.band], invoice.confirmedBy, env);
    requireThat(assignee.actor !== prior.actor || assignee.email !== prior.email, 'The current policy already names this approver for the bill', 409);
    const next = { ...prior, ...assignee, version: version + 1 };
    const reason = invoiceReadingText(input.reason, 'Reassignment reason');
    put(s, 'invoice', invoice.id, { ...invoice, nonPoApproval: next });
    audit(s, a, 'reassign-non-po', invoice.id, { previous: prior, assignment: next, policyVersion: policy.version, reason });
    return next;
}

export function recordNonPoTerms(s: State, a: Actor, invoice: Data, reading: Data, reason: string) {
    const dates = termDates(invoice.invoiceDate, reading.terms.value);
    requireThat(reading.dueDate.value === null || reading.dueDate.value === dates.dueDate, 'Document due date must agree with the reviewed payment terms');
    const entry = { ...dates, reason, actor: a.id, at: new Date().toISOString(), version: 1 };
    put(s, 'payable', invoice.id, { invoice: invoice.id, ...entry, history: [entry] });
    audit(s, a, 'payable-terms', invoice.id, entry);
}

function assignedNonPoApprover(s: State, a: Actor, invoice: Data) {
    return invoice.nonPo === true && !a.agent && invoice.nonPoApproval.actor === a.id
        && invoice.nonPoApproval.email === a.email.toLowerCase() && invoice.confirmedBy !== a.id
        && allowed(s, a, 'request.approve', invoice);
}

function nonPoHeld(s: State, invoice: Data) {
    return invoice.disputed || openInvoiceFlags(invoice).length > 0 || !confirmedInvoiceSource(s, invoice);
}

export function nonPoApprovalTasks(s: State, a: Actor) {
    return all(s, 'invoice').filter(invoice => assignedNonPoApprover(s, a, invoice)).flatMap(invoice => {
        const payable = s.get('payable:' + invoice.id)?.value;
        if (!payable || payable.approvedAt) return [];
        const { id, reference, currency, totalMinor, costCentre, location, project, allocations } = invoice;
        return [{ id, reference, currency, totalMinor, costCentre, location, project,
            supplier: get(s, 'supplier', invoice.supplier).name, version: payable.version, term: payable.term, dueDate: payable.dueDate,
            routeVersion: invoice.nonPoApproval.version ?? 1,
            discountDate: payable.discountDate, held: Boolean(nonPoHeld(s, invoice)),
            coding: allocations.map(({ description, glAccount, class: lineClass, amountMinor }: Data) => ({ description, glAccount, class: lineClass, amountMinor })) }];
    });
}

function approveNonPoBill(s: State, a: Actor, input: Data) {
    requirePermission(s, a, 'request.approve');
    const invoice = get(s, 'invoice', input.invoice);
    requireThat(assignedNonPoApprover(s, a, invoice), 'Only the assigned, in-scope non-PO bill approver can approve', 403);
    const payable = get(s, 'payable', invoice.id);
    requireThat(input.version === payable.version && (input.routeVersion ?? 1) === (invoice.nonPoApproval.version ?? 1) && !payable.approvedAt,
        'Bill approval changed; reload', 409);
    requireThat(!nonPoHeld(s, invoice), 'Resolve invoice risk or dispute holds and confirm the private original before approval', 409);
    const approved = recordApproval(s, a, 'approve-non-po', invoice, payable, invoiceReadingText(input.reason, 'Approval reason'));
    return { invoice: invoice.id, approvedAt: approved.approvedAt, version: approved.version };
}
