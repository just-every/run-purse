import { ShipmentReferences } from './shipment-references';
import { BudgetDisposition } from './budget-disposition';
import { IntakeValues } from './intake-values';
import { InvoiceExceptions, ReceiptCorrections } from './invoice-exceptions';
import { SupplierCredits, SupplierCreditBalances } from './supplier-credits';
import { Comments } from './comments';
import { CodingAgent } from './coding-agent';
import {PoGeneration} from './po-generation';
import { OrderSupplierSend } from './order-supplier-send';
import { AdoptedChanges } from './adopted-changes';
import { OrderAdoption } from './order-adoption';
import { ServiceReceiving } from './service-receiving';
import { BlanketReleases } from './blanket-releases';
import { RecurringOrders } from './recurring-orders';
import { RequestAgain } from './request-again';
import { BlanketPosition } from './blanket-position';
import { Separated } from './separated';
import { InvoiceReading } from './invoice-reading';
import { InvoiceInbox } from './invoice-inbox';
import { ReceiptAssignment, ReceiptRules } from './receipt-routing';
import { Deposits } from './deposits';
import { InvoiceForm } from './invoice-form';
import { InvoiceRisk } from './invoice-risk';
import { Payables } from './payables';
import { useRecord } from './use-record';
import { OrderChasing } from './order-chasing';
import { OrderClosure } from './order-closure';
import { Form, Field, Table, Attachments, Details, Chip, options, money, when, calendarDay, type D } from './shared';
import { useState } from 'react';
import { receiptBarcodeKey } from '../purse/receipt-barcode';
const eventLabels: Record<string, string> = { receive: 'Received', reject: 'Rejected', return: 'Returned', cancel: 'Cancelled' };

function BarcodeReceiving({ order, mutate }: { order: D; mutate: (op: string, b: D) => Promise<any> }) {
    const [code, setCode] = useState('');
    const [scan, setScan] = useState<{ barcode: string; receiptVersion: string }>();
    const key = receiptBarcodeKey(scan?.barcode);
    const matches = key ? order.lines.flatMap((line: D) => {
        if (line.service || receiptBarcodeKey(line.partNumber) !== key) return [];
        const outstanding = order.positions.find((position: D) => position.line === line.id).outstanding / 1000;
        return outstanding > 0 ? [{ value: line.id, label: `${line.description} · ${outstanding} outstanding` }] : [];
    }) : [];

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
                await mutate('receipt', b);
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

// A split or combined PO may represent only part of its source requests.
function purchaseDescription(order: D, requests: Map<string, D>) {
    if (!order.supplierGroup && !order.sourceRequests) {
        const title = requests.get(order.request)?.title?.trim();
        if (title) return title;
    }
    return order.lines.map((line: D) => line.description).filter(Boolean).join(' · ');
}

export function Orders({ data, actor, mutate, reload }: {
    data: D;
    actor: D;
    mutate: (op: string, b: D) => Promise<any>;
    reload: () => Promise<void>;
}) { const requestLinks = new Map<string, D>(data.request.map((request: D) => [request.id, request]));
    const { id, heading, open, close } = useRecord(new URLSearchParams(window.location.search).get('receipt') || ''), o = data.order.find((o: D) => o.id === id);
    const [status, setStatus] = useState('');
    const orders: D[] = data.order;
    const counts = new Map<string, number>();
    for (const order of orders) counts.set(order.status, (counts.get(order.status) ?? 0) + 1);
    const active = counts.has(status) ? status : '';
    return <Separated><>
        <h2 className="page-title">Purchase orders and receiving</h2>
        <PoGeneration data={data} actor={actor} mutate={mutate}/>
        <section className="order-list" aria-label="Purchase orders">
            <div className="order-filters" role="group" aria-label="Filter orders by status">
                <button className="filter-chip" aria-pressed={!active} onClick={() => setStatus('')}>All orders · {orders.length}</button>
                {[...counts].map(([value, count]) => <button key={value} className="filter-chip"
                    aria-pressed={active === value} onClick={() => setStatus(value)}>{value} · {count}</button>)}
            </div>
            {orders.length ? <Table heads={['PO', 'Purchase and supplier', 'Status', 'Due', 'Amount', '']} figures={['Amount']}>
                {orders.filter(order => !active || order.status === active).map(order => <tr key={order.id}>
                    <td className="record-id">{order.number}</td>
                    <td className="order-purchase">
                        <strong>{purchaseDescription(order, requestLinks)}</strong>
                        <span>{order.supplierSnapshot?.name}</span>
                    </td>
                    <td><Chip>{order.status}</Chip></td>
                    <td className="figure-cell">{calendarDay(order.needDate)}</td>
                    <td className="figure">{money(order.totalMinor, order.currency)}</td>
                    <td className="row-action"><button onClick={e => open(order.id, e.currentTarget)}>Open order</button></td>
                </tr>)}
            </Table> : <p className="quiet">No purchase orders yet.</p>}
        </section>
        {o && <section className="record" key={id}><div className="record-head"><h3 className="record-title" ref={heading} tabIndex={-1}>{o.number} · {o.status}</h3><a className="btn-secondary" href={`/api/purse/download/order/${o.id}`}>Download purchase order</a><a className="btn-secondary" href={`/api/purse/order-pdf/${o.id}`}>Download purchase order PDF</a></div><OrderAdoption order={o} data={data} actor={actor} mutate={mutate}/>{!o.entity && !o.sourceRequests && <BudgetDisposition key={o.id+':'+data.request.find((r:D)=>r.id===o.request)?.revision} order={o} data={data} actor={actor} mutate={mutate}/>}<AdoptedChanges order={o} data={data} actor={actor} mutate={mutate}/><p className="record-meta">{o.entitySnapshot && <>Legal entity: {o.entitySnapshot.legalName} · </>}Supplier: {o.supplierSnapshot?.name}</p>{o.supplierGroup&&<section aria-label="Supplier purchase order group"><h4>Supplier group {o.supplierGroup.index+1} of {o.supplierGroup.count}</h4><p>Approved request total {money(o.supplierGroup.requestTotalMinor,o.currency)}. Each source line belongs to one purchase order. All groups share the original approval and budget exposure.</p>{data.order.filter((group:D)=>group.supplierGroup?.key===o.supplierGroup.key).map((group:D)=><p key={group.id}><button onClick={e=>open(group.id,e.currentTarget)}>{group.number} · {group.supplierSnapshot?.name} · {money(group.totalMinor,group.currency)}</button></p>)}</section>}{o.replenishmentStatus === 'held' && <p role="alert">Replenishment held for review · {money(o.replenishmentMinor, o.currency)}. Physical returns are recorded. Amend this request in Requests and obtain new approval, or cancel the outstanding supply.</p>}<p className="record-dates">Generated {when(o.generatedAt)} · Issued {o.issuedAt ? when(o.issuedAt) : 'Not issued'}</p><BlanketPosition order={o}/>{!o.entity && <Deposits order={o} data={data} mutate={mutate}/>}{(o.supplierChange || o.supplierInitial) && <OrderSupplierSend order={o} maySend={o.mayIssue} changed={reload}/>}<ShipmentReferences entries={o.shipmentReferences ?? []}/><BlanketReleases order={o} mutate={mutate}/>{!o.entity && !o.sourceRequests && <RecurringOrders order={o} data={data} actor={actor} mutate={mutate}/>}{!o.entity && <ServiceReceiving order={o} mutate={mutate}/>}{!o.entity && !o.sourceRequests && <RequestAgain kind="order" source={o} data={data} actor={actor} mutate={mutate}/>}{!o.entity && <Comments key={o.id} kind="order" record={o.id} mutate={mutate}/>}<IntakeValues values={o}/><h4>Order lines</h4><Table heads={['Line', 'Ordered', 'Accepted', 'Cancelled', 'Closed', 'Outstanding']} figures={['Ordered', 'Accepted', 'Cancelled', 'Closed', 'Outstanding']}>{o.lines.map((l: D) => { const p = o.positions.find((p: D) => p.line === l.id); return <tr key={l.id}><td>{l.description}{l.sourceRequest && <p>{requestLinks.has(l.sourceRequest)
    ? <a href={'/app?tab=Requests&request='+encodeURIComponent(l.sourceRequest)}>{requestLinks.get(l.sourceRequest)?.title}</a>
    : 'Approved source'} · revision {l.sourceRevision} · {l.costCentre} · {l.location} · {l.project}{l.glAccount ? ' · '+l.glAccount : ''}
    {l.allocations?.map((split: D, index: number) => <span key={index}><br/>{split.costCentre} · {split.project} · {money(split.amountMinor,o.currency)}</span>)}</p>}</td><td className="figure">{l.quantity}</td><td className="figure">{p.accepted / 1000}</td><td className="figure">{p.cancelled / 1000}</td><td className="figure">{p.closed / 1000}</td><td className="figure">{p.outstanding / 1000}</td></tr>; })}</Table>{o.mayIssue && o.status === 'prepared' && <Form label="Record PO issuance" initial={{ id, revision: o.revision }} onSubmit={b => mutate('issue', b)}><p>Record issuance only after an authorised buyer approves the actual document and supplier terms. Supplier groups issue together under the complete request approval. This action records issuance and sends no PO.</p><Field label="Issuance confirmation / channel" name="reason"/></Form>}{o.mayReceive && ['issued','adopted'].includes(o.status) && o.lines.some((l:D)=>!l.service) && <>
    {o.replenishmentStatus !== 'held' && o.positions.some((p: D) => p.outstanding > 0 && o.lines.some((l: D) => l.id === p.line && !l.service)) &&
        <BarcodeReceiving order={o} mutate={mutate}/>}
    <h4>Record receiving event</h4><Form label="Record receiving event" initial={{ order: id, receiptVersion: o.receiptVersion }} onSubmit={b => mutate('receipt', b)}><Field label="PO line" name="line" options={options(o.lines.filter((l:D)=>!l.service), 'description')}/><Field label="Event" name="event" options={['receive', 'reject', 'return', ...(o.mayManagePurchasing && !o.adoptionBasis ? ['cancel'] : [])].map(x => ({ value: x, label: eventLabels[x] }))}/><Field label="Quantity" name="quantity"/><Field label="Effective received date" name="effectiveDate" type="date" defaultValue={o.receivingDate} required={false}/><Field label="Reason or service milestone" name="reason"/></Form></>}{!o.entity && <ReceiptCorrections order={o} receipts={data.receipt} mutate={mutate}/>}{!o.entity && <ReceiptAssignment order={o} data={data} actor={actor} mutate={mutate}/>}<ul className="ruled-list">{data.receipt.filter((r: D) => r.order === id).map((r: D) => <li key={r.id} id={'receipt-'+r.id}>{r.correctionOf ? 'Receipt corrected from ' + r.correctionBeforeQ / 1000 + ' to ' + r.correctedQ / 1000 : eventLabels[r.event] ?? r.event} · {r.valueMinor==null?r.quantity:money(r.valueMinor,o.currency)} · {r.reason} · {when(r.at)}{r.barcode && <> · Barcode {r.barcode}</>}{r.effectiveDate && <> · Effective {calendarDay(r.effectiveDate)}</>}{r.replenishmentStatus === 'held' && <> · Replenishment held for review</>}</li>)}</ul>{o.mayManagePurchasing && ['issued', 'closed'].includes(o.status) && <OrderClosure order={o} closures={data.orderClosure.filter((c: D) => c.order === id)} mutate={mutate}/>}{!o.entity && <SupplierCredits data={data} order={o} mutate={mutate}/>}{!o.entity && <OrderChasing order={o} data={data} actor={actor} mutate={mutate} reload={reload}/>}<Attachments editable={Boolean(o.mayReceive || o.mayManagePurchasing)} data={data} kind="order" record={id} mutate={mutate}/>{['issued','adopted','closed','cancelled'].includes(o.status)&&<>{o.mayCaptureInvoice&&<InvoiceForm order={o} mutate={mutate}/>}<InvoiceReading data={data} order={o} mutate={mutate}/></>}{data.invoice.filter((i: D) => i.order === id).map((i: D) => <section key={i.id} id={'invoice-'+i.id} className="invoice"><h4>Invoice {i.reference}</h4><p>Original invoice {money(i.grossMinor ?? i.totalMinor, i.currency)}{i.depositKind==='deposit-final' && <> · Deposit applied {money(i.depositAppliedMinor,i.currency)} · Net payable {money(i.totalMinor,i.currency)}</>}{i.creditAppliedMinor > 0 && <> · Separate credit applications {money(i.creditAppliedMinor, i.currency)}</>}</p><p>{i.receiptMatch}</p><IntakeValues values={{...i,lines:i.allocations.map((line:D)=>({...line,description:o.lines.find((source:D)=>source.id===line.line)?.description}))}}/>{i.imported && <p>Imported invoice · {i.sourceConfirmation === 'confirmed' ? 'Original confirmed by a current member; historical approval grants no native authority' : 'Confirm the retained original in invoice document review before new cash-planning approval'} · Source date {i.invoiceDate || 'Not recorded'} · Sender {i.sender?.email || 'Not recorded'} (unverified)</p>}{(i.exception || i.matchingException) && <p role="alert">Exception · {i.exception || i.matchingException}</p>}{typeof i.priceVarianceAccepted === 'boolean' && <p>
        <a href={'#invoice-exception-' + i.id}>{i.priceVarianceAccepted ? 'Price variance accepted · View approvals and reasons' : 'Review invoice price variance'}</a>
    </p>}{!o.entity && <Comments key={i.id} kind="invoice" record={i.id} mutate={mutate}/>}<CodingAgent kind="invoice" current={i} data={data} mutate={mutate}/><InvoiceRisk invoice={i} data={data} actor={actor} mutate={mutate}/><Attachments editable={Boolean(i.mayCapture)} data={data} kind="invoice" invoice record={i.id} mutate={mutate}/></section>)}<div className="record-end"><button onClick={close}>Back to orders</button></div></section>}
        <InvoiceInbox data={data} actor={actor} mutate={mutate}/><ReceiptRules data={data} actor={actor} mutate={mutate}/>
        <SupplierCreditBalances data={data}/><InvoiceExceptions data={data} mutate={mutate} openOrder={open}/><Payables data={data} mutate={mutate} openOrder={open}/><h3>Invoice exceptions and discrepancies</h3><Table heads={['Invoice', 'PO', 'Line', 'Price difference', 'Quantity mismatch', 'Receipt shortfall', 'Closed balance', 'Exception reason']}>{data.discrepancies.map((d: D, i: number) => <tr key={i}><td>{d.invoice}</td><td>{d.order}</td><td>{d.line}</td><td>{d.priceAccepted ? 'Accepted' : d.priceMismatch ? 'Review' : '—'}</td><td>{d.quantityMismatch ? 'Review' : '—'}</td><td>{d.receiptShortfall ? 'Review' : '—'}</td><td>{d.closedBalance ? 'Exception' : '—'}</td><td>{d.exception ?? '—'}</td></tr>)}</Table>{actor.permissions.includes('invoice.read') && <p className="record-end"><a className="btn-secondary" href="/api/purse/accounting">Download accounting CSV</a></p>}</></Separated>; }
