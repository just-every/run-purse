import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createPortability } from '@runeditrun/rer/modules/portability';
import { exportArchive, importArchive } from '@runeditrun/rer/modules/portability/files';
import portability from '../scripts/installer/portability.mjs';
import { harness } from './purse-harness.mjs';
import { orderSendFixture } from './order-send-fixture.mjs';

test('Purchasing webhooks sign final approvals and issued POs, record failures and replay stable IDs', async t => {
    const secrets = new Map(), attempts = [], processed = new Map();
    const replayAcknowledgment = Promise.withResolvers();
    const receiver = createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks), timestamp = req.headers['purse-webhook-timestamp'];
        const secret = secrets.get(req.url), signature = req.headers['purse-webhook-signature'];
        const fresh = /^\d+$/.test(timestamp) && Math.abs(Date.now() / 1000 - Number(timestamp)) < 300;
        const expected = secret && 'v1=' + createHmac('sha256', secret).update(timestamp + '.').update(raw).digest('hex');
        if (req.method !== 'POST' || !fresh || !expected || signature?.length !== expected.length
            || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
            res.writeHead(401).end(); return;
        }
        const body = JSON.parse(raw);
        if (req.headers['purse-event-id'] !== body.id) { res.writeHead(400).end(); return; }
        attempts.push({ path: req.url, body, raw: raw.toString() });
        const deduplicationKey = req.url + ':' + body.id;
        const first = !processed.has(deduplicationKey);
        if (first) processed.set(deduplicationKey, body);
        if (req.url === '/approval' && attempts.length === 3) await replayAcknowledgment.promise;
        // Commit the consumer effect, then fail the first acknowledgment.
        res.writeHead(req.url === '/approval' && first ? 503 : 204).end();
    });
    receiver.listen(0, '127.0.0.1');
    await once(receiver, 'listening');
    t.after(() => new Promise(resolve => receiver.close(resolve)));
    const origin = `http://127.0.0.1:${receiver.address().port}`;
    const h = await harness({ worker: 'tests/webhook-worker.ts', mailRequest: async request => {
        if (new URL(request.url).origin !== origin) return;
        const headers = Object.fromEntries(['content-type', 'purse-event-id', 'purse-webhook-timestamp', 'purse-webhook-signature']
            .map(name => [name, request.headers.get(name)]));
        return fetch(request.url, { method: request.method, headers,
            body: await request.arrayBuffer(), redirect: 'manual' });
    } });
    t.after(() => h.close());
    const f = await orderSendFixture(h), path = '/api/purse/webhooks';
    const list = async () => {
        const response = await h.send(path, undefined, h.owner);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        return response.value;
    };
    const subscribe = async (receiverPath, events) => {
        const response = await h.send(path, { name: receiverPath.slice(1), endpoint: origin + receiverPath, events }, h.owner);
        assert.equal(response.status, 201);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.ok(/^[a-f0-9]{64}$/.test(response.value.signingSecret), 'The create response carries a signing secret');
        secrets.set(receiverPath, response.value.signingSecret);
        return response.value.id;
    };
    const tick = async time => {
        const response = await h.mf.dispatchFetch(h.origin + '/cdn-cgi/local/scheduled?time=' + time);
        assert.equal(response.status, 200, await response.text());
    };
    const waitFor = async (eventType, status, subscriptionId) => {
        for (let i = 0; i < 100; i++) {
            const delivery = (await list()).deliveries.find(row => row.eventType === eventType && row.status === status
                && (!subscriptionId || row.subscriptionId === subscriptionId));
            if (delivery) return delivery;
            await delay(25);
        }
        assert.fail(`Expected ${eventType} delivery ${status}`);
    };

    assert.equal((await h.send(path)).status, 401);
    assert.equal((await h.send(path, undefined, f.buyer)).status, 403);
    const input = { name: 'Approval', endpoint: origin + '/approval', events: ['request.approved'] };
    assert.equal((await h.send(path, input)).status, 401);
    assert.equal((await h.send(path, input, f.approver)).status, 403);
    assert.equal((await h.send(path, { ...input, endpoint: origin + '/approval?hidden=value' }, h.owner)).status, 400);
    const crossOrigin = await h.mf.dispatchFetch(h.origin + path, {
        method: 'POST', headers: { origin: 'https://foreign.example', cookie: h.owner, 'content-type': 'application/json' },
        body: JSON.stringify(input),
    });
    assert.equal(crossOrigin.status, 403);
    const approvalSubscription = await subscribe('/approval', ['request.approved']);
    const poSubscription = await subscribe('/order', ['po.issued']);
    const initial = await list();
    assert.equal(initial.subscriptions.length, 2);
    assert.equal(initial.subscriptions.some(row => 'signingSecret' in row), false);
    assert.deepEqual(initial.deliveries, [], 'Existing purchases do not generate a backlog');

    const finalApprover = await h.member('final-approver@example.test', ['approver']);
    const policy = (await h.state()).data.policy.find(p => p.category === 'goods');
    await h.command('policy', { ...policy, approvalSteps: [{ email: 'final-approver@example.test' }] });
    const request = await h.command('request', { title: 'Private request title', supplier: f.supplier.id, currency: 'USD',
        needDate: new Date(Date.now() + 86400000 * 14).toISOString().slice(0, 10), location: 'Austin', costCentre: 'Operations',
        terms: 'Net 30', lines: [{ description: 'Private line description', quantity: '1', unitMinor: 100, category: 'goods', project: 'General' }] }, f.requester);
    const decision = { id: request.id, revision: 1, decision: 'approved', reason: 'Private approval reason' };
    await h.command('submit', { id: request.id, revision: 1 }, f.requester);
    await h.command('decision', decision, f.approver);
    await h.command('decision', { ...decision, revision: 2 }, finalApprover, 409);
    assert.deepEqual((await list()).deliveries, [], 'Partial and stale approvals produce no event');
    await h.command('decision', decision, finalApprover);
    const failure = await waitFor('request.approved', 'failed');
    assert.equal(failure.subscriptionId, approvalSubscription);
    assert.equal(failure.lastFailure, 'HTTP 503');
    assert.equal(failure.attempts, 1);
    assert.ok(failure.nextAttemptAt > Date.now());
    assert.equal(attempts.length, 1);
    assert.deepEqual(attempts[0].body, { version: 1, id: failure.eventId, type: 'request.approved',
        occurredAt: failure.occurredAt, data: { requestId: request.id, revision: 1, entityId: 'main' } });

    await Promise.all([tick(failure.nextAttemptAt + 1), tick(failure.nextAttemptAt + 1)]);
    const delivered = await waitFor('request.approved', 'delivered');
    assert.equal(delivered.attempts, 2);
    assert.equal(delivered.lastFailure, 'HTTP 503');
    assert.equal(attempts.length, 2);
    assert.equal(attempts[1].raw, attempts[0].raw);
    assert.equal(processed.size, 1, 'The consumer de-duplicates a successful effect after failed acknowledgment');

    const replay = `${path}/${approvalSubscription}/events/${encodeURIComponent(failure.eventId)}/replay`;
    assert.equal((await h.send(replay, {}, f.buyer)).status, 403);
    assert.equal((await h.send(replay.replace(approvalSubscription, poSubscription), {}, h.owner)).status, 409);
    const pendingReplay = h.send(replay, {}, h.owner);
    try {
        const replayResult = await Promise.race([pendingReplay, delay(2_000)]);
        assert.equal(replayResult?.status, 202, 'Replay is accepted while the receiver is still waiting to acknowledge');
        assert.equal(replayResult.value.eventId, failure.eventId);
    } finally {
        replayAcknowledgment.resolve();
        await pendingReplay;
    }
    assert.equal((await waitFor('request.approved', 'delivered')).attempts, 3);
    assert.equal(attempts.length, 3);
    assert.equal(attempts[2].raw, attempts[0].raw);
    assert.equal(processed.size, 1);

    const order = await h.command('convert', { id: request.id, revision: 1 }, f.buyer);
    assert.equal(order.status, 'prepared');
    assert.equal((await list()).deliveries.length, 1);
    await h.command('issue', { id: order.id, revision: 1, reason: 'Issue for purchase' }, f.buyer);
    const issue = await waitFor('po.issued', 'delivered');
    assert.equal(issue.subscriptionId, poSubscription);
    assert.equal(attempts[3].path, '/order');
    assert.deepEqual(attempts[3].body, { version: 1, id: issue.eventId, type: 'po.issued', occurredAt: issue.occurredAt,
        data: { requestId: request.id, revision: 1, entityId: 'main', orderId: order.id, orderNumber: order.number } });
    assert.equal(processed.size, 2);

    assert.equal((await h.send(`${path}/${approvalSubscription}/revoke`, {}, h.owner)).status, 200);
    assert.equal((await h.send(replay, {}, h.owner)).status, 409);
    assert.ok((await list()).subscriptions.find(row => row.id === approvalSubscription).revokedAt);
    const audit = await h.send('/api/purse/audit', undefined, h.owner);
    assert.equal(audit.value.events.filter(event => event.action === 'webhook-replay').length, 1);
    for (const secret of secrets.values()) assert.ok(!JSON.stringify(audit.value).includes(secret));

    // The dedicated travel API must start dispatch even when local Cron is idle.
    const travelSubscription = await subscribe('/travel', ['request.approved']);
    await h.command('policy', { name: 'Travel', currency: 'USD', category: 'travel', project: 'General',
        approver: policy.approver, limitMinor: 1_000_000, budgetMinor: 1_000_000 });
    const travel = async (operation, input, cookie) => {
        const response = await h.send('/api/purse/travel/' + operation, input, cookie);
        assert.equal(response.status, 200, response.value?.error);
        return response.value;
    };
    const day = offset => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const trip = await travel('request', { title: 'Workshop travel', currency: 'USD', location: 'Austin',
        costCentre: 'Operations', project: 'General', travel: { traveler: 'Workshop attendee',
            travelerEmail: 'synthetic-purse-2802@example.test', purpose: 'Attend workshop', origin: 'Austin',
            destinations: [{ city: 'Denver', state: 'CO', country: 'US' }], departureDate: day(7), returnDate: day(8),
            costs: { airfareMinor: 20_000, lodgingMinor: 15_000 } } }, f.requester);
    const tripRevision = { id: trip.id, revision: trip.revision };
    await travel('submit', tripRevision, f.requester);
    await travel('decision', { ...tripRevision, decision: 'approved', reason: 'Travel budget reviewed' }, f.approver);
    const travelDelivery = await waitFor('request.approved', 'delivered', travelSubscription);
    assert.equal(travelDelivery.subscriptionId, travelSubscription);
    const signedTrip = attempts.find(attempt => attempt.path === '/travel');
    assert.deepEqual(signedTrip?.body.data, { requestId: trip.id, revision: trip.revision, entityId: 'main' });
    assert.equal(attempts.filter(attempt => attempt.path === '/approval').length, 3, 'Revocation stops new events');

    const archive = join(h.dir, 'webhook-restore.rer');
    const installation = ({ db, originals }) => createPortability({ db, buckets: { ORIGINALS: originals }, policy: portability });
    await exportArchive(await installation(h), archive, []);
    const restored = await harness({ empty: true });
    t.after(() => restored.close());
    await importArchive(await installation(restored), archive, []);
    for (const table of ['p_webhook_subscriptions', 'p_webhook_deliveries']) {
        assert.equal((await restored.db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).n, 0);
    }
    const domain = instance => instance.db.prepare(`SELECT kind,id,revision,value FROM p_records
        WHERE kind IN ('request','revision','decision','order','commitment','audit') ORDER BY kind,id`).all();
    assert.deepEqual((await domain(restored)).results, (await domain(h)).results);
});

test('Cron queues one webhook for automatic issuance and both native events for a recurring purchase', async t => {
    const h = await harness({ worker: 'tests/webhook-worker.ts' });
    t.after(() => h.close());
    const f = await orderSendFixture(h);
    const tick = async at => {
        const response = await h.mf.dispatchFetch(h.origin + '/cdn-cgi/local/scheduled?time=' + at);
        assert.equal(response.status, 200, await response.text());
    };
    await h.command('po-generation-policy', { purchaseType: 'goods', supplier: f.supplier.id, currency: 'USD',
        version: 0, enabled: true, maxMinor: 100000, consent: true, reason: 'Generate approved goods POs' });
    const date = offset => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const request = await h.command('request', { title: 'Scheduled purchasing', supplier: f.supplier.id,
        currency: 'USD', needDate: date(14), location: 'Austin', costCentre: 'Operations', terms: 'Net 30',
        lines: [{ description: 'Office supplies', quantity: '1', unitMinor: 1000, category: 'goods', project: 'General' }] }, f.requester);
    await h.command('submit', { id: request.id, revision: 1 }, f.requester);
    await h.command('decision', { id: request.id, revision: 1, decision: 'approved', reason: 'Approved source' }, f.approver);

    // Subscribe after the manual approval. The scheduled writes must queue the
    // events even when immediate delivery cannot reach the receiver.
    const path = '/api/purse/webhooks';
    const subscription = await h.send(path, { name: 'Scheduled purchases', endpoint: 'http://127.0.0.1:1/purchases',
        events: ['request.approved', 'po.issued'] }, h.owner);
    assert.equal(subscription.status, 201);
    const deliveries = async () => {
        const history = await h.send(path, undefined, h.owner);
        assert.equal(history.status, 200);
        return history.value.deliveries.map(({ eventType, eventId, requestId }) => ({ eventType, eventId, requestId }));
    };
    const hourly = Math.ceil((Date.now() + 1) / 3_600_000) * 3_600_000;
    await Promise.all([tick(hourly), tick(hourly)]);
    const issued = (await h.state()).data.order.find(order => order.request === request.id);
    assert.equal(issued?.status, 'issued');
    const issuance = { eventType: 'po.issued', eventId: 'po.issued:' + issued.id, requestId: request.id };
    assert.deepEqual(await deliveries(), [issuance]);

    const agreement = await h.command('agreement', { version: 0, confirmed: true, name: 'Office supplies agreement',
        reference: 'Scheduled sources', parties: 'Buyer and goods supplier', supplier: f.supplier.id, currency: 'USD',
        startDate: date(0), endDate: date(90), autoRenew: false, noticeDays: 0, remindersEnabled: false,
        reminderDays: [1], paymentTerms: 'Net 30', valueMinor: 100000, reason: 'Reviewed agreement' });
    const firstDate = date(7);
    const series = await h.command('recurring-series', { order: issued.id, agreement: agreement.id, nextDate: firstDate,
        endDate: firstDate, maxOrders: 1, reason: 'Schedule one recurring purchase' });
    await h.command('recurring-authorize', { id: series.id, version: 1, reason: 'Independent series approval' }, f.approver);
    const recurringAt = Date.parse(firstDate + 'T12:00:00Z');
    await Promise.all([tick(recurringAt), tick(recurringAt)]);
    const state = (await h.state()).data;
    const recurringOrder = state.order.find(order => order.recurring?.series === series.id);
    assert.equal(recurringOrder?.status, 'issued');
    const approval = state.decision.find(decision => decision.request === recurringOrder.request);
    assert.deepEqual(await deliveries(), [
        { eventType: 'po.issued', eventId: 'po.issued:' + recurringOrder.id, requestId: recurringOrder.request },
        { eventType: 'request.approved', eventId: 'request.approved:' + approval.id, requestId: recurringOrder.request },
        issuance,
    ]);
});
