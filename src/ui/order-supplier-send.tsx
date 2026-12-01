import { useEffect, useState } from 'react';
import { call, Form, money, when, type D } from './shared';

const deliveryLabel: Record<string, string> = { accepted: 'Mail provider accepted this change order. Mailbox delivery is not confirmed.', suppressed: 'Development mail was suppressed. No supplier email was sent.', uncertain: 'The send outcome is uncertain. Check with the mail provider to confirm what happened.', rejected: 'The mail provider rejected this attempt.', rate_limited: 'The mail provider rate limited this attempt.', unavailable: 'The mail sender was unavailable.' };
const decisionLabel: Record<string, string> = { accept: 'Accepted', change: 'Accepted with proposed changes', reject: 'Rejected' };
/** Parent supplies the exact visible order and its scoped po.issue display grant. */
export function OrderSupplierSend({ order, maySend = false, changed }: { order: D; maySend?: boolean; changed?: () => void | Promise<void> }) {
    const [delivery, setDelivery] = useState<D | null>(null), [error, setError] = useState('');
    const path = 'order-send/' + encodeURIComponent(order.id);
    const refresh = async () => { setDelivery(await call(path)); };
    useEffect(() => {
        let active = true;
        setDelivery(null);
        setError('');
        call(path).then(result => { if (active) setDelivery(result); }).catch(error => { if (active) setError(error.message); });
        return () => { active = false; };
    }, [path]);
    if (!order.issuedAt) return null;
    const event = delivery?.event, responses: D[] = delivery?.responses ?? [], attempts: D[] = delivery?.attempts ?? [];
    const initial = event?.mode === 'initial' || order.supplierInitial === true;
    const title = initial ? 'Supplier purchase order' : 'Supplier change order';
    const currentResponse = event?.response, adopted = event?.responseAdoptions?.find((entry: D) => entry.response === currentResponse?.id);
    return <section aria-label={title}><h3>{title}</h3>{error && <p role="alert">{error}</p>}{event ? <>
        <p>{event.changeLabel} · approved revision {event.revision} · {event.recipient}</p>
        <p>{initial && event.status === 'accepted' ? 'Mail provider accepted this purchase order. Mailbox delivery is not confirmed.' : deliveryLabel[event.status] ?? event.status} Attempted {when(event.at)}.</p>
        {initial && <p>Mailbox delivery and bounce qualification are pending. Email opens are not tracked; an unopened order cannot be inferred.</p>}
        {currentResponse ? <><p>Supplier response to approved revision {currentResponse.revision}: {decisionLabel[currentResponse.decision]}. Promised delivery: {currentResponse.promisedDate || 'No promise on rejected order'}. {currentResponse.name} · {when(currentResponse.at)}. The link holder's stated identity is unverified.</p>
            <p>The approved order retains its quantities and prices until an amendment receives renewed approval and is issued.</p>
            {responses.map(response => <details className="disclosure" key={response.id}><summary>Supplier response {response.version} · {decisionLabel[response.decision]}</summary><p>Exact approved revision {response.revision} · {response.name} · {when(response.at)} · Promised delivery {response.promisedDate || 'None'}</p>{response.note && <p>{response.note}</p>}{response.lines.map((line: D) => <p key={line.line}>{line.description}: quantity {line.originalQuantity} → {line.quantity}; unit price {money(line.originalUnitMinor, order.currency)} → {money(line.unitMinor, order.currency)}</p>)}</details>)}
            {adopted ? <p>Supplier response adopted into amendment draft revision {adopted.revision}. Review and submit it in Requests for renewed approval.</p> : maySend && currentResponse.decision === 'change' && order.status === 'issued' && !event.revokedAt && Date.parse(event.expiresAt) > Date.now() && <Form label="Create amendment draft from supplier response" onSubmit={async input => { await call('order-send/' + encodeURIComponent(order.id) + '/adopt-response', { revision: order.revision, response: currentResponse.id, reason: input.reason, adoptDeliveryDate: input.adoptDeliveryDate === 'yes', consent: input.consent === 'yes' }); await refresh(); await changed?.(); }}><label className="field">Amendment reason<input name="reason" required maxLength={2000}/></label><label><input type="checkbox" name="adoptDeliveryDate" value="yes"/> Use the supplier-promised date as the amendment’s need date.</label><label><input type="checkbox" name="consent" value="yes" required/> I adopt this exact supplier proposal into a draft that needs renewed approval.</label></Form>}
        </> : event.acknowledgment ? <p>Supplier acknowledged {event.changeLabel}, approved revision {event.acknowledgment.revision}: {event.acknowledgment.name} · {when(event.acknowledgment.at)}. The link holder's stated identity is unverified.</p> : <p>This exact revision has no supplier acknowledgment.</p>}
        <p>Supplier invoice access: {event.invoiceAccessAvailable?'Owner authorized':'Not authorized'}. Document access alone does not expose receiving balances.</p>
        {order.mayAuthorizeSupplierInvoices&&!event.revokedAt&&order.status==='issued'&&<Form key={event.id} label="Save supplier invoice access" onSubmit={async input=>{await call(path+'/invoice-consent',{send:event.id,revision:order.revision,enabled:input.enabled==='yes',reason:input.reason,consent:true});await refresh();await changed?.();}}><label className="field">Supplier invoice access<select name="enabled" aria-label="Supplier invoice access" defaultValue={event.invoiceAccessAvailable?'yes':'no'}><option value="no">Not authorized</option><option value="yes">Authorize this exact link</option></select></label><label className="field">Invoice access reason<input name="reason" required maxLength={2000}/></label><p>Owner consent lets this exact link show remaining received and billed quantities, submit private invoice evidence and view its own submission statuses. AP must confirm the source; this never approves or pays an invoice.</p></Form>}
        {event.revokedAt ? <p>Supplier link withdrawn {when(event.revokedAt)}.</p> : maySend && <button type="button" onClick={async () => { try { await call(path + '/revoke', { send: event.id }); await refresh(); await changed?.(); } catch (error) { setError((error as Error).message); } }}>Withdraw supplier link</button>}
        {maySend && delivery?.canResend && <details className="disclosure" key={event.id}><summary>Resend approved change order</summary>
            <Form label="Resend exact change order" onSubmit={async input => {
                await call(path + '/resend', { revision: event.revision, previousSend: event.id, recipient: input.recipient || undefined, reason: input.reason, consent: input.consent === 'yes' });
                await refresh();
                await changed?.();
            }}>
                <p>Resend approved revision {event.revision} of {order.number} with the same PDF and originals. This withdraws the previous link and creates a new link valid for seven days.</p>
                <label className="field">Supplier contact for resend<input name="recipient" type="email" maxLength={254} defaultValue={event.recipient}/></label>
                <p>Leave the contact blank to use {event.recipient}.</p>
                <label className="field">Resend reason<input name="reason" required maxLength={2000}/></label>
                <label><input type="checkbox" name="consent" value="yes" required/> I authorize resending this exact approved revision and its originals to this contact.</label>
            </Form>
        </details>}
        {attempts.length > 1 && <details className="disclosure"><summary>Send history ({attempts.length} attempts)</summary>
            <ol className="ruled-list">{attempts.map(attempt => <li key={attempt.id}>
                <p>{attempt.recipient} · {when(attempt.at)} · {deliveryLabel[attempt.status] ?? attempt.status}</p>
                <p>{attempt.reason}{attempt.revokedAt && <> · Link withdrawn {when(attempt.revokedAt)}</>}</p>
            </li>)}</ol>
        </details>}
    </> : delivery && <><p>This order revision has not been sent to the supplier.</p>{maySend && (order.status === 'issued' || order.status === 'cancelled' && order.cancellation) && <details className="disclosure"><summary>{initial ? 'Send approved purchase order' : 'Send approved change order'}</summary><Form label={initial ? 'Send exact purchase order' : 'Send exact change order'} onSubmit={async input => { await call('order-send', { order: order.id, revision: order.revision, mode: initial ? 'initial' : 'change', recipient: input.recipient, reason: input.reason, consent: input.consent === 'yes' }); await refresh(); await changed?.(); }}>
        <p>Send approved revision {order.revision} of {order.number}, its frozen PDF and original purchase terms using the configured mail sender. The supplier link expires in seven days and grants access only to this version. {initial ? 'The supplier can accept, propose changes or reject. Proposed changes require buyer adoption and renewed approval.' : 'This send door accepts issued amendments and approved cancellations.'}</p>
        <label className="field">{initial ? 'Supplier order contact' : 'Supplier change-order contact'}<input name="recipient" type="email" required maxLength={254} defaultValue={order.supplierSnapshot?.contacts?.[0]?.email ?? ''}/></label><label className="field">{initial ? 'Purchase-order send reason' : 'Change-order send reason'}<input name="reason" required maxLength={2000}/></label><label><input name="consent" type="checkbox" value="yes" required/> I authorize sending this exact approved revision and its originals to the contact above.</label>
    </Form></details>}</>}
    <button type="button" onClick={async () => { try { await refresh(); await changed?.(); } catch (error) { setError((error as Error).message); } }}>Refresh supplier acknowledgment</button></section>;
}
