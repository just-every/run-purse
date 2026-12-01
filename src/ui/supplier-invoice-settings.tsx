import { Form, Field, money, type D } from './shared';
export function SupplierInvoiceSettings({data,mutate}:{data:D;mutate:(op:string,b:D)=>Promise<any>}) {
    const orders=data.order.filter((order:D)=>order.status==='issued'&&(data.supplierInvoiceRules??[]).some((event:D)=>event.order===order.id&&event.invoiceSubmission));
    return <section className="panel"><h3>Supplier invoice approval</h3><p>Off by default. Authorize automatic payment approval for one exact PO and supplier link after AP confirms the private original and three-way matching clears every hold. No funds are sent. Changing the rule, owner or link pauses future approval until renewed consent.</p>
        {orders.map((order:D)=>{const rule=data.supplierInvoiceRules.find((event:D)=>event.order===order.id)?.invoiceApprovalRule;return <div key={order.id}><h4>{order.number}</h4><p>{rule?.enabled?'Standing approval authorized':'Automatic approval off'}</p><Form label="Save supplier invoice approval rule" initial={{order:order.id,revision:order.revision,version:rule?.version??0}} onSubmit={b=>mutate('supplier-invoice-rule',{...b,enabled:b.enabled==='yes',consent:b.consent==='yes'})}>
            <Field label="Automatic invoice approval" name="enabled" defaultValue={rule?.enabled?'yes':'no'} options={[{value:'no',label:'Off'},{value:'yes',label:'Approve exact matched invoices after AP source review'}]}/><Field label="Standing approval reason" name="reason"/>
            <label className="field"><span><input aria-label="I consent to this exact standing approval rule" type="checkbox" name="consent" value="yes" required/> I consent to this exact standing approval rule</span></label>
        </Form></div>;})}
        {data.invoice.filter((invoice: D) => invoice.paymentApproval || invoice.supplierSubmission && invoice.bankPaymentHold).map((invoice: D) => <div key={invoice.id}>
            <h4>{invoice.reference} · {money(invoice.totalMinor, invoice.currency)}</h4>
            {invoice.bankPaymentHold ? <p role="status">{invoice.bankPaymentHold}{invoice.paymentSchedule && ` Previous schedule: ${invoice.paymentSchedule.date}.`}</p> : <>
                <p>Three-way matched · payment approved under owner rule {invoice.paymentApproval.ruleVersion}. {invoice.paymentSchedule ? `Scheduled for ${invoice.paymentSchedule.date}.` : 'Not scheduled.'} This is a native payment instruction; provider execution and settlement are not claimed.</p>
                {!invoice.paymentSchedule && <Form label="Schedule approved supplier invoice" initial={{ invoice: invoice.id, version: 0 }} onSubmit={b => mutate('supplier-invoice-schedule', b)}>
                    <Field label="Scheduled payment date" name="date" type="date"/><Field label="Scheduling reason" name="reason"/>
                </Form>}
            </>}
        </div>)}
    </section>;
}
