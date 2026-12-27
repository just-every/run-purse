import { Separated } from './separated';
import { useState } from 'react';
import { Form, Field, Table, options, when, type D } from './shared';
export function ReceiptRules({data,actor,mutate}:{data:D;actor:D;mutate:(op:string,b:D)=>Promise<any>}) {
    if(!actor.grants.some((grant:D)=>grant.permissions.includes('procurement.manage')&&Object.keys(grant.scope).length===0&&Object.keys(grant.roleScope??{}).length===0))return null;
    return <Separated><details className="disclosure"><summary>Responsible receiver rules</summary><div className="disclosure-body"><p>PO assignments take precedence, then location and category, category, location, and the requester. A category rule applies to a PO whose lines all share that category.</p>
        <Table heads={['Location','Category','Receiver','Active']}>{data.receiptRule.filter((r:D)=>!r.order).map((r:D)=><tr key={r.id}><td>{r.location}</td><td>{r.purchaseType}</td><td>{r.receiver}</td><td>{r.active?'Yes':'No'}</td></tr>)}</Table>
        <Form label="Save receiver rule" onSubmit={b=>{const old=data.receiptRule.find((r:D)=>!r.order&&r.location===b.location&&r.purchaseType===(b.purchaseType||'*'));return mutate('receipt-rule',{...b,purchaseType:b.purchaseType||'*',id:old?.id,version:old?.version??0,active:b.active==='true'});}}>
            <Field label="Rule location" name="location" options={['*',...data.business[0].locations].map(value=>({value,label:value==='*'?'Any location':value}))}/><Field label="Purchase category" name="purchaseType" required={false}/><Field label="Responsible receiver" name="receiver" options={options(data.receivers)}/><Field label="Rule active" name="active" defaultValue="true" options={[{value:'true',label:'Active'},{value:'false',label:'Inactive'}]}/><Field label="Rule reason" name="reason"/>
        </Form></div></details></Separated>;
}
export function ReceiptAssignment({ order: o, data, mutate, remaining, record }: {
    order: D;
    data: D;
    mutate: (op: string, b: D) => Promise<any>;
    remaining: D[];
    record: (input: D) => Promise<void>;
}) {
    const [error,setError]=useState(''),[busy,setBusy]=useState(false);
    const rule=data.receiptRule.find((r:D)=>r.order===o.id);
    const confirmation = async (line: string, quantity: string) => {
        setBusy(true);
        setError('');
        try {
            await record({ line, event: 'receive', quantity, reason: 'Responsible receiver confirmed remaining delivery' });
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };
    return <Separated><section aria-label="Responsible receiving"><h4>Responsible receiving</h4><p>Receiver: {o.receiverAssignment.email} · {o.receiverAssignment.explicit?'Assigned':'Requester by default'}</p>
        {o.receiptMatchingStatus&&!data.invoice.some((invoice:D)=>invoice.order===o.id)&&<p>{o.receiptMatchingStatus}</p>}
        {remaining.length > 0 && <p>Confirm only a complete delivery of the amount shown. For part of a line, use the <a href="#receiving-form">entry form</a>.</p>}
        {remaining.map(line => {
            const quantity = String(o.positions.find((p: D) => p.line === line.id).outstanding / 1000);
            return <p key={line.id}>Line {o.lines.indexOf(line) + 1} · <button disabled={busy} onClick={() => confirmation(line.id, quantity)}>Confirm remaining {quantity} · {line.description}</button></p>;
        })}
        {error && <p role="alert">{error}</p>}
        {['prepared','issued','adopted','closed'].includes(o.status)&&(o.mayManageReceipt||o.mayReassignReceipt)&&<Form label="Assign PO receiver" initial={{order:o.id,id:rule?.id,version:rule?.version??0}} onSubmit={b=>mutate(o.mayManageReceipt?'receipt-rule':'reassign-receipt',b)}><Field label="PO receiver" name="receiver" options={options(data.receivers)}/><Field label="Assignment reason" name="reason"/></Form>}
        <ul className="ruled-list">{data.receiptPromptEvent.filter((e:D)=>e.order===o.id).map((e:D)=><li key={e.id}>Receipt prompt · {e.reason} · {e.receiver} · {e.outcome.status} · {when(e.at)}</li>)}</ul>
    </section></Separated>;
}
