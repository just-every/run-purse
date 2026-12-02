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
    const adopted = await h.command('adopt-order', { ...adoption, fingerprint: review.fingerprint, reviewed: true, reason: 'Cutover balance reconciled' });
    assert.equal(adopted.number, 'HV-0001');
    assert.equal(adopted.issuedAt, null);
    assert.equal(h.messages.length, 1);
    const received = await h.command('receipt', { order: adopted.id, line: adopted.lines[0].id, event: 'receive', quantity: '1', reason: 'Native receiving after cutover' });
    assert.equal(received.q, 1000);
    assert.ok(validatePurchasingArchive((await snapshot())[0]));
    console.log(JSON.stringify({ counts: first.report.counts, users: first.users.report.counts, usersMs: Math.round(first.usersMs),
        purchasingMs: Math.round(first.purchasingMs), resumes: first.resumes, replayMs: Math.round(second.usersMs + second.purchasingMs) }));
});
