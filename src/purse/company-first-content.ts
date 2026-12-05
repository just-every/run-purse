import type { FirstRunContent } from '@runeditrun/rer/modules/first-run';
import declaration from '../first-run.json';
import { businessSettings } from './admin';
import { intakeFormDefinition } from './intake-forms';
import { put, requireThat, type State } from './types';

export const companyContent = (declaration as { content?: FirstRunContent }).content;

export function companyContact(content: FirstRunContent) {
    const email = content.email;
    if (typeof email === 'string' && /^[a-z0-9.!+_%\-]+@[a-z0-9\-]+(?:\.[a-z0-9\-]+)+$/i.test(email))
        return { label: 'Contact purchasing', address: email };
}

export function configureCompany(state: State, content: FirstRunContent) {
    const currency = content.currency;
    requireThat(typeof currency === 'string' && Intl.supportedValuesOf('currency').includes(currency) &&
        new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits === 2,
        'Company setup requires an ISO currency with two minor-unit digits');
    const business = businessSettings({ ...content, currencies: [currency], timezone: content.timeZone });
    put(state, 'business', 'main', business);
    const categories = content.purchaseCategories;
    requireThat(Array.isArray(categories) && categories.length <= 50, 'Supply up to 50 purchase categories');
    const single = (values: string[]) => values.length === 1 ? values[0] : '';
    const defaults = { currency, location: single(business.locations), costCentre: single(business.costCentres), project: single(business.projects) };
    const forms = categories.map(category => {
        requireThat(category && typeof category === 'object' && !Array.isArray(category), 'Supply a category name and purchase type');
        return intakeFormDefinition(state, { name: category.name, purchaseType: category.purchaseType, active: false,
            defaults: { ...defaults, category: category.name } }, 'installer');
    });
    requireThat(new Set(forms.map(form => form.name.toLowerCase())).size === forms.length, 'Use distinct purchase category names');
    for (const form of forms) put(state, 'intakeFormDraft', form.id, form);
    put(state, 'audit', 'company-first-run', { action: 'company-first-run', actor: 'installer', actorLabel: 'Purse setup',
        email: '', at: new Date().toISOString(), record: 'main', forms: forms.map(form => form.id) });
}
