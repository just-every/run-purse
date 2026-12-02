import { Field, Form, type D } from './shared';

function basisPoints(value: string) {
    const percent = value.trim();
    if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(percent) || Number(percent) > 100) {
        throw new Error('Enter a tolerance from 0 to 100 percent with up to two decimal places.');
    }
    return Math.round(Number(percent) * 100);
}

export function InvoiceMatchSettings({ policy, mutate }: { policy: D; mutate: (op: string, b: D) => Promise<any> }) {
    return <section className="panel">
        <h3>Automatic PO invoice matching</h3>
        <p>Applies to confirmed AP inbox invoices for issued goods POs without freight, taxes, or other charges. Price tolerance compares unit prices. Quantity tolerance applies to the ordered and received balances after earlier bills. Purse approves a match for cash planning once a receipt is recorded and all holds have cleared.</p>
        {policy.needsRenewal && <p>Renew the policy to resume automatic matching under your current owner access.</p>}
        <Form key={policy.version} label="Save invoice matching policy" onSubmit={form => mutate('invoice-match-policy', {
            version: policy.version, enabled: form.enabled === 'yes', priceBps: basisPoints(form.price),
            quantityBps: basisPoints(form.quantity), reason: form.reason,
        })}>
            <Field label="Automatic cash approval" name="enabled" defaultValue={policy.enabled ? 'yes' : 'no'}
                options={[{ value: 'no', label: 'Off' }, { value: 'yes', label: 'On' }]}/>
            <Field label="Unit price tolerance (%)" name="price" defaultValue={policy.priceBps / 100}/>
            <Field label="Quantity tolerance (%)" name="quantity" defaultValue={policy.quantityBps / 100}/>
            <Field label="Matching policy reason" name="reason"/>
        </Form>
    </section>;
}
