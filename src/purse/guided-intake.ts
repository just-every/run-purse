import { containsProtectedInput } from './protected-context-fields.mjs';
import { draftPurchaseNeed, intakeAgent, intakeDraftView } from './agents';
import { catalogueDate, currentPrice } from './catalogue';
import { requireCatalogueAccess } from './catalogue-access';
import { emailIntake, intakeScope } from './email-intake';
import { moneyInput } from './money';
import { proposedSupplier } from './supplier-proposals';
import { requestSupplierReview } from './supplier-review';
import { prefillIntakeFields } from './intake-fields';
import { requesterIntakeForms } from './intake-forms';
import { requests, policies } from './requests';
import { all, audit, get, put, requirePermission, requireThat, uid, type Actor, type Data, type State } from './types';

const headerKeys = ['title','supplier','currency','needDate','location','costCentre','terms','freightAmount','taxAmount','intakeForm','answers','glAccount','customFields'];
const lineKeys = ['description','quantity','unitAmount','unitMinor','category','project','catalogue','partNumber','unit','allocations','glAccount','customFields'];
function partial(input: Data) {
    requireThat(!containsProtectedInput(input), 'Protected tax, bank and credential fields cannot be saved in intake drafts');
    requireThat(input && typeof input === 'object' && !Array.isArray(input) && JSON.stringify(input).length <= 100000, 'Draft fields must fit 100 kB');
    const value: Data = Object.fromEntries(headerKeys.filter(key => Object.hasOwn(input, key)).map(key => [key, structuredClone(input[key])]));
    requireThat(Array.isArray(input.lines ?? []) && (input.lines ?? []).length <= 100, 'Use up to 100 lines');
    value.lines = (input.lines ?? []).map((line: Data) => Object.fromEntries(lineKeys.filter(key => Object.hasOwn(line, key)).map(key => [key, structuredClone(line[key])])));
    return value;
}
export function ownGuidedDraft(s: State, a: Actor, draft: Data) {
    requirePermission(s, a, 'request.create');
    requireThat(draft.requester === a.id && draft.requesterEmail === a.email, 'Only the requester may use this saved draft', 403);
    if (draft.emailIntake) { const intake = get(s, 'emailIntake', draft.emailIntake); intakeScope(s, a, intake); requireThat(intake.requester === a.id && intake.status === 'draft', 'Email intake is no longer assigned and editable', 409); }
}

function checkDraftPrices(s: State, a: Actor, draft: Data) {
    if (!draft.assistance) return;
    for (const line of draft.fields.lines) {
        if (!line.catalogue) continue;
        const item = get(s, 'catalogue', line.catalogue);
        requireCatalogueAccess(s, a, item);
        requireThat(item.approved && currentPrice(item), 'Catalogue item is unavailable', 409);
        requireThat(moneyInput(line, 'unitAmount', 'unitMinor', 'Unit price') === item.unitMinor,
            'Catalogue price changed. Reload the draft and review the current price.', 409);
    }
}

function guidedFields(s: State, a: Actor, draft: Data, formVersion?: number) {
    if (!draft.fields.intakeForm) return draft.fields;
    const form = get(s, 'intakeForm', draft.fields.intakeForm);
    if (formVersion !== undefined) requireThat(formVersion === form.version, 'Category form changed; reload and review the current values', 409);
    const [requesterForm] = requesterIntakeForms(s, a, [form]);
    return prefillIntakeFields(requesterForm, draft.fields);
}

function predictedRoute(s: State, a: Actor, draft: Data, formVersion?: number) {
    const steps: Data[] = [];
    const fields = guidedFields(s, a, draft, formVersion);
    if (s.get('supplier:' + fields.supplier)?.value.status === 'proposed') {
        const proposal = get(s, 'supplierProposal', fields.supplier);
        steps.push({ kind: 'new-supplier', label: 'New supplier review', authority: proposal.vendorRoute
            ? requestSupplierReview(s, proposal).holder : 'Authorized supplier administrator', blockingPurchasing: true });
    }
    try {
        checkDraftPrices(s, a, draft);
        const missing = draft.assistance ? [!fields.needDate && 'need date', !fields.terms && 'supplier terms'].filter(Boolean) : [];
        if (draft.assistance && !fields.needDate && all(s, 'policy').some(policy => policy.active && policy.currency === fields.currency && policy.budgetPeriod))
            return { steps, ready: false, message: 'Add a need date to predict routing under dated policies.' };
        // Exercise native submission on an isolated state, including ordered approvals and budget checks.
        const trial = structuredClone(s);
        const request = requests(trial, a, 'request', missing.length ? {
            ...fields, needDate: fields.needDate || catalogueDate(), terms: fields.terms || 'Pending requester review'
        } : fields)!;
        const policy = policies(trial, request)[0];
        if (policy) steps.push({ kind: 'approval', label: policy.name, approver: policy.approver, policy: policy.id });
        for (const file of all(trial, 'attachment').filter(file => file.kind === 'intakeDraft' && file.record === draft.id))
            put(trial, 'attachment', file.id, { ...file, kind: 'request', record: request.id });
        const submitted = requests(trial, a, 'submit', { id: request.id, revision: request.revision })!;
        for (const step of (submitted.approvalRoute ?? []).slice(1))
            steps.push({ kind: 'approval', label: step.reason ?? 'Additional approval', approver: (step.emails ?? [step.email]).join(', '), policy: policy.id });
        return { steps, ready: !missing.length, message: missing.length
            ? 'Estimate from current policy. Add ' + missing.join(' and ') + ' to finish the draft.'
            : 'Predicted from current policy. Submission checks it again.' };
    } catch (error) { return { steps, ready: false, message: (error as Error).message }; }
}

export async function guidedIntake(s: State, a: Actor, op: string, b: Data, env?: any) {
    if (op === 'intake-assist') {
        const prepared = draftPurchaseNeed(s, a, b);
        if (prepared.question) return prepared;
        const id = uid(), proposal = uid(), at = new Date().toISOString();
        const draft = { id, requester: a.id, requesterEmail: a.email, fields: partial(prepared.fields),
            assistance: { ...prepared.assistance, run: id }, version: 1, status: 'draft', updatedAt: at };
        const references = prepared.assistance.references;
        // The requester authorizes this draft-only proposal in the current session.
        // The API commits its input, authority, evidence and outcome together.
        put(s, 'agentRun', id, { agent: intakeAgent, workflow: 'request-drafting', actor: a.id, at, version: 1,
            mode: 'deterministic v1', model: 'none', provider: 'none', inputs: prepared.inputs, controls: prepared.assistance.controls,
            references, messages: [], proposals: [{ id: proposal, action: op, input: draft.fields }],
            outcomes: [{ status: 'draft-saved', draft: id, version: draft.version }] });
        put(s, 'proposedAction', proposal, { run: id, runVersion: 1, actor: a.id, action: op,
            input: draft.fields, references, status: 'executed', executedBy: a.id, operatorVersion: a.version, at, outcome: id });
        put(s, 'intakeDraft', id, draft);
        audit(s, a, op, id, { agentType: intakeAgent, run: id, proposal, version: draft.version, ...prepared.assistance });
        return { draft: intakeDraftView(s, a, draft), route: predictedRoute(s, a, draft) };
    }
    if (!['intake-draft','intake-draft-file','intake-route','intake-complete'].includes(op)) return;
    requirePermission(s, a, 'request.create');
    const old = b.id ? get(s, 'intakeDraft', b.id) : undefined;
    if (old) { ownGuidedDraft(s, a, old); requireThat(old.status === 'draft' && b.version === old.version, 'Draft changed or completed; reload', 409); }
    if (op === 'intake-draft') {
        const fields = partial(b.fields);
        if (!old?.assistance || fields.intakeForm) requireThat(get(s, 'intakeForm', fields.intakeForm).active, 'Form is inactive', 409);
        requireThat(!old?.assistance || !b.emailIntake, 'A web drafting session cannot adopt an email source', 409);
        if (b.emailIntake || old?.emailIntake) {
            const intake = get(s, 'emailIntake', old?.emailIntake ?? b.emailIntake); intakeScope(s, a, intake);
            requireThat(intake.requester === a.id && intake.status === 'draft', 'Only assigned requester may complete email intake', 403);
            requireThat(b.emailIntakeVersion === intake.version, 'Email source changed; reload and review before saving', 409);
        }
        if (b.proposal) fields.supplier = proposedSupplier(s, a, b.proposal, 'guided-intake');
        const draft = { id: old?.id ?? uid(), requester: a.id, requesterEmail: a.email, fields, version: (old?.version ?? 0) + 1, status: 'draft',
            ...(old?.assistance ? { assistance: old.assistance } : {}),
            ...(old?.emailIntake || b.emailIntake ? { emailIntake: old?.emailIntake ?? b.emailIntake, emailIntakeVersion: b.emailIntakeVersion } : {}), updatedAt: new Date().toISOString() };
        put(s, 'intakeDraft', draft.id, draft); audit(s, a, op, draft.id, { version: draft.version }); return intakeDraftView(s, a, draft);
    }
    requireThat(old, 'Save the draft first');
    if (op === 'intake-draft-file') {
        const file = requests(s, a, 'attachment', { ...b, kind: 'intakeDraft', record: old.id });
        requireThat(file, 'Attachment creation failed');
        const {base64, ...metadata} = get(s,'attachment',file.id);
        return { ...intakeDraftView(s, a, get(s, 'intakeDraft', old.id)), file: metadata };
    }
    if (op === 'intake-route') return predictedRoute(s, a, old, b.formVersion);
    requireThat(b.consent === true, 'Confirm creating this purchase request draft');
    checkDraftPrices(s, a, old);
    const fields = guidedFields(s, a, old, b.formVersion);
    const request = old.emailIntake
        ? await emailIntake(s, a, 'email-intake-complete', { id: old.emailIntake, version: old.emailIntakeVersion, request: fields }, env)
        : requests(s, a, 'request', fields);
    requireThat(request, 'Request creation failed');
    for (const file of all(s, 'attachment').filter(file => file.kind === 'intakeDraft' && file.record === old.id)) { put(s, 'attachment', file.id, { ...file, kind: 'request', record: request.id }); audit(s,a,'attachment',request.id,{attachment:file.id,fromDraft:old.id}); }
    put(s, 'intakeDraft', old.id, { ...old, status: 'completed', request: request.id, version: old.version + 1 });
    audit(s, a, op, request.id, { draft: old.id, consent: true }); return request;
}
