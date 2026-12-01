import type { Bindings } from '../auth.server';
import { catalogueLists } from './catalogue-access';
import type { SetupCredentials } from './punchout-cxml';
import { Fault, requireThat, text, type Data, type State } from './types';

export type PunchoutCatalogue = SetupCredentials & {
    id: string;
    name: string;
    supplier: string;
    setupUrl: string;
    currency: string;
    category: string;
    terms: string;
    access: Data;
};

export function punchoutUrl(value: string, env: Bindings) {
    const url = new URL(value);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    requireThat(!url.username && !url.password && (url.protocol === 'https:' ||
        env.AUTH_LOCAL === 'true' && loopback && url.protocol === 'http:'), 'Invalid PunchOut URL');
    return url;
}

export function punchoutCatalogues(env: Bindings, state: State): PunchoutCatalogue[] {
    if (!env.PURSE_PUNCHOUT_CATALOGUES) return [];
    try {
        const entries = JSON.parse(env.PURSE_PUNCHOUT_CATALOGUES) as Data[];
        requireThat(Array.isArray(entries) && entries.length <= 30, 'Invalid PunchOut catalogue list');
        const credentials = (input: Data) => ({ domain: text(input.domain, 'Credential domain', 200), identity: text(input.identity, 'Credential identity', 200) });
        const catalogues = entries.map(row => {
            text(row.sharedSecret, 'Shared secret', 500);
            return {
                id: text(row.id, 'Catalogue ID', 100),
                name: text(row.name, 'Catalogue name', 100),
                supplier: text(row.supplier, 'Supplier ID', 100),
                setupUrl: punchoutUrl(text(row.setupUrl, 'Setup URL'), env).href,
                currency: text(row.currency, 'Currency', 3),
                category: text(row.category, 'Category', 200),
                terms: text(row.terms, 'Supplier-supplied terms'),
                from: credentials(row.from),
                to: credentials(row.to),
                sharedSecret: row.sharedSecret,
                access: catalogueLists(row.access, 'Catalogue access', state),
            };
        });
        requireThat(new Set(catalogues.map(c => c.id)).size === catalogues.length, 'Duplicate PunchOut catalogue IDs');
        return catalogues;
    } catch {
        throw new Fault(503, 'PunchOut catalogues are misconfigured. Contact your Purse administrator.');
    }
}
