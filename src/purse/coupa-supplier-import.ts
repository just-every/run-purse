import { canonicalJson, sha256, type ImportMapping, type SourceBundle } from '../modules/import-kit/src/d1/index';
import { erasureDigest, pathValue } from './erasure-journal.mjs';
import { csv } from './import-mapping';
import { supplierMatches } from './supplier-matching';
import { all, requireThat, text, type Data, type State } from './types';

export const coupaSupplierFormat = 'coupa-supplier-information';
export const coupaNamespace = 'coupa';
const requiredHeaders = ['SIM ID', 'SIM Status', 'Company Name'];
const allowedHeaders = new Set([
    ...requiredHeaders, 'RecordType', 'Supplier ID', 'Supplier Number', 'Display Name',
    'Preferred Currency', 'Created Date and Time', 'Updated Date and Time', 'Website',
]);
const statuses = new Set(['draft', 'information_requested', 'pending_approval', 'approved', 'declined', 'pending_mapping']);

export function coupaSupplierSource(state: State, input: Data) {
    requireThat(typeof input.csv === 'string' && input.csv.length > 0 && input.csv.length <= 1000000, 'CSV bytes required, maximum 1 MB');
    const bytes = new TextEncoder().encode(input.csv);
    requireThat(bytes.length <= 1000000, 'CSV bytes required, maximum 1 MB');
    const rows = csv(input.csv.replace(/^\uFEFF/, ''));
    requireThat(rows.length > 0 && rows.length <= 300, 'Import 1–300 Coupa supplier records per reviewed batch');
    const headers = Object.keys(rows[0]);
    requireThat(requiredHeaders.every(header => headers.includes(header)), 'Coupa Supplier Information CSV requires SIM ID, SIM Status and Company Name');
    requireThat(headers.every(header => allowedHeaders.has(header)), 'Use the Coupa Supplier Information export columns listed in the move-in guide. Exclude tax, bank, contact and custom columns in Coupa.');
    requireThat(new Set(rows.map(row => row.RecordType).filter(Boolean)).size <= 1, 'Export only the Coupa Supplier Information record type');

    const filename = text(input.filename ?? 'coupa-supplier-information.csv', 'CSV filename', 255);
    const hash = sha256(bytes);
    const source: SourceBundle = {
        diagnostics: [],
        artifacts: [{ name: filename, sha256: hash, size: bytes.length, original: { status: 'available', base64: Buffer.from(bytes).toString('base64') } }],
        records: [],
    };
    const suppliers = new Map<string, Data>();
    const previous = new Map<string, { hash: string; record: number }>();
    for (const [index, row] of rows.entries()) {
        const record = index + 2;
        const sourceId = row['SIM ID'];
        requireThat(/^\d{1,30}$/.test(sourceId), `CSV record ${record}: SIM ID must contain digits`);
        const sourceStatus = row['SIM Status'];
        requireThat(statuses.has(sourceStatus), `CSV record ${record}: unrecognized or blank SIM Status`);
        const name = text(row['Company Name'], `CSV record ${record}: Company Name`, 100);
        const dba = row['Display Name']?.trim() ?? '';
        requireThat(dba.length <= 200, `CSV record ${record}: Display Name exceeds Purse's 200-character limit`);
        const payloadHash = sha256(canonicalJson(row));
        const seen = previous.get(sourceId);
        requireThat(!seen || seen.hash === payloadHash, `CSV records ${seen?.record} and ${record} have conflicting data for the same SIM ID`);
        source.records.push({
            namespace: coupaNamespace, kind: 'supplier', sourceId, payload: row, payloadHash, artifactHash: hash,
            location: { artifact: filename, row: record },
        });
        if (seen) continue;
        previous.set(sourceId, { hash: payloadHash, record });
        const status = sourceStatus === 'declined' ? 'blocked' : 'pending_review';
        suppliers.set(sourceId, {
            id: `coupa:supplier:${sourceId}`, sourceId, sourceStatus, name, dba, status,
            requestedStatus: status === 'blocked' ? 'blocked' : 'active',
            reason: 'Imported Coupa SIM status: ' + sourceStatus, imported: true,
            address: '', phone: '', contacts: [], contractRef: '', renewal: '', documents: [],
        });
    }

    const batch = [...suppliers.values()];
    const batchIds = new Set(batch.map(value => value.id));
    const candidates = [...all(state, 'supplier').filter(value => !batchIds.has(value.id)), ...batch];
    const erased = all(state, 'erasureReceipt').flatMap(receipt => receipt.fields);
    const reviewedSuppliers = batch.map(supplier => {
        requireThat(!erased.some(field => field.kind === 'supplier' && field.id === supplier.id &&
            pathValue(supplier, field.path) !== undefined && erasureDigest(pathValue(supplier, field.path)) === field.before),
        'Import source contains erased personal data; supply corrected history', 409);
        const matches = supplierMatches(state, supplier, candidates).sort((a, b) => a.id.localeCompare(b.id));
        const versions = matches.map(match => [match.id, batchIds.has(match.id) ? null : state.get('supplier:' + match.id)?.revision ?? null]);
        return { supplier, matches, versions };
    });
    const matchEvidence = reviewedSuppliers.filter(row => row.versions.length).map(row => [row.supplier.sourceId, row.versions]);
    if (matchEvidence.length) {
        // The review changes with the register, while unchanged source rows keep the same mapping version.
        source.diagnostics.push({
            severity: 'warning', code: 'COUPA_SUPPLIER_MATCH_REVIEW',
            message: 'Possible supplier match evidence SHA-256: ' + sha256(canonicalJson(matchEvidence)),
        });
    }
    const mapping: ImportMapping = {
        version: coupaSupplierFormat + '/v1',
        map: record => {
            const value = suppliers.get(record.sourceId)!;
            return { effects: [{ targetKind: 'supplier', targetId: value.id, value }] };
        },
    };
    return {
        source, mapping,
        report: {
            unresolved: [],
            suppliers: reviewedSuppliers.map(({ supplier, matches }) => ({
                id: supplier.sourceId, name: supplier.name, dba: supplier.dba,
                sourceStatus: supplier.sourceStatus, status: supplier.status, matches,
            })),
        },
    };
}
