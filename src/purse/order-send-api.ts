import {sendRecurringNotice} from './recurring-notice-send';
import {orderInvoiceConsent} from './order-invoice-consent';
import { Hono } from 'hono';
import { runtimeBindings, type Bindings } from '../auth.server';
import { allowed, requirePermission } from './access';
import { actor, authority, load, readFence } from './store';
import { all, get, requireThat, text, uid, type Data } from './types';
import { insertOrderSendRecord, orderSendSummary, sendOrderChange } from './order-send';
import { canResendOrderChange, orderSendAttempts } from './order-send-attempts';
import { adoptOrderResponse } from './order-response';
import { supplierOrderChange } from './order-send-public';

export const orderSendApi = new Hono<{ Bindings: Bindings }>();
orderSendApi.post('/api/purse/order-send/recurring-notice',async c=>{
    requireThat(Number(c.req.header('content-length')??0)<=8192,'Send request too large',413);
    return c.json(await sendRecurringNotice(runtimeBindings(c.env),await actor(c.req.raw,c.env),await c.req.json()));
});
orderSendApi.post('/api/purse/order-send', async c => {
    const a = await actor(c.req.raw, c.env);
    requireThat(Number(c.req.header('content-length') ?? 0) <= 8192, 'Send request too large', 413);
    return c.json(await sendOrderChange(runtimeBindings(c.env), a, await c.req.json()));
});
orderSendApi.post('/api/purse/order-send/:order/resend', async c => {
    const a = await actor(c.req.raw, c.env);
    requireThat(Number(c.req.header('content-length') ?? 0) <= 8192, 'Resend request too large', 413);
    const body = await c.req.json();
    requireThat(body && typeof body === 'object' && !Array.isArray(body), 'Resend request object required');
    return c.json(await sendOrderChange(runtimeBindings(c.env), a, { ...body, order: c.req.param('order') }, { resendOf: text(body.previousSend, 'Previous send attempt', 256) }));
});
orderSendApi.post('/api/purse/order-send/:order/invoice-consent',async c=>c.json(await orderInvoiceConsent(runtimeBindings(c.env),await actor(c.req.raw,c.env),c.req.param('order'),await c.req.json())));
orderSendApi.get('/api/purse/order-send/:order', async c => {
    const a = await actor(c.req.raw, c.env), { state, revision } = await load(c.env.DB), order = get(state, 'order', c.req.param('order'));
    requirePermission(state, a, 'po.read', order);
    const attempts = orderSendAttempts(state, order.id), event = attempts.at(-1);
    const request = event && get(state, 'request', order.request);
    const canResend = Boolean(event && request && event.revision === order.revision && canResendOrderChange(event) && request.status === 'approved' && request.revision === order.revision
        && (order.status === 'issued' || order.status === 'cancelled' && order.cancellation)
        && allowed(state, a, 'po.issue', order) && allowed(state, a, 'po.issue', request));
    await readFence(c.env.DB, a, revision);
    const summary:Data|null=event?orderSendSummary(event):null;
    if(summary&&event)summary.invoiceAccessAvailable=Boolean(event.invoiceSubmission&&event.invoiceConsent&&await c.env.DB.prepare("SELECT 1 FROM oa_operators WHERE id=? AND version=? AND status='active' AND role='owner'").bind(event.invoiceConsent.actor,event.invoiceConsent.operatorVersion).first());
    return c.json({ event: summary, canResend, attempts: attempts.map(orderSendSummary), responses: all(state, 'orderSupplierResponse').filter(response => response.order === order.id).sort((left, right) => left.version - right.version) });
});
orderSendApi.post('/api/purse/order-send/:order/revoke', async c => {
    const a = await actor(c.req.raw, c.env), { state, revision } = await load(c.env.DB), order = get(state, 'order', c.req.param('order'));
    requirePermission(state, a, 'po.issue', order);
    const event = orderSendAttempts(state, order.id).at(-1), auth = authority(a), at = new Date().toISOString();
    requireThat(event, 'Supplier send attempt not found', 404);
    const body = c.req.raw.body ? await c.req.json() : undefined;
    requireThat(body?.send === undefined || body.send === event.id, 'Supplier link changed; reload', 409);
    await c.env.DB.batch([
        c.env.DB.prepare(`INSERT INTO p_guard SELECT CASE WHEN (${auth.sql}) AND (SELECT revision FROM p_meta WHERE id=1)=? THEN 1 ELSE 0 END`).bind(...auth.params, revision),
        c.env.DB.prepare('UPDATE p_order_send_links SET revoked_at=? WHERE send=? AND revoked_at IS NULL').bind(Date.now(), event.id),
        c.env.DB.prepare("UPDATE p_records SET revision=?,value=json_set(value,'$.revokedAt',?) WHERE business='main' AND kind='orderSend' AND id=?").bind(uid(), at, event.id),
        insertOrderSendRecord(c.env.DB, 'audit', { id: uid(), actor: a.id, email: a.email, action: event.mode === 'initial' ? 'order-link-revoked' : 'order-change-link-revoked', record: order.id, send: event.id, at }),
        c.env.DB.prepare('DELETE FROM p_guard'),
    ]);
    return c.json({ revokedAt: at });
});
orderSendApi.post('/api/purse/order-send/:order/adopt-response', async c => {
    const a = await actor(c.req.raw, c.env);
    requireThat(Number(c.req.header('content-length') ?? 0) <= 8192, 'Adoption request too large', 413);
    return c.json(await adoptOrderResponse(runtimeBindings(c.env), a, c.req.param('order'), await c.req.json()));
});
orderSendApi.all('/api/purse/order-link/:token', c => supplierOrderChange(c.req.raw, runtimeBindings(c.env), c.req.param('token')));
orderSendApi.all('/api/purse/order-link/:token/pdf', c => supplierOrderChange(c.req.raw, runtimeBindings(c.env), c.req.param('token'), 'pdf'));
orderSendApi.all('/api/purse/order-link/:token/original/:index', c => supplierOrderChange(c.req.raw, runtimeBindings(c.env), c.req.param('token'), 'original', c.req.param('index')));
