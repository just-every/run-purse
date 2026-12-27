import { Fragment, useEffect, useRef, useState } from 'react';
import { receiptBarcodeKey } from '../purse/receipt-barcode';
import { ReceiptCorrections } from './invoice-exceptions';
import { ReceiptAssignment } from './receipt-routing';
import { Field, Form, calendarDay, money, when, type D } from './shared';

const eventLabels: Record<string, string> = { receive: 'Received', reject: 'Rejected', return: 'Returned', cancel: 'Cancelled' };

function BarcodeReceiving({ order, lines, record }: { order: D; lines: D[]; record: RecordReceipt }) {
    const [code, setCode] = useState('');
    const [scan, setScan] = useState<{ barcode: string; receiptVersion: string }>();
    const key = receiptBarcodeKey(scan?.barcode);
    const matchingLines = key ? lines.filter(line => receiptBarcodeKey(line.partNumber) === key) : [];
    const matches = matchingLines.map(line => {
        const outstanding = position(order, line).outstanding / 1000;
        const repeated = matchingLines.some(other => other !== line && other.description === line.description);
        const name = repeated ? `Line ${order.lines.indexOf(line) + 1} · ${line.description}` : line.description;
        return { value: line.id, label: `${name} · ${outstanding} outstanding` };
    });

    return <section aria-label="Barcode receiving">
        <h4>Receive by barcode</h4>
        <form className="record-form" onSubmit={e => {
            e.preventDefault();
            setScan({ barcode: code.trim(), receiptVersion: order.receiptVersion });
        }}>
            <label className="field">UPC or GTIN
                <input type="text" inputMode="numeric" autoComplete="off" required value={code} onChange={e => {
                    setCode(e.target.value);
                    setScan(undefined);
                }}/>
            </label>
            <div className="form-end"><button className="btn-primary">Find PO line</button></div>
        </form>
        {scan && (matches.length ?
            <Form label="Confirm scanned receipt" initial={{ ...scan, order: order.id, event: 'receive' }} onSubmit={async b => {
                await record(b);
                setScan(undefined);
                setCode('');
            }}>
                <Field label="Matching PO line" name="line" options={matches} defaultValue={matches.length === 1 ? matches[0].value : ''}/>
                <Field label="Received quantity" name="quantity"/>
                <Field label="Effective received date" name="effectiveDate" type="date" defaultValue={order.receivingDate} required={false}/>
                <Field label="Receipt reason" name="reason"/>
            </Form> : <p role="alert">{key ? 'No outstanding goods line on this PO matches the barcode.' : 'Enter a valid UPC-A or GTIN (8, 12, 13 or 14 digits, including the check digit).'}</p>)}
    </section>;
}

type RecordReceipt = (input: D) => Promise<void>;
type ReceivingProps = {
    order: D;
    data: D;
    mutate: (op: string, body: D) => Promise<any>;
};

const receiptLink = (id: string) => '/app?receipt=' + encodeURIComponent(id);
const current = (order: D) => ['issued', 'adopted'].includes(order.status) && !order.amendedBy;
const position = (order: D, line: D) => order.positions.find((p: D) => p.line === line.id);

export function receivingProgress(order: D) {
    if (order.status === 'amendment-pending') return 'Receiving paused';
    if (!current(order)) return null;
    const open = order.positions.filter((p: D) => p.outstanding > 0).length;
    if (!open) return 'Nothing outstanding';
    const started = order.positions.some((p: D) => p.accepted > 0);
    return `${started ? 'Part received · ' : ''}${open} of ${order.lines.length} ${order.lines.length === 1 ? 'line' : 'lines'} outstanding`;
}

// Positions are authoritative. Break down only this revision's goods evidence:
// a negative count correction is not a shipment sent back to the supplier.
export function LineEvidence({ line, index, receipts }: { line: D; index: number; receipts: D[] }) {
    const events = receipts.filter(r => r.line === line.id && !r.imported);
    let received = 0, returned = 0, rejected = 0;
    for (const r of events) {
        if (r.correctionOf) received += r.correctionDelta;
        else if (r.event === 'receive') received += r.q;
        else if (r.event === 'return') returned += r.q;
        else if (r.event === 'reject') rejected += r.q;
    }
    return <>
        <strong>Line {index + 1} · {line.description}</strong>
        {(line.unit || line.partNumber) && <div className="quiet">{[line.unit, line.partNumber].filter(Boolean).join(' · ')}</div>}
        {!line.service && Boolean(line.carriedAccepted || line.carriedCancelled) && <div className="quiet">
            Carried forward · {(line.carriedAccepted ?? 0) / 1000} accepted · {(line.carriedCancelled ?? 0) / 1000} cancelled
        </div>}
        {!line.service && events.length > 0 && <div className="quiet">
            Received {received / 1000}{events.some(r => r.correctionOf) && ' after corrections'} · Rejected {rejected / 1000} · Returned {returned / 1000}
        </div>}
    </>;
}

function ReceiptHistory({ order, receipts, timeZone }: { order: D; receipts: D[]; timeZone: string }) {
    const events = receipts.slice().sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '') || a.id.localeCompare(b.id));
    return <section aria-label="Receipt history" id="receipt-history">
        <h4>Receipt history</h4>
        {!events.length ? <p className="quiet">No receiving events on this order revision.</p> :
            <ul className="ruled-list">{events.map(r => {
                const index = order.lines.findIndex((l: D) => l.id === r.line);
                const line = order.lines[index];
                return <li key={r.id} id={'receipt-' + r.id}>
                    <div>
                        <strong>{line ? <>Line {index + 1} · {line.description}</> : 'Original line unavailable'}</strong>
                        <div>{r.correctionOf
                            ? <>Receipt corrected from {r.correctionBeforeQ / 1000} to {r.correctedQ / 1000} · <a href={'#receipt-' + r.correctionOf}>Original #{r.correctionOf.slice(0, 8)}</a></>
                            : <>{eventLabels[r.event] ?? r.event} · {r.valueMinor == null ? r.quantity : money(r.valueMinor, order.currency)}</>}
                            {r.reason && <> · {r.reason}</>}{r.barcode && <> · Barcode {r.barcode}</>}
                            {r.replenishmentStatus === 'held' && <> · Replenishment held for review</>}
                        </div>
                    </div>
                    <div className="quiet">
                        <span title={r.id}>#{r.id.slice(0, 8)}</span> · {r.imported ? <>Source date {calendarDay(r.at)}</> : <>
                            Recorded {when(r.at, r.receivedTimezone ?? timeZone)}
                            {r.receivedTimezone && r.receivedTimezone !== timeZone && <> ({r.receivedTimezone})</>}
                        </>}
                        {r.effectiveDate && <div>Effective {calendarDay(r.effectiveDate)}</div>}
                    </div>
                </li>;
            })}</ul>}
    </section>;
}

function availableEvents(order: D, line: D) {
    const { accepted, outstanding } = position(order, line);
    const events = [];
    if (outstanding > 0) {
        if (order.replenishmentStatus !== 'held') events.push('receive');
        events.push('reject');
        if (order.mayManagePurchasing && !order.adoptionBasis && !order.poDetails?.deposit) events.push('cancel');
    }
    if (accepted > 0) events.push('return');
    return events;
}

type ReceivingDraft = { event: string; quantity: string; effectiveDate: string; reason: string };

function ReceivingForm({ order, lines, record }: { order: D; lines: D[]; record: RecordReceipt }) {
    const [lineId, setLineId] = useState('');
    const [drafts, setDrafts] = useState(() => new Map<string, ReceivingDraft>());
    const line = lines.find(l => l.id === lineId);
    const balance = line && position(order, line);
    const events = line ? availableEvents(order, line) : [];
    const lineName = (l: D) => `Line ${order.lines.indexOf(l) + 1} · ${l.description}`;
    const draft = drafts.get(lineId) ?? { event: '', quantity: '', effectiveDate: order.receivingDate, reason: '' };
    const otherLines = lines.filter(l => l !== line && drafts.has(l.id)).map(l => order.lines.indexOf(l) + 1);

    function edit(target: EventTarget) {
        if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return;
        const next = { ...draft, [target.name]: target.value };
        const updated = new Map(drafts);
        if (next.event || next.quantity || next.reason || next.effectiveDate !== order.receivingDate) updated.set(lineId, next);
        else updated.delete(lineId);
        setDrafts(updated);
    }

    return <>
        <h4 id="receiving-form">Record receiving event</h4>
        <Form label="Record receiving event" onSubmit={record}>
            <label className="field field-wide">PO line
                <select aria-label="PO line" aria-describedby="receiving-drafts" name="line" value={lineId} onChange={e => setLineId(e.currentTarget.value)} required>
                    <option value="">Choose…</option>
                    {lines.map(l => <option key={l.id} value={l.id} disabled={!availableEvents(order, l).length}>
                        {drafts.has(l.id) && 'Draft · '}{lineName(l)} · {position(order, l).outstanding / 1000} outstanding
                    </option>)}
                </select>
            </label>
            <p className="quiet" id="receiving-drafts">Switch lines to start or resume a draft. Reloading or leaving this order clears all drafts.</p>
            <fieldset className="record-form" disabled={!line} onChange={e => edit(e.target)}>
                <legend>{line ? lineName(line) : 'Choose a PO line to begin'}</legend>
                {balance && <p aria-live="polite">
                    {balance.outstanding / 1000} outstanding · {balance.accepted / 1000} accepted.
                    {balance.outstanding > 0 ? ' Reject goods refused on arrival. They stay outstanding.' : ' Nothing left to receive or reject.'}
                    {balance.accepted > 0 ? ' Return only goods you accepted earlier.' : ' Nothing accepted to return.'}
                    {events.includes('cancel') && ' Cancel only supply no longer needed. Check for an approved reduction first.'}
                </p>}
                <Fragment key={lineId}>
                    <Field label="Event" name="event" options={events.map(value => ({ value, label: eventLabels[value] }))} defaultValue={draft.event}/>
                    <Field label="Quantity" name="quantity" defaultValue={draft.quantity}/>
                    <Field label="Effective received date" name="effectiveDate" type="date" defaultValue={draft.effectiveDate} required={false}/>
                    <div className="wide"><Field label="Reason or service milestone" name="reason" defaultValue={draft.reason}/></div>
                </Fragment>
            </fieldset>
            <p>Identify each delivery in the reason. If the reply is lost, retry the same entry unchanged or <a href={receiptLink(order.id)}>reload and check Receipt history</a>.</p>
            {line && drafts.has(lineId) && <div className="wide">
                <strong>Unsaved draft · {lineName(line)}</strong>
                <div>
                    {eventLabels[draft.event] || 'No event selected'} · {draft.quantity ? `Quantity ${draft.quantity}` : 'No quantity entered'} ·{' '}
                    {draft.effectiveDate ? `Effective ${calendarDay(draft.effectiveDate)}` : 'No date entered'}
                </div>
                <div>{draft.reason ? `Reason · ${draft.reason}` : 'No reason entered'}</div>
            </div>}
            {otherLines.length > 0 && <p className="quiet">
                {line ? 'Only this line is included. Recording it clears ' : 'Select a line to resume '}
                {otherLines.length === 1 ? 'the draft on line' : 'the drafts on lines'} {otherLines.join(', ')}.
            </p>}
        </Form>
    </>;
}

// One capture per displayed position. A successful reload remounts the entry
// controls with a fresh identifier, even for two identical successive loads.
function ReceivingActions({ order, data, mutate, lines }: ReceivingProps & { lines: D[] }) {
    const [attempt] = useState(() => crypto.randomUUID());
    const remaining = lines.filter(line => availableEvents(order, line).includes('receive'));
    const record: RecordReceipt = async input => {
        try {
            await mutate('receipt', { order: order.id, receiptVersion: order.receiptVersion, attempt, ...input });
        } catch (error) {
            if (error instanceof TypeError) throw new Error('Save unconfirmed. Retry the same entry unchanged, or reload the order and check Receipt history.');
            throw error;
        }
    };
    return <>
        {lines.length > 0 && <ReceivingForm order={order} lines={lines} record={record}/>}
        {remaining.length > 0 && <BarcodeReceiving order={order} lines={remaining} record={record}/>}
        {!order.entity && <ReceiptAssignment order={order} data={data} mutate={mutate} remaining={remaining} record={record}/>}
    </>;
}

export function Receiving({ order, receipts, data, mutate, timeZone }: ReceivingProps & { receipts: D[]; timeZone: string }) {
    const [saved, setSaved] = useState<D>();
    const confirmation = useRef<HTMLParagraphElement>(null);
    useEffect(() => {
        if (saved) confirmation.current?.focus();
    }, [saved]);
    const save = async (op: string, body: D) => {
        setSaved(undefined);
        const result = await mutate(op, body);
        if (op === 'receipt' || op === 'receipt-correction') setSaved(result);
        return result;
    };
    const goods = order.lines.filter((l: D) => !l.service);
    const canRecord = current(order) && order.mayReceive && goods.some((l: D) => availableEvents(order, l).length);
    const prior = data.order.find((o: D) => o.amendedBy === order.id);
    const next = data.order.find((o: D) => o.id === order.amendedBy);
    const line = saved && order.lines.find((l: D) => l.id === saved.line);
    return <>
        <p>
            {!order.sourceRequests && !order.imported && <>Request revision {order.revision} · </>}
            <a href={receiptLink(order.id)}>Reload order</a>
            {canRecord && receipts.length > 0 && <> · <a href="#receiving-form">Go to entry form</a></>}
            {prior && <> · <a href={receiptLink(prior.id)}>Previous revision {prior.revision} and receipts</a></>}
            {next && <> · <a href={receiptLink(next.id)}>Open revision {next.revision}</a></>}
        </p>
        {order.status === 'amendment-pending' && <p>Receiving paused until the amended request is approved and the new order is issued.</p>}
        {['amended', 'superseded'].includes(order.status) && <p>Earlier revision. Use the current issued order for new deliveries.</p>}
        {order.status === 'prepared' && <p>Receiving starts once the buyer records issuance.</p>}
        {order.status === 'closed' && <p>Receiving is closed. Ask the buyer to review the closed balance before accepting more.</p>}
        {order.status === 'cancelled' && <p>This order was cancelled. Check with the buyer before accepting a delivery.</p>}
        {current(order) && !order.mayReceive && <p>Receiving is unavailable to you on this order. {order.entity ? 'Ask the buyer to review this order.' : 'Check the responsible receiver below.'}</p>}
        {current(order) && !order.positions.some((p: D) => p.outstanding > 0) && <p>Nothing outstanding on this order.</p>}
        {line && <p ref={confirmation} tabIndex={-1} role="status" className="notice">
            {saved.replayed ? 'Already recorded' : 'Recorded'} · <a href={'#receipt-' + saved.id}>#{saved.id.slice(0, 8)}</a> · Line {order.lines.indexOf(line) + 1} · {line.description} ·{' '}
            {saved.correctionOf ? <>Corrected to {saved.correctedQ / 1000}</> : <>{eventLabels[saved.event]} {saved.quantity}</>} · {position(order, line).outstanding / 1000} outstanding
        </p>}
        <ReceiptHistory order={order} receipts={receipts} timeZone={timeZone}/>
        <ReceivingActions key={order.receiptVersion} order={order} data={data} mutate={save} lines={canRecord ? goods : []}/>
        {!order.entity && <ReceiptCorrections order={order} receipts={receipts} mutate={save}/>}
    </>;
}
