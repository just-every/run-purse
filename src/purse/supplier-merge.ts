import { canonicalJson, sha256 } from '../modules/import-kit/src/d1/index';
import { canonicalSupplier, supplierPublicValue } from './supplier-identity';
import { all, audit, can, get, key, put, requireThat, text, uid, type Actor, type Data, type State } from './types';

function mergeReview(s: State, sourceId: string, targetId: string) {
    requireThat(sourceId !== targetId, 'Choose two different suppliers');
    const source = get(s, 'supplier', sourceId), target = get(s, 'supplier', targetId);
    requireThat(!source.mergedInto && !target.mergedInto, 'Choose surviving supplier records; this merge has already changed', 409);
    for (const supplier of [source, target]) requireThat(['active', 'preferred'].includes(supplier.status) && supplier.screenings?.length, 'Resolve supplier blocking and compliance holds before merging', 409);
    const family = all(s, 'supplier').filter(v => canonicalSupplier(s, v.id) === source.id || canonicalSupplier(s, v.id) === target.id);
    const ids = new Set(family.map(v => v.id));
    const links = Object.fromEntries(['request', 'order', 'invoice', 'catalogue'].map(kind => [kind, all(s, kind).filter(r => ids.has(r.supplier)).map(r => ({ id: r.id, supplier: r.supplier, number: r.number ?? r.reference ?? r.title ?? r.description, status: r.status ?? null }))]));
    return { source: supplierPublicValue(source), target: supplierPublicValue(target), family: family.map(supplierPublicValue), links,
        fingerprint: sha256(canonicalJson({ source: s.get(key('supplier', sourceId))!.revision, target: s.get(key('supplier', targetId))!.revision, family: family.map(v => [v.id, s.get(key('supplier', v.id))!.revision]), links })) };
}
export function supplierMerge(s: State, a: Actor, op: string, b: Data): Data | undefined {
    if (op !== 'preview-supplier-merge' && op !== 'merge-suppliers') return;
    can(s, a, 'buyer');
    const review = mergeReview(s, b.source, b.target);
    if (op === 'preview-supplier-merge') return review;
    requireThat(b.fingerprint === review.fingerprint, 'Supplier merge changed; preview the current records again', 409);
    const reason = text(b.reason, 'Supplier merge reason'), id = uid(), at = new Date().toISOString();
    const source = get(s, 'supplier', b.source);
    put(s, 'supplier', source.id, { ...source, status: 'merged', mergedInto: b.target, mergedAt: at });
    put(s, 'supplierMerge', id, { source: b.source, target: b.target, reason, at, actor: a.id, family: review.family.map(v => v.id), links: review.links });
    audit(s, a, op, b.target, { merge: id, source: b.source, target: b.target, reason, links: review.links });
    return { id, source: b.source, target: b.target };
}
export function supplierFamilies(s: State) {
    const suppliers = all(s, 'supplier'), surviving = suppliers.filter(row => !row.mergedInto);
    if (!surviving.length) return [];
    const roots = new Map<string, string>(suppliers.map(row => [row.id, row.mergedInto ? canonicalSupplier(s, row.id) : row.id]));
    const orders = all(s, 'order'), orderRoots = new Map(orders.map(row => [row.id, roots.get(row.supplier)]));
    // Visit the scoped rows in their original order. A row can belong to more
    // than one family, but contributes at most once to each of them.
    const group = (rows: Data[], families: (row: Data) => (string | undefined)[]) => {
        const grouped = new Map<string, Data[]>();
        for (const row of rows) for (const root of new Set(families(row))) {
            if (root === undefined) continue;
            const members = grouped.get(root);
            if (members) members.push(row);
            else grouped.set(root, [row]);
        }
        return grouped;
    };
    const members = group(suppliers, row => [roots.get(row.id)]);
    const requests = group(all(s, 'request'), row => [roots.get(row.supplier)]);
    const familyOrders = group(orders, row => [orderRoots.get(row.id)]);
    const invoices = group(all(s, 'invoice'), row => [roots.get(row.supplier), orderRoots.get(row.order)]);
    const attachments = group(all(s, 'attachment').filter(row => row.kind === 'supplier'), row => [roots.get(row.record)]);
    const audit = group(all(s, 'audit'), row => [roots.get(row.record), row.source ? roots.get(row.source) : undefined, row.target ? roots.get(row.target) : undefined]);
    const merges = group(all(s, 'supplierMerge'), row => [roots.get(row.source), roots.get(row.target)]);
    return surviving.map(({ id }) => ({ supplier: id, members: members.get(id)!.map(supplierPublicValue),
        requests: requests.get(id) ?? [], orders: familyOrders.get(id) ?? [], invoices: invoices.get(id) ?? [],
        attachments: (attachments.get(id) ?? []).map(({ base64, ...value }) => value),
        audit: audit.get(id) ?? [], merges: merges.get(id) ?? [] }));
}
