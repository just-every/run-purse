import { useEffect, useState } from 'react';
import { call, Chip, Field, Form, Table, when } from './shared';

const eventNames = { 'request.approved': 'Request approved', 'po.issued': 'PO issued' };
const statuses = { pending: 'Queued', sending: 'Sending', failed: 'Failed', delivered: 'Delivered' };
type Subscription = { id: string; name: string; endpoint: string; requestApproved: number; poIssued: number; revokedAt: number | null };
type Delivery = {
    sequence: number; eventId: string; eventType: keyof typeof eventNames; subscriptionId: string; subscriptionName: string;
    status: keyof typeof statuses; revokedAt: number | null; attempts: number; lastFailure: string | null;
    lastAttemptAt: number | null; nextAttemptAt: number | null; occurredAt: string; orderNumber: string | null;
};
type History = { subscriptions: Subscription[]; deliveries: Delivery[]; nextBefore: number | null; local: boolean; demo: boolean };
const webhookPath = 'webhooks';
const historyPath = (before: number | null) => before ? `${webhookPath}?before=${before}` : webhookPath;

export function PurchasingWebhooks() {
    const [history, setHistory] = useState<History>();
    const [cursor, setCursor] = useState<number | null>(null);
    const [secret, setSecret] = useState('');
    const [notice, setNotice] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        let active = true;
        call(webhookPath).then(body => { if (active) setHistory(body as History); })
            .catch(error => { if (active) setError(error.message); });
        return () => { active = false; };
    }, []);

    async function load(before: number | null) {
        setHistory(await call(historyPath(before)) as History);
        setCursor(before);
    }

    async function action(work: () => Promise<void>) {
        setError(''); setNotice(''); setBusy(true);
        try { await work(); } catch (error) { setError((error as Error).message); } finally { setBusy(false); }
    }

    return <section className="panel" aria-label="Purchasing webhooks">
        <h3>Purchasing webhooks</h3>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {!history && !error && <p role="status">Loading webhooks…</p>}
        {history?.demo && <p>Webhook delivery is unavailable in demo workspaces.</p>}
        {history && !history.demo && <>
            <p>Send signed events when a request receives final approval or a purchase order is issued.</p>
            {secret && <div>
                <p>Copy this signing secret to your receiver. Purse shows it once.</p>
                <label className="field field-wide">Webhook signing secret<textarea readOnly value={secret} spellCheck={false} autoComplete="off"/></label>
                <button type="button" onClick={() => setSecret('')}>Dismiss secret</button>
            </div>}
            <fieldset disabled={busy} style={{minWidth:0}}>
                <legend>Add subscription</legend>
                <p>{history.local ? 'Use the loopback address and port of your local receiver.' : 'Use your receiver’s public HTTPS endpoint.'}</p>
                <Form label="Subscribe endpoint" onSubmit={async input => {
                    const events = Object.keys(eventNames).filter(type => input[type] === 'on');
                    const subscription = await call(webhookPath, { name: input.name, endpoint: input.endpoint, events });
                    setSecret(subscription.signingSecret);
                    await load(null);
                }}>
                    <Field label="Subscription name" name="name"/>
                    <Field label="Webhook endpoint" name="endpoint" type="url"/>
                    {Object.entries(eventNames).map(([type, label]) => <label className="field" key={type}><input type="checkbox" name={type} defaultChecked/>{label}</label>)}
                </Form>
            </fieldset>
            {history.subscriptions.length > 0 && <Table heads={['Subscription', 'Endpoint', 'Events', 'Status', '']}>
                {history.subscriptions.map(subscription => <tr key={subscription.id}>
                    <td>{subscription.name}</td><td className="email-cell" style={{overflowWrap:'anywhere'}}>{subscription.endpoint}</td>
                    <td>{[subscription.requestApproved && eventNames['request.approved'], subscription.poIssued && eventNames['po.issued']].filter(Boolean).join(', ')}</td>
                    <td><Chip>{subscription.revokedAt ? 'Revoked' : 'Active'}</Chip></td>
                    <td>{!subscription.revokedAt && <button type="button" disabled={busy} onClick={() => action(async () => {
                        await call(`${webhookPath}/${subscription.id}/revoke`, {});
                        setSecret('');
                        await load(cursor);
                        setNotice('Subscription revoked.');
                    })}>Revoke subscription</button>}</td>
                </tr>)}
            </Table>}
            <h4>Delivery history</h4>
            {history.deliveries.length === 0 ? <p>No webhook deliveries yet.</p> : <Table heads={['Event', 'Subscription', 'Delivery', 'Last failure', '']}>
                {history.deliveries.map(delivery => <tr key={delivery.sequence}>
                    <td>{eventNames[delivery.eventType]}{delivery.orderNumber && ` · ${delivery.orderNumber}`}<br/>{when(delivery.occurredAt)}<br/>
                        <span style={{overflowWrap:'anywhere'}}>{delivery.eventId}</span></td>
                    <td>{delivery.subscriptionName}</td>
                    <td><Chip>{delivery.revokedAt && delivery.status !== 'delivered' ? 'Stopped' : statuses[delivery.status]}</Chip>
                        <p>{delivery.attempts} {delivery.attempts === 1 ? 'attempt' : 'attempts'}</p>
                        {delivery.lastAttemptAt && <p>Last attempt {when(new Date(delivery.lastAttemptAt).toISOString())}</p>}
                        {delivery.nextAttemptAt && <p>Next attempt {when(new Date(delivery.nextAttemptAt).toISOString())}</p>}</td>
                    <td>{delivery.lastFailure ?? '—'}</td>
                    <td>{!delivery.revokedAt && ['failed','delivered'].includes(delivery.status) &&
                        <button type="button" disabled={busy} onClick={() => action(async () => {
                            await call(`${webhookPath}/${delivery.subscriptionId}/events/${encodeURIComponent(delivery.eventId)}/replay`, {});
                            await load(cursor);
                            setNotice('Replay requested.');
                        })}>Replay event</button>}</td>
                </tr>)}
            </Table>}
            <button type="button" disabled={busy} onClick={() => action(() => load(cursor))}>Refresh deliveries</button>{' '}
            {cursor && <button type="button" disabled={busy} onClick={() => action(() => load(null))}>Newest deliveries</button>}{' '}
            {history.nextBefore && <button type="button" disabled={busy} onClick={() => action(() => load(history.nextBefore))}>Older deliveries</button>}
        </>}
    </section>;
}
