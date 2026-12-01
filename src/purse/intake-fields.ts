import { customValue } from './custom-fields';
import { containsProtectedInput } from './protected-context-fields.mjs';
import { moneyInput } from './money';
import { splitAmounts } from './split-amounts.mjs';
import { get, qty, quantity, requireThat, text, type Data, type State } from './types';

export const purchaseTypes = ['goods', 'software', 'services', 'contractors', 'equipment'];
export function shown(field: Data, answers: Data) { return !field.when || answers[field.when.field] === field.when.equals; }
export function fieldDefinitions(input: unknown) {
    requireThat(Array.isArray(input) && input.length <= 30, 'Use up to 30 fields');
    const fields: Data[] = input.map((f: Data) => {
        const id = text(f.id, 'Field key', 60); requireThat(!containsProtectedInput({field:id}) && !containsProtectedInput({field:f.label}), 'Protected tax, bank and credential fields use their dedicated owner door'); requireThat(/^[a-z][a-z0-9_]*$/.test(id), 'Use lowercase field keys');
        requireThat(['text', 'choice', 'number', 'date', 'boolean'].includes(f.type), 'Choose text, choice, number, date or yes or no');
        requireThat(f.type !== 'choice' || Array.isArray(f.options) && Array.isArray(f.inactiveOptions ?? []), 'Supply choice lists');
        const options = f.type === 'choice' ? (f.options ?? []).map((v: unknown) => text(v, 'Choice', 200)) : [];
        requireThat(f.type !== 'choice' || options.length > 0 && options.length <= 50 && new Set(options).size === options.length, 'Supply unique choices');
        const inactiveOptions = f.type === 'choice' ? (f.inactiveOptions ?? []).map((v: unknown) => text(v, 'Inactive choice', 200)) : [];
        requireThat(inactiveOptions.length <= 50 && new Set(inactiveOptions).size === inactiveOptions.length && inactiveOptions.every((value: string) => options.includes(value)), 'Inactive choices must belong to this list');
        return { id, label: text(f.label, 'Field label', 200), type: f.type, options, inactiveOptions, required: f.required === true, active: f.active !== false,
            ...(f.when ? { when: { field: text(f.when.field, 'Conditional field'), equals: text(f.when.equals, 'Conditional answer') } } : {}) };
    });
    requireThat(new Set(fields.map(f => f.id)).size === fields.length, 'Field keys must be unique');
    fields.forEach((f, i) => { if (f.when) requireThat(fields.slice(0, i).some(before => before.id === f.when.field && before.type === 'choice' && before.options.includes(f.when.equals)), 'Conditions must reference an earlier choice'); });
    return fields;
}
export function fieldValues(fields: Data[], input: Data = {}, required = false) {
    requireThat(input && typeof input === 'object' && !Array.isArray(input), 'Field values must be an object');
    const values: Data = {};
    for (const field of fields) {
        if (!field.active || !shown(field, input)) continue;
        const value = input[field.id];
        if (value == null || value === '') { requireThat(!required || !field.required, field.label + ' is required'); continue; }
        values[field.id] = customValue(field, value);
    }
    return values;
}
export type SplitMethod = 'percentage' | 'amount' | 'quantity' | 'equal';
type SplitLine = { totalMinor: number; q: number };

export function splitMethod(part: Data): SplitMethod {
    const method = part.method === undefined ? 'percentage' : part.method;
    requireThat(['percentage', 'amount', 'quantity', 'equal'].includes(method), 'Choose a valid split method');
    return method;
}

export function splitBalanceText(method: SplitMethod, remaining: number, formatAmount = (minor: number) => (minor / 100).toFixed(2)) {
    const difference = Math.abs(remaining);
    const value = method === 'percentage' ? (difference / 100) + '%'
        : method === 'quantity' ? qty(difference) + ' units' : formatAmount(difference);
    return value + (remaining < 0 ? ' overallocated' : ' left to allocate');
}

/** The editor can count empty inputs as zero while a split is being entered. */
export function splitCalculation(parts: Data[], method: SplitMethod, line?: SplitLine, editing = false) {
    if (method === 'equal') {
        return { remaining: 0, shares: [], amounts: line ? splitAmounts(line.totalMinor, parts.map(() => 1)) : [] };
    }
    const shares = parts.map(part => {
        if (method === 'amount') {
            if (editing && (part.amount === '' || part.amount === undefined && part.amountMinor === undefined)) return 0;
            return moneyInput(part, 'amount', 'amountMinor', 'Split amount');
        }
        if (method === 'quantity') {
            requireThat(!(Object.hasOwn(part, 'quantity') && Object.hasOwn(part, 'quantityMilli')), 'Provide either quantity or quantityMilli for a split');
            if (editing && (part.quantity === '' || part.quantity === undefined && part.quantityMilli === undefined)) return 0;
            if (Object.hasOwn(part, 'quantityMilli')) {
                requireThat(Number.isSafeInteger(part.quantityMilli) && part.quantityMilli > 0 && part.quantityMilli <= 999999999999, 'Split quantity must be a positive integer in thousandths');
                return Number(part.quantityMilli);
            }
            return quantity(part.quantity);
        }
        requireThat(Number.isInteger(part.basisPoints) && part.basisPoints >= (editing ? 0 : 1), 'Split share must be positive basis points');
        requireThat(part.basisPoints <= 10000, 'Each split share must be at most 100%');
        return Number(part.basisPoints);
    });
    const target = method === 'percentage' ? 10000 : method === 'quantity' ? line?.q : line?.totalMinor;
    const remaining = (target ?? 0) - shares.reduce((sum, share) => sum + share, 0);
    if (!line || remaining !== 0) return { remaining, shares, amounts: [] };
    if (method === 'amount') return { remaining, shares, amounts: shares };
    if (method === 'quantity') return { remaining, shares, amounts: splitAmounts(line.totalMinor, shares) };
    // Preserve the stored basis-point arithmetic for existing percentage splits.
    const amounts = shares.map(share => Number(BigInt(line.totalMinor) * BigInt(share) / 10000n));
    amounts[0] += line.totalMinor - amounts.reduce((sum, amount) => sum + amount, 0);
    return { remaining, shares, amounts };
}

export function splitValues(s: State, input: unknown, line?: SplitLine) {
    if (input == null || Array.isArray(input) && !input.length) return [];
    requireThat(Array.isArray(input) && input.length <= 20, 'Use up to 20 split allocations');
    requireThat(input.every(part => part && typeof part === 'object' && !Array.isArray(part)), 'Provide split allocation objects');
    const method = splitMethod(input[0]);
    requireThat(input.every(part => splitMethod(part) === method), 'Use the same method for every share of a line');
    requireThat(line || method === 'percentage', 'Split templates use percentage shares');
    const business = get(s, 'business', 'main');
    const coding = input.map((part: Data) => {
        requireThat(business.costCentres.includes(part.costCentre) && business.projects.includes(part.project), 'Split coding is inactive or unknown');
        if (part.location !== undefined) requireThat(business.locations.includes(part.location), 'Split location is inactive or unknown');
        return { costCentre: part.costCentre, project: part.project,
            ...(part.location !== undefined ? { location: part.location } : {}),
            ...(part.glAccount !== undefined ? { glAccount: text(part.glAccount, 'Split GL account', 200) } : {}) };
    });
    const { remaining, shares, amounts } = splitCalculation(input, method, line);
    const expected = method === 'percentage' ? '100%' : method === 'quantity' ? 'the line quantity' : 'the line amount';
    requireThat(remaining === 0, `Split shares must total ${expected} (${splitBalanceText(method, remaining)})`);
    return coding.map((part, index) => ({ ...part, amountMinor: amounts[index] ?? 0,
        ...(method === 'percentage' ? { basisPoints: shares[index] } : { method }),
        ...(method === 'quantity' ? { quantityMilli: shares[index] } : {}) }));
}

/** Reprice a saved split for a current catalogue price or a buyer conversion. */
export function repriceSplitValues(s: State, source: Data, line: SplitLine) {
    let parts: Data[] = source.allocations ?? [];
    if (!parts.length) return [];
    const method = splitMethod(parts[0]);
    if (method === 'amount' && source.totalMinor !== line.totalMinor) {
        const weights = parts.map(part => source.totalMinor > 0 ? part.amountMinor : 1);
        const amounts = splitAmounts(line.totalMinor, weights);
        parts = parts.map((part, index) => ({ ...part, amountMinor: amounts[index] }));
    }
    if (method === 'quantity' && source.q !== line.q) {
        const quantities = splitAmounts(line.q, parts.map(part => part.quantityMilli));
        requireThat(quantities.every(q => q > 0), 'The new line quantity is too small for its split shares');
        parts = parts.map((part, index) => ({ ...part, quantityMilli: quantities[index] }));
    }
    return splitValues(s, parts, line);
}
export function applyIntakeFields(s: State, r: Data, input: Data, required = false) {
    if (!input.intakeForm) return;
    const form = get(s, 'intakeForm', input.intakeForm);
    requireThat(form.active, 'This purchase form is inactive', 409);
    r.intakeForm = form.id; r.intakeFormVersion = form.version;
    r.intakeFormSnapshot = structuredClone(form);
    r.answers = fieldValues(form.questions, input.answers, required);
    r.customFields = fieldValues(form.headerFields, input.customFields, required);
    r.lines.forEach((line: Data, index: number) => { line.customFields = fieldValues(form.lineFields, input.lines[index]?.customFields, required); });
    if (required) {
        const files = [...s.values()].filter(row => row.kind === 'attachment' && row.value.kind === 'request' && row.value.record === r.id && !row.value.erasure).map(row => row.value.name.toLowerCase());
        for (const name of form.requiredFiles) requireThat(files.some(file => file.includes(name.toLowerCase())), 'Attach required file: ' + name, 409);
    }
}

export function intakeDefaults(s: State, input: Data) {
    if (!input.intakeForm) return input;
    const form = get(s, 'intakeForm', input.intakeForm), defaults = form.defaults;
    return { currency: defaults.currency, location: defaults.location, costCentre: defaults.costCentre, ...input,
        lines: (input.lines ?? []).map((line: Data) => ({category: defaults.category, project: defaults.project, allocations: defaults.allocations, ...line})) };
}
