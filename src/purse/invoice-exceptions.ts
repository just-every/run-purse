import { invoiceExceptionAgentContext } from './invoice-exception-agent';
import { exceptionOrder, mayReadInvoiceException } from './invoice-exception-access';
import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { type Bindings } from '../auth.server';
import { allowed } from './access';
import { moneyInput } from './money';
import { discrepancies, hasMatchingException, linePosition } from './orders';
import { payableApprovalHold, recordPayableApproval } from './payables';
import { mayReceive, receiptVersion, receiptMatchingStatus } from './receipt-routing';
import { actor, load, readFence } from './store';
import { all, audit, get, put, requireThat, text, type Actor, type Data, type State } from './types';

/** Keep the first occurrence even after receiving clears and later reopens it. */
export function synchronizeInvoiceExceptions(s: State, detectedAt?: string) {
    for (const row of discrepancies(s).filter(hasMatchingException)) {
        if (s.has('invoiceException:' + row.invoiceId)) continue;
        const invoice = get(s, 'invoice', row.invoiceId);
        put(s, 'invoiceException', invoice.id, { invoice: invoice.id, order: invoice.order,
            openedAt: detectedAt ?? invoice.at ?? null, ageBasis: detectedAt ? 'Exception detected' : 'Invoice capture; earlier exception onset unavailable', version: 0, history: [] });
    }
}
function responsible(s: State, a: Actor, order: Data) {
    const request = get(s, 'request', order.request);
    return allowed(s, a, 'po.read', order) && (allowed(s, a, 'procurement.manage', order)
        || mayReceive(s, a, order) || request.requester === a.id && allowed(s, a, 'request.read', request));
}
async function directory(env: Bindings, s: State) {
    const rows = (await env.DB.prepare("SELECT id,email,display_name,role,version FROM oa_operators WHERE status='active'").all<Data>()).results;
    return rows.flatMap(o => {
        const member = all(s, 'member').find(m => m.active && m.email.toLowerCase() === o.email.toLowerCase());
        if (o.role !== 'owner' && !member) return [];
        return [{ id: o.id, email: o.email, name: member?.name ?? o.display_name,
            version: o.version, owner: o.role === 'owner', session: '', dev: false } as Actor & { name: string }];
    });
}
function sourceVersion(s: State, record: Data) {
    const order = exceptionOrder(s, record);
    return [record.version, s.get('invoice:' + record.invoice)?.revision,
        receiptVersion(s, order)].join(':');
}

function varianceLimit(s: State, currency: string): { limitMinor: number; version: number } {
    return s.get('business:main')?.value.invoiceVarianceLimits?.[currency] ?? { limitMinor: 0, version: 0 };
}

function mayAcceptVariance(s: State, a: Actor, record: Data, invoice: Data, order: Data) {
    return mayReadInvoiceException(s, a, record) && allowed(s, a, 'invoice.review', invoice)
        && allowed(s, a, 'invoice.review', order) && allowed(s, a, 'payable.approve', invoice)
        && allowed(s, a, 'payable.approve', order);
}

function priceVarianceReview(s: State, a: Actor, record: Data, invoice: Data, order: Data, rows: Data[], members: Actor[]) {
    const prices = rows.filter(row => row.priceMismatch);
    if (!prices.length) return;
    const varianceMinor = prices.reduce((sum, row) => sum + Math.abs(row.invoiceMinor - row.expectedMinor), 0);
    const { limitMinor, version: limitVersion } = varianceLimit(s, invoice.currency);
    const history: Data[] = record.priceVarianceHistory ?? [];
    const last = history.at(-1);
    const payable = s.get('payable:' + invoice.id)?.value;
    const context = createHash('sha256').update(JSON.stringify([
        s.get('invoice:' + invoice.id)?.revision, order.id, receiptVersion(s, order), rows, payable?.version, limitVersion,
    ])).digest('hex');
    const first = last?.stage === 'first' && last.contextVersion === context
        ? members.find(member => member.id === last.actor && member.version === last.operatorVersion
            && mayAcceptVariance(s, member, record, invoice, order))
        : undefined;
    const accepted = prices.every(row => row.priceAccepted);
    const stage = first ? 'second' : varianceMinor > limitMinor ? 'first' : 'single';
    const permitted = !a.agent && mayAcceptVariance(s, a, record, invoice, order);
    const hold = permitted && !accepted ? payableApprovalHold(s, invoice, payable, rows, true) : undefined;
    return {
        currency: invoice.currency, varianceMinor, limitMinor, limitVersion, history, accepted, stage,
        contextVersion: context, version: history.length, awaitingSecond: Boolean(first),
        needsFreshReview: last?.stage === 'first' && !first,
        payable, permitted, hold,
        mayAccept: permitted && !accepted && !hold && first?.id !== a.id,
        selfApproval: first?.id === a.id,
    };
}

export async function invoiceExceptionQueue(s: State, a: Actor, env: Bindings) {
    synchronizeInvoiceExceptions(s);
    const members = await directory(env, s), rows = discrepancies(s);
    return all(s, 'invoiceException').filter(record => mayReadInvoiceException(s, a, record)).map((record): Data => {
        const invoice = get(s, 'invoice', record.invoice), order = exceptionOrder(s, record);
        const context = rows.filter(d => d.invoiceId === invoice.id), open = context.some(hasMatchingException);
        const review = priceVarianceReview(s, a, record, invoice, order, context, members);
        const priceVariance = review && {
            currency: review.currency, varianceMinor: review.varianceMinor, limitMinor: review.limitMinor,
            accepted: review.accepted, cashHeld: review.accepted && (open || Boolean(invoice.disputed)),
            awaitingSecond: review.awaitingSecond, needsFreshReview: review.needsFreshReview,
            history: review.history.map(({ stage, actor, reason, at, varianceMinor, limitMinor }) => ({
                stage, approver: members.find(member => member.id === actor)?.name ?? 'Unavailable member', reason, at, varianceMinor, limitMinor,
            })),
            mayAccept: review.mayAccept, hold: review.hold,
            ...(review.permitted && review.payable ? { dueDate: review.payable.dueDate, amountMinor: invoice.totalMinor } : {}),
            ...(review.mayAccept ? { stage: review.stage, version: review.version, contextVersion: review.contextVersion } : {}),
        };
        const candidates = members.filter(member => responsible(s, member, order));
        const assigned = candidates.find(member => member.id === record.assignee && member.version === record.assigneeVersion);
        const { priceVarianceHistory, ...assignment } = record;
        return { ...assignment, reference: invoice.reference, number: order.number, currentOrder: order.id,
            status: open ? 'open' : 'clear', sourceVersion: sourceVersion(s, record), priceVariance,
            agent: invoiceExceptionAgentContext(s, a, record.id),
            assigneeName: assigned?.name ?? (record.assignee ? 'Unavailable assignee; reassign' : 'Unassigned'),
            assigneeCurrent: Boolean(assigned), mayAssign: open && allowed(s, a, 'invoice.review', invoice) && allowed(s, a, 'invoice.review', order),
            candidates: allowed(s, a, 'invoice.review', invoice) && allowed(s, a, 'invoice.review', order) ? candidates.map(m => ({ id: m.id, name: m.name })) : [],
            context: context.map(d => ({ ...d, orderedQuantity: order.lines.find((l: Data) => l.id === d.lineId)?.quantity,
                acceptedQuantity: linePosition(s, order.id, order.lines.find((l: Data) => l.id === d.lineId)).accepted / 1000,
                invoiceQuantity: invoice.allocations.find((l: Data) => l.line === d.lineId)?.quantity })) };
    }).sort((x, y) => (x.openedAt ?? '').localeCompare(y.openedAt ?? '') || x.id.localeCompare(y.id));
}
/** Assignment routes work, not invoice content. Deduplicate at the PO boundary
 * so a receiving task exposes neither hidden invoice identity nor counts. */
export function assignedExceptionTasks(s: State, a: Actor) {
    const openInvoices = new Set(discrepancies(s).filter(hasMatchingException).map(d => d.invoiceId));
    const tasks = new Map<string, Data>();
    for (const record of all(s, 'invoiceException')) {
        if (!openInvoices.has(record.invoice) || record.assignee !== a.id || record.assigneeVersion !== a.version) continue;
        const order = exceptionOrder(s, record);
        if (!responsible(s, a, order) || mayReadInvoiceException(s, a, record)) continue;
        tasks.set(order.id, { order: order.id, number: order.number,
            ...(mayReceive(s, a, order) ? { matchingStatus: receiptMatchingStatus(s, order) } : {}) });
    }
    return [...tasks.values()];
}

export async function invoiceExceptions(s: State, a: Actor, op: string, b: Data, env?: Bindings): Promise<Data | undefined> {
    if (op === 'invoice-variance-limit') {
        requireThat(a.owner && !a.agent, 'Current native owner required', 403);
        const business = get(s, 'business', 'main'), currency = text(b.currency, 'Currency', 3);
        requireThat(business.currencies.includes(currency), 'Choose an enabled business currency');
        const limit = varianceLimit(s, currency);
        requireThat(b.version === limit.version, 'Price variance limit changed; reload', 409);
        const entry = { limitMinor: moneyInput(b, 'limitAmount', 'limitMinor', 'Price variance limit'), version: limit.version + 1 };
        put(s, 'business', business.id, { ...business, invoiceVarianceLimits: { ...business.invoiceVarianceLimits, [currency]: entry } });
        audit(s, a, op, business.id, { currency, ...entry });
        return { currency, ...entry };
    }
    if (!['assign-invoice-exception', 'accept-invoice-price-variance'].includes(op)) return;
    requireThat(env, 'Native exception storage required', 409);
    synchronizeInvoiceExceptions(s);
    const record = get(s, 'invoiceException', text(b.id, 'Exception', 200)), invoice = get(s, 'invoice', record.invoice);
    requireThat(mayReadInvoiceException(s, a, record) && allowed(s, a, 'invoice.review', invoice), 'Invoice review scope required', 403);
    const order = exceptionOrder(s, record);
    requireThat(allowed(s, a, 'invoice.review', order), 'Current receiving context outside invoice review scope', 403);
    if (op === 'accept-invoice-price-variance') {
        requireThat(!a.agent && mayAcceptVariance(s, a, record, invoice, order), 'Current AP approval scope required', 403);
        const rows = discrepancies(s).filter(row => row.invoiceId === invoice.id);
        const review = priceVarianceReview(s, a, record, invoice, order, rows, await directory(env, s));
        requireThat(review && !review.accepted, 'An unresolved invoice price variance is required', 409);
        requireThat(!review.hold, review.hold!, 409);
        requireThat(!review.selfApproval, 'A different AP approver must approve this variance', 403);
        requireThat(b.version === review.version && b.contextVersion === review.contextVersion && b.stage === review.stage,
            'Price variance review changed; reload before accepting', 409);
        const event = {
            priceVarianceVersion: review.version + 1, stage: review.stage, contextVersion: review.contextVersion,
            currency: review.currency, varianceMinor: review.varianceMinor, limitMinor: review.limitMinor, limitVersion: review.limitVersion,
            reason: text(b.reason, 'Price variance reason'), actor: a.id, operatorVersion: a.version, at: new Date().toISOString(),
        };
        put(s, 'invoiceException', record.id, { ...record, priceVarianceHistory: [...review.history, event] });
        audit(s, a, op, invoice.id, { exception: record.id, ...event });
        if (event.stage !== 'first') recordPayableApproval(s, a, invoice, review.payable!, event.reason);
        return { id: record.id, status: event.stage === 'first' ? 'awaiting-second' : 'accepted' };
    }
    requireThat(record.version === b.version && b.sourceVersion === sourceVersion(s, record), 'Exception context changed; reload before assigning', 409);
    requireThat(discrepancies(s).some(d => d.invoiceId === invoice.id && hasMatchingException(d)), 'Matching context is already clear', 409);
    const candidates = await directory(env, s);
    const assignee = candidates.find(member => member.id === b.assignee);
    requireThat(assignee && responsible(s, assignee, order), 'Choose a currently authorized buyer, requester or receiver', 403);
    const event = { version: record.version + 1, assignee: assignee.id, assigneeVersion: assignee.version,
        reason: text(b.reason, 'Assignment reason'), actor: a.id, at: new Date().toISOString() };
    put(s, 'invoiceException', record.id, { ...record, ...event, history: [...record.history, event] });
    audit(s, a, op, invoice.id, { exception: record.id, from: record.assignee ?? null, ...event });
    return { id: record.id, version: event.version, openedAt: record.openedAt };
}

export const invoiceExceptionsApi = new Hono<{ Bindings: Bindings }>();
invoiceExceptionsApi.get('/api/purse/invoice-exceptions', async c => {
    const a = await actor(c.req.raw, c.env), { state, revision } = await load(c.env.DB);
    requireThat(allowed(state, a, 'po.read'), 'Purchase read scope required', 403);
    const queue = await invoiceExceptionQueue(state, a, c.env);
    await readFence(c.env.DB, a, revision);
    return c.json({ queue, tasks: assignedExceptionTasks(state, a) });
});
