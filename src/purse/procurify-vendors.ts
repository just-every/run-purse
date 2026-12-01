import { canonicalJson, sha256, type ImportMapping, type SourceBundle } from '../modules/import-kit/src/d1/index';
import { sourceIdentity } from '../modules/import-kit/src/provenance/identity';
import { requireThat, type Data, type State } from './types';

const vendorHeaders = [
    'Name', 'Address 1', 'Address 2', 'Postal Code', 'City', 'State/Province', 'Country',
    'Phone 1', 'Phone 2', 'Fax', 'Email', 'Comment', 'Contact', 'Url', 'External ID',
    'Payment Terms', 'Shipping Terms', 'Ship Via',
];

export const vendorOriginalOnly = ['Fax', 'Comment', 'Url', 'Payment Terms', 'Shipping Terms', 'Ship Via'];

export function validateProcurifyVendors(headers: string[], rows: Data[]) {
    requireThat(headers.length === vendorHeaders.length && vendorHeaders.every(header => headers.includes(header)),
        'Expected the Vendors CSV from Procurify → Procure → Vendors → Export CSV');
    requireThat(rows.length > 0, 'The Procurify Vendors export contains no vendor rows');
    for (const [index, row] of rows.entries()) {
        requireThat(row.Name.trim() && row.Name.length <= 2000, `Vendor CSV row ${index + 2}: Name is required (maximum 2000 characters)`);
    }
}

export function procurifyVendorColumn(row: Data, field: string): string {
    switch (field) {
        case 'kind': return 'supplier';
        case 'status': return 'not provided';
        case 'sourceId': return row['External ID'].trim()
            ? 'vendors:external-id:' + row['External ID']
            : 'vendors:name:' + row.Name;
        case 'name': return row.Name;
        case 'address': return [
            row['Address 1'], row['Address 2'], row.City, row['State/Province'], row['Postal Code'], row.Country,
        ].map(value => value.trim()).filter(Boolean).join(', ');
        case 'phone': return row['Phone 1'].trim() || row['Phone 2'].trim();
        case 'email': return row.Email.trim();
        case 'contactName': return row.Contact.trim();
        default: return '';
    }
}

/** Reuse the effect already in custody for an unchanged vendor. Its reviewed
 * duplicate evidence can differ from today's matches or from another file. */
export async function reviewVendorSources(db: D1Database, state: State, source: SourceBundle, mapping: ImportMapping) {
    const rows = [...new Map(source.records.map(row => [row.sourceId, row])).values()];
    const identities = rows.map(row => ({
        identity: sourceIdentity('main', row.namespace, row.kind, row.sourceId),
        targetId: 'procurify:supplier:' + row.sourceId,
    }));
    const { results } = await db.prepare(`
        SELECT requested.key AS ordinal, s.source_hash, s.mapping_version, s.effects_hash,
               json_extract(p.record_json, '$.appliedRevision') AS applied_revision
        FROM json_each(?) requested
        JOIN ik_sources s ON s.identity=json_extract(requested.value, '$.identity')
        LEFT JOIN ik_provenance p ON p.source_identity=s.identity AND p.job_id=s.job_id
            AND p.destination='main' AND p.target_kind='supplier' AND p.reversed=0
            AND p.target_id=json_extract(requested.value, '$.targetId')
    `).bind(JSON.stringify(identities)).all<{
        ordinal: number; source_hash: string; mapping_version: string; effects_hash: string; applied_revision: string | null;
    }>();
    const decisions = new Map<string, ReturnType<ImportMapping['map']>>();
    let previouslyImported = 0;
    for (const prior of results) {
        const row = rows[prior.ordinal];
        const targetId = identities[prior.ordinal].targetId;
        const current = state.get('supplier:' + targetId);
        if (prior.source_hash !== row.payloadHash || prior.mapping_version !== mapping.version) {
            decisions.set(row.sourceId, { effects: [], rejection: 'This vendor identity already has different source data in Purse. Reconcile it with the existing supplier before importing this row.' });
        } else if (!current || current.revision !== prior.applied_revision) {
            decisions.set(row.sourceId, { effects: [], rejection: 'This previously imported supplier has changed in Purse. Remove the row from this batch to keep those changes.' });
        } else {
            const effects = [{ targetKind: 'supplier', targetId, value: current.value }];
            requireThat(sha256(canonicalJson(effects)) === prior.effects_hash, 'Previously imported vendor custody changed; reload and review again', 409);
            decisions.set(row.sourceId, { effects });
            previouslyImported++;
        }
    }
    return {
        mapping: { ...mapping, map: (row: SourceBundle['records'][number]) => decisions.get(row.sourceId) ?? mapping.map(row) },
        previouslyImported,
    };
}
