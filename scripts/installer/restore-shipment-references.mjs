/** Keep portable history separate from installation-local supplier-link authority. */
export function validateShipmentReferences(all, get, check) {
    const references = all('shipmentReference'), audits = all('audit');
    for (const entry of references) {
        const order = get('order', entry.order), send = get('orderSend', entry.send), response = get('orderSupplierResponse', entry.response);
        const history = references.filter(prior => prior.order === order.id).sort((a, b) => a.version - b.version);
        check(send.mode === 'initial' && !order.imported && !order.adoption && !order.poDetails?.blanket && !order.recurring && (!order.purchaseType || order.purchaseType === 'goods') && order.lines.every(line => !line.service), 'shipment_source');
        check(send.order === order.id && entry.request === order.request && response.order === order.id && response.send === send.id && entry.revision === send.revision && response.revision === entry.revision && response.decision !== 'reject', 'shipment_binding');
        check(entry.erasure ? entry.trackingNumber === 'Personal data erased' : typeof entry.trackingNumber === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{5,79}$/.test(entry.trackingNumber), 'shipment_number');
        if (entry.advanceNotice === true) {
            check(entry.id !== response.id && ['accept', 'change'].includes(response.decision) && send.acknowledgment?.revision === entry.revision && send.acknowledgment.pdfSha256 === send.pdf.sha256 && entry.correctionOf === null, 'shipment_notice_binding');
            const recordedAt = typeof entry.at === 'string' ? Date.parse(entry.at) : NaN;
            check(recordedAt >= Date.parse(response.at) && recordedAt < Date.parse(send.expiresAt)
                && (!send.revokedAt || recordedAt <= Date.parse(send.revokedAt)), 'shipment_notice_time');
            check(typeof entry.expectedArrival === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry.expectedArrival) && Number.isFinite(Date.parse(entry.expectedArrival)) && new Date(entry.expectedArrival).toISOString().slice(0, 10) === entry.expectedArrival, 'shipment_notice_arrival');
            check(Array.isArray(entry.lines) && entry.lines.length > 0 && new Set(entry.lines.map(line => line?.line)).size === entry.lines.length && entry.lines.every(line => {
                const approved = order.lines.find(approved => approved.id === line?.line);
                return approved && Number.isSafeInteger(line.q) && line.q > 0 && line.q <= approved.q && line.quantity === (line.q / 1000).toFixed(3).replace(/\.?0+$/, '');
            }), 'shipment_notice_lines');
            check(entry.erasure || !history.some(prior => prior.version < entry.version && prior.advanceNotice && !prior.erasure && prior.send === entry.send && prior.carrier === entry.carrier && typeof prior.trackingNumber === 'string' && prior.trackingNumber.toUpperCase() === entry.trackingNumber.toUpperCase()), 'shipment_notice_package');
        } else {
            check(entry.advanceNotice === undefined && entry.id === response.id && response.shipmentReference === entry.id && entry.at === response.at, 'shipment_binding');
        }
        check(history.length <= 100 && history.every((item, index) => item.version === index + 1), 'shipment_versions');
        check(['UPS','FedEx','USPS','DHL'].includes(entry.carrier) && entry.source === 'supplier-reported' && entry.carrierStatus === 'unknown' && entry.actor === 'supplier-link' && entry.identityVerified === false, 'shipment_provenance');
        if (entry.correctionOf) {
            const prior = get('shipmentReference', entry.correctionOf);
            check(!prior.advanceNotice && prior.order === entry.order && prior.send === entry.send && prior.version < entry.version && references.filter(next => next.correctionOf === prior.id).length === 1 && typeof entry.reason === 'string' && entry.reason.trim().length && entry.reason.length <= 500, 'shipment_correction');
        } else check(entry.reason === null, 'shipment_reason');
        check(audits.some(audit => audit.action === 'shipment-reference-recorded' && audit.record === entry.order && audit.send === entry.send && audit.response === entry.response && audit.shipmentReference === entry.id && audit.revision === entry.revision && audit.carrier === entry.carrier && audit.trackingNumber === entry.trackingNumber && audit.correctionOf === entry.correctionOf && audit.reason === entry.reason && audit.at === entry.at && audit.advanceNotice === entry.advanceNotice && audit.expectedArrival === entry.expectedArrival && JSON.stringify(audit.lines) === JSON.stringify(entry.lines)), 'shipment_audit');
    }
    for (const response of all('orderSupplierResponse')) if (response.shipmentReference) check(get('shipmentReference', response.shipmentReference).response === response.id, 'shipment_response');
}
