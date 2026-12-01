import { all, date, qty, quantity, requireThat, text, uid, type Data, type State } from './types';

export const shipmentCarriers = ['UPS', 'FedEx', 'USPS', 'DHL'];
export function shipmentHistory(state: State, order: string) {
    return all(state, 'shipmentReference').filter(entry => entry.order === order)
        .sort((left, right) => left.version - right.version);
}
export function ordinaryShipmentOrder(order: Data) {
    return !order.imported && !order.adoption && !order.poDetails?.blanket && !order.recurring
        && (!order.purchaseType || order.purchaseType === 'goods') && order.lines.every((line: Data) => !line.service);
}

export function mayReportShipment(order: Data, event: Data) {
    return event.mode === 'initial' && order.status === 'issued' && ordinaryShipmentOrder(order)
        && event.acknowledgment?.revision === order.revision && event.acknowledgment.pdfSha256 === event.pdf.sha256
        && ['accept', 'change'].includes(event.response?.decision);
}

function validateTracking(input: Data) {
    requireThat(shipmentCarriers.includes(input.carrier), 'Choose UPS, FedEx, USPS or DHL');
    requireThat(typeof input.trackingNumber === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{5,79}$/.test(input.trackingNumber), 'Tracking number must contain 6 to 80 letters, digits or hyphens');
}

function samePackage(entry: Data, input: Data) {
    return !entry.erasure && entry.carrier === input.carrier && entry.trackingNumber.toUpperCase() === input.trackingNumber.toUpperCase();
}

/** An optional reference is evidence from the same exact-response capability. */
export function prepareShipmentReference(state: State, order: Data, event: Data, response: Data, body: Data) {
    requireThat(body.order === undefined || body.order === order.id, 'Shipment belongs to another order', 409);
    if (body.shipment === undefined) return null;
    const input = body.shipment;
    requireThat(event.mode === 'initial' && ordinaryShipmentOrder(order), 'Shipment references require an initial ordinary-goods order', 409);
    requireThat(input && typeof input === 'object' && !Array.isArray(input), 'Shipment reference object required');
    requireThat(response.decision !== 'reject', 'A rejected order cannot report a shipment', 409);
    requireThat(input.order === undefined || input.order === order.id, 'Shipment belongs to another order', 409);
    requireThat(input.revision === undefined || input.revision === event.revision, 'Shipment belongs to another approved revision', 409);
    validateTracking(input);
    const history = shipmentHistory(state, order.id), correctionOf = input.correctionOf ? text(input.correctionOf, 'Reference to correct', 250) : null;
    requireThat(history.length < 100, 'This order has reached its shipment-reference limit', 409);
    const corrected = correctionOf && history.find(entry => entry.id === correctionOf);
    requireThat(!correctionOf || corrected && !corrected.erasure && !corrected.advanceNotice && corrected.send === event.id
        && !history.some(entry => entry.correctionOf === correctionOf), 'Choose a current reference from this exact order and send', 409);
    const active = history.filter(entry => !entry.advanceNotice && !entry.erasure && !history.some(next => next.correctionOf === entry.id));
    requireThat(!active.some(entry => samePackage(entry, input)), 'This shipment reference is already recorded', 409);
    return { id: response.id, order: order.id, request: order.request, send: event.id, revision: event.revision,
        response: response.id, version: history.length + 1, carrier: input.carrier, trackingNumber: input.trackingNumber,
        correctionOf, reason: correctionOf ? text(input.reason, 'Correction reason', 500) : null,
        source: 'supplier-reported', carrierStatus: 'unknown', actor: 'supplier-link', identityVerified: false, at: response.at };
}

/** An advance notice is separate evidence, even when acknowledgment supplied the tracking number. */
export function prepareAdvanceShipmentNotice(state: State, order: Data, event: Data, body: Data) {
    requireThat(mayReportShipment(order, event), 'Accept this exact purchase order before reporting a shipment', 409);
    requireThat(body.revision === event.revision && event.revision === order.revision, 'Shipment belongs to another approved revision', 409);
    requireThat(body.order === undefined || body.order === order.id, 'Shipment belongs to another order', 409);
    validateTracking(body);
    const expectedArrival = date(body.expectedArrival, 'Expected arrival');
    requireThat(Array.isArray(body.lines) && body.lines.length > 0 && body.lines.length <= order.lines.length, 'Enter a shipped quantity for at least one order line');
    const quantities = new Map<string, number>();
    for (const input of body.lines) {
        const line = input && order.lines.find((line: Data) => line.id === input.line);
        requireThat(line && !quantities.has(line.id), 'Shipment line is duplicated or outside this exact order', 409);
        const q = quantity(input.quantity);
        requireThat(q <= line.q, 'Shipped quantity exceeds the approved line quantity');
        quantities.set(line.id, q);
    }
    const lines = order.lines.filter((line: Data) => quantities.has(line.id)).map((line: Data) => {
        const q = quantities.get(line.id)!;
        return { line: line.id, quantity: qty(q), q };
    });
    const history = shipmentHistory(state, order.id);
    const existing = history.find(entry => entry.advanceNotice && entry.send === event.id && samePackage(entry, body));
    if (existing) {
        requireThat(existing.expectedArrival === expectedArrival && JSON.stringify(existing.lines) === JSON.stringify(lines), 'This package already has a shipment notice with different details. Contact the buyer.', 409);
        return { entry: existing, replay: true };
    }
    requireThat(history.length < 100, 'This order has reached its shipment-reference limit', 409);
    const entry = { id: uid(), order: order.id, request: order.request, send: event.id, revision: event.revision,
        response: event.response.id, version: history.length + 1, carrier: body.carrier, trackingNumber: body.trackingNumber,
        advanceNotice: true, expectedArrival, lines, correctionOf: null, reason: null,
        source: 'supplier-reported', carrierStatus: 'unknown', actor: 'supplier-link', identityVerified: false, at: new Date().toISOString() };
    return { entry, replay: false };
}
