import { useState } from 'react';
import { call, Field, Form, Table, money, when, type D } from './shared';

function PantryAccrual({ report, reload }: { report: D; reload: () => Promise<void> }) {
    const [preview, setPreview] = useState<D>();
    const posting = report.pantryPosting, plan = preview?.plan ?? posting?.plan;
    const complete = Boolean(posting?.reversalId);
    const cutoff = report.cutoff;
    return <details className="disclosure"><summary>Post month-end accrual to Pantry</summary>
        <p>Preview received-not-billed entries across all departments and locations in the native USD entity. Use the accrued liability account code from the Pantry chart and a connection with journal read and post access.</p>
        {posting && <p role="status">{complete ? 'Journal and reversal posted.' : posting.journalId ? 'Journal confirmed. The reversal still needs confirmation.' : 'Posting started. Review the saved amounts and retry to confirm both entries.'}</p>}
        {!complete && <Form label={posting ? 'Review saved Pantry accrual' : 'Preview Pantry accrual'} onSubmit={async ({ liabilityAccount }) => {
            setPreview(undefined);
            setPreview(await call('accrual-report/pantry/preview', { cutoff, liabilityAccount: posting?.plan.liability.code ?? liabilityAccount }));
        }}>
            {posting ? <p>Accrued liabilities account {posting.plan.liability.code}</p>
                : <Field label="Pantry accrued liabilities account code" name="liabilityAccount" />}
        </Form>}
        {plan && <section aria-label="Pantry journal and reversal">
            <h4>{complete ? 'Posted journal and reversal' : 'Review the journal and reversal'}</h4>
            <p>{plan.origin} · {plan.currency}</p>
            <p>Journal dated {plan.period}{posting?.journalId && ' · ' + posting.journalId}</p>
            <p>Reversal dated {plan.reversalDate}{posting?.reversalId && ' · ' + posting.reversalId}</p>
            <Table heads={['Pantry account and coding','Journal debit','Journal credit','Reversal debit','Reversal credit']}>
                {plan.debits.map(({ account, coding, amountMinor }: D, index: number) => <tr key={index}>
                    <td>{[account.code + ' · ' + account.name, coding.department, coding.location, coding.class, coding.project].filter(Boolean).join(' · ')}</td>
                    <td>{money(amountMinor,plan.currency)}</td><td>—</td><td>—</td><td>{money(amountMinor,plan.currency)}</td>
                </tr>)}
                <tr><td>{plan.liability.code} · {plan.liability.name}</td><td>—</td><td>{money(plan.amountMinor,plan.currency)}</td><td>{money(plan.amountMinor,plan.currency)}</td><td>—</td></tr>
                <tr><th scope="row">Totals</th>{[0,1,2,3].map(column => <td key={column}>{money(plan.amountMinor,plan.currency)}</td>)}</tr>
            </Table>
            {preview && !complete && <Form key={preview.fingerprint} label="Confirm and post to Pantry" onSubmit={async ({ confirmed, reason }) => {
                if (confirmed !== 'on') throw new Error('Confirm both dated entries to post');
                await call('accrual-report/pantry/post', { cutoff, liabilityAccount: plan.liability.code, fingerprint: preview.fingerprint, confirmed: true, reason });
                await reload();
                setPreview(undefined);
            }}>
                <Field label="Posting approval reason" name="reason" />
                <label><input type="checkbox" name="confirmed" required /> I approve this exact journal and its dated reversal in Pantry.</label>
                <p>If posting is interrupted, submit the same review again to finish it.</p>
            </Form>}
        </section>}
        {posting?.differences.length > 0 && <section aria-label="Changes since posting review">
            <h4>Changes since the saved review</h4>
            <p>These differences are shown for reconciliation.</p>
            <Table heads={['Coding','Change in accrual']}>{posting.differences.map(({ coding, amountMinor }: D, index: number) =>
                <tr key={index}><td>{[coding.glAccount || 'No GL', coding.department, coding.location, coding.class, coding.project].filter(Boolean).join(' · ')}</td>
                    <td>{money(amountMinor,'USD')}</td></tr>)}</Table>
        </section>}
    </details>;
}

export function AccrualReport() {
    const [report,setReport] = useState<D>(), [filters,setFilters] = useState<D>({}), [detail,setDetail] = useState<D>();
    const query = new URLSearchParams(filters).toString();
    return <section aria-label="Received not billed report"><h2>Received not billed</h2>
        <p>Choose a period end. Eligible genuine bill approvals reduce received value by invoice date. Cash-planning approval does not reduce it. Approved native prepaid obligations and imported deposit evidence stay separate from received goods.</p>
        <Form label="Run accrual report" onSubmit={async input => { const selected = Object.fromEntries(Object.entries(input).filter(([,value])=>value)); setFilters(selected); setReport(await call('accrual-report/view?'+new URLSearchParams(selected).toString())); setDetail(undefined); }}>
            <Field label="Period end" name="cutoff" type="date" defaultValue={filters.cutoff}/>
            {['entity','department','location','supplier','glAccount'].map(key=><Field key={key} name={key} label={({entity:'Entity',department:'Department',location:'Location',supplier:'Supplier',glAccount:'GL account'})[key]!} required={false} options={(report?.choices[key] ?? []).map((value:string)=>({value,label:value}))}/>)}
        </Form>
        {report && <><p role="status">As of {report.cutoff} · {report.timezone}</p><p>{report.limitations}</p>
            {report.warnings.length>0 && <section aria-label="Completeness warnings"><h3>Completeness warnings</h3><ul>{report.warnings.map((warning:string)=><li key={warning}>{warning}</li>)}</ul></section>}
            <p><a href={'/api/purse/accrual-report/csv?'+query}>Download accrual CSV</a> · <a href={'/api/purse/accrual-report/xlsx?'+query}>Download accrual XLSX</a></p>
            <details className="disclosure"><summary>Xero journal file</summary><p>Download for review in a single Xero currency. Nothing posts or reverses automatically. Live Xero import qualification is pending.</p>
                <form method="get" action="/api/purse/accrual-report/xero">{Object.entries(filters).map(([key,value])=><input key={key} type="hidden" name={key} value={String(value)}/>)}<Field label="Journal currency" name="currency" options={report.totals.map((row:D)=>({value:row.currency,label:row.currency}))}/><Field label="Accrued liabilities account" name="liabilityAccount"/><button>Download Xero journal</button></form>
            </details>
            {report.canPostPantry && <PantryAccrual key={report.cutoff} report={report} reload={async () => setReport(await call('accrual-report/view?' + query))} />}
            <h3>Accrual totals</h3><Table heads={['Currency','Accrual']}>
                {report.totals.map((total:D)=><tr key={total.currency}><td>{total.currency}</td><td><button onClick={()=>setDetail({label:total.currency,rows:report.rows.filter((row:D)=>row.currency===total.currency)})}>{money(total.accrualMinor,total.currency)}</button></td></tr>)}
            </Table><h3>By GL and coding</h3><Table heads={['Coding','Currency','Accrual']}>
                {report.groups.map((group:D,index:number)=><tr key={index}><td>{[group.glAccount||'No GL',group.department,group.location,group.class,group.project,group.entity].filter(Boolean).join(' · ')}</td><td>{group.currency}</td><td><button onClick={()=>setDetail({label:'GL '+(group.glAccount||'unassigned'),rows:group.rows})}>{money(group.accrualMinor,group.currency)}</button></td></tr>)}
            </Table>{!report.rows.length&&<p>No supported received value matches this period and scope.</p>}
            <h3>Prepaid obligations, separate from accrual</h3>{report.deposits.length ? <Table heads={['PO','Deposit','Approved prepaid','Applied','Unapplied','Basis']}>{report.deposits.map((deposit:D)=><tr key={deposit.deposit}><td>{deposit.number}</td><td>{deposit.invoice?<a href={'/app?tab=Orders&receipt='+deposit.order+'#invoice-'+deposit.invoice}>{deposit.reference}</a>:deposit.reference}</td><td>{money(deposit.amountMinor,deposit.currency)}</td><td>{money(deposit.appliedMinor,deposit.currency)}</td><td>{money(deposit.unappliedMinor,deposit.currency)}</td><td>{deposit.basis}</td></tr>)}</Table>:<p>No supported prepaid obligations in this scope.</p>}
            {detail&&<section aria-label="Accrual source records"><h3>{detail.label} · source records</h3>{detail.rows.map((row:D,index:number)=><article className="record" key={index}>
                <h4><a href={'/app?tab=Orders&receipt='+row.order}>{row.number}</a> · {row.description}</h4><p>{row.supplierName} · {row.department} · {row.glAccount||'No GL'} · {money(row.accrualMinor,row.currency)} accrual</p>
                <p>Received {row.receivedQ/1000} · {money(row.receivedMinor,row.currency)}; approved billed {row.billedQ/1000} · {money(row.billedMinor,row.currency)} · {row.mode}</p>
                {row.receipts.map((receipt:D)=><p key={receipt.receipt}><a href={'/app?tab=Orders&receipt='+receipt.order+'#receipt-'+receipt.receipt}>Receipt {receipt.receipt}</a> · {receipt.event} · effective {receipt.effectiveDate} · recorded {when(receipt.recordedAt)} · {money(receipt.valueMinor,row.currency)}{receipt.lateEntered&&<strong> · Late-entered</strong>}</p>)}
                {row.bills.map((bill:D)=><p key={bill.invoice}><a href={'/app?tab=Orders&receipt='+bill.order+'#invoice-'+bill.invoice}>Bill {bill.reference}</a> · {bill.invoiceDate} · eligible approval · {money(bill.amountMinor,row.currency)}</p>)}
                {row.excludedBills.map((bill:D)=><p key={bill.invoice}><a href={'/app?tab=Orders&receipt='+bill.order+'#invoice-'+bill.invoice}>Bill {bill.reference}</a> · {bill.invoiceDate||'Date unavailable'} · excluded: {bill.reason}</p>)}
            </article>)}<button onClick={()=>setDetail(undefined)}>Close accrual sources</button></section>}
        </>}
    </section>;
}
