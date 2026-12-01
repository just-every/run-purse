import type { Bindings } from '../auth.server';
import { requireThat, text, uid } from './types';

const minute = 60_000;
const maxAttempts = 5;
const encode = new TextEncoder();

export function webhookEndpoint(env: Bindings, input: unknown) {
    const endpoint = text(input, 'Webhook endpoint', 2048);
    const url = URL.canParse(endpoint) ? new URL(endpoint) : null;
    const message = env.AUTH_LOCAL === 'true' ? 'Use a loopback HTTP endpoint with an explicit port' : 'Use a public HTTPS endpoint';
    requireThat(url && !url.username && !url.password && !/[?#]/.test(endpoint), message + ' without credentials, a query or a fragment');
    const local = url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname) && url.port && url.origin !== env.AUTH_ORIGIN;
    const publicHttps = url.protocol === 'https:' && !url.port
        && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/i.test(url.hostname)
        && !/\.(?:localhost|local|internal|test|invalid|onion|example|arpa|lan|home)$/i.test(url.hostname);
    requireThat(env.AUTH_LOCAL === 'true' ? local : publicHttps, message);
    return url.href;
}

async function hmac(secret: string, value: string) {
    const key = await crypto.subtle.importKey('raw', encode.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, encode.encode(value)));
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

// Keep signing material out of domain storage and backups. Each subscription has its own key.
export function webhookSigningSecret(env: Bindings, subscription: string) {
    return hmac(env.SESSION_SECRET, 'purse.webhook.signing.v1\n' + subscription);
}

type Delivery = { sequence: number; subscription_id: string; event_id: string; body: string; cycle_attempts: number };

async function send(env: Bindings, sequence: number, now: number) {
    const db = env.DB, claim = uid();
    const delivery = await db.prepare(`UPDATE p_webhook_deliveries
        SET last_failure=CASE WHEN status='sending' THEN 'Attempt outcome unknown' ELSE last_failure END,
            status='sending', claim=?, due_at=?, attempts=attempts+1, cycle_attempts=cycle_attempts+1, last_attempt_at=?
        WHERE sequence=? AND due_at<=? AND cycle_attempts<? AND EXISTS (
            SELECT 1 FROM p_webhook_subscriptions WHERE id=subscription_id AND revoked_at IS NULL
        ) RETURNING sequence,subscription_id,event_id,body,cycle_attempts`)
        .bind(claim, now + minute, now, sequence, now, maxAttempts).first<Delivery>();
    if (!delivery) return;

    let failure: string | null = null;
    try {
        const timestamp = String(Math.floor(Date.now() / 1000));
        const secret = await webhookSigningSecret(env, delivery.subscription_id);
        const signature = await hmac(secret, timestamp + '.' + delivery.body);
        const subscription = await db.prepare(`SELECT s.endpoint FROM p_webhook_subscriptions s
            JOIN p_webhook_deliveries d ON d.subscription_id=s.id
            WHERE d.sequence=? AND d.claim=? AND s.revoked_at IS NULL`).bind(sequence, claim).first<{ endpoint: string }>();
        if (!subscription) return;
        const response = await fetch(webhookEndpoint(env, subscription.endpoint), {
            method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8_000),
            headers: { 'content-type': 'application/json', 'purse-event-id': delivery.event_id,
                'purse-webhook-timestamp': timestamp, 'purse-webhook-signature': 'v1=' + signature },
            body: delivery.body,
        });
        if (!response.ok) failure = 'HTTP ' + response.status;
        await response.body?.cancel().catch(() => {});
    } catch {
        failure = 'Connection failed or timed out';
    }

    const retry = failure && delivery.cycle_attempts < maxAttempts
        ? Math.max(now, Date.now()) + minute * 2 ** (delivery.cycle_attempts - 1) : null;
    await db.prepare(`UPDATE p_webhook_deliveries SET status=?, due_at=?, claim=NULL,
        last_failure=coalesce(?,last_failure) WHERE sequence=? AND claim=?`)
        .bind(failure ? 'failed' : 'delivered', retry, failure, sequence, claim).run();
}

export async function runWebhookDeliveries(env: Bindings, now = Date.now(), sequence?: number) {
    if (env.RER_DEMO === '1') return;
    // A delayed Cron invocation still needs a lease that starts when it runs.
    now = Math.max(now, Date.now());
    if (sequence !== undefined) { await send(env, sequence, now); return; }
    const db = env.DB;
    await db.prepare(`UPDATE p_webhook_deliveries SET status='failed', due_at=NULL, claim=NULL,
        last_failure='Attempt outcome unknown' WHERE status='sending' AND due_at<=? AND cycle_attempts>=?`)
        .bind(now, maxAttempts).run();
    const due = await db.prepare(`SELECT d.sequence FROM p_webhook_deliveries d
        JOIN p_webhook_subscriptions s ON s.id=d.subscription_id
        WHERE d.due_at<=? AND s.revoked_at IS NULL ORDER BY d.due_at,d.sequence LIMIT 4`).bind(now).all<{ sequence: number }>();
    await Promise.all(due.results.map(row => send(env, row.sequence, now)));
}
