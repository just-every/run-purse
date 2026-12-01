import { canonicalJson } from '@runeditrun/rer/modules/portability';
import { supplier } from './admin';
import { currentDecision } from './approval';
import { currentPrice } from './catalogue';
import { entityId, requireEntityPurchase } from './entities';
import { issueAllocatedOrder, nextOrderNumber } from './orders';
import { ordersForRequest, unallocatedLines } from './order-sources';
import { poProfileSnapshot } from './po-profiles';
import { purchaseChargeParts } from './po-charge-apportion.mjs';
import { reservationAvailable, requestTotal } from './requests';
import { lapsedSupplierDocuments } from './supplier-documents';
import { audit, get, put, requirePermission, requireThat, text, uid, type Actor, type Data, type State } from './types';

type Selection = { request: Data; lines: Data[] };

export function combinableRequest(request: Data) {
    return request.status === 'approved' && !request.imported && !request.adoption && !request.amends
        && !request.recurring && !request.recurringSeries && !request.cancellation && !request.buyerConversion
        && (!request.purchaseType || request.purchaseType === 'goods') && !request.poDetails?.blanket
        && !request.poDetails?.deposit && !request.poDetails?.depositTerms
        && request.lines.every((line: Data) => !line.service && (!line.supplier || line.supplier === request.supplier));
}

export function requireAllocationApproval(s: State, request: Data) {
    requireThat(combinableRequest(request), 'Select approved native ordinary goods', 409);
    requireEntityPurchase(s, request);
    const current = supplier(s, request.supplier);
    requireThat(request.supplierSnapshot?.id === request.supplier, 'Approved supplier identity is missing', 409);
    requireThat(!lapsedSupplierDocuments(s, request.supplier).length, 'Required supplier document has lapsed', 409);
    requireThat(!current.paymentTerms || current.paymentTerms === request.terms, 'Supplier payment terms changed; renew approval', 409);
    requireThat(!current.currency || current.currency === request.currency, 'Supplier currency changed; renew approval', 409);
    requireThat(!current.legalEntity || current.legalEntity === request.supplierSnapshot.legalEntity, 'Supplier legal entity changed; renew approval', 409);
    for (const line of request.lines) if (line.catalogue) {
        const item = get(s, 'catalogue', line.catalogue);
        requireThat(item.approved && currentPrice(item) && item.supplier === request.supplier && item.currency === request.currency && item.unitMinor === line.unitMinor,
            'Catalogue terms changed; renew approval', 409);
    }
    const approval = currentDecision(s, request);
    requireThat(reservationAvailable(s, request, 0), 'Current budget no longer authorizes the approved source', 409);
    return approval;
}

export function orderAllocations(s: State, a: Actor, selections: unknown): Selection[] {
    requireThat(Array.isArray(selections) && selections.length >= 2 && selections.length <= 100, 'Select lines from at least two requests');
    const seen = new Set<string>();
    return selections.map(selection => {
        requireThat(selection && typeof selection === 'object', 'Choose an approved source');
        const request = get(s, 'request', text(selection.request, 'Request', 200));
        requirePermission(s, a, 'po.convert', request);
        requirePermission(s, a, 'po.issue', request);
        requireThat(!seen.has(request.id), 'Select each source request once');
        seen.add(request.id);
        requireThat(selection.revision === request.revision, 'Approved source revision changed', 409);
        const ids = selection.lines;
        requireThat(Array.isArray(ids) && ids.length > 0 && ids.length <= request.lines.length && new Set(ids).size === ids.length, 'Select distinct approved lines');
        const lines = unallocatedLines(s, request).filter(line => ids.includes(line.id));
        requireThat(lines.length === ids.length, 'Selected lines are already allocated or outside the approved revision', 409);
        return { request, lines };
    });
}

export function allocationGroupKey(request: Data) {
    return JSON.stringify([request.supplier, entityId(request), request.currency, request.terms]);
}

export function allocateOrder(s: State, a: Actor, selections: Selection[], issue: boolean) {
    const first = selections[0].request;
    const compatible = allocationGroupKey(first);
    const lines: Data[] = [], charges: Data[] = [], sourceRequests: Data[] = [];
    let documentProfile: Data | undefined;
    const profileTerms = ({ id, version, location, purchaseType, shipTo, ...terms }: Data) => terms;
    for (const { request, lines: selected } of selections) {
        requirePermission(s, a, 'po.convert', request);
        if (issue) requirePermission(s, a, 'po.issue', request);
        requireThat(selected.length > 0, 'Approved lines already allocated to a PO', 409);
        requireThat(!ordersForRequest(s, request.id).some(order => !order.sourceRequests), 'Source request already has a purchase order', 409);
        requireThat(allocationGroupKey(request) === compatible
            && canonicalJson(request.supplierSnapshot) === canonicalJson(first.supplierSnapshot)
            && canonicalJson(request.poDetails ?? {}) === canonicalJson(first.poDetails ?? {}),
            'Selected requests must share supplier identity, legal entity, currency and commercial terms', 409);
        const approval = requireAllocationApproval(s, request);
        const profile: Data = poProfileSnapshot(s, { ...request, lines: selected }, a);
        documentProfile ??= profile;
        requireThat(canonicalJson(profileTerms(profile)) === canonicalJson(profileTerms(documentProfile)), 'Selected lines require matching PO document terms', 409);
        const { charges: approvedCharges, apportioned } = purchaseChargeParts(request);
        const indexes = selected.map(line => request.lines.indexOf(line));
        const sourceCharges = approvedCharges.flatMap((charge, index) => {
            const amountMinor = indexes.reduce((sum, lineIndex) => sum + apportioned[index][lineIndex], 0);
            return amountMinor ? [{ ...charge, id: uid(), amountMinor }] : [];
        });
        charges.push(...sourceCharges);
        sourceRequests.push({ request: request.id, revision: request.revision, policy: request.policy,
            approvalActor: approval.actor, approvalVersion: approval.operatorVersion, approvalOwner: approval.owner === true,
            ...(approval.chainProofs ? { approvalProofs: approval.chainProofs } : {}) });
        selected.forEach((line, index) => {
            const sourceAmountMinor = line.totalMinor + apportioned.reduce((sum, parts) => sum + parts[indexes[index]], 0);
            const destination = [profile.shipTo.name, profile.shipTo.address, profile.shipTo.attention].filter(Boolean).join(', ');
            lines.push({ ...structuredClone(line), id: uid(), sourceLine: line.id, sourceRequest: request.id, sourceRevision: request.revision,
                sourceAmountMinor, costCentre: line.costCentre ?? request.costCentre, location: line.location ?? request.location,
                ...(line.glAccount || request.glAccount ? { glAccount: line.glAccount || request.glAccount } : {}),
                ...(line.class || request.class ? { class: line.class || request.class } : {}),
                needDate: line.needDate ?? request.needDate, shipTo: line.shipTo || destination });
        });
    }
    requireThat(lines.length <= 100 && charges.length <= 30, 'One PO supports up to 100 goods lines and 30 charge lines');
    const chargeTotal = (kind: string) => charges.filter(charge => charge.kind === kind).reduce((total, charge) => total + charge.amountMinor, 0);
    const order: Data = { ...nextOrderNumber(s, first), ...sourceRequests[0], sourceRequests, documentProfile,
        ...(first.entity ? { entity: first.entity, entitySnapshot: structuredClone(first.entitySnapshot) } : {}),
        ...(first.poDetails ? { poDetails: structuredClone(first.poDetails) } : {}),
        supplier: first.supplier, supplierSnapshot: structuredClone(first.supplierSnapshot), currency: first.currency, terms: first.terms,
        location: first.location, costCentre: first.costCentre, needDate: lines.map(line => line.needDate).sort()[0], lines, charges,
        freightMinor: chargeTotal('freight'), taxMinor: chargeTotal('tax'), otherChargesMinor: chargeTotal('other'),
        generatedAt: new Date().toISOString(), status: 'prepared', issuedAt: null };
    order.totalMinor = requestTotal(order);
    requirePermission(s, a, 'po.convert', order);
    if (issue) requirePermission(s, a, 'po.issue', order);
    put(s, 'order', order.id, order);
    for (const source of sourceRequests) audit(s, a, 'convert', order.id, { request: source.request, revision: source.revision });
    return issue ? issueAllocatedOrder(s, a, order, 'Issue selected approved goods lines') : order;
}
