import { canonicalJson, sha256, type SourceBundle } from '../modules/import-kit/src/d1/index';
import { requireThat, type Data } from './types';

export const procurifyNamespace = 'procurify-api';
export const procurifyFormat = procurifyNamespace;
export const procurifyReceiptFile = '_purse-procurify-reconciliation.json';
export const identity = (kind: string, id: string) => `${procurifyNamespace}:${kind}:${id}`;
export const object = (value: unknown): value is Data => !!value && typeof value === 'object' && !Array.isArray(value);
export const sourceId = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0 ? String(value) : '';
export const string = (value: unknown) => typeof value === 'string' ? value : '';

const endpoints = {
    '/api/v3/users/?pending_invite=false': 'user',
    '/api/v3/users/?pending_invite=true': 'user',
    '/api/v3/vendors/': 'vendor',
    '/api/v2/global/orders/': 'request',
    '/api/v3/order-items/': 'requestLine',
    '/api/v3/receipt/items/': 'receipt',
} as const;

export type ExportRow = { kind: string; sourceId: string; row: Data; file: string; index: number; hash: string; pending?: boolean };
export type Exception = { kind: string; sourceId: string; file: string; row: number; reason: string };
export function exception(row: ExportRow, reason: string): Exception {
    return { kind: row.kind, sourceId: row.sourceId, file: row.file, row: row.index, reason };
}

function assertNoProtectedFields(value: unknown) {
    if (Array.isArray(value)) { for (const item of value) assertNoProtectedFields(item); return; }
    if (!object(value)) return;
    for (const [field, item] of Object.entries(value)) {
        if (item === null || item === '' || Array.isArray(item) && !item.length) continue;
        if (/^(?:creditcards?|payment_methods?|default_payment_method|tax_documents|access_token|refresh_token|api_key|client_secret|password|bank_.*|.*routing_number|.*tax_id|vendor_tax_id_masked|tin|ssn|card_number)$/i.test(field)) {
            // API output may include a non-sensitive numeric method reference.
            requireThat(Number.isSafeInteger(item) && /^(?:creditcard|default_payment_method|payment_method)$/.test(field),
                'Export includes protected data. Use a response with those fields excluded before uploading.');
        }
        assertNoProtectedFields(item);
    }
}

export function readProcurifyFiles(files: unknown, roster: boolean) {
    requireThat(Array.isArray(files) && files.length > 0 && files.length <= 100, 'Supply 1 to 100 Procurify JSON response files');
    const artifacts: SourceBundle['artifacts'] = [], rows: ExportRow[] = [], names = new Set<string>();
    const pages = new Map<string, { kind: string; count: number; total: number; seen: Set<number>; length: number }>();
    let size = 0;
    for (const file of files) {
        requireThat(object(file) && typeof file.filename === 'string' && /^[\p{L}\p{N}_. -]{1,120}\.json$/u.test(file.filename)
            && file.filename !== procurifyReceiptFile && !names.has(file.filename) && typeof file.endpoint === 'string' && typeof file.json === 'string',
            'Each file requires a unique JSON filename, source endpoint and original response text');
        names.add(file.filename);
        const orderDetail = /^\/api\/v2\/purchase_orders\/([^/?#]+)\/$/.exec(file.endpoint);
        const vendorDetail = /^\/api\/v3\/vendors\/(\d+)\/$/.exec(file.endpoint);
        const detail = orderDetail ?? vendorDetail;
        const kind = orderDetail ? 'order' : vendorDetail ? 'vendor' : endpoints[file.endpoint as keyof typeof endpoints];
        requireThat(typeof kind === 'string' && (kind === 'user') === roster, 'Unsupported Procurify endpoint for this import door');
        const bytes = new TextEncoder().encode(file.json);
        size += bytes.length;
        requireThat(size <= 1_000_000, 'Procurify response files must total at most 1 MB');
        let body: Data;
        try { body = JSON.parse(file.json); } catch { requireThat(false, 'Invalid JSON in ' + file.filename); }
        requireThat(object(body) && (detail ? object(body.data) : Array.isArray(body.data)), 'Missing Procurify data in ' + file.filename);
        // Only read the supplied bytes. Pagination links are never followed.
        const records = detail ? [body.data] : body.data as unknown[];
        if (!detail) {
            const page = kind === 'receipt' ? body.pagination : body.metadata?.pagination;
            requireThat(object(page) && [page.count, page.num_pages, page.current_page].every(Number.isSafeInteger)
                && page.count >= 0 && page.current_page >= 1 && page.current_page <= Math.max(1, page.num_pages)
                && (page.next == null) === (page.current_page === Math.max(1, page.num_pages)),
                'Invalid Procurify pagination in ' + file.filename);
            const all = pages.get(file.endpoint) ?? { kind, count: page.count, total: Math.max(1, page.num_pages), seen: new Set<number>(), length: 0 };
            requireThat(all.count === page.count && all.total === Math.max(1, page.num_pages) && !all.seen.has(page.current_page),
                'Procurify pages overlap or disagree for ' + kind);
            all.seen.add(page.current_page);
            all.length += records.length;
            pages.set(file.endpoint, all);
        }
        assertNoProtectedFields(body);
        const hash = sha256(bytes);
        artifacts.push({ name: file.filename, sha256: hash, size: bytes.length, original: { status: 'available', base64: Buffer.from(bytes).toString('base64') } });
        for (const [index, row] of records.entries()) {
            requireThat(object(row), 'Expected a Procurify record in ' + file.filename);
            const id = sourceId(kind === 'order' ? row.procurify_PO : kind === 'request' ? row.num : row.id);
            requireThat(!detail || detail[1] === id || orderDetail && detail[1] === row.uuid, 'Response ID differs from its endpoint');
            rows.push({ kind, sourceId: id || 'missing:' + file.filename + ':' + (index + 1), row, file: file.filename, index: index + 1, hash, pending: file.endpoint === '/api/v3/users/?pending_invite=true' });
        }
    }
    for (const page of pages.values()) {
        requireThat(page.seen.size === page.total && page.length === page.count,
            'Incomplete Procurify export for ' + page.kind + '. Supply every page and reconcile its declared count.');
    }
    requireThat(rows.length <= 350, 'Review at most 350 Procurify records per batch');
    return { artifacts, rows };
}

export function groupExportRows(rows: ExportRow[], exceptions: Exception[]) {
    const groups = new Map<string, ExportRow[]>();
    for (const row of rows) {
        const key = identity(row.kind, row.sourceId), group = groups.get(key) ?? [];
        group.push(row);
        groups.set(key, group);
    }
    const unique: ExportRow[] = [];
    for (const group of groups.values()) {
        const [first, ...others] = group;
        if (first.sourceId.startsWith('missing:') || others.some(row => row.pending !== first.pending || canonicalJson(row.row) !== canonicalJson(first.row))) {
            for (const row of group) exceptions.push(exception(row, first.sourceId.startsWith('missing:') ? 'Missing numeric source ID' : 'Conflicting records share this source ID'));
            continue;
        }
        unique.push(first);
        for (const row of others) exceptions.push(exception(row, 'Exact duplicate source record'));
    }
    return unique;
}

export type TargetLink = { targetId: string; parentId?: string };

export function exportReport(rows: ExportRow[], exceptions: Exception[], carried: Map<string, TargetLink>) {
    const counts: Record<string, { input: number; carried: number; notCarried: number }> = {};
    const failures = new Set(exceptions.map(row => canonicalJson([row.kind, row.file, row.row, row.sourceId])));
    const records = [];
    for (const row of rows) {
        const count = counts[row.kind] ??= { input: 0, carried: 0, notCarried: 0 };
        count.input++;
        if (failures.has(canonicalJson([row.kind, row.file, row.index, row.sourceId]))) { count.notCarried++; continue; }
        const link = carried.get(identity(row.kind, row.sourceId));
        requireThat(link, 'Unreconciled Procurify record', 500);
        count.carried++;
        records.push({ kind: row.kind, sourceId: row.sourceId, ...link });
    }
    return { counts, exceptions, records };
}
