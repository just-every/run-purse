import type { State } from './types';

export function purchasingWebhookOutbox(db: D1Database, before: State, after: State) {
    const writes: D1PreparedStatement[] = [];
    const enqueue = (id: string, type: 'request.approved' | 'po.issued', occurredAt: string,
        data: { requestId: string; revision: number; entityId: string; orderId?: string; orderNumber?: string }) => {
        const flag = type === 'request.approved' ? 'request_approved' : 'po_issued';
        const body = JSON.stringify({ version: 1, id, type, occurredAt, data });
        writes.push(db.prepare(`INSERT INTO p_webhook_deliveries(subscription_id,event_id,event_type,body,due_at)
            SELECT id,?,?,?,? FROM p_webhook_subscriptions WHERE revoked_at IS NULL AND ${flag}=1`)
            .bind(id, type, body, Date.now()));
    };

    // New approval evidence only counts when the entire request reaches approved.
    // Issuance is identified by the first recorded timestamp on the exact PO.
    for (const [key, row] of after) {
        const prior = before.get(key);
        if (row.business !== 'main' || row.revision === prior?.revision) continue;
        const value = row.value;
        if (row.kind === 'decision' && !prior && value.decision === 'approved' && !value.carriedFrom) {
            const request = after.get('request:' + value.request)?.value;
            const previous = before.get('request:' + value.request)?.value;
            if (request?.status === 'approved' && !request.imported && request.revision === value.revision
                && (previous?.status !== 'approved' || previous.revision !== request.revision)) {
                enqueue('request.approved:' + row.id, 'request.approved', value.at,
                    { requestId: value.request, revision: value.revision, entityId: request.entity ?? 'main' });
            }
        }
        if (row.kind === 'order' && value.status === 'issued' && !value.imported && value.issuedAt && !prior?.value.issuedAt) {
            enqueue('po.issued:' + row.id, 'po.issued', value.issuedAt,
                { requestId: value.request, revision: value.revision, entityId: value.entity ?? 'main', orderId: row.id, orderNumber: value.number });
        }
    }
    return writes;
}
