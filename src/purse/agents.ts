import { agentErasureAction, ErasureAgentFault } from './erasure-refusal';
import { rejectProtectedInput } from './protected-input';
import { cleanupProtectedContext, executablePreparationAction, preparationActions } from './protected-context';
import { recordScope } from './documents';
import { supplier } from './admin';
import { accessGrants } from './access';
import { requireAgentPolicies, purchaseTypes } from './agent-governance';
import { catalogueAllows } from './catalogue-access';
import { currentPrice } from './catalogue';
import { entityId } from './entities';
import { all, allowed, audit, date, Fault, get, put, quantity, requireThat, text, uid, type Actor, type Data, type State, roles } from './types';

export const intakeAgent = 'AGENT-001';
type IntakeSource = { kind: 'catalogue' | 'order' | 'request'; id: string; version: string; line?: string };
const words = (value: string) => (value.toLowerCase().match(/[\p{L}\d]+/gu) ?? []).map(word => word.length > 3 ? word.replace(/s$/, '') : word);
const numberWords = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const nonItems = new Set(['need', 'want', 'buy', 'purchase', 'order', 'please', 'some', 'the', 'our', 'new', 'for', 'with', 'and', ...numberWords.map(word => words(word)[0])]);
const measurementUnits = new Set(['inch', 'inches', 'mm', 'cm', 'gb', 'tb', 'kg', 'hz', 'watt', 'watts']);

function purchasingSupplier(s: State, id: string) {
    try { return supplier(s, id); }
    catch (error) { if (error instanceof Fault) return false; throw error; }
}
function eligibleCatalogue(s: State, a: Actor, item: Data) {
    return item.approved && currentPrice(item) && catalogueAllows(s, a, item) && purchasingSupplier(s, item.supplier);
}
function historicalPurchase(s: State, a: Actor, kind: 'order' | 'request', row: Data) {
    if (entityId(row) !== 'main') return false;
    return kind === 'order'
        ? Boolean(row.issuedAt || ['historical-issued', 'historical-received'].includes(row.status)) && allowed(s, a, 'po.read', row)
        : ['approved', 'historical-approved'].includes(row.status) && allowed(s, a, 'request.read', row);
}
function sourceRef(s: State, kind: IntakeSource['kind'], id: string, line?: string): IntakeSource {
    return { kind, id, version: s.get(kind + ':' + id)!.revision, ...(line ? { line } : {}) };
}

/** Render exact drafting evidence only while its source version and read access still hold. */
export function intakeDraftView(s: State, a: Actor, draft: Data): Data {
    if (!draft.assistance) return draft;
    const sources = (draft.assistance.references as IntakeSource[]).flatMap<Data>(ref => {
        const source = s.get(ref.kind + ':' + ref.id);
        if (!source || source.revision !== ref.version) return [];
        const row = source.value;
        if (ref.kind === 'catalogue') return eligibleCatalogue(s, a, row)
            ? [{ ...ref, label: row.description, sku: row.partNumber, unitMinor: row.unitMinor, currency: row.currency }] : [];
        const line = row.lines.find((item: Data) => item.id === ref.line);
        return line && historicalPurchase(s, a, ref.kind, row)
            ? [{ ...ref, label: ref.kind === 'order' ? row.number : row.title, description: line.description,
                unitMinor: line.unitMinor, currency: row.currency }] : [];
    });
    return { ...draft, assistance: { sources, unavailable: sources.length !== draft.assistance.references.length } };
}

/** Deterministic, native request preparation. The only output is editable fields and provenance. */
export function draftPurchaseNeed(s: State, a: Actor, input: Data) {
    requireThat(a.session && !a.agent, 'A current requester session is required', 403);
    requireThat(accessGrants(s, a).some(grant => grant.permissions.includes('request.create')
        && (!grant.scope.entities || grant.scope.entities.includes('main'))
        && (!grant.roleScope?.entities || grant.roleScope.entities.includes('main'))),
    'Request drafting requires permission to create purchases for the main entity', 403);
    rejectProtectedInput(input);
    requireThat(input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).every(key => ['description', 'quantity'].includes(key)),
        'Supply a purchase description and optional quantity');
    const description = text(input.description, 'Purchase description', 500);
    const business = get(s, 'business', 'main');
    const tokens = words(description);
    const phrase = ' ' + tokens.join(' ') + ' ';
    const terms = new Set(tokens.filter(word => word.length >= 3 && !nonItems.has(word) && /\p{L}/u.test(word)));
    const score = (value: string) => new Set(words(value).filter(word => terms.has(word))).size;
    const item = all(s, 'catalogue').filter(row => business.currencies.includes(row.currency) && eligibleCatalogue(s, a, row))
        .map(row => {
            const sku = words(row.partNumber ?? '').join(' ');
            return { row, score: sku && phrase.includes(' ' + sku + ' ') ? terms.size + 1 : score(row.description) };
        })
        .filter(match => match.score > 0)
        .sort((left, right) => right.score - left.score || left.row.description.localeCompare(right.row.description) || left.row.id.localeCompare(right.row.id))[0]?.row;
    const history = (['order', 'request'] as const).flatMap(kind => all(s, kind)
        .filter(row => historicalPurchase(s, a, kind, row))
        .flatMap(row => {
            const line = row.lines.find((line: Data) => item
                ? row.supplier === item.supplier && (line.catalogue === item.id || line.description === item.description)
                : score(line.description) > 0);
            return line ? [{ kind, row, line }] : [];
        }));
    const orderedRequests = new Set(history.filter(source => source.kind === 'order').map(source => source.row.request));
    const purchases = history.filter(({ kind, row }) => kind === 'order' || !orderedRequests.has(row.id))
        .sort((left, right) => (right.row.issuedAt ?? right.row.needDate ?? '').localeCompare(left.row.issuedAt ?? left.row.needDate ?? '')
            || left.row.id.localeCompare(right.row.id)).slice(0, 3);
    const past = purchases[0];
    const category = item?.category ?? past?.line.category ?? '';
    const controls = requireAgentPolicies(s, intakeAgent, purchaseTypes({ lines: [{ category }] }));
    const itemWords = words(item?.description ?? past?.line.description ?? '');
    const datePattern = /\b\d{4}-\d{2}-\d{2}\b/g;
    const quantityTokens = description.toLowerCase().replace(datePattern, ' ').match(/[\p{L}]+|\d+(?:\.\d+)?/gu) ?? [];
    const inferred = quantityTokens.find((word, index) => {
        const next = quantityTokens[index + 1] ?? '';
        const itemWord = words(next)[0];
        return (/^\d+(?:\.\d+)?$/.test(word) || numberWords.includes(word))
            && !measurementUnits.has(next) && itemWords.includes(itemWord)
            && !itemWords.some((token, position) => token === word && itemWords[position + 1] === itemWord);
    });
    const count = Object.hasOwn(input, 'quantity') ? input.quantity
        : inferred && (numberWords.includes(inferred) ? String(numberWords.indexOf(inferred) + 1) : inferred);
    if (count === undefined) return { question: 'How many do you need?' } as const;
    quantity(count);
    const suppliedDate = description.match(datePattern)?.[0];
    let needDate = '';
    if (suppliedDate) {
        try { needDate = date(suppliedDate); }
        catch (error) { if (!(error instanceof Fault)) throw error; }
    }
    const configured = (choices: string[], ...candidates: string[]) => candidates.find(value => choices.includes(value)) ?? (choices.length === 1 ? choices[0] : '');
    const pastSupplier = past && purchasingSupplier(s, past.row.supplier);
    const fields = {
        title: description, supplier: item?.supplier ?? (pastSupplier ? pastSupplier.id : ''),
        currency: configured(business.currencies, item?.currency, past?.row.currency),
        location: configured(business.locations, item?.location, past?.row.location),
        costCentre: configured(business.costCentres, item?.costCentre, past?.row.costCentre), needDate, terms: '',
        freightAmount: '0', taxAmount: '0',
        lines: [{ description: item?.description ?? past?.line.description ?? description, quantity: count, category,
            project: configured(business.projects, item?.project, past?.line.project), glAccount: past?.line.glAccount ?? '',
            ...(item ? { catalogue: item.id, unitAmount: (item.unitMinor / 100).toFixed(2) } : { unitAmount: '' }) }]
    };
    const references = [
        ...(item ? [sourceRef(s, 'catalogue', item.id)] : []),
        ...purchases.map(({ kind, row, line }) => sourceRef(s, kind, row.id, line.id))
    ];
    return { fields, inputs: { description, quantity: count },
        assistance: { references, controls: controls.map(control => ({ id: control.id, version: control.version })) } } as const;
}

const workflows = { intake: ['need', 'supplied evidence', 'supplier', 'quantity', 'project', 'need date'], rfq: ['nominated suppliers', 'scope', 'response deadline', 'supplied offers'], renewal: ['agreement', 'usage evidence', 'notice date', 'keep/change/cancel options'], exception: ['PO', 'receipt or invoice evidence', 'correction or escalation'], negotiation: ['known counterparty', 'owner price bounds', 'owner term bounds', 'nonbinding draft'] };
export function preparation(s: State, a: Actor, op: string, b: Data): Data | undefined {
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
