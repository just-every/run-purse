import type { FirstRunContent } from '@runeditrun/rer/modules/first-run';
import declaration from '../first-run.json';
import { businessSettings } from './admin';
import { intakeFormDefinition } from './intake-forms';
import { initializeSupplierMatching } from './supplier-identity';
import { put, requireThat, text, uid, type State } from './types';

export const companyContent = (declaration as { content?: FirstRunContent }).content;

const installer = 'installer';
const event = 'company-first-run';
const fresh = `NOT EXISTS (SELECT 1 FROM p_records WHERE business = 'main')
    AND NOT EXISTS (SELECT 1 FROM p_restore_history WHERE id = 'main')`;

function codes(input: unknown, label: string) {
    requireThat(Array.isArray(input), `company.${label} must be a list of names`);
    return input.map(value => text(value, label, 200));
}

export async function applyFirstRun({ DB }: { DB: D1Database }, content: FirstRunContent) {
    if (!await DB.prepare(`SELECT 1 WHERE ${fresh}`).first()) return;
    const currency = text(content.currency, 'Company currency');
    requireThat(
        Intl.supportedValuesOf('currency').includes(currency)
            && new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits === 2,
        'Company setup requires an ISO currency with two minor-unit digits',
    );
    const business = businessSettings({
        name: content.name,
        timezone: text(content.timeZone, 'Company time zone'),
        currencies: [currency],
        locations: codes(content.locations, 'locations'),
        costCentres: codes(content.costCentres, 'costCentres'),
        projects: codes(content.projects, 'projects'),
    });
    const categories = content.purchaseCategories;
    requireThat(Array.isArray(categories) && categories.length <= 50, 'company.purchaseCategories must be a list of up to 50 purchase request forms');
    const state: State = new Map();
    put(state, 'business', 'main', business);
    initializeSupplierMatching(state);
    const single = (values: string[]) => values.length === 1 ? values[0] : '';
    const defaults = { currency: business.currencies[0], location: single(business.locations),
        costCentre: single(business.costCentres), project: single(business.projects) };
    const forms = categories.map(category => {
        requireThat(category && typeof category === 'object' && !Array.isArray(category), 'Each purchase category needs a name and purchaseType');
        const name = text(category.name, 'Purchase category', 200);
        return intakeFormDefinition(state, {
            name,
            purchaseType: category.purchaseType,
            defaults: { ...defaults, category: name },
        }, installer);
    });
    requireThat(new Set(forms.map(form => form.name.toLowerCase())).size === forms.length, 'Use distinct purchase category names');
    const attribution = { actor: installer, actorLabel: 'Purse setup', email: '', at: new Date().toISOString() };
    for (const form of forms) {
        put(state, 'intakeForm', form.id, form);
        // Retain the publication of this form version under the installer identity.
        put(state, 'audit', uid(), {
            ...attribution, action: 'intake-form', record: form.id, version: form.version, consent: true, source: event,
        });
    }
    put(state, 'audit', event, {
        ...attribution, action: event, record: 'main', forms: forms.map(form => form.id),
    });
    // One write holds the freshness check, business, forms and audit together.
    await DB.prepare(`INSERT INTO p_records (business, kind, id, revision, value)
        SELECT 'main', value ->> '$.kind', value ->> '$.id', value ->> '$.revision', value -> '$.value'
        FROM json_each(?) WHERE ${fresh}`).bind(JSON.stringify([...state.values()])).run();
}

export async function companySetupComplete(db: D1Database) {
    return !!await db.prepare("SELECT 1 FROM p_records WHERE business='main' AND kind='audit' AND id=?").bind(event).first();
}

export function companyContact(content: FirstRunContent) {
    const email = content.email;
    if (typeof email !== 'string' || !/^[a-z0-9.!+_%\-]+@[a-z0-9\-]+(?:\.[a-z0-9\-]+)+$/i.test(email)) return undefined;
    return { label: 'Contact purchasing', address: email };
}
