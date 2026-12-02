import { canonicalJson, sha256, type ImportMapping, type ImportPlan, type SourceBundle } from '../modules/import-kit/src/d1/index';
import { exception, exportReport, groupExportRows, identity, object, procurifyNamespace, procurifyReceiptFile, readProcurifyFiles, sourceId, string, type Exception, type ExportRow, type TargetLink } from './procurify-export';
import { all, date, extended, Fault, get, minor, quantity, requireThat, type Data, type State } from './types';

const requestStatuses = ['pending', 'approved', 'denied', 'purchased', 'cancelled', 'received', 'draft'];
const orderStatuses = ['purchased', 'cancelled', undefined, 'closed', 'paid', 'reopened'];
const lineStatuses = ['purchase pending', 'purchaser in-use', 'receive pending', 'received', 'rejected for purchase', 'partially received', 'fulfilled', 'approval denied', 'draft'];

function label(value: unknown, name: string) {
    requireThat(typeof value === 'string' && value.trim() && value.length <= 20_000, name + ' is required (maximum 20,000 characters)');
    return value;
}

function decimal(value: unknown) {
    const raw = typeof value === 'number' ? String(value) : string(value);
    return raw.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

function money(value: unknown) {
    const raw = decimal(value);
    requireThat(/^\d+(\.\d{1,2})?$/.test(raw), 'Amount exceeds Purse precision or is negative');
    const [whole, fraction = ''] = raw.split('.');
    return minor(Number(whole) * 100 + Number(fraction.padEnd(2, '0')));
}

function decimalsInReceipt(value: unknown) {
    const raw = decimal(value);
    requireThat(/^\d+(\.\d{1,5})?$/.test(raw), 'Receipt quantity exceeds source precision or is negative');
    const [whole, fraction = ''] = raw.split('.');
    return BigInt(whole) * 100000n + BigInt(fraction.padEnd(5, '0'));
}

function timestamp(value: unknown) {
    const raw = string(value);
    requireThat(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(raw)
        && Number.isFinite(Date.parse(raw)), 'A source timestamp with timezone is required');
    date(raw.slice(0, 10));
    return raw;
}

function day(value: unknown) {
    return typeof value === 'string' && value.includes('T') ? timestamp(value).slice(0, 10) : date(value);
}

function readStatus(value: unknown, statuses: (string | undefined)[]) {
    requireThat(Number.isInteger(value) && Object.hasOwn(statuses, String(value)) && statuses[value as number] !== undefined, 'Unknown source status');
    return statuses[value as number]!;
}

function contacts(row: Data) {
    const config = row.email_configurations;
    const configured = object(config) ? Object.keys(config) : [];
    const emails = [...new Set([...(Array.isArray(row.email) ? row.email : []), ...configured])]
        .filter(value => typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
    return emails.map(email => ({ name: string(row.contact) || row.name, email }));
}

function vendor(entry: ExportRow) {
    const { row, sourceId: id } = entry;
    const availability = row.availability?.legal_entities;
    requireThat(!availability || availability.scope === 'global' && Array.isArray(availability.entities) && !availability.entities.length,
        'Vendor has legal entity restrictions that require a reviewed mapping');
    const name = label(row.name, 'Vendor name');
    requireThat(typeof row.active === 'boolean', 'Vendor activity state missing');
    requireThat(row.type === 3 || row.type === 4, 'Vendor type is a provider or PunchOut integration');
    return {
        id: identity('vendor', id), sourceId: id, imported: true, name, sourceStatus: row.active ? 'active' : 'inactive',
        status: row.active ? 'pending_review' : 'blocked', requestedStatus: row.active ? row.type === 3 ? 'preferred' : 'active' : 'blocked',
        reason: row.active ? 'Imported from Procurify. Supplier screening is pending.' : 'Inactive in Procurify',
        address: [row.addressLineOne, row.addressLineTwo, row.city, row.state_province, row.postalCode, row.country].filter(Boolean).join(', '),
        phone: string(row.phoneOne) || string(row.phoneTwo), contacts: contacts(row), documents: [], dba: '', contractRef: '',
        procurify: { externalId: string(row.external_id), phoneOne: string(row.phoneOne), phoneTwo: string(row.phoneTwo), fax: string(row.fax),
            comment: string(row.comments), contact: string(row.contact), url: string(row.url), modifiedAt: string(row.dateModified),
            paymentTerms: string(row.payment_term_ref?.name), shippingTerms: string(row.shipping_term_ref?.name) },
    };
}

function line(row: Data, kind: 'orderLine' | 'requestLine', currency: Data) {
    const source = sourceId(row.id), qText = decimal(row.quantity);
    requireThat(source, 'Missing item ID');
    requireThat(row.legal_entity == null, 'Line needs a reviewed legal entity mapping');
    requireThat(!!sourceId(currency.id) && (typeof row.currency === 'number' ? row.currency === currency.id
        : row.currency?.id === currency.id && row.currency.name === currency.name), 'Line currency differs from header');
    const q = quantity(qText), unitMinor = money(row.price), totalMinor = extended(q, unitMinor);
    requireThat(row.cost_details?.subtotal == null || money(row.cost_details.subtotal) === totalMinor,
        'Source line subtotal differs from its quantity and unit price');
    return {
        id: identity(kind, source), sourceId: source, description: label(row.name, 'Item name'), quantity: qText, q, unitMinor, totalMinor,
        sourceStatus: row.status == null ? null : readStatus(row.status, lineStatuses), active: row.is_active ?? row.active ?? null,
        category: '', project: '', glAccount: string(row.accountCode), unit: string(row.unit), sku: string(row.sku), note: string(row.line_comment ?? row.lineComment),
    };
}

function totals(lines: Data[], subtotal: unknown, total: unknown, freightMinor: number, taxMinor?: number) {
    const sum = minor(lines.reduce((amount, item) => amount + item.totalMinor, 0));
    requireThat(subtotal == null || money(subtotal) === sum, 'Source subtotal differs from mapped lines');
    const totalMinor = money(total), tax = taxMinor ?? totalMinor - sum - freightMinor;
    requireThat(totalMinor === sum + freightMinor + tax, 'Source total differs from mapped lines and charges');
    return { totalMinor, freightMinor, taxMinor: minor(tax) };
}

function procurifyAdoptionHold(row: Data, status: string, items: Data[]): string | null {
    if (!['purchased', 'reopened'].includes(status) || row.active !== true || !['empty', 'partial'].includes(row.fulfilment_status))
        return 'The source does not identify an active, open purchase order';
    if (row.most_recent_version != null && row.version !== row.most_recent_version)
        return 'The export identifies a later PO revision';
    if (items.some(item => item.dateInvoiced != null))
        return 'Reconcile source billing before adopting this PO';
    if (row.has_blanket_order_items || items.some(item => item.active === false || item.is_active === false ||
        item.receive_method != null && item.receive_method !== 0 || item.type != null && item.type !== 0 || item.recurrence != null))
        return 'Native quantity receiving cannot represent all source lines';
    return null;
}

function nestedRow(parent: ExportRow, kind: string, item: Data, id: string): ExportRow {
    return { ...parent, kind, row: item, sourceId: id };
}

export function procurifyPurchasing(s: State, input: Data) {
    const { artifacts, rows } = readProcurifyFiles(input.files, false);
    const exceptions: Exception[] = [], carried = new Map<string, TargetLink>(), changes: Data[] = [];
    const unique = groupExportRows(rows, exceptions);
    const inputs = [...rows], records: SourceBundle['records'] = [], values = new Map<string, Data>();
    const grouped = new Map<string, ExportRow[]>();
    for (const item of unique.filter(entry => entry.kind === 'requestLine')) {
        const id = sourceId(item.row.orderNum);
        const items = grouped.get(id) ?? [];
        items.push(item);
        grouped.set(id, items);
    }
    const byKind = (kind: string) => unique.filter(row => row.kind === kind);
    // A refused parent in the current export must not resolve through a previous import.
    const supplied = new Set(rows.map(row => identity(row.kind, row.sourceId)));
    const existing = (kind: string, target: string) => supplied.has(target) ? values.get(target) : s.get(kind + ':' + target)?.value;
    const ownerLinks = all(s, 'audit').filter(row => row.action === 'procurify-owner-link');
    const currencies = rows.some(row => row.kind === 'request' || row.kind === 'order') ? get(s, 'business', 'main').currencies : [];
    const checkCurrency = (ccy: Data) => requireThat(ccy && /^[A-Z]{3}$/.test(ccy.name) && currencies.includes(ccy.name), 'Enable the source currency in Purse first');
    const supplierSnapshot = (id: string) => {
        const supplier = existing('supplier', id);
        requireThat(supplier, 'Vendor ID missing from accepted Procurify Vendors JSON');
        return { id, name: supplier.name, address: supplier.address, dba: supplier.dba, contacts: supplier.contacts, remitTo: '', contractRef: supplier.contractRef };
    };
    function publish(row: ExportRow, targetKind: string, value: Data, payload: Data = row.row) {
        const targetId = value.id;
        carried.set(identity(row.kind, row.sourceId), { targetId });
        values.set(targetId, value);
        records.push({ namespace: procurifyNamespace, kind: row.kind, sourceId: row.sourceId, payload,
            payloadHash: sha256(canonicalJson(payload)), artifactHash: row.hash, location: { artifact: row.file, row: row.index } });
        effects.set(identity(row.kind, row.sourceId), { targetKind, targetId, value });
    }
    function attempt(entry: ExportRow, transform: () => void, children: ExportRow[] = []) {
        try { transform(); } catch (error) {
            if (!(error instanceof Fault) || error.status >= 500) throw error;
            exceptions.push(exception(entry, error.message));
            for (const row of children) exceptions.push(exception(row, 'Parent ' + entry.kind + ' ' + entry.sourceId + ' could not be carried'));
        }
    }
    const attachmentIds = new Set<string>();
    function attachmentLinks(parent: ExportRow, items: unknown) {
        const links = Array.isArray(items) ? items : items ? [items] : [];
        for (const [index, link] of links.entries()) {
            const nativeId = sourceId(object(link) ? link.id : link);
            const id = nativeId || parent.kind + ':' + parent.sourceId + ':' + (index + 1);
            // Both the item list and the PO detail can describe the same attachment.
            if (nativeId && attachmentIds.has(nativeId)) continue;
            if (nativeId) attachmentIds.add(nativeId);
            const ref = nestedRow(parent, 'attachment', {}, id);
            inputs.push(ref);
            exceptions.push(exception(ref, 'Procurify supplied an attachment reference; file bytes were absent and no URL was fetched'));
        }
    }
    const effects = new Map<string, { targetKind: string; targetId: string; value: Data }>();
    for (const entry of byKind('vendor')) attempt(entry, () => {
        const value = vendor(entry);
        publish(entry, 'supplier', value);
        if (object(entry.row.email_configurations) && Object.values(entry.row.email_configurations).some(config => config?.auto_po || config?.payment_remittance)) {
            changes.push({ kind: 'vendor', sourceId: entry.sourceId, reason: 'Automatic PO and remittance email preferences are source evidence only' });
        }
        if (value.sourceStatus === 'active') changes.push({ kind: 'vendor', sourceId: entry.sourceId, reason: 'Active source vendor requires native supplier screening before new purchases' });
    });
    for (const entry of byKind('request')) {
        const { row, sourceId: id } = entry, items = grouped.get(id) ?? [];
        grouped.delete(id);
        attempt(entry, () => {
            requireThat(row.legal_entity == null, 'Request needs a reviewed legal entity mapping');
            requireThat(items.length > 0 && items.length === row.item_count, 'Request item count differs. Supply every associated Order Items row with a unique ID');
            const currency = row.currency;
            checkCurrency(currency);
            const suppliers = new Set(items.map(item => sourceId(item.row.pref_vendor)));
            requireThat(suppliers.size === 1 && !suppliers.has(''), 'Request has mixed or missing vendor IDs');
            const supplier = identity('vendor', [...suppliers][0]), snapshot = supplierSnapshot(supplier);
            const lines = items.map(item => line(item.row, 'requestLine', currency));
            const freightMinor = items.reduce((sum, item) => sum + (item.row.approved_shipping_amount == null ? 0 : money(item.row.approved_shipping_amount)), 0);
            const taxMinor = items.reduce((sum, item) => sum + (item.row.approved_tax_amount == null ? 0 : money(item.row.approved_tax_amount)), 0);
            const sourceStatus = readStatus(row.status, requestStatuses);
            const requesterEmail = string(row.user?.email).trim().toLowerCase();
            const member = s.get('member:' + requesterEmail)?.value;
            const profileId = sourceId(row.user?.id);
            const owner = s.get('nativeApprovalOperator:' + requesterEmail)?.value;
            const requester = member?.procurify?.id === profileId ? member.procurify.operator
                : owner?.owner && ownerLinks.some(link => link.record === owner.id && link.sourceId === profileId && link.email === requesterEmail)
                    ? owner.id : undefined;
            const createdAt = timestamp(row.date);
            const value = {
                id: identity('request', id), sourceId: id, imported: true, status: 'imported', sourceStatus,
                title: string(row.description) || 'Request ' + (row.order_number ?? id), sourceNumber: row.order_number ?? row.num,
                currency: currency.name, location: string(row.branch?.name), costCentre: string(row.department?.name),
                supplier, supplierSnapshot: snapshot, lines, revision: 1, policy: null, terms: '',
                needDate: row.dateRequired == null ? '' : day(row.dateRequired), sourceNeedAt: string(row.dateRequired), createdAt,
                requester: requester ?? 'historical', requesterEmail: requester ? requesterEmail : '',
                requesterName: [string(row.user?.firstName), string(row.user?.lastName)].filter(Boolean).join(' '),
                ...totals(lines, null, row.totalPrice, freightMinor, taxMinor),
                sourceApproval: { status: sourceStatus, evidence: string(row.denial_comment) || null },
            };
            publish(entry, 'request', value, { header: row, items: items.map(item => item.row) });
            for (const [index, item] of items.entries()) carried.set(identity(item.kind, item.sourceId), { parentId: value.id, targetId: lines[index].id });
            if (!requester) changes.push({ kind: 'request', sourceId: id, reason: 'Requester has no exact migrated account link. Historical name retained.' });
        }, items);
    }
    for (const item of [...grouped.values()].flat()) exceptions.push(exception(item, 'Order item has no corresponding request in the supplied export'));
    for (const item of rows.filter(row => row.kind === 'requestLine')) {
        attachmentLinks(item, item.row.item_attachments);
        attachmentLinks(item, item.row.attachments);
    }
    const orderLineTargets = new Map<string, Data[]>();
    const indexLines = (order: Data) => {
        for (const item of order.lines) {
            const targets = orderLineTargets.get(item.sourceId) ?? [];
            if (!targets.some(target => target.id === order.id)) targets.push(order);
            orderLineTargets.set(item.sourceId, targets);
        }
    };
    for (const order of all(s, 'order').filter(row => row.id.startsWith(identity('order', '')) && !supplied.has(row.id))) indexLines(order);
    const acceptedOrders = new Set(byKind('order'));
    for (const entry of rows.filter(row => row.kind === 'order')) {
        const { row, sourceId: id } = entry;
        const items = Array.isArray(row.order_items) ? row.order_items : [];
        const children = items.map((item: unknown, index: number) => ({
            ...nestedRow(entry, 'orderLine', object(item) ? item : {}, id + '/' + (sourceId((item as Data)?.id) || 'missing:' + (index + 1))),
            index: index + 1,
        }));
        inputs.push(...children);
        for (const item of children) {
            attachmentLinks(item, item.row.item_attachments);
            attachmentLinks(item, item.row.attachments);
        }
        if (!acceptedOrders.has(entry)) {
            for (const child of children) exceptions.push(exception(child, 'Parent PO was a duplicate or conflicted'));
            continue;
        }
        attempt(entry, () => {
            requireThat(row.legal_entity == null, 'PO needs a reviewed legal entity mapping');
            requireThat((row.discount == null || row.discount.value === 0) && (row.other == null || money(row.other) === 0),
                'Source discounts or other charges need reconciliation');
            requireThat(children.length && children.length === row.item_count && new Set(children.map((child: ExportRow) => child.sourceId)).size === children.length, 'Purchase order item count or identities differ');
            const requestIds = new Set(children.map((child: ExportRow) => sourceId(child.row.orderNum)));
            requireThat(requestIds.size === 1 && !requestIds.has(''), 'Purse historical PO needs one exact source request');
            const request = identity('request', String([...requestIds][0]));
            const parent = existing('request', request);
            requireThat(parent, 'Source request absent or not carried');
            const supplier = identity('vendor', sourceId(row.pref_vendor?.id)), snapshot = supplierSnapshot(supplier);
            if (row.vendor_name) snapshot.name = label(row.vendor_name, 'PO vendor name');
            const addressFields = ['vendor_addressLineOne', 'vendor_city', 'vendor_state_province', 'vendor_postalCode', 'vendor_country'];
            if (addressFields.some(field => Object.hasOwn(row, field))) snapshot.address = addressFields.map(field => string(row[field])).filter(Boolean).join(', ');
            const currency = row.purchased_currency;
            checkCurrency(currency);
            const lines: Data[] = children.map((item: ExportRow) => {
                requireThat(item.row.purchase_order == null || sourceId(item.row.purchase_order) === id, 'Item identifies a different purchase order');
                const value = line(item.row, 'orderLine', currency);
                const source = parent.lines.find((candidate: Data) => candidate.sourceId === value.sourceId);
                requireThat(source, 'PO item does not match an exact request item ID');
                const accepted = decimal(item.row.receivedPassQty), rejected = decimal(item.row.receivedFailQty);
                return { ...value, accepted, rejected, sourceRequestLine: source.id, project: source.project, category: source.category };
            });
            const sourceStatus = readStatus(row.state, orderStatuses);
            const adoptionHold = procurifyAdoptionHold(row, sourceStatus, items);
            const value = {
                id: identity('order', id), sourceId: id, imported: true, status: 'imported', sourceStatus, title: parent.title,
                number: label(row.number || row.PO_Num, 'PO number'), request, requester: parent.requester, requesterEmail: parent.requesterEmail,
                location: parent.location, costCentre: parent.costCentre, revision: 1, sequence: 0, issuedAt: null,
                needDate: row.promise_date == null ? parent.needDate : day(row.promise_date), sourceNeedAt: string(row.promise_date), supplier, supplierSnapshot: snapshot,
                currency: currency.name, lines, policy: null, terms: string(row.payment_terms),
                createdAt: timestamp(row.date), sourceApproval: parent.sourceApproval,
                procurify: { adoptionHold, uuid: string(row.uuid), state: row.state, active: row.active ?? null, version: row.version ?? null,
                    fulfilmentStatus: string(row.fulfilment_status), notes: string(row.comment), closedAt: string(row.closed_date) },
                ...totals(lines, row.subtotal, row.total, row.freight == null ? 0 : money(row.freight),
                    row.cost_details?.tax_amount == null ? undefined : money(row.cost_details.tax_amount)),
            };
            // An unexplained residual must never become an invented tax charge.
            requireThat(row.cost_details?.tax_amount != null || value.taxMinor === 0, 'Source tax or price adjustments need reconciliation');
            publish(entry, 'order', value);
            for (const [index, item] of children.entries()) carried.set(identity(item.kind, item.sourceId), { parentId: value.id, targetId: lines[index].id });
            if (adoptionHold) changes.push({ kind: 'order', sourceId: id, reason: adoptionHold });
            indexLines(value);
        }, children);
        // PO line IDs can recur across POs, so the receipt identifies both.
    }
    for (const entry of byKind('receipt')) attempt(entry, () => {
        const { row, sourceId: id } = entry;
        requireThat(row.legal_entity == null, 'Receipt needs a reviewed legal entity mapping');
        const orders = orderLineTargets.get(sourceId(row.order_item)) ?? [];
        requireThat(orders.length === 1, 'Receipt item does not identify one carried PO line');
        const order = orders[0], item = order.lines.find((candidate: Data) => candidate.sourceId === sourceId(row.order_item));
        requireThat(order.status === 'imported' || s.has('receipt:' + identity('receipt', id)),
            'PO has already been adopted. Reconcile late source history with its native receiving balance.');
        const qText = decimal(row.pass_quantity);
        requireThat(qText !== '0', 'Receipt has no accepted quantity. Reject-only receipts have no native historical equivalent.');
        requireThat(row.fail_quantity == null || /^\d+(\.\d+)?$/.test(decimal(row.fail_quantity)), 'Negative receipt adjustments need reconciliation');
        const q = quantity(qText);
        requireThat(row.total_quantity == null || decimalsInReceipt(row.total_quantity) === decimalsInReceipt(row.pass_quantity) + decimalsInReceipt(row.fail_quantity ?? '0'),
            'Receipt total is inconsistent with accepted and rejected quantities');
        const createdAt = timestamp(row.created_at);
        const value = {
            id: identity('receipt', id), sourceId: id, imported: true, status: 'imported', order: order.id, line: item.id,
            quantity: qText, q, event: 'historical', at: createdAt, receivedDate: row.received_at == null ? null : date(row.received_at),
            createdAt, rejectedQuantity: string(row.fail_quantity), totalQuantity: string(row.total_quantity), edited: row.is_edited ?? null,
            receiverName: [string(row.created_by?.firstName), string(row.created_by?.lastName)].filter(Boolean).join(' '),
            reason: 'Historical Procurify receipt',
        };
        publish(entry, 'receipt', value);
    });
    const mapping: ImportMapping = { version: 'procurify-api-v1', map: row => ({ effects: [effects.get(identity(row.kind, row.sourceId))!] }) };
    const totalsByPeriod = new Map<string, Data>();
    for (const value of values.values()) {
        if (!value.lines) continue;
        const kind = value.request ? 'order' : 'request', period = value.createdAt.slice(0, 7);
        const key = canonicalJson([kind, value.supplier, value.costCentre, period, value.currency]);
        const aggregate = totalsByPeriod.get(key) ?? { kind, supplier: value.supplier, department: value.costCentre, period, currency: value.currency, records: 0, lines: 0, totalMinor: 0 };
        aggregate.records++;
        aggregate.lines += value.lines.length;
        aggregate.totalMinor = minor(aggregate.totalMinor + value.totalMinor);
        totalsByPeriod.set(key, aggregate);
    }
    const report = { ...exportReport(inputs, exceptions, carried), changes, reconciliation: [...totalsByPeriod.values()], fixtureOnly: false, unresolved: [] as string[], missingAttachments: [] as string[] };
    const receipt = new TextEncoder().encode(canonicalJson(report));
    artifacts.push({ name: procurifyReceiptFile, sha256: sha256(receipt), size: receipt.length,
        original: { status: 'available', base64: Buffer.from(receipt).toString('base64') } });
    const source: SourceBundle = { artifacts, records, diagnostics: exceptions.map(row => ({
        severity: 'warning', code: 'PROCURIFY_NOT_CARRIED', message: row.reason, kind: row.kind, sourceId: row.sourceId,
        location: { artifact: row.file, row: row.row },
    })) };
    return { source, mapping, report };
}

// Refuse changed source identities in preview before creating a resumable job.
export async function procurifyConflicts(db: D1Database, plan: ImportPlan) {
    const ids = plan.entries.map(entry => entry.identity);
    const { results } = await db.prepare(`
        SELECT planned.key AS ordinal, source.source_hash, source.effects_hash, source.mapping_version,
               native.revision AS current_revision, json_extract(p.record_json, '$.appliedRevision') AS applied_revision
        FROM json_each(?) planned JOIN ik_sources source ON source.identity=planned.value
        JOIN ik_jobs job ON job.id=source.job_id AND job.destination='main' AND job.namespace='procurify-api'
        LEFT JOIN ik_provenance p ON p.job_id=job.id AND p.source_identity=source.identity AND p.destination=job.destination AND p.reversed=0
        LEFT JOIN p_records native ON native.business=p.destination AND native.kind=p.target_kind AND native.id=p.target_id
    `).bind(JSON.stringify(ids)).all<{ ordinal: number; source_hash: string; effects_hash: string; mapping_version: string; current_revision: string | null; applied_revision: string | null }>();
    return results.flatMap(previous => {
        const entry = plan.entries[previous.ordinal];
        if (!previous.applied_revision || previous.current_revision !== previous.applied_revision)
            return [`${entry.source.kind} ${entry.source.sourceId} changed in Purse. Reconcile the current target before importing this packet.`];
        if (previous.source_hash === entry.source.payloadHash && previous.effects_hash === sha256(canonicalJson(entry.effects))
            && previous.mapping_version === plan.mappingVersion) return [];
        return [`${entry.source.kind} ${entry.source.sourceId} differs from the source or mapping already imported. Reconcile it before applying this packet.`];
    });
}
