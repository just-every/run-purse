import assert from 'node:assert/strict';
import test from 'node:test';
import { parse } from 'csv-parse/sync';
import { harness } from '../../tests/purse-harness.mjs';
import config from './purchasing.json' with { type: 'json' };

test('Harbour & Vine restock defaults survive listing, search, approval and report export', async t => {
    const h = await harness();
    t.after(() => h.close());
    const business = await h.command('business', config.business);
    assert.equal(business.name, config.business.name);
    assert.equal(business.timezone, config.business.timezone);
    assert.deepEqual(business.currencies, ['AUD']);
    assert.deepEqual(business.locations, config.business.locations);
    const people = {};
    for (const [role, { email, roles }] of Object.entries(config.members)) {
        people[role] = await h.member(email, roles);
    }
    const form = await h.command('intake-form', config.form);
    const policy = await h.command('policy', config.policy);
    const supplier = await h.command('supplier', config.supplier);
    const category = config.form.defaults.category;

    async function restock(title, unitAmount, location) {
        const draft = await h.command('intake-draft', { fields: {
            intakeForm: form.id, title, supplier: supplier.id, needDate: '2027-01-08',
            ...(location ? { location } : {}),
            freightAmount: '0', taxAmount: '0', terms: 'Net 14',
            lines: [{ description: 'Yarra Valley Pinot Noir, case of six', quantity: '1', unitAmount }],
        } }, people.requester);
        return h.command('intake-complete', { id: draft.id, version: draft.version, consent: true }, people.requester);
    }
    const routine = await restock('Friday stock top-up', '749.99');
    const larger = await restock('Weekend stock top-up', '750.00', 'South Melbourne');

    const listed = (await h.state(people.requester)).data.request;
    assert.equal(listed.length, 2);
    assert.equal(listed.find(row => row.id === routine.id).location, config.form.defaults.location);
    assert.equal(listed.find(row => row.id === larger.id).location, 'South Melbourne');
    assert.ok(listed.every(row => row.lines[0].category === category));
    const query = new URLSearchParams({ kind: 'request', coding: category });
    const found = await h.send('/api/purse/search?' + query, undefined, people.requester);
    assert.equal(found.status, 200);
    assert.deepEqual(new Set(found.value.results.map(row => row.id)), new Set([routine.id, larger.id]));

    async function submit(request) {
        return h.command('submit', { id: request.id, revision: request.revision }, people.requester);
    }
    async function approve(request, role) {
        const record = (await h.state(people[role])).data.request.find(row => row.id === request.id);
        return h.command('decision', {
            id: request.id, revision: request.revision,
            chainStep: record.approvalStep, approvalAttempt: record.approvalAttempt,
            decision: 'approved', reason: 'Reviewed the venue stock and quote',
        }, people[role]);
    }

    const pendingRoutine = await submit(routine);
    const pendingLarger = await submit(larger);
    assert.equal(pendingRoutine.policy, policy.id);
    assert.equal(pendingLarger.policy, policy.id);
    await approve(routine, 'manager');
    await approve(larger, 'manager');
    const requests = () => h.state().then(state => state.data.request);
    assert.equal((await requests()).find(row => row.id === routine.id).status, 'approved');
    assert.equal((await requests()).find(row => row.id === larger.id).status, 'pending');
    await approve(larger, 'finance');
    assert.equal((await requests()).find(row => row.id === larger.id).status, 'approved');

    const saved = await h.send('/api/purse/saved-reports', {
        name: 'Cellar stock review',
        filters: { from: '2027-01-01', through: '2027-01-31', category, groupBy: 'category' },
    }, h.owner);
    assert.equal(saved.status, 200);
    const csv = await h.send('/api/purse/saved-reports/' + saved.value.id + '/csv', undefined, h.owner);
    assert.equal(csv.status, 200);
    const rows = parse(csv.value, { columns: true }).filter(row => row.recordType === 'Rows');
    assert.deepEqual(new Set(rows.map(row => row.request)), new Set([routine.id, larger.id]));
    assert.ok(rows.every(row => row.category === category && row.currency === 'AUD'));
});
