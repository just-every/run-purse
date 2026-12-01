import { reviewPlan } from './cross-team-reviews';
import { unrestrictedPermission } from './access-records';
import { supplier } from './admin';
import { catalogueAllows } from './catalogue-access';
import { all, audit, get, put, requireThat, text, uid, type Actor, type Data, type State } from './types';
import { fieldDefinitions, purchaseTypes, splitValues, type IntakeFieldDefault } from './intake-fields';

export function intakeForms(s: State, a: Actor, op: string, b: Data) {
    if (op !== 'intake-form') return;
    requireThat(unrestrictedPermission(s, a, 'intake.admin'), 'Unrestricted intake administration required', 403);
    requireThat(b.consent === true, 'Confirm publishing this requester form');
    const old = b.id ? get(s, 'intakeForm', b.id) : undefined;
    if (old) requireThat(b.version === old.version, 'Form changed; reload', 409);
    requireThat(purchaseTypes.includes(b.purchaseType), 'Choose a purchase type');
    const defaults = b.defaults ?? {}, business = get(s, 'business', 'main');
    for (const [key, list] of [['location', 'locations'], ['costCentre', 'costCentres'], ['project', 'projects'], ['currency', 'currencies']])
        if (defaults[key]) requireThat(business[list].includes(defaults[key]), 'Use configured default ' + key);
    requireThat(Array.isArray(b.requiredFiles ?? []) && (b.requiredFiles ?? []).length <= 10, 'Use up to 10 required file names');
    const form = { id: old?.id ?? uid(), version: (old?.version ?? 0) + 1, active: b.active !== false,
        name: text(b.name, 'Form name', 200), purchaseType: b.purchaseType,
        reviews: reviewPlan(s, b.reviews ?? old?.reviews ?? []),
        questions: fieldDefinitions(b.questions ?? []), headerFields: fieldDefinitions(b.headerFields ?? [], true), lineFields: fieldDefinitions(b.lineFields ?? [], true),
        requiredFiles: (b.requiredFiles ?? []).map((x: unknown) => text(x, 'Required filename contains', 100)),
        defaults: { location: defaults.location || '', costCentre: defaults.costCentre || '', project: defaults.project || '', currency: defaults.currency || '', category: text(defaults.category || b.purchaseType, 'Default category'), allocations: splitValues(s, defaults.allocations) },
        updatedBy: a.id, updatedAt: new Date().toISOString() };
    for (const field of [...form.headerFields, ...form.lineFields]) for (const rule of (field.defaults ?? []) as IntakeFieldDefault[]) {
        if (rule.source === 'department') requireThat(business.costCentres.includes(rule.match), 'Choose a configured department for ' + field.label);
        if (rule.source === 'supplier') supplier(s, rule.match);
        if (rule.source === 'catalogue') {
            const item = get(s, 'catalogue', rule.match);
            requireThat(item.approved && catalogueAllows(s, a, item), 'Choose an approved catalogue item you can access for ' + field.label);
        }
    }
    put(s, 'intakeForm', form.id, form); audit(s, a, op, form.id, { version: form.version, consent: true }); return form;
}
export function visibleIntakeForms(s: State, a: Actor) {
    const mayConfigureIntake = unrestrictedPermission(s, a, 'intake.admin');
    const visibleField = (field: Data) => field.defaults ? { ...field, defaults: field.defaults.filter((rule: IntakeFieldDefault) => {
        if (rule.source !== 'catalogue') return true;
        const item = s.get('catalogue:' + rule.match)?.value;
        return item?.approved && catalogueAllows(s, a, item);
    }) } : field;
    const intakeForm = all(s, 'intakeForm').map(form => mayConfigureIntake ? form : { ...form, headerFields: form.headerFields.map(visibleField), lineFields: form.lineFields.map(visibleField) });
    return { intakeForm, mayConfigureIntake };
}
