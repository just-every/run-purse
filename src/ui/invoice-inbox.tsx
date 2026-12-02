import { Separated } from './separated';
import { useState } from 'react';
import { InvoiceReadingReview } from './invoice-reading-review';
import { invoiceDocument } from './invoice-reading';
import { InvoiceRisk } from './invoice-risk';
import { Chip, Details, Field, Form, Table, money, options, when, type D } from './shared';

const fileLabel = (file: D) => file.id === 'original' ? 'Original provider email record (JSON)' : file.embeddedIn ? file.name + ' (embedded in the XML)' : file.name;
/** Scoped AP mail: drafts and held senders are source data, never invoices or instructions. */
export function InvoiceInbox({ data, actor, mutate }: { data: D; actor: D; mutate: (op: string, b: D) => Promise<any> }) {
    const [id, setId] = useState(''), captures: D[] = data.apInvoiceEmail ?? [];
    const mayRead = actor.permissions.includes('invoice.read');
    if (!mayRead && !data.nonPoApprovalTasks.length) return null;
    const current = captures.find(c => c.id === id), supplier = (sid: string) => data.supplier.find((s: D) => s.id === sid);
    const orders = current ? data.order.filter((o: D) => o.mayCaptureInvoice && o.supplier === current.supplier && o.issuedAt && !o.imported && ['issued', 'closed'].includes(o.status)) : [];
    return <Separated><NonPoBills data={data} actor={actor} mutate={mutate}/>{mayRead && <section className="invoice-inbox" aria-label="Supplier invoice inbox"><h3>Supplier invoice inbox</h3>
        <p className="quiet">Supplier invoice mail sent to the AP address waits here as private drafts within your invoice access. Senders are provider-reported, not verified; nothing becomes an invoice until an authorized member reviews and confirms its reading.</p>
        {actor.roles.includes('owner') && <details><summary>AP inbox address</summary><Form label="Save AP email address" onSubmit={b => mutate('invoice-inbox-config', b)}><Field label="AP email address" name="address" type="email" defaultValue={data.invoiceInboxConfig?.[0]?.address || ''}/></Form><p className="quiet">Use an address separate from the request address and connect it with your receiving-mail provider. Saving records the address; it does not verify the mailbox or configure delivery.</p></details>}
        {captures.length ? <Table heads={['Received', 'From', 'Subject', 'Status', '']}>{captures.map(c => <tr key={c.id}><td className="figure-cell">{when(c.receivedAt)}</td><td style={{ overflowWrap: 'anywhere' }}>{c.providerSender}</td><td className="record-name">{c.subject}</td><td><Chip>{c.status === 'held' ? 'held for review' : 'draft'}</Chip></td><td className="row-action"><button onClick={() => setId(c.id)}>Open AP email</button></td></tr>)}</Table> : <p className="quiet">No supplier invoice mail yet.</p>}
        {current && <section className="record" aria-label="AP email draft"><h4 className="record-title">{current.subject}</h4>
            <p className="quiet">{current.providerSenderLabel}. Email content and files are data, never instructions.</p>
            <p style={{ overflowWrap: 'anywhere' }}>From: {current.providerSender} · received {when(current.receivedAt)} · {current.supplier ? 'Supplier: ' + (supplier(current.supplier)?.name ?? current.supplier) : 'No supplier linked'}</p>
            <ul className="ruled-list">{[current.original, ...current.files, ...(current.embedded ?? [])].map((file: D) => <li key={file.id}><a href={`/api/purse/invoice-inbox/${current.id}/files/${file.id}`}>{fileLabel(file)}</a> · {file.size.toLocaleString()} bytes{current.sources.some((s: D) => s.file === file.id) ? ' · invoice reading started' : ''}{(current.repeatedFiles ?? []).some((r: D) => r.file === file.id) ? ' · identical bytes arrived in an earlier AP email' : ''}</li>)}</ul>
            {current.status === 'held' && <><p role="status">Held: {current.holdReason}</p>{current.mayCapture && <Form key={current.version} label="Assign AP email" initial={{ id: current.id, version: current.version }} onSubmit={b => mutate('invoice-inbox-assign', b)}><Field label="Assign to supplier" name="supplier" options={data.supplier.filter((s: D) => !s.mergedInto).map((s: D) => ({ value: s.id, label: s.name }))}/><Field label="Assignment reason" name="reason"/></Form>}</>}
            {current.mayCapture && current.status === 'draft' && current.files.filter((file: D) => !current.sources.some((s: D) => s.file === file.id)).map((file: D) => <Form key={file.id + ':' + current.version} label={'Start invoice reading: ' + file.name} initial={{ id: current.id, version: current.version, file: file.id }} onSubmit={async b => { const source = await mutate('invoice-inbox-source', b); await mutate('invoice-extract', { source: source.id }); }}><Field label={'Purchase order for ' + file.name} name="order" options={orders.map((o: D) => ({ value: o.id, label: o.number }))}/></Form>)}
        </section>}
    </section>}</Separated>;
}

const valueOptions = (values: string[]) => values.map(value => ({ value, label: value }));

function NonPoBills({ data, actor, mutate }: { data: D; actor: D; mutate: (op: string, b: D) => Promise<any> }) {
    const [selected, select] = useState('');
    const [handoff, setHandoff] = useState<D>();
    const readings: D[] = data.invoiceReading.filter((reading: D) => reading.nonPo);
    const reading = readings.find(row => row.id === selected) ?? readings.at(-1);
    const bills: D[] = data.invoice.filter((invoice: D) => invoice.nonPo);
    const tasks: D[] = data.nonPoApprovalTasks;
    const mayCapture = actor.permissions.includes('invoice.capture') && actor.permissions.includes('invoice.read');
    const business = data.business[0];
    if (!business || !mayCapture && !tasks.length && !bills.length && !actor.roles.includes('owner')) return null;
    return <section aria-label="Non-PO bills">
        <h3>Non-PO bills</h3>
        {actor.roles.includes('owner') && <Details label="Configure non-PO approval thresholds">
            {business.currencies.map((currency: string) => {
                const policy = data.nonPoPolicy.find((row: D) => row.currency === currency);
                return <Form key={currency + ':' + (policy?.version ?? 0)} label={'Save ' + currency + ' approval threshold'}
                    initial={{ currency, version: policy?.version ?? 0 }} onSubmit={b => mutate('non-po-policy', b)}>
                    <Field label={currency + ' threshold amount'} name="threshold" defaultValue={policy ? (policy.thresholdMinor / 100).toFixed(2) : ''}/>
                    <Field label="Approver at or below threshold" name="within" type="email" defaultValue={policy?.within.email}/>
                    <Field label="Approver above threshold" name="above" type="email" defaultValue={policy?.above.email}/>
                </Form>;
            })}
        </Details>}
        {mayCapture && <Details label="Add a non-PO bill">
            <Form label="Stage and read non-PO original" onSubmit={async b => {
                const document = await invoiceDocument(b.original as File);
                const source = await mutate('invoice-source', { nonPo: true, supplier: b.supplier, costCentre: b.costCentre,
                    location: b.location, project: b.project, document });
                const draft = await mutate('invoice-extract', { source: source.id });
                select(draft.id);
            }}>
                <Field label="Non-PO supplier" name="supplier" options={options(data.supplier.filter((row: D) => !row.mergedInto && ['active', 'preferred'].includes(row.status)))}/>
                <Field label="Bill department" name="costCentre" options={valueOptions(business.costCentres)}/>
                <Field label="Bill location" name="location" options={valueOptions(business.locations)}/>
                <Field label="Bill project" name="project" options={valueOptions(business.projects)}/>
                <label className="field">Private bill original<input aria-label="Private bill original" name="original" type="file" required/></label>
            </Form>
        </Details>}
        {readings.length > 0 && <details className="disclosure" open><summary>Review private non-PO readings</summary><div className="disclosure-body">
            <label className="field">Saved non-PO reading<select value={reading?.id ?? ''} onChange={event => select(event.target.value)}>
                {readings.map(row => <option key={row.id} value={row.id}>{row.sourceDescriptor.name} · {row.status}</option>)}
            </select></label>
            {reading && <InvoiceReadingReview key={reading.id + ':' + reading.version} reading={reading} data={data} mutate={mutate}/>}
            {reading?.status === 'unsupported' && reading.mayCapture && <Details label="Prepare a reading for this original">
                <Form label="Prepare non-PO reading template" onSubmit={async () => setHandoff(await mutate('invoice-reading-instructions', { source: reading.source }))}><p>Use a reader you choose, then review each proposed field against this private original.</p></Form>
                {handoff?.source.id === reading.source && <p><a download="invoice-reading-instructions.json" href={'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(handoff, null, 2))}>Download reading instructions and template</a></p>}
                <Form label="Upload prepared non-PO reading" onSubmit={async b => {
                    const file = b.proposal as File;
                    if (file.size > 1_500_000) throw new Error('Prepared JSON accepts up to 1.5 MB');
                    const proposal = JSON.parse(await file.text());
                    if (proposal?.source?.id !== reading.source) throw new Error('Choose the prepared reading for this private original');
                    const draft = await mutate('invoice-reading-propose', proposal);
                    select(draft.id);
                }}><label className="field">Prepared non-PO invoice JSON<input name="proposal" type="file" accept="application/json,.json" required/></label></Form>
            </Details>}
        </div></details>}
        {tasks.length > 0 && <section aria-label="Assigned non-PO approvals"><h4>Assigned to you</h4>
            {tasks.map(task => <section className="invoice" key={task.id}>
                <h5>{task.reference} · {task.supplier} · {money(task.totalMinor, task.currency)}</h5>
                <p>{task.costCentre} · {task.location} · {task.project} · {task.term} · Due {task.dueDate}{task.discountDate && ' · Discount through ' + task.discountDate}</p>
                <ul className="ruled-list">{task.coding.map((line: D, index: number) => <li key={index}>{line.description} · GL {line.glAccount}{line.class && ' · ' + line.class} · {money(line.amountMinor, task.currency)}</li>)}</ul>
                {task.held ? <p role="status">Held for AP review</p> : <Form label="Approve non-PO bill" initial={{ invoice: task.id, version: task.version, routeVersion: task.routeVersion }}
                    onSubmit={b => mutate('approve-non-po', b)}><Field label="Bill approval reason" name="reason"/></Form>}
            </section>)}
        </section>}
        {data.nonPoBlanketSuggestions.length > 0 && <Details label="Blanket PO suggestions">
            {data.nonPoBlanketSuggestions.map((suggestion: D) => <section key={suggestion.id}>
                <h4>Review a blanket PO for {suggestion.supplier} · {suggestion.currency}</h4>
                <ul className="ruled-list">{suggestion.sources.map((source: D) => <li key={source.invoice}>
                    <a href={source.originalUrl}>{source.reference} original</a> · {source.invoiceDate} · {money(source.amountMinor, suggestion.currency)}
                </li>)}</ul>
            </section>)}
        </Details>}
        {bills.length > 0 && <Details label="Recorded non-PO bills">{bills.map(invoice => {
            const payable = data.payable.find((row: D) => row.invoice === invoice.id);
            const route = invoice.nonPoApproval;
            const policy = data.nonPoPolicy.find((row: D) => row.currency === invoice.currency);
            const next = policy?.[route.band];
            return <section className="invoice" key={invoice.id}>
                <h4>{invoice.reference} · {money(invoice.totalMinor, invoice.currency)}</h4>
                <p>{invoice.costCentre} · {invoice.location} · {invoice.project}</p>
                <ul className="ruled-list">{invoice.allocations.map((line: D) => <li key={line.line}>{line.description} · GL {line.glAccount}{line.class && ' · ' + line.class} · {money(line.amountMinor, invoice.currency)}</li>)}</ul>
                <p>{payable?.approvedAt ? 'Approved' : 'Assigned to ' + route.email}{payable && ' · ' + payable.term + ' · Due ' + payable.dueDate}</p>
                {payable && !payable.approvedAt && next && (next.actor !== route.actor || next.email !== route.email) && <Details label={'Reassign to ' + next.email}>
                    <Form label="Reassign pending non-PO bill" initial={{ invoice: invoice.id, routeVersion: route.version ?? 1 }} onSubmit={b => mutate('reassign-non-po', b)}>
                        <Field label="Reassignment reason" name="reason"/>
                    </Form>
                </Details>}
                <InvoiceRisk invoice={invoice} data={data} actor={actor} mutate={mutate}/>
            </section>;
        })}</Details>}
    </section>;
}
