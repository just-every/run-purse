import { useState } from 'react';
import { call, Details, Field, Form, Table, money, when, type D } from './shared';

async function creditFile(value: unknown) {
    if (!(value instanceof File) || !value.size || value.size > 1000000) throw new Error('Choose the actual credit original, up to 1 MB');
    let raw = ''; for (const byte of new Uint8Array(await value.arrayBuffer())) raw += String.fromCharCode(byte);
    return { name: value.name, mediaType: value.type || 'application/octet-stream', base64: btoa(raw) };
}
export function SupplierCreditBalances({ data, supplier }: { data: D; supplier?: string }) {
    const balances = (data.supplierCreditBalances ?? []).filter((row: D) => !supplier || row.supplier === supplier);
    if (!balances.length) return null;
    return <section aria-label="Supplier credit balances"><h3>Supplier balances in your scope</h3><p>Outstanding approved bills less open credits, grouped by currency.</p>
        <Table heads={['Supplier', 'Currency', 'Approved bills due', 'Open credits', 'Balance']} figures={['Approved bills due', 'Open credits', 'Balance']}>{balances.map((row: D) => <tr key={row.supplier + row.currency}><td>{data.supplier.find((s: D) => s.id === row.supplier)?.name}</td><td>{row.currency}</td><td>{money(row.approvedBillMinor, row.currency)}</td><td>{money(row.openCreditMinor, row.currency)}</td><td>{money(row.balanceMinor, row.currency)}</td></tr>)}</Table></section>;
}
function PantryCredit({ application, bill, reload }: { application: D; bill: D; reload: () => Promise<void> }) {
    const [accounts, setAccounts] = useState<D[]>(), [preview, setPreview] = useState<D>();
    const sync = application.pantry;
    if (sync?.status === 'synced') return <p>Applied in Pantry · <a href={bill.pantry.url}>Open Pantry bill</a></p>;
    const review = async (body: D) => {
        const mappings = accounts ?? (await call('pantry/options')).creditAccounts;
        setAccounts(mappings);
        if (body.accountId) setPreview(await call('pantry/credits/preview', { application: application.id, accountId: body.accountId }));
    };
    const plan = preview?.plan;
    const account = accounts?.find(row => row.id === plan?.accountId);
    const retainedAccount = accounts?.find(row => row.id === application.pantryAccountId);
    return <Details label="Send credit to Pantry">
        {sync && <p>Posting confirmation pending. Review and retry to check the Pantry record.</p>}
        {!plan ? <Form label={accounts ? 'Review Pantry credit' : 'Load Pantry credit accounts'} onSubmit={review}
            initial={accounts ? { accountId: application.pantryAccountId } : {}}>
            {accounts && (application.pantryAccountId
                ? <p>Retained Pantry account {retainedAccount ? retainedAccount.code + ' · ' + retainedAccount.name : application.pantryAccountId}</p>
                : <Field label="Original Pantry expense or asset account" name="accountId"
                    options={accounts.map(row => ({ value: row.id, label: row.code + ' · ' + row.name }))}/>)}
        </Form> : <>
            <p>{plan.reference} · {money(plan.creditMinor, plan.currency)} · Credit date {plan.creditDate}</p>
            <p>Apply {money(plan.allocationMinor, plan.currency)} to {plan.billReference} in <a href={bill.pantry.url}>Pantry</a>.
                Allocation date {plan.allocationDate}.</p>
            <p>{plan.origin} · Vendor {preview?.vendorName} ({plan.vendorId}) · Account {account ? account.code + ' · ' + account.name : plan.accountId}</p>
            <Form label="Approve and send Pantry credit" onSubmit={async body => {
                await call('pantry/credits/sync', { application: application.id, accountId: plan.accountId, fingerprint: plan.fingerprint,
                    generation: preview!.generation, confirmed: body.confirmed === 'on', reason: body.reason });
                await reload();
                setPreview(undefined);
            }}>
                <Field label="Credit posting approval reason" name="reason"/>
                <label><input type="checkbox" name="confirmed" required/> I approve this exact credit, allocation and accounting mapping.</label>
                <button type="button" onClick={() => setPreview(undefined)}>Review account again</button>
            </Form>
        </>}
    </Details>;
}

export function SupplierCredits({ data, order, mutate, reload }: { data: D; order: D; mutate: (op: string, body: D) => Promise<any>; reload: () => Promise<void> }) {
    const supplierIdentity = (id: string) => { const seen = new Set<string>(); let row = data.supplier.find((supplier: D) => supplier.id === id); while (row?.mergedInto && !seen.has(row.id)) { seen.add(row.id); row = data.supplier.find((supplier: D) => supplier.id === row.mergedInto); } return row?.id ?? id; };
    const rmas = (data.supplierRma ?? []).filter((row: D) => row.order === order.id), credits = (data.supplierCredit ?? []).filter((row: D) => row.order === order.id);
    if (!order.mayManagePurchasing && !order.mayCaptureInvoice && !rmas.length && !credits.length) return null;
    const returns = data.receipt.filter((row: D) => row.order === order.id && ['return', 'reject'].includes(row.event) && !rmas.some((rma: D) => rma.receipt === row.id));
    return <section aria-label="Returns and supplier credits"><h3>Returns and supplier credits</h3><p>Record supplier RMAs, review original credit memos and allocate them to approved bills. The owner can send a reviewed allocation after syncing its bill to Pantry.</p>
        {order.mayManagePurchasing && returns.length > 0 && <Details label="Prepare return authorization"><Form label="Prepare RMA" onSubmit={body => mutate('rma-prepare', body)}><Field label="Return or rejection" name="receipt" options={returns.map((row: D) => ({ value: row.id, label: `${row.event} · ${row.quantity} · ${row.reason}` }))}/><Field label="RMA preparation reason" name="reason"/></Form></Details>}
        <ul className="ruled-list">{rmas.map((rma: D) => <li key={rma.id}><p>RMA · {rma.reference || 'Prepared'} · {rma.status}</p>{rma.erasure ? <p>Historical evidence after personal-data erasure</p> : rma.mayManage && rma.status !== 'closed' && <Details label="Record supplier RMA outcome"><Form label="Save RMA outcome" initial={{ id: rma.id, version: rma.version }} onSubmit={body => mutate('rma-record', body)}><Field label="RMA outcome" name="status" options={['authorized', 'declined', 'closed'].map(value => ({ value, label: value }))}/><Field label="Supplier RMA reference" name="reference"/><Field label="RMA outcome evidence" name="reason"/></Form></Details>}<Details label="RMA history">{rma.history.map((event: D) => <p key={event.version}>{event.status} · {event.reason} · {when(event.at)}</p>)}</Details></li>)}</ul>
        {order.mayCaptureInvoice && rmas.some((rma: D) => !rma.erasure) && <Details label="Capture credit memo"><Form label="Capture credit original" initial={{ currency: order.currency }} onSubmit={async body => mutate('supplier-credit-capture', { ...body, document: await creditFile(body.file) })}>
            <Field label="Credit return" name="rma" options={rmas.filter((rma: D) => !rma.erasure).map((row: D) => ({ value: row.id, label: row.reference || row.history[0].reason }))}/><Field label="Credit memo reference" name="reference"/><Field label="Credit date" name="creditDate" type="date"/><Field label={`Credit amount (${order.currency})`} name="amount"/><Field label="Credit source" name="source"/><label className="field">Credit original<input type="file" name="file" required/></label>
        </Form></Details>}
        {credits.map((credit: D) => <section className="invoice" key={credit.id} aria-label={'Credit memo ' + credit.reference}><h4>{credit.reference} · {money(credit.amountMinor, credit.currency)}</h4><p>{credit.status === 'review' ? 'Private original awaiting AP source review' : `Source reviewed · Open credit ${money(credit.openMinor, credit.currency)}`}</p>
            {credit.erasure ? <p>Original withdrawn by personal-data erasure. Retained applications remain historical; no new application is permitted.</p> : <p><a href={`/api/purse/download/attachment/${credit.attachment}`}>Download credit original</a></p>}
            <p>Supplier {data.supplier.find((s: D) => s.id === credit.supplier)?.name} · Credit date {credit.creditDate} · {credit.source}</p>
            {credit.status === 'review' && credit.mayReview && <Form label="Confirm credit source review" initial={{ id: credit.id, version: credit.version, sourceHash: credit.document.sha256 }} onSubmit={body => mutate('supplier-credit-review', { ...body, consent: body.consent === 'on' })}><p>Open the original and check the supplier, return, PO, reference, date, currency and amount above. This is your source review, not provider verification.</p><label><input type="checkbox" name="consent" required/>I reviewed this exact credit original and all recorded facts</label><Field label="Credit source review reason" name="reason"/></Form>}
            {credit.status === 'open' && credit.openMinor > 0 && credit.mayApply && <Details label="Apply credit to a native bill"><Form label="Apply reviewed credit" initial={{ credit: credit.id, version: credit.version }} onSubmit={body => mutate('supplier-credit-apply', { ...body, invoiceVersion: data.invoice.find((invoice: D) => invoice.id === body.invoice)?.creditVersion })}><Field label="Later native bill" name="invoice" options={data.invoice.filter((invoice: D) => invoice.mayApprove && invoice.currency === credit.currency && supplierIdentity(invoice.supplier) === supplierIdentity(credit.supplier) && invoice.invoiceDate >= credit.creditDate).map((invoice: D) => ({ value: invoice.id, label: `${invoice.reference} · original ${money(invoice.totalMinor, invoice.currency)}` }))}/><Field label="Credit application amount" name="amount"/><Field label="Credit allocation reason" name="reason"/></Form></Details>}
            <ul className="ruled-list">{(data.supplierCreditApplication ?? []).filter((row: D) => row.credit === credit.id).map((row: D) => {
                const bill = data.invoice.find((invoice: D) => invoice.id === row.invoice);
                return <li key={row.id}>{money(row.amountMinor, row.currency)} applied to {bill?.reference} · {row.reason} · {when(row.at)}
                    {row.maySyncPantry && !credit.erasure && bill?.pantry?.url && <PantryCredit application={row} bill={bill} reload={reload}/>}
                </li>;
            })}</ul>
        </section>)}
    </section>;
}
