import { reviewPlan } from './cross-team-reviews';
import { accessGrants } from './access';
import { unrestrictedPermission } from './access-records';
import { supplier } from './admin';
import { catalogueDate, currentPrice } from './catalogue';
import { catalogueAllows } from './catalogue-access';
import { mayChooseSupplier } from './supplier-proposals';
import { all, audit, get, put, requireThat, text, uid, type Actor, type Data, type State } from './types';
import { fieldDefinitions, purchaseTypes, splitValues, type IntakeFieldDefault } from './intake-fields';

export function intakeForms(s: State, a: Actor, op: string, b: Data) {
    if (op !== 'intake-form') return;
    requireThat(unrestrictedPermission(s, a, 'intake.admin'), 'Unrestricted intake administration required', 403);
    requireThat(b.consent === true, 'Confirm publishing this requester form');
    const draft = b.id ? s.get('intakeFormDraft:' + b.id)?.value : undefined;
    const old = draft ?? (b.id ? get(s, 'intakeForm', b.id) : undefined);
    if (old) requireThat(b.version === old.version, 'Form changed; reload', 409);
    const form = intakeFormDefinition(s, b, a.id, old);
    const business = get(s, 'business', 'main');
    for (const field of [...form.headerFields, ...form.lineFields]) for (const rule of (field.defaults ?? []) as IntakeFieldDefault[]) {
        if (rule.source === 'department') requireThat(business.costCentres.includes(rule.match), 'Choose a configured department for ' + field.label);
        if (rule.source === 'supplier') supplier(s, rule.match);
        if (rule.source === 'catalogue') {
            const item = get(s, 'catalogue', rule.match);
            requireThat(item.approved && catalogueAllows(s, a, item), 'Choose an approved catalogue item you can access for ' + field.label);
        }
    }
    if (draft) s.delete('intakeFormDraft:' + draft.id);
    put(s, 'intakeForm', form.id, form); audit(s, a, op, form.id, { version: form.version, consent: true }); return form;
}

export function intakeFormDefinition(s: State, b: Data, actor: string, old?: Data) {
    requireThat(purchaseTypes.includes(b.purchaseType), 'Choose a purchase type');
    const defaults = b.defaults ?? {}, business = get(s, 'business', 'main');
    for (const [key, list] of [['location', 'locations'], ['costCentre', 'costCentres'], ['project', 'projects'], ['currency', 'currencies']])
        if (defaults[key]) requireThat(business[list].includes(defaults[key]), 'Use configured default ' + key);
    requireThat(Array.isArray(b.requiredFiles ?? []) && (b.requiredFiles ?? []).length <= 10, 'Use up to 10 required file names');
    return { id: old?.id ?? uid(), version: (old?.version ?? 0) + 1, active: b.active !== false,
        name: text(b.name, 'Form name', 200), purchaseType: b.purchaseType,
        reviews: reviewPlan(s, b.reviews ?? old?.reviews ?? []),
        questions: fieldDefinitions(b.questions ?? []), headerFields: fieldDefinitions(b.headerFields ?? [], true), lineFields: fieldDefinitions(b.lineFields ?? [], true),
        requiredFiles: (b.requiredFiles ?? []).map((x: unknown) => text(x, 'Required filename contains', 100)),
        defaults: { location: defaults.location || '', costCentre: defaults.costCentre || '', project: defaults.project || '', currency: defaults.currency || '', category: text(defaults.category || b.purchaseType, 'Default category'), allocations: splitValues(s, defaults.allocations) },
        updatedBy: actor, updatedAt: new Date().toISOString() };
}
/** Guided intake creates main-entity requests. Other access dimensions are
 * checked against the completed request by the purchasing validator. */
export function requesterIntakeForms(s: State, a: Actor, forms: Data[]) {
    const grants = accessGrants(s, a).filter(grant => grant.permissions.includes('request.create') &&
        [grant.scope, grant.roleScope].every(scope => !scope?.entities || scope.entities.includes('main')));
    const today = catalogueDate();
    const visibleRule = (rule: IntakeFieldDefault) => {
        if (!grants.length) return false;
        if (rule.source === 'department') return grants.some(grant =>
            [grant.scope, grant.roleScope].every(scope => !scope?.departments || scope.departments.includes(rule.match)));
        if (rule.source === 'supplier') {
            const value = s.get('supplier:' + rule.match)?.value;
            return value && !value.mergedInto && ['active', 'preferred'].includes(value.status) && mayChooseSupplier(s, a, value);
        }
        const item = s.get('catalogue:' + rule.match)?.value;
        return item?.approved && currentPrice(item, today) && catalogueAllows(s, a, item);
    };
    const visibleField = ({ defaults, ...field }: Data) => {
        const rules = defaults?.filter(visibleRule);
        return rules?.length ? { ...field, defaults: rules } : field;
    };
    return forms.map(form => ({ ...form, headerFields: form.headerFields.map(visibleField), lineFields: form.lineFields.map(visibleField) }));
}

export function visibleIntakeForms(s: State, a: Actor) {
    const mayConfigureIntake = unrestrictedPermission(s, a, 'intake.admin');
    const forms = all(s, 'intakeForm');
    const intakeForm = mayConfigureIntake ? [...forms, ...all(s, 'intakeFormDraft')] : requesterIntakeForms(s, a, forms);
    return { intakeForm, mayConfigureIntake };
}
