import { Form, Field, Table, Details, amountText, money, options, type D } from './shared';
type Props={data:D;actor:D;mutate:(op:string,input:D)=>Promise<any>};
export function PoGeneration({data,mutate}:Props) {
    const queue: D[] = data.poGenerationQueue ?? [];
    const groups = new Map<string, D[]>();
    for (const row of queue.filter(row => row.selectable?.length)) {
        const group = groups.get(row.combineKey) ?? [];
        groups.set(row.combineKey, [...group, row]);
    }
    const pending: D[] = [];
    const generated = new Map<string, D[]>();
    for (const row of queue) {
        if (row.status !== 'generated' || row.available !== 0) {
            pending.push(row);
            continue;
        }
        const rows = generated.get(row.reason) ?? [];
        rows.push(row);
        generated.set(row.reason, rows);
    }
    function renderRows(rows: D[], history = false) {
        return (
            <Table heads={['Request','Amount','Generation','Action']} figures={['Amount']}>{rows.map(row =>
                <tr key={row.id}>
                    <td>{row.title} · revision {row.revision}</td>
                    <td>{money(row.totalMinor,row.currency)}</td>
                    <td>{row.status}{!history && <> · {row.reason}</>}{row.order && row.available > 0 && <p>{row.available} unallocated line(s)</p>}</td>
                    <td>
                        {row.order && <a href={'/app?receipt='+encodeURIComponent(row.order)}>Open purchase order</a>}
                        {row.entity && row.available > 0
                            ? <a href={'/app?tab=Requests&request='+encodeURIComponent(row.request)}>Review request</a>
                            : row.mayConvert && row.available > 0 && <Form label={row.order ? 'Issue remaining lines for '+row.title : 'Review and issue '+row.title} initial={{id:row.request,revision:row.revision}} onSubmit={b=>mutate('po-generation-review',b)}>
                                <p>Issue the available approved lines internally.</p>
                            </Form>}
                    </td>
                </tr>)}</Table>
        );
    }
    return <section aria-label="Procure" className="generation-queue">
        {pending.length > 0 && <>
            <h3>Procure · {pending.length}</h3>
            <p>Approved purchases awaiting internal PO generation or buyer review. Supplier sending uses a separate buyer action or an owner’s standing rule.</p>
        </>}
        {[...groups].filter(([, rows]) => rows.length >= 2).map(([key, rows]) => {
            const first = rows[0];
            const supplier = data.supplier?.find((supplier: D) => supplier.id === first.supplier);
            const entity = data.entity?.find((entity: D) => entity.id === first.entity);
            const fieldName = (row: D, line: D) => JSON.stringify([row.request, line.id]);
            return <Details key={key} label={`Combine approved lines · ${supplier?.name ?? 'Supplier'} · ${entity?.legalName ?? data.business?.[0]?.name} · ${first.currency} · ${first.terms}`}>
                <Form label="Issue combined purchase order" onSubmit={async input => {
                    const selections = rows.map(row => ({
                        request: row.request, revision: row.revision,
                        lines: row.selectable.filter((line: D) => input[fieldName(row, line)] === 'on').map((line: D) => line.id),
                    })).filter(row => row.lines.length);
                    if (selections.length < 2) throw new Error('Select lines from at least two requests.');
                    await mutate('po-generation-combine', { selections });
                }}>
                    {rows.map(row => <fieldset key={row.id} className="field field-wide">
                        <legend>{row.title} · revision {row.revision}</legend>
                        {row.selectable.map((line: D) => <label key={line.id}>
                            <input type="checkbox" name={fieldName(row, line)}/> {line.description} × {line.quantity} · {money(line.totalMinor,row.currency)}
                        </label>)}
                    </fieldset>)}
                </Form>
            </Details>;
        })}
        {pending.length > 0 && renderRows(pending)}
        {[...generated].map(([reason, rows]) => <details key={reason} className="generation-history">
            <summary>PO generation history · {rows.length}<span>{reason === 'Buyer consent required to send this exact PO and supplier contact'
                ? 'Buyer consent required to send each exact PO in this group to its specified supplier contact.'
                : reason}</span></summary>
            {renderRows(rows, true)}
        </details>)}
    </section>;
}
function PolicyForm({policy,data,mutate}:{policy?:D;data:D;mutate:Props['mutate']}) {
    return <Form key={policy ? policy.id+':'+policy.version : 'new'} label={policy ? 'Save generation rule' : 'Add generation rule'} tooltip="Generation rule" initial={{version:policy?.version??0,...(policy?{purchaseType:policy.purchaseType,supplier:policy.supplier,currency:policy.currency}:{})}}
        onSubmit={input=>{const {mode,consent,sendMode,sendConsent,...body}=input;return mutate('po-generation-policy',{...body,enabled:mode==='automatic',consent:consent==='on',sendEnabled:mode==='automatic'&&sendMode==='automatic',sendConsent:sendConsent==='on'});}}>
        {!policy && <><Field label="Purchase type or category (* for all, catalogue for catalog purchases)" name="purchaseType" defaultValue="*"/><Field label="Generation supplier" name="supplier" defaultValue="*" options={[{value:'*',label:'All suppliers'},...options(data.supplier??[])]}/><Field label="Generation currency" name="currency" options={(data.business?.[0]?.currencies??[]).map((c:string)=>({value:c,label:c}))}/></>}
        <Field label="Generation mode" name="mode" defaultValue={policy?.enabled?'automatic':'manual'} options={[{value:'manual',label:'Manual buyer review'},{value:'automatic',label:'Automatic internal PO generation'}]}/>
        <Field label="Automatic generation limit" name="maxAmount" defaultValue={amountText(policy?.maxMinor??0)}/><Field label="Generation authority reason" name="reason"/>
        <Field label="Supplier sending" name="sendMode" defaultValue={policy?.sendEnabled?'automatic':'manual'} options={[{value:'manual',label:'Buyer sends separately'},{value:'automatic',label:'Owner-consented automatic send'}]}/>
        <Field label="Approved supplier contact email" name="sendRecipient" defaultValue={policy?.sendRecipient??''} required={false}/>
        <label className="field field-wide"><input type="checkbox" name="sendConsent"/>I authorize one automatic attempt per approved ordinary-goods request, for this exact supplier, contact, purchase type, currency and amount cap. Changed rules, authority, contacts or terms require renewed consent. Mailbox delivery remains unknown.</label>
        <label className="field field-wide"><input type="checkbox" name="consent"/>I authorize internal PO generation under my current native owner authority. The separate sending choice above controls supplier mail.</label>
    </Form>;
}
export function PoGenerationSettings({data,actor,mutate}:Props) {
    if (!actor.roles.includes('owner')) return null;
    return <section aria-label="PO generation rules"><h3>PO generation rules</h3><p>Rules match purchase type, supplier and currency. Supplier-specific rules override general rules; ambiguous matches wait for a buyer. Above-limit amounts and pending suppliers stay visible in Procure.</p>
        {(data.poGenerationPolicy??[]).map((policy:D)=><Details key={policy.id} label={`${policy.purchaseType} · ${policy.supplier==='*'?'All suppliers':data.supplier?.find((s:D)=>s.id===policy.supplier)?.name??policy.supplier} · ${policy.currency} · ${policy.enabled?'Automatic internal generation':'Manual review'}`}><PolicyForm policy={policy} data={data} mutate={mutate}/></Details>)}
        <Details label="Add a PO generation rule"><PolicyForm data={data} mutate={mutate}/></Details>
    </section>;
}
