import { useEffect, useState } from 'react';
import type { PantryTieOutReport } from '../purse/pantry-tie-out';
import { Chip, Field, Form, Table, calendarDay, money, when, type D } from './shared';
async function request<T = D>(path='',body?:D): Promise<T> {
    const response=await fetch('/api/purse/pantry'+path,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:undefined);
    const result=await response.json() as D;if(!response.ok)throw new Error(result.error||'Pantry request failed');return result as T;
}

const differenceLabels = {
    'missing-bill': 'Missing posted bill',
    'bill-amount': 'Bill amount differs',
    'bill-date': 'Bill falls in a different period',
    'missing-payment': 'Payment missing in Pantry',
    'unrecorded-payment': 'Payment not yet reflected in Purse',
    'payment-amount': 'Payment amount differs',
};

function PantryTieOut({ origin, timeZone }: { origin: string; timeZone: string }) {
    const [report, setReport] = useState<PantryTieOutReport>();
    const parts = new Intl.DateTimeFormat('en', { timeZone, year: 'numeric', month: 'numeric' }).formatToParts(new Date());
    const year = Number(parts.find(part => part.type === 'year')?.value), month = Number(parts.find(part => part.type === 'month')?.value);
    const start = new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 10);
    const end = new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10);
    const amount = (minor: number | null) => minor === null ? '—' : money(minor, report!.currency);
    return <section aria-label="Month-end bill tie-out">
        <h4>Month-end bill tie-out</h4>
        <p>Compare cash-planning-approved native USD purchase order bills by each book’s invoice date and active allocations by payment date. Imported bills, deposit bills and credits are outside this report.</p>
        <Form label="Run tie-out" onSubmit={async ({ from, through }) => {
            setReport(undefined);
            const query = new URLSearchParams({ from, through });
            setReport(await request<PantryTieOutReport>('/tie-out?' + query));
        }}>
            <Field label="Period start" name="from" type="date" defaultValue={start}/>
            <Field label="Period end" name="through" type="date" defaultValue={end}/>
        </Form>
        {report && <>
            <p role="status">{calendarDay(report.from)} through {calendarDay(report.through)} · {report.totals.bills.count} approved {report.totals.bills.count === 1 ? 'bill' : 'bills'} · {report.differences.length} {report.differences.length === 1 ? 'difference' : 'differences'}</p>
            <Table heads={['Period totals', 'Purse', 'Pantry']} figures={['Purse', 'Pantry']}>
                <tr><td>Bills</td><td className="figure">{amount(report.totals.bills.purseMinor)}</td><td className="figure">{amount(report.totals.bills.pantryMinor)}</td></tr>
                <tr><td>Payments</td><td className="figure">{amount(report.totals.payments.purseMinor)}</td><td className="figure">{amount(report.totals.payments.pantryMinor)}</td></tr>
            </Table>
            {report.differences.length > 0 && <Table heads={['Bill', 'Difference', 'Purse', 'Pantry', 'Pantry − Purse']} figures={['Purse', 'Pantry', 'Pantry − Purse']}>
                {report.differences.map(row => <tr key={JSON.stringify([row.invoice, row.kind, row.paymentId])}>
                    <td>{row.reference}{row.externalId && <p><a href={origin + '/app/sales/bill/' + encodeURIComponent(row.externalId)} target="_blank" rel="noreferrer">Open Pantry bill</a></p>}</td>
                    <td>{differenceLabels[row.kind]}{row.pantryStatus && <> ({row.pantryStatus})</>}
                        {row.purseDate && <div>Purse date {calendarDay(row.purseDate)}</div>}
                        {row.pantryDate && <div>Pantry date {calendarDay(row.pantryDate)}</div>}
                    </td>
                    <td className="figure">{amount(row.purseMinor)}</td>
                    <td className="figure">{amount(row.pantryMinor)}</td>
                    <td className="figure">{amount((row.pantryMinor ?? 0) - (row.purseMinor ?? 0))}</td>
                </tr>)}
            </Table>}
        </>}
    </section>;
}

export function Pantry({data,reload}:{data:D;reload:()=>Promise<void>}) {
    const [view,setView]=useState<D>(),[mappings,setMappings]=useState<D>(),[preview,setPreview]=useState<D>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
    const refresh=async()=>setView(await request());
    useEffect(()=>{refresh().catch(e=>setError(e.message));},[]);
    const act=async(path:string,body:D)=>{setError('');setBusy(true);try{const result=await request(path,body);await refresh();await reload();return result;}catch(e){setError((e as Error).message);throw e;}finally{setBusy(false);}};
    const candidates=data.invoice.filter((invoice:D)=>data.payable.some((p:D)=>p.invoice===invoice.id&&p.approvedAt));
    return <section className="panel" aria-label="Pantry connection"><h3>Pantry accounting</h3>
        <p>The owner approves each exact bill before posting. Re-sync adopts a matching external bill and never intentionally posts it twice. Payments are recorded in Pantry; Purse reads their status. No payment is initiated here.</p>
        <p className="quiet">This connector currently covers native PO bills, vendor identity and payment return. Structured PO/source provenance, credits, 1099 boxes, non-PO reporting and reconciliation qualification remain incomplete.</p>
        {error&&<p role="alert">{error}</p>}{!view&&<p role="status">Loading Pantry connection…</p>}
        {view&&<>
            {view.connection&&<p>{view.connection.origin} · <Chip>{view.connection.revokedAt?'Revoked':'Configured'} · generation {view.connection.generation}</Chip></p>}
            <Form key={view.connection?.generation??0} label={view.connection?'Replace Pantry credential':'Connect Pantry'} onSubmit={async b=>{if(b.confirmed!=='on')throw new Error('Confirm the exact installation and book currency');await act('/connection',{...b,generation:view.connection?.generation??0,confirmed:true});setMappings(undefined);setPreview(undefined);}}>
                <Field label="Pantry origin" name="origin" defaultValue={view.config?.origin??''}/>
                <Field label="Pantry book currency" name="currency" defaultValue={view.config?.currency??'USD'} options={[{value:'USD',label:'USD · no currency conversion'}]}/>
                <Field label="New Pantry credential" name="token" type="password"/>
                <label><input type="checkbox" name="confirmed"/> I checked this Pantry installation and its book currency, and authorize this connection.</label>
            </Form>
            <p className="quiet">Create a named integration in Pantry with contacts:write, bills:write, payments:read and post. Paste its shown-once token privately. Purse stores it encrypted and never reads it back; revoke the original in Pantry to end its provider access.</p>
            {view.connection&&!view.connection.revokedAt&&<div className="row-actions"><button disabled={busy} onClick={()=>request('/options').then(setMappings).catch(e=>setError(e.message))}>Load Pantry mappings</button><button disabled={busy} onClick={()=>act('/connection/revoke',{}).then(()=>{setMappings(undefined);setPreview(undefined);}).catch(()=>{})}>Revoke Pantry connection</button></div>}
            {view.connection&&<button disabled={busy} onClick={()=>act('/connection/delete',{}).then(()=>{setMappings(undefined);setPreview(undefined);}).catch(()=>{})}>Delete Pantry credential</button>}
            {mappings&&view.connection&&!view.connection.revokedAt&&<Form label="Preview Pantry bill" onSubmit={async b=>{const invoice=data.invoice.find((i:D)=>i.id===b.invoice),payable=data.payable.find((p:D)=>p.invoice===invoice.id);setPreview((await request('/preview',{...b,payableVersion:payable.version})).plan);}}>
                <Field label="Approved native bill" name="invoice" options={candidates.map((invoice:D)=>({value:invoice.id,label:invoice.reference+' · '+money(invoice.totalMinor,invoice.currency)}))}/>
                <Field label="Pantry expense account" name="accountId" options={mappings.accounts.map((account:D)=>({value:account.id,label:account.code+' · '+account.name}))}/>
                <Field label="Existing Pantry vendor (blank creates one)" name="vendorId" required={false} options={mappings.vendors.map((vendor:D)=>({value:vendor.id,label:vendor.name}))}/>
                {mappings.moreVendors&&<p>More Pantry vendors exist. Confirm the exact vendor ID in Pantry before posting a vendor absent from this page.</p>}
            </Form>}
            {preview&&<div aria-label="Exact Pantry bill preview"><h4>Review exact Pantry posting</h4><p>{preview.payload.reference} · {preview.supplierName} · {preview.currency} · bill date {preview.payload.billDate} · due {preview.payload.dueDate} · {preview.term}</p>
                <Table heads={['Line','Account','Amount']}>{preview.payload.lines.map((line:D,index:number)=><tr key={index}><td>{line.description}</td><td>{line.accountId}</td><td>{line.amount} {preview.currency}</td></tr>)}</Table>
                <p>{preview.vendorId?'Use the selected existing vendor':'Create this vendor, or reuse its previously recorded source identity'}. Create or adopt only an exactly matching posted bill. This is accounting posting consent, separate from cash-planning approval.</p>
                <Form label="Approve and sync exact bill" onSubmit={async b=>{if(b.confirmed!=='on')throw new Error('Confirm this exact posting');await act('/sync',{...preview,confirmed:true,reason:b.reason});setPreview(undefined);}}>
                    <Field label="Posting approval reason" name="reason"/>
                    <label><input type="checkbox" name="confirmed"/> I approve this exact bill, mapping and amount for accounting posting.</label>
                </Form>
            </div>}
            {view.connection && !view.connection.revokedAt && <PantryTieOut key={view.connection.generation} origin={view.connection.origin} timeZone={data.business[0]?.timezone || 'America/New_York'}/>}
            <h4>Synced bills and payment return</h4>
            <Table heads={['Bill','Sync state','Payment status','Outstanding','Last return','Actions']}>{view.syncs.map((sync:D)=><tr key={sync.id}>
                <td>{sync.payload.reference}{sync.url&&<p><a href={sync.url} target="_blank" rel="noreferrer">Open Pantry bill</a></p>}</td>
                <td><Chip>{sync.status}</Chip>{sync.outcome&&<p>{sync.outcome}</p>}</td><td>{sync.returned?.paymentStatus??'Unknown'}<p>Reconciliation: {sync.returned?.reconciliationStatus??'unknown'}</p></td>
                <td>{sync.returned?money(sync.returned.openMinor,sync.currency):'Unknown'}</td><td>{when(sync.at)}</td>
                <td>{sync.externalId&&<button disabled={busy||!!view.connection?.revokedAt||!view.connection} onClick={()=>act('/refresh',{invoice:sync.invoice}).catch(()=>{})}>Refresh payment status</button>}</td>
            </tr>)}</Table>
        </>}
    </section>;
}
