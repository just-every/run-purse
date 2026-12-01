import { agentErasureAction, ErasureAgentFault } from './erasure-refusal';
import { canReadBenchmarkQuote } from './access-records';
import { requireAgentPolicies, purchaseTypes } from './agent-governance';
import { comparablePriceLine, quoteMatchesRequestLine } from './price-benchmark';
import { entityId } from './entities';
import { rejectProtectedInput } from './protected-input';
import { cleanupProtectedContext, executablePreparationAction, preparationActions } from './protected-context';
import { recordScope } from './documents';
import { all, allowed, audit, get, put, requirePermission, requireThat, text, uid, type Actor, type Data, type State, roles } from './types';
const workflows = { intake: ['need', 'supplied evidence', 'supplier', 'quantity', 'project', 'need date'], rfq: ['nominated suppliers', 'scope', 'response deadline', 'supplied offers'], renewal: ['agreement', 'usage evidence', 'notice date', 'keep/change/cancel options'], exception: ['PO', 'receipt or invoice evidence', 'correction or escalation'], negotiation: ['known counterparty', 'owner price bounds', 'owner term bounds', 'nonbinding draft'] };

type PriceSource = {
    kind: 'order' | 'quote';
    id: string;
    version: string;
    revision: number;
    request: string;
    line: string;
    currency: string;
    unitMinor: number;
    quantity: string;
    at: string;
    number?: string;
};

function benchmarkPrice(s: State, a: Actor, input: Data) {
    requirePermission(s, a, 'procurement.manage');
    rejectProtectedInput(input);
    const request = get(s, 'request', text(input.request, 'Request', 200));
    requirePermission(s, a, 'procurement.manage', request);
    requirePermission(s, a, 'request.read', request);
    requireThat(input.revision === request.revision, 'Stale request revision', 409);
    const lineId = text(input.line, 'Request line', 200), quoteLineId = text(input.quoteLine, 'Quote line', 200);
    const matchingLines = request.lines.filter((row: Data) => row.id === lineId);
    const quote = s.get('quote:' + text(input.quote, 'Quote', 200))?.value;
    requireThat(quote?.request === request.id && quote && canReadBenchmarkQuote(s, a, quote), 'Quote outside this request or your scope', 404);
    requireThat(quote.revision === request.revision, 'Quote belongs to an earlier request revision', 409);
    const matchingQuotedLines = quote.lines.filter((row: Data) => row.id === quoteLineId);
    requireThat(matchingLines.length === 1 && matchingQuotedLines.length === 1, 'Choose an unambiguous request line and quote line');
    const [line] = matchingLines, [quoted] = matchingQuotedLines;
    requireThat(Number.isSafeInteger(quoted.unitMinor) && quoted.unitMinor >= 0 && quoteMatchesRequestLine(request, line, quote, quoted),
        'Choose a quotation for this request line');
    const policies = requireAgentPolicies(s, 'AGENT-009', purchaseTypes(request));

    const reference = (kind: string, id: string) => ({ kind, id, version: s.get(kind + ':' + id)!.revision });
    const cite = (kind: PriceSource['kind'], record: Data, item: Data): PriceSource => ({
        ...reference(kind, record.id), kind, request: record.request, revision: record.revision, line: item.id,
        currency: record.currency, unitMinor: item.unitMinor, quantity: item.quantity,
        at: kind === 'order' ? record.issuedAt : record.at,
        ...(kind === 'order' ? { number: record.number } : {}),
    });
    const quotes = all(s, 'quote').filter(row => canReadBenchmarkQuote(s, a, row));
    const latestRfqQuotes = new Map<string, Data>();
    const rfqSupplier = (row: Data) => JSON.stringify([row.rfq, row.supplier]);
    for (const row of quotes.filter(row => row.rfq)) {
        const key = rfqSupplier(row);
        if (!latestRfqQuotes.has(key) || latestRfqQuotes.get(key)!.sequence < row.sequence) latestRfqQuotes.set(key, row);
    }
    const comparable = (kind: PriceSource['kind'], record: Data) => {
        const lines: Data[] = record.lines;
        const ids = new Set<string>(), duplicates = new Set<string>();
        for (const item of lines) {
            if (ids.has(item.id)) duplicates.add(item.id);
            ids.add(item.id);
        }
        return lines.filter(item => typeof item.id === 'string' && item.id && !duplicates.has(item.id) && !item.service
            && Number.isSafeInteger(item.unitMinor) && item.unitMinor >= 0 && comparablePriceLine(quoted, item, quote.supplier === record.supplier))
            .filter(item => kind !== 'quote' || record.request !== request.id || record.revision !== request.revision
                || quoteMatchesRequestLine(request, line, record, item))
            .map(item => cite(kind, record, item));
    };
    const alternatives = [
        ...all(s, 'order').filter(row => row.request !== request.id && entityId(row) === 'main' && row.currency === quote.currency
            && row.issuedAt && ['issued', 'closed'].includes(row.status)
            && !row.imported && !row.cancellation && !row.poDetails?.blanket && allowed(s, a, 'po.read', row))
            .flatMap(row => comparable('order', row)),
        ...quotes.filter(row => row.id !== quote.id && row.currency === quote.currency
            && (!row.rfq || latestRfqQuotes.get(rfqSupplier(row))?.id === row.id))
            .flatMap(row => comparable('quote', row)),
    ].sort((left, right) => left.unitMinor - right.unitMinor || left.id.localeCompare(right.id) || left.line.localeCompare(right.line));
    const baseline = cite('quote', quote, quoted), target = alternatives.find(source => source.unitMinor < baseline.unitMinor);
    const sources = [baseline, ...alternatives];
    const references = [reference('request', request.id), reference('revision', request.id + ':' + request.revision),
        ...policies.map(policy => reference('agentPolicy', policy.id)),
        ...new Map(sources.map(({ kind, id, version }) => [kind + ':' + id, { kind, id, version }])).values()];
    const price = (amount: number) => quote.currency + ' ' + (amount / 100).toFixed(2);
    const citation = (source: PriceSource) => `${source.kind === 'order' ? 'PO ' + source.number : 'quote ' + source.id}, revision ${source.revision}, line ${source.line}`;
    const draft = target
        ? `Ask whether the supplier can match ${price(target.unitMinor)} per unit (${citation(target)}). The selected quote is ${price(baseline.unitMinor)} per unit (${citation(baseline)}). Confirm quantity, freight, tax and terms before negotiating.`
        : `The selected quote is ${price(baseline.unitMinor)} per unit (${citation(baseline)}). No lower comparable unit price was found. Ask the supplier to confirm any volume discounts and commercial terms.`;
    const id = uid(), run = {
        id, agent: 'AGENT-009', workflow: 'price-benchmark', actor: a.id, version: 1, request: request.id,
        revision: request.revision, at: new Date().toISOString(), mode: 'deterministic v1', model: 'none', provider: 'none',
        inputs: { line: line.id, quote: quote.id, quoteLine: quoted.id,
            governance: policies.map(({ id, version, purchaseType }) => ({ id, version, purchaseType })) },
        references, sources, draft, messages: [], proposals: [],
        brief: { currency: quote.currency, quotedUnitMinor: baseline.unitMinor, targetUnitMinor: target?.unitMinor ?? null,
            targetSource: target ? { kind: target.kind, id: target.id, line: target.line } : null, binding: false },
        outcomes: [{ status: target ? 'target-drafted' : 'no-lower-evidence' }],
    };
    put(s, 'agentRun', id, run);
    audit(s, a, 'price-benchmark-run', id);
    return run;
}

export function preparation(s: State, a: Actor, op: string, b: Data): Data | undefined {
    if (op === 'price-benchmark-run') return benchmarkPrice(s, a, b);
    if (op === 'protected-context-cleanup') return cleanupProtectedContext(s, a, b);
    if (['prepare', 'edit-preparation', 'propose-action'].includes(op)) { requireThat(roles(s,a).length, 'Active business capability required', 403); rejectProtectedInput(b); }
    if (op === 'prepare') {
        requireThat(roles(s,a).length,'Active business capability required',403);
        requireThat(Object.hasOwn(workflows, b.workflow), 'Unknown preparation workflow');
        const refs = (b.references ?? []).map((ref: Data) => { requireThat(['request', 'supplier', 'order', 'invoice', 'attachment'].includes(ref.kind), 'Unsupported source record'); const row = get(s, ref.kind, ref.id); recordScope(s, a, ref.kind, row); return { kind: ref.kind, id: ref.id, version: s.get(`${ref.kind}:${ref.id}`)!.revision }; });
        const fields = b.fields ?? {};
        const requirements = workflows[b.workflow as keyof typeof workflows];
        const missing = requirements.filter(k => !fields[k]);
        const draft = text(b.draft, 'Editable human preparation draft', 20000);
        const id = uid();
        put(s, 'agentRun', id, { workflow: b.workflow, actor: a.id, mode: 'human-preparation', model: null, references: refs, fields, missing, draft, version: 1, at: new Date().toISOString(), actions: [] });
        audit(s, a, op, id);
        return get(s, 'agentRun', id);
    }
    if (op === 'edit-preparation') {
        requireThat(roles(s,a).length,'Active business capability required',403);
        const run = get(s, 'agentRun', b.id);
        requireThat(run.mode === 'human-preparation','Generated reports are immutable; prepare a new report for changed evidence',409);
        requireThat(a.owner || run.actor === a.id, 'Preparation outside your scope', 403);
        rejectProtectedInput(run);
        requireThat(run.version === b.version, 'Preparation changed', 409);
        put(s, 'agentRun', run.id, { ...run, draft: text(b.draft, 'Draft', 20000), version: run.version + 1 });
        audit(s, a, op, run.id);
        return get(s, 'agentRun', run.id);
    }
    if (op === 'propose-action') {
        requireThat(roles(s,a).length,'Active business capability required',403);
        const run = get(s, 'agentRun', b.run);
        requireThat(run.mode === 'human-preparation','Generated reports use their own source-bound review doors',409);
        requireThat(run.actor === a.id || a.owner, 'Preparation outside your scope', 403);
        rejectProtectedInput(run);
        if (agentErasureAction(b.action)) throw new ErasureAgentFault();
        requireThat(preparationActions.includes(b.action), 'Unsupported action');
        requireThat(b.input && typeof b.input === 'object', 'Action input required');
        const id = uid();
        put(s, 'proposedAction', id, { run: run.id, runVersion: run.version, actor: a.id, action: b.action, input: b.input, status: 'proposed', references: run.references });
        audit(s, a, op, id);
        return get(s, 'proposedAction', id);
    }
}
export function actionInput(s: State, a: Actor, b: Data) {
    const p = get(s, 'proposedAction', b.id), run = get(s, 'agentRun', p.run);
    requireThat(a.owner || p.actor === a.id, 'Action outside your scope', 403);
    rejectProtectedInput(p); rejectProtectedInput(run);
    requireThat(run.protectedContextCleanup?.authorityInvalidated !== true, 'Historical report quarantined after protected context removal', 409);
    requireThat(executablePreparationAction(p.action), 'Protected or unsupported historical action target is unavailable', 403);
    requireThat(p.status === 'proposed' && p.runVersion === run.version, 'Action or input version stale', 409);
    requireThat(p.references.every((r: Data) => s.get(`${r.kind}:${r.id}`)?.revision === r.version), 'Source records changed', 409);
    return p;
}
