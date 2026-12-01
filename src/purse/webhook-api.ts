import { Hono } from 'hono';
import { runtimeBindings, type Bindings } from '../auth.server';
import { guardedBatch } from './integration-tokens';
import { insertRfqRecord } from './rfq-links';
import { actor, authority } from './store';
import { requireThat, text, uid } from './types';
import { runWebhookDeliveries, webhookEndpoint, webhookSigningSecret } from './webhook-delivery';

export const purchasingWebhooksApi = new Hono<{ Bindings: Bindings }>();
const path = '/api/purse/webhooks';
const pageSize = 20;

async function owner(request: Request, env: Bindings) {
    const a = await actor(request, env);
    requireThat(a.owner, 'Current native owner required', 403);
    return a;
}

purchasingWebhooksApi.get(path, async c => {
    const a = await owner(c.req.raw, c.env), db = c.env.DB, auth = authority(a, true);
    const before = c.req.query('before');
    const cursor = before === undefined ? Number.MAX_SAFE_INTEGER : Number(before);
    requireThat(Number.isSafeInteger(cursor) && cursor > 0, 'Invalid delivery cursor');
    const [proof, subscriptions, history] = await db.batch<{ sequence: number }>([
        db.prepare(`SELECT 1 WHERE ${auth.sql}`).bind(...auth.params),
        db.prepare(`SELECT id,name,endpoint,request_approved AS requestApproved,po_issued AS poIssued,
            revoked_at AS revokedAt FROM p_webhook_subscriptions ORDER BY created_at DESC,id`),
        db.prepare(`SELECT d.sequence,d.event_id AS eventId,d.event_type AS eventType,s.name AS subscriptionName,
            s.revoked_at AS revokedAt,d.subscription_id AS subscriptionId,d.status,d.attempts,d.last_failure AS lastFailure,
            d.last_attempt_at AS lastAttemptAt,CASE WHEN d.status IN ('pending','failed') THEN d.due_at END AS nextAttemptAt,
            json_extract(d.body,'$.occurredAt') AS occurredAt,json_extract(d.body,'$.data.requestId') AS requestId,
            json_extract(d.body,'$.data.orderNumber') AS orderNumber
            FROM p_webhook_deliveries d JOIN p_webhook_subscriptions s ON s.id=d.subscription_id
            WHERE d.sequence<? ORDER BY d.sequence DESC LIMIT ?`).bind(cursor, pageSize + 1),
    ]);
    requireThat(proof.results.length, 'Owner authority changed; reload', 409);
    return c.json({ subscriptions: subscriptions.results, deliveries: history.results.slice(0, pageSize),
        nextBefore: history.results.length > pageSize ? history.results[pageSize - 1].sequence : null,
        demo: c.env.RER_DEMO === '1', local: c.env.AUTH_LOCAL === 'true' });
});

purchasingWebhooksApi.post(path, async c => {
    const a = await owner(c.req.raw, c.env), env = runtimeBindings(c.env), db = env.DB, auth = authority(a, true);
    requireThat(env.RER_DEMO !== '1', 'Webhook delivery is unavailable in demo workspaces', 403);
    const input = await c.req.json(), id = uid(), at = Date.now();
    const name = text(input?.name, 'Subscription name', 100), endpoint = webhookEndpoint(env, input?.endpoint);
    const events: unknown = input?.events;
    requireThat(Array.isArray(events) && events.length >= 1 && events.length <= 2 && new Set(events).size === events.length
        && events.every(type => type === 'request.approved' || type === 'po.issued'), 'Choose one or both purchasing events');
    const signingSecret = await webhookSigningSecret(env, id);
    await guardedBatch(db, [
        db.prepare(`INSERT INTO p_guard SELECT CASE WHEN (${auth.sql}) THEN 1 ELSE 0 END`).bind(...auth.params),
        db.prepare(`INSERT INTO p_webhook_subscriptions(id,name,endpoint,request_approved,po_issued,created_at)
            VALUES(?,?,?,?,?,?)`).bind(id, name, endpoint, Number(events.includes('request.approved')), Number(events.includes('po.issued')), at),
        insertRfqRecord(db, 'audit', { id: uid(), actor: a.id, email: a.email, action: 'webhook-subscribe', record: id, events, at: new Date(at).toISOString() }),
        db.prepare('DELETE FROM p_guard'),
    ]);
    return c.json({ id, signingSecret }, 201);
});

purchasingWebhooksApi.post(path + '/:subscription/revoke', async c => {
    const a = await owner(c.req.raw, c.env), db = c.env.DB, auth = authority(a, true);
    const id = c.req.param('subscription'), at = Date.now();
    await guardedBatch(db, [
        db.prepare(`INSERT INTO p_guard SELECT CASE WHEN (${auth.sql}) AND EXISTS (
            SELECT 1 FROM p_webhook_subscriptions WHERE id=? AND revoked_at IS NULL) THEN 1 ELSE 0 END`).bind(...auth.params, id),
        db.prepare('UPDATE p_webhook_subscriptions SET revoked_at=? WHERE id=?').bind(at, id),
        db.prepare('UPDATE p_webhook_deliveries SET due_at=NULL,claim=NULL WHERE subscription_id=? AND due_at IS NOT NULL').bind(id),
        insertRfqRecord(db, 'audit', { id: uid(), actor: a.id, email: a.email, action: 'webhook-revoke', record: id, at: new Date(at).toISOString() }),
        db.prepare('DELETE FROM p_guard'),
    ]);
    return c.json({ revoked: true });
});

purchasingWebhooksApi.post(path + '/:subscription/events/:event/replay', async c => {
    const a = await owner(c.req.raw, c.env), env = runtimeBindings(c.env), db = env.DB, auth = authority(a, true);
    requireThat(env.RER_DEMO !== '1', 'Webhook delivery is unavailable in demo workspaces', 403);
    const subscription = c.req.param('subscription'), event = c.req.param('event'), now = Date.now(), auditId = uid();
    const result = await db.batch<{ sequence: number }>([
        db.prepare(`UPDATE p_webhook_deliveries SET status='pending',due_at=?,cycle_attempts=0
            WHERE subscription_id=? AND event_id=? AND status IN ('failed','delivered') AND (${auth.sql})
                AND EXISTS(SELECT 1 FROM p_webhook_subscriptions WHERE id=? AND revoked_at IS NULL)
            RETURNING sequence`).bind(now, subscription, event, ...auth.params, subscription),
        db.prepare(`INSERT INTO p_records(business,kind,id,revision,value)
            SELECT 'main','audit',?,?,? WHERE changes()=1`).bind(auditId, uid(), JSON.stringify({ id: auditId, actor: a.id, email: a.email,
            action: 'webhook-replay', record: subscription, eventId: event, at: new Date(now).toISOString() })),
    ]);
    const delivery = result[0].results[0];
    requireThat(delivery, 'Delivery is unavailable for replay', 409);
    c.executionCtx.waitUntil(runWebhookDeliveries(env, now, Number(delivery.sequence)));
    return c.json({ eventId: event }, 202);
});
