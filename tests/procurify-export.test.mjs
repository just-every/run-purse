import assert from 'node:assert/strict';
import test from 'node:test';
import { harness } from './purse-harness.mjs';
import { business, files, ids, reconcile, roles, runImport, spotCheck } from './procurify-export-fixture.mjs';
import { validatePurchasingArchive } from '../scripts/installer/restore-validation.mjs';

test('the Procurify export door reconciles purchasing data and activates existing people without invites', async t => {
    const h = await harness();
    t.after(() => h.close());
    await h.command('business', business);
    const inputs = await files();
    const snapshot = async () => Promise.all([
        'SELECT * FROM p_records ORDER BY kind,id', 'SELECT * FROM oa_operators ORDER BY id',
        'SELECT * FROM oa_tokens ORDER BY id', 'SELECT * FROM ik_jobs ORDER BY id',
    ].map(async sql => (await h.db.prepare(sql).all()).results));
    const post = async (path, body, status = 200, cookie = h.owner) => {
        const response = await h.send('/api/purse/' + path, body, cookie);
        assert.equal(response.status, status, path + ': ' + (response.value?.error ?? 'unexpected status'));
        return response.value;
    };
    const before = await snapshot();
    const first = await runImport(post, inputs, async people => {
        assert.equal(people.report.toCreate, 108);
        await post('procurify-people/preview', { files: [inputs.people[0]], roles }, 400);
        await post('procurify-people/preview', { files: inputs.people, roles }, 401, '');
        await post('procurify-people/commit', { files: inputs.people, roles: { ...roles, 30: 'buyer' }, fingerprint: people.fingerprint }, 409);
        assert.deepEqual(await snapshot(), before, 'Preview or failed commit wrote records');
    });
    assert.equal(first.users.created, 108);
    assert.equal(first.users.report.exceptions.length, 3);
    assert.match(first.users.report.exceptions[0].reason, /duplicate/i);
    assert.match(first.users.report.exceptions[1].reason, /no owner-reviewed mapping/);
    assert.match(first.users.report.exceptions[2].reason, /invitation was pending/);
    assert.deepEqual(first.report.exceptions.map(row => row.kind).sort(), ['attachment', 'receipt', 'receipt', 'vendor']);
    assert.equal(h.messages.length, 0);
    const applied = await snapshot(), data = (await h.state()).data;
    reconcile(data, first);
    spotCheck(data, 'owner');
    assert.equal(applied[1].filter(row => row.status === 'active' && row.role === 'member').length, 96);
    assert.equal(applied[1].filter(row => row.status === 'inactive').length, 12);
    assert.ok(applied[2].every(row => row.kind !== 'invite'));
    assert.ok(validatePurchasingArchive(applied[0]));
    const second = await runImport(post, inputs);
    assert.equal(second.users.created, 0);
    assert.equal(second.users.report.alreadyPresent, 108);
    assert.equal(second.job.id, first.job.id);
    assert.deepEqual(await snapshot(), applied);
    assert.equal(h.messages.length, 0);
    const changed = { format: 'procurify-api', files: inputs.purchasing.map(file => file.filename === 'vendors.json'
        ? { ...file, json: file.json.replaceAll('SUP-0001', 'SUP-CHANGED') } : file) };
    const drift = await post('import/preview', changed);
    assert.match(drift.report.unresolved[0], /vendor 4001 differs/);
    await post('import/commit', { ...changed, fingerprint: drift.plan.fingerprint }, 409);
    assert.deepEqual(await snapshot(), applied);
    await h.command('adopt-order-preview', { id: ids.archived }, h.owner, 409);

    // A person requesting ordinary sign-in after cutover uses their existing active
    // account. The test harness intercepts this user-initiated mail locally.
    const signIn = await h.send('/auth/magic-link', { email: ids.member });
    assert.equal(signIn.status, 202);
    assert.equal(h.messages.length, 1);
    const token = new URL(h.messages[0].text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]).searchParams.get('token');
    const confirmed = await h.send('/auth/confirm', { token });
    assert.equal(confirmed.status, 303);
    const customer = await h.state(confirmed.cookie);
    spotCheck(customer.data, 'customer');
    await post('procurify-people/preview', { files: inputs.people, roles }, 403, confirmed.cookie);
    await post('import/preview', { format: 'procurify-api', files: inputs.purchasing }, 403, confirmed.cookie);
    const signedOut = await h.send('/api/purse/state');
    assert.equal(signedOut.status, 401);
    const retained = await post('import/status', { id: first.job.id, mappingVersion: first.job.mappingVersion });
    assert.equal(retained.originals.length, inputs.purchasing.length + 1);
    assert.deepEqual(retained.report.procurify, first.report);
    const original = retained.originals.find(file => file.name === 'po-7001.json');
    assert.equal(Buffer.from(original.original.base64, 'base64').toString(), inputs.purchasing.find(file => file.filename === 'po-7001.json').json);
    await h.command('screen-supplier', { id: ids.supplier });
    const policy = await h.command('policy', { name: 'Tooling budget', currency: 'USD', category: '*', project: '*',
        approver: 'owner@example.test', limitMinor: 100_000, budgetMinor: 100_000 });
    const adoption = { id: ids.order, policy: policy.id, location: business.locations[0],
        costCentre: business.costCentres[0], project: business.projects[0], receiver: 'staff007@example.com' };
    const review = await h.command('adopt-order-preview', adoption);
    assert.deepEqual(review.lines.map(line => line.received), [1000, 1000]);
    assert.equal(review.remainingMinor, 6884);
    // A separate receipt packet can still have an unapplied page when the owner adopts the PO.
    const receiptSource = JSON.parse(inputs.purchasing.find(file => file.filename === 'receipts.json').json);
    const other = receiptSource.data.find(row => row.order_item !== receiptSource.data[0].order_item
        && !data.order.find(order => order.id === ids.order).lines.some(line => line.sourceId === String(row.order_item)));
    const later = Array.from({ length: 41 }, (_, index) => ({
        ...(index === 40 ? receiptSource.data[0] : other), id: 20000 + index, pass_quantity: '0.001',
        fail_quantity: '0', total_quantity: '0.001',
    }));
    const receiptInput = records => ({ format: 'procurify-api', files: [{ filename: 'later.json', endpoint: '/api/v3/receipt/items/',
        json: JSON.stringify({ pagination: { next: null, num_pages: 1, current_page: 1, count: records.length }, data: records }) }] });
    const pending = receiptInput(later);
    const pendingPreview = await post('import/preview', pending);
    const { job: pendingJob } = await post('import/commit', { ...pending, fingerprint: pendingPreview.plan.fingerprint });
    assert.equal(pendingJob.checkpoint, 40);
    const adopted = await h.command('adopt-order', { ...adoption, fingerprint: review.fingerprint, reviewed: true, reason: 'Cutover balance reconciled' });
    assert.equal(adopted.number, 'HV-0001');
    assert.equal(adopted.issuedAt, null);
    assert.equal(h.messages.length, 1);
    const received = await h.command('receipt', { order: adopted.id, line: adopted.lines[0].id, event: 'receive', quantity: '1', reason: 'Native receiving after cutover' });
    assert.equal(received.q, 1000);
    const lateId = 'procurify-api:receipt:20040';
    await t.test('a queued historical receipt cannot change the reviewed opening balance after adoption', async () => {
        const jobInput = { id: pendingJob.id, mappingVersion: pendingJob.mappingVersion };
        const refused = await h.send('/api/purse/import/resume', jobInput, h.owner);
        assert.ok(refused.status >= 400 && refused.value.error);
        assert.equal((await post('import/status', jobInput)).job.checkpoint, pendingJob.checkpoint);
        assert.ok(!(await h.state()).data.receipt.some(row => row.id === lateId));
    });
    await t.test('a new preview accounts for late history on an adopted PO', async () => {
        const preview = await post('import/preview', receiptInput([{ ...later[40], id: 20041 }]));
        assert.equal(preview.report.counts.receipt.notCarried, 1);
    });
    assert.ok(validatePurchasingArchive((await snapshot())[0]));
    console.log(JSON.stringify({ counts: first.report.counts, users: first.users.report.counts, usersMs: Math.round(first.usersMs),
        purchasingMs: Math.round(first.purchasingMs), resumes: first.resumes, replayMs: Math.round(second.usersMs + second.purchasingMs) }));
});

function page(filename, endpoint, data) {
    return { filename, endpoint, json: JSON.stringify({ metadata: { pagination: {
        count: data.length, current_page: 1, num_pages: 1, next: null,
    } }, data }) };
}

test('Procurify review checks source scope, line economics and the original PO before native writes', async t => {
    const h = await harness();
    t.after(() => h.close());
    await h.command('business', business);
    const inputs = await files();
    const source = name => JSON.parse(inputs.purchasing.find(file => file.filename === name).json).data;
    const person = JSON.parse(inputs.people[0].json).data[0];
    const vendor = source('vendors.json')[0], request = source('requests.json')[0];
    const items = source('order-items.json').filter(item => item.orderNum === request.num);
    const po = source('po-7001.json');
    const post = async (path, body, expectedStatus = 200) => {
        const response = await h.send('/api/purse/' + path, body, h.owner);
        assert.equal(response.status, expectedStatus, response.value?.error);
        return response.value;
    };
    function packet(change = () => {}) {
        const source = structuredClone({ vendor, request, items, po });
        change(source);
        return { format: 'procurify-api', files: [
            page('vendors.json', '/api/v3/vendors/', [source.vendor]),
            page('requests.json', '/api/v2/global/orders/', [source.request]),
            page('items.json', '/api/v3/order-items/', source.items),
            { filename: 'po.json', endpoint: '/api/v2/purchase_orders/7001/', json: JSON.stringify({ data: source.po }) },
        ] };
    }
    const roster = row => ({ roles, files: [page('people.json', '/api/v3/users/?pending_invite=false', [row])] });
    await t.test('a reviewed role cannot discard assigned entity or location boundaries', async () => {
        const input = roster({ ...person, legal_entities: [{ id: 17, name: 'Subsidiary' }], legal_entity_access: 'assigned', location_access: 'assigned' });
        const preview = await post('procurify-people/preview', input);
        const result = await post('procurify-people/commit', { ...input, fingerprint: preview.fingerprint });
        assert.deepEqual(result.report.counts.user, { input: 1, carried: 0, notCarried: 1 });
        assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM oa_operators WHERE email=?').bind(person.email).first()).n, 0);
    });
    for (const [description, kind, change] of [
        ['restricted vendor', 'vendor', s => { s.vendor.availability = { legal_entities: { scope: 'restricted', entities: [{ id: 17 }] } }; }],
        ['entity-specific request', 'request', s => { s.request.legal_entity = { id: 17 }; }],
        ['entity-specific request item', 'request', s => { s.items[0].legal_entity = { id: 17 }; }],
        ['entity-specific PO', 'order', s => { s.po.legal_entity = { id: 17 }; }],
        ['offsetting unmapped discount and charge', 'order', s => { s.po.discount = { type: 'amount', value: 4 }; s.po.other = '4.00'; }],
        ['conflicting line currency IDs', 'order', s => { s.po.order_items[0].currency.id = 99; }],
        ['different per-line subtotal with the same header', 'order', s => { s.po.order_items[0].cost_details = { subtotal: '49.98' }; }],
        ['line identifying another purchase order', 'order', s => { s.po.order_items[0].purchase_order = 7002; }],
        ['unknown PO state', 'order', s => { s.po.state = 2; }],
    ]) await t.test(description, async () => {
        const { report, plan } = await post('import/preview', packet(change));
        assert.equal(report.counts[kind].notCarried, 1);
        assert.ok(report.exceptions.some(row => row.kind === kind && row.reason));
        assert.ok(!plan.entries.some(entry => entry.source.kind === kind));
    });
    await t.test('two POs containing the same source item have independently addressable lines', async () => {
        const input = packet();
        const second = structuredClone(po);
        second.procurify_PO = 7777; second.number = 'Second PO';
        for (const item of second.order_items) item.purchase_order = 7777;
        input.files.push({ filename: 'another-po.json', endpoint: '/api/v2/purchase_orders/7777/', json: JSON.stringify({ data: second }) });
        const { report, plan } = await post('import/preview', input);
        const links = report.records.filter(row => row.kind === 'orderLine');
        assert.equal(links.length, 4);
        const orders = plan.entries.filter(entry => entry.source.kind === 'order').map(entry => entry.effects[0].value);
        for (const link of links) {
            const parent = orders.find(order => order.id === link.parentId);
            const line = parent?.lines.find(item => item.id === link.targetId);
            assert.ok(line && parent.sourceId + '/' + line.sourceId === link.sourceId);
        }
    });
    await t.test('original PO counterparty and address survive a subsequent vendor rename', async () => {
        const { plan } = await post('import/preview', packet(s => {
            s.po.vendor_name = 'Vendor at issue'; s.po.vendor_addressLineOne = 'Original dock';
            s.po.vendor_city = 'Québec'; s.po.vendor_country = 'CA';
        }));
        const snapshot = plan.entries.find(entry => entry.source.kind === 'order').effects[0].value.supplierSnapshot;
        assert.equal(snapshot.name, 'Vendor at issue');
        assert.equal(snapshot.address, 'Original dock, Québec, CA');
    });
    await t.test('links on conflicting request lines remain in the exception inventory', async () => {
        const { report } = await post('import/preview', packet(s => {
            s.items.push({ ...s.items[0], item_attachments: [9020] });
        }));
        assert.ok(report.exceptions.some(row => row.kind === 'attachment' && row.sourceId === '9020'));
    });
    await t.test('protected export fields are rejected before purchase originals are retained', async () => {
        const input = packet(s => { s.vendor.tax_documents = [{ id: 7, file: 'private-document-reference' }]; });
        await post('import/preview', input, 400);
    });

    await t.test('an entity-specific receipt cannot join an unscoped order by item number', async () => {
        const input = packet();
        const receipt = source('receipts.json')[0];
        input.files.push({ endpoint: '/api/v3/receipt/items/', filename: 'receipt.json', json: JSON.stringify({
            pagination: { count: 1, current_page: 1, num_pages: 1, next: null }, data: [{ ...receipt, legal_entity: { id: 17 } }],
        }) });
        const { report } = await post('import/preview', input);
        assert.equal(report.counts.receipt.notCarried, 1);
    });
    await t.test('a source ID already bound to a member cannot be claimed by matching the owner email', async () => {
        const initial = roster({ ...person, id: 2899, email: 'bound.person@example.test' });
        const reviewed = await post('procurify-people/preview', initial);
        await post('procurify-people/commit', { ...initial, fingerprint: reviewed.fingerprint });
        const result = await post('procurify-people/preview', roster({ ...person, id: 2899, email: 'owner@example.test' }));
        assert.equal(result.report.counts.user.notCarried, 1);
    });
    await t.test('a restored legacy roles-only member cannot carry unvalidated Procurify provenance', async () => {
        const input = roster({ ...person, id: 2888, email: 'restored.person@example.test' });
        const reviewed = await post('procurify-people/preview', input);
        await post('procurify-people/commit', { ...input, fingerprint: reviewed.fingerprint });
        const archive = (await h.db.prepare('SELECT * FROM p_records').all()).results;
        assert.ok(validatePurchasingArchive(archive));
        const row = archive.find(row => row.kind === 'member' && row.id === 'restored.person@example.test');
        const value = JSON.parse(row.value);
        delete value.grants;
        value.procurify.operator = 'unrelated-operator';
        row.value = JSON.stringify(value);
        assert.throws(() => validatePurchasingArchive(archive));
    });
    await t.test('owner-only moves retain one reviewed source binding across replay and reject reassignments', async () => {
        const owner = roster({ ...person, id: 2900, email: 'owner@example.test' });
        const first = await post('procurify-people/preview', owner);
        await post('procurify-people/commit', { ...owner, fingerprint: first.fingerprint });
        const another = await post('procurify-people/preview', roster({ ...person, id: 2901, email: 'owner@example.test' }));
        const renamed = await post('procurify-people/preview', roster({ ...person, id: 2900, email: 'different@example.test' }));
        assert.equal(another.report.counts.user.notCarried, 1);
        assert.equal(renamed.report.counts.user.notCarried, 1);
        const replay = await post('procurify-people/commit', { ...owner, fingerprint: first.fingerprint });
        assert.deepEqual(replay.report.counts, first.report.counts);
        assert.equal(replay.created, 0);
    });
    await t.test('a changed native target cannot be reported as an identical replay', async () => {
        const input = packet();
        const preview = await post('import/preview', input);
        await post('import/commit', { ...input, fingerprint: preview.plan.fingerprint });
        await h.command('screen-supplier', { id: ids.supplier });
        const changed = await post('import/preview', input);
        const refusal = await h.send('/api/purse/import/commit', { ...input, fingerprint: changed.plan.fingerprint }, h.owner);
        assert.equal(refusal.status, 409);
        assert.equal((await h.state()).data.supplier.find(row => row.id === ids.supplier).status, 'preferred');
    });
    await t.test('a submitted parent rejected in this packet cannot be replaced by an older stored parent', async () => {
        const { report } = await post('import/preview', packet(s => { s.request.legal_entity = { id: 17 }; }));
        assert.equal(report.counts.request.notCarried, 1);
        assert.equal(report.counts.order.notCarried, 1);
    });
    await t.test('erasing a migrated person also erases their roster audit snapshots and leaves a restorable archive', async () => {
        const input = roster({ ...person, id: 2700, email: 'erased.person@example.test', firstName: 'Distinctive', lastName: 'Lastname',
            is_active: false, phone: 'local-private-phone', position: 'local-private-position' });
        const preview = await post('procurify-people/preview', input);
        await post('procurify-people/commit', { ...input, fingerprint: preview.fingerprint });
        const { reauthenticateErasure } = await import('./erasure-flow.mjs');
        await reauthenticateErasure(h);
        const meta = await h.send('/api/purse/erasure', undefined, h.owner);
        const review = await post('erasure/preview', { kind: 'member', id: 'erased.person@example.test', revision: meta.value.revision });
        await post('erasure/execute', { ...review.subject, revision: review.revision, review: review.review, fingerprint: review.fingerprint, consent: true });
        const { results } = await h.db.prepare('SELECT * FROM p_records').all();
        for (const privateValue of ['Distinctive', 'Lastname', 'local-private-phone', 'local-private-position']) {
            assert.ok(!results.some(row => row.value.includes(privateValue)), 'Erased roster fields remain in native records');
        }
        assert.ok(validatePurchasingArchive(results));
    });
});

test('native cutover holds incomplete liabilities and uses exact decimal receiving history', async t => {
    const h = await harness();
    t.after(() => h.close());
    await h.command('business', business);
    const inputs = await files();
    const changes = new Map([
        [7001, po => { po.order_items[0].receivedPassQty = 1.001; }],
        [7019, po => { po.most_recent_version = po.version + 1; }],
        [7007, po => { po.order_items[0].receive_method = 1; }],
        [7009, po => { po.order_items[0].dateInvoiced = '2026-11-01T10:00:00Z'; }],
        [7011, po => { po.order_items[0].is_active = false; }],
        [7013, po => { po.fulfilment_status = null; }],
        [7017, po => { po.order_items[0].type = 2; }],
    ]);
    for (const file of inputs.purchasing) {
        const body = JSON.parse(file.json);
        const change = changes.get(body.data.procurify_PO);
        if (change) change(body.data);
        else if (file.filename === 'receipts.json') {
            body.data[0].pass_quantity = '1.00100'; body.data[0].total_quantity = '1.50100';
        } else continue;
        file.json = JSON.stringify(body);
    }
    const post = async (path, body) => {
        const r = await h.send('/api/purse/' + path, body, h.owner);
        assert.equal(r.status, 200, r.value?.error);
        return r.value;
    };
    await runImport(post, inputs);
    const policy = await h.command('policy', { name: 'Cutover', currency: 'USD', category: '*', project: '*',
        approver: 'owner@example.test', limitMinor: 100_000, budgetMinor: 100_000 });
    const { data } = await h.state();
    for (const id of changes.keys()) await t.test('adoption of source PO ' + id, async () => {
        const order = data.order.find(o => o.sourceId === String(id));
        assert.ok(order, 'Keep the historical PO when native adoption requires additional evidence');
        if (data.supplier.find(v => v.id === order.supplier).status === 'pending_review') {
            await h.command('screen-supplier', { id: order.supplier });
        }
        const response = await h.send('/api/purse/command/adopt-order-preview', { id: order.id, policy: policy.id,
            location: business.locations[0], costCentre: business.costCentres[0], project: business.projects[0], receiver: 'staff007@example.com' }, h.owner);
        assert.equal(response.status, id === 7001 ? 200 : 409, response.value?.error);
        if (id === 7001) assert.equal(response.value.lines[0].received, 1001);
    });
});
