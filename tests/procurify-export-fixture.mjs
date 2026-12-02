import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

const fixture = new URL('./fixtures/procurify-export/', import.meta.url);
const endpoints = {
    'users-pending.json': '/api/v3/users/?pending_invite=true', 'users-1.json': '/api/v3/users/?pending_invite=false', 'users-2.json': '/api/v3/users/?pending_invite=false', 'vendors.json': '/api/v3/vendors/',
    'requests.json': '/api/v2/global/orders/', 'order-items.json': '/api/v3/order-items/', 'receipts.json': '/api/v3/receipt/items/',
};
export const business = { name: 'Minuit Components', currencies: ['USD'], locations: ['Montréal – Atelier'], costCentres: ['Fabrication'], projects: ['Tooling'] };
export const roles = { 30: 'requester', 31: 'receiver' };
export const ids = {
    supplier: 'procurify-api:vendor:4001', request: 'procurify-api:request:5001',
    order: 'procurify-api:order:7001', archived: 'procurify-api:order:7002', receipt: 'procurify-api:receipt:8001',
    member: 'staff001@example.com', inactive: 'staff009@example.com',
};
export async function files() {
    const inputs = await Promise.all((await readdir(fixture)).sort().map(async filename => ({
        filename, endpoint: endpoints[filename] ?? (filename.startsWith('vendor-')
            ? '/api/v3/vendors/' + filename.slice(7, -5) + '/' : '/api/v2/purchase_orders/' + filename.slice(3, -5) + '/'),
        json: await readFile(new URL(filename, fixture), 'utf8'),
    })));
    return { people: inputs.filter(input => input.endpoint.startsWith('/api/v3/users/?')), purchasing: inputs.filter(input => !input.endpoint.startsWith('/api/v3/users/?')) };
}
export const expected = {
    user: { input: 111, carried: 108, notCarried: 3 },
    vendor: { input: 25, carried: 24, notCarried: 1 },
    request: { input: 48, carried: 48, notCarried: 0 },
    requestLine: { input: 72, carried: 72, notCarried: 0 },
    order: { input: 24, carried: 24, notCarried: 0 },
    orderLine: { input: 36, carried: 36, notCarried: 0 },
    receipt: { input: 37, carried: 35, notCarried: 2 },
    attachment: { input: 1, carried: 0, notCarried: 1 },
};
export async function runImport(post, inputs, beforeFirstCommit = async () => {}) {
    const start = performance.now();
    const peopleInput = { files: inputs.people, roles };
    const people = await post('procurify-people/preview', peopleInput);
    await beforeFirstCommit(people);
    const users = await post('procurify-people/commit', { ...peopleInput, fingerprint: people.fingerprint });
    const usersMs = performance.now() - start;
    const purchaseInput = { format: 'procurify-api', files: inputs.purchasing };
    const preview = await post('import/preview', purchaseInput);
    let { job, report } = await post('import/commit', { ...purchaseInput, fingerprint: preview.plan.fingerprint });
    let resumes = 0;
    while (job.state !== 'completed') {
        const previous = job.checkpoint;
        job = await post('import/resume', { id: job.id, mappingVersion: job.mappingVersion });
        assert.ok(job.checkpoint > previous || job.state === 'completed', 'Resume stalled');
        assert.ok(++resumes <= 100, 'Import failed to complete in 100 resumes');
    }
    assert.deepEqual(report, preview.report);
    return { users, job, report, usersMs, purchasingMs: performance.now() - start - usersMs, resumes };
}

export function reconcile(data, result) {
    assert.deepEqual({ ...result.users.report.counts, ...result.report.counts }, expected);
    const counted = {
        user: data.member.length, vendor: data.supplier.length, request: data.request.length,
        requestLine: data.request.flatMap(row => row.lines).length, order: data.order.length,
        orderLine: data.order.flatMap(row => row.lines).length, receipt: data.receipt.length,
        attachment: data.attachment.length,
    };
    for (const [kind, count] of Object.entries(counted)) assert.equal(count, expected[kind].carried, kind);
    for (const row of result.report.records) {
        const collection = { vendor: data.supplier, request: data.request, requestLine: data.request.flatMap(row => row.lines),
            order: data.order, orderLine: data.order.flatMap(row => row.lines), receipt: data.receipt }[row.kind];
        assert.ok(collection.some(record => record.id === row.targetId), row.kind + ' ' + row.sourceId);
    }
    for (const kind of ['commitment', 'revision', 'decision', 'invoice']) assert.equal(data[kind].length, 0);
}

export function spotCheck(data, audience) {
    const byId = (kind, id) => {
        const value = data[kind].find(row => row.id === id);
        assert.ok(value, kind + ' ' + id);
        return value;
    };
    const request = byId('request', ids.request), order = byId('order', ids.order), receipt = byId('receipt', ids.receipt);
    assert.equal(request.title, 'Étalonnage « en quart de nuit »');
    assert.equal(request.sourceStatus, 'purchased');
    assert.equal(request.status, 'imported');
    assert.equal(request.sourceNeedAt, '2026-11-15T23:50:00-08:00');
    assert.equal(request.needDate, '2026-11-15');
    assert.equal(request.createdAt, '2026-10-31T23:51:19-07:00');
    assert.equal(request.requesterEmail, ids.member);
    assert.equal(request.requesterName, 'Zoë Faulkner');
    assert.equal(request.supplier, ids.supplier);
    assert.equal(request.costCentre, 'Fabrication');
    assert.equal(request.location, 'Montréal – Atelier');
    assert.equal(request.currency, 'USD');
    assert.equal(request.totalMinor, 9998);
    assert.deepEqual(request.lines.map(line => [line.description, line.quantity, line.unitMinor, line.totalMinor, line.glAccount, line.unit, line.sku]), [
        ['Étalon μm, “A1”', '4', 1250, 5000, '06110', 'ea', 'SKU-01'],
        ['Atelier part 001/2', '2.5', 1999, 4998, '06110', 'ea', 'SKU-02'],
    ]);
    assert.equal(request.lines[0].note, 'Protéger le colis.\nDo not stack.');
    assert.equal(order.request, request.id);
    assert.equal(order.number, 'HV-0001');
    assert.equal(order.sourceNeedAt, '2026-11-13T23:45:00-08:00');
    assert.equal(order.needDate, '2026-11-13');
    assert.equal(order.terms, 'Net 30');
    assert.equal(order.createdAt, request.createdAt);
    assert.equal(order.issuedAt, null);
    assert.equal(order.sourceStatus, 'purchased');
    assert.equal(order.procurify.fulfilmentStatus, 'partial');
    assert.equal(order.procurify.version, 2);
    assert.equal(order.procurify.notes, 'Prévenir l’atelier, quai 2.\n' + 'Inspection détaillée. '.repeat(80));
    assert.equal(order.freightMinor, 200);
    assert.equal(order.taxMinor, 0);
    assert.equal(order.totalMinor, 10198);
    assert.deepEqual(order.lines.map(line => line.sourceRequestLine), request.lines.map(line => line.id));
    assert.equal(receipt.order, order.id);
    assert.equal(receipt.line, order.lines[0].id);
    assert.equal(receipt.quantity, '1');
    assert.equal(receipt.rejectedQuantity, '0.50000');
    assert.equal(receipt.totalQuantity, '1.50000');
    assert.equal(receipt.edited, true);
    assert.equal(receipt.receivedDate, '2026-11-01');
    assert.equal(receipt.at, '2026-11-01T09:02:03+05:30');
    assert.equal(receipt.event, 'historical');
    assert.equal(receipt.receiverName, 'Noor Faulkner');
    if (audience === 'owner') {
        const person = byId('member', ids.member), supplier = byId('supplier', ids.supplier), inactive = byId('member', ids.inactive);
        assert.equal(person.name, 'Zoë Faulkner');
        assert.equal(person.active, true);
        assert.deepEqual(person.roles, ['requester']);
        assert.equal(person.procurify.position, 'Technicienne d’atelier');
        assert.equal(person.procurify.phone, '+1 514 555 0113');
        assert.equal(person.procurify.department, 'Fabrication');
        assert.equal(person.procurify.location, 'Montréal – Atelier');
        assert.equal(inactive.active, false);
        assert.equal(supplier.name, 'Réserve mécatronique 合同');
        assert.equal(supplier.status, 'pending_review');
        assert.equal(supplier.sourceStatus, 'active');
        assert.equal(supplier.address, '17 rue des Érables, Quai 2, Montréal, QC, H2X 1A1, CA');
        assert.deepEqual(supplier.contacts, [{ name: 'Åsa Bell', email: 'orders1@example.com' }]);
        assert.equal(supplier.procurify.externalId, 'SUP-0001');
        assert.equal(supplier.procurify.modifiedAt, '2026-11-01T09:02:03+05:30');
        assert.equal(byId('supplier', 'procurify-api:vendor:4003').status, 'blocked');
        assert.equal(byId('order', ids.archived).sourceStatus, 'cancelled');
    } else {
        assert.equal(data.member.length, 0);
        assert.ok(data.people.some(person => person.email === ids.member && person.name === 'Zoë Faulkner'));
        assert.ok(!data.order.some(row => row.id === ids.archived));
        assert.equal(data.request.length, 1);
    }
}
