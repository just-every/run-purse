import { useState } from 'react';
import { Details, Field, Form, type D } from './shared';
import { InvoiceReadingReview } from './invoice-reading-review';
export async function invoiceDocument(file: File) {
    if (file.size > 1_000_000) throw new Error('Invoice originals accept up to 1 MB');
    const bytes = new Uint8Array(await file.arrayBuffer());
    let raw = '';
    for (const byte of bytes) raw += String.fromCharCode(byte);
    return { name: file.name, mediaType: file.type || 'application/octet-stream', base64: btoa(raw) };
}
export function InvoiceReading({ data, order, mutate }: { data:D; order:D; mutate:(op:string,b:D)=>Promise<any> }) {
    const [chosen,choose]=useState(''),[handoff,setHandoff]=useState<D>();
    const sources=(data.invoiceSource??[]).filter((source:D)=>source.order===order.id), readings=(data.invoiceReading??[]).filter((reading:D)=>reading.order===order.id);
    const selected=readings.find((reading:D)=>reading.id===chosen)??readings.at(-1);
    if(!order.mayCaptureInvoice&&!sources.length)return null;
    return <section aria-label="Invoice document review"><h3>Read invoice document</h3><p className="quiet">Invoice originals stay private within your invoice access. Authorized capture members stage originals, review facts and confirm evidence. Nothing becomes an invoice until confirmation. Text PDFs and email bodies use labelled parsing; scans and images use an external reader you choose.</p>
        {order.mayCaptureInvoice&&<Form label="Stage and read invoice original" onSubmit={async b=>{const source=await mutate('invoice-source',{order:order.id,document:await invoiceDocument(b.original as File)});const reading=await mutate('invoice-extract',{source:source.id});choose(reading.id);}}><label className="field">Invoice reading original<input aria-label="Invoice reading original" name="original" type="file" required/></label></Form>}
        {order.mayCaptureInvoice&&data.invoice.some((invoice:D)=>invoice.order===order.id&&invoice.supplierSubmission&&invoice.sourceConfirmation==='pending')&&<Form label="Review supplier invoice original" onSubmit={async input=>{const source=await mutate('invoice-source',{order:order.id,invoice:input.invoice});const reading=await mutate('invoice-extract',{source:source.id});choose(reading.id);}}><Field label="Supplier invoice original" name="invoice" options={data.invoice.filter((invoice:D)=>invoice.order===order.id&&invoice.supplierSubmission&&invoice.sourceConfirmation==='pending').map((invoice:D)=>({value:invoice.id,label:invoice.reference}))}/></Form>}
        {order.mayCaptureInvoice && data.invoice.some((invoice:D)=>invoice.order===order.id&&invoice.imported&&invoice.document) && <Form label="Review retained historical original" onSubmit={async input=>{const source=await mutate('invoice-source',{order:order.id,invoice:input.invoice});const reading=await mutate('invoice-extract',{source:source.id});choose(reading.id);}}><Field label="Historical invoice original" name="invoice" options={data.invoice.filter((invoice:D)=>invoice.order===order.id&&invoice.imported&&invoice.document).map((invoice:D)=>({value:invoice.id,label:invoice.reference}))}/></Form>}
        <Details label="Prepare invoice with an external reader"><p>You choose the reader and share the original yourself. Purse sends nothing to a model and stores no provider key. Reader/model/run and source quotations are declarations, not verified execution. Return payee and postal remit details only; bank digits must never enter prepared JSON.</p>
            <Form label="Prepare invoice reading instructions" onSubmit={async b=>setHandoff(await mutate('invoice-reading-instructions',{source:b.source}))}><Field label="Invoice external reader source" name="source" options={sources.map((source:D)=>({value:source.id,label:data.attachment.find((file:D)=>file.id===source.attachment)?.name??source.id}))}/></Form>
            {handoff&&<p><a download="invoice-reading-instructions.json" href={'data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(handoff,null,2))}>Download invoice reader instructions and template</a> · <a href={handoff.source.url}>Download private invoice original</a><br/>Source SHA-256: <span style={{overflowWrap:'anywhere'}}>{handoff.source.sha256}</span></p>}
            {order.mayCaptureInvoice&&<Form label="Upload prepared invoice reading" onSubmit={async b=>{const file=b.proposal as File;if(file.size>1500000)throw new Error('Prepared JSON accepts up to 1.5 MB');const reading=await mutate('invoice-reading-propose',JSON.parse(await file.text()));choose(reading.id);}}><label className="field">Prepared invoice JSON<input aria-label="Prepared invoice JSON" name="proposal" type="file" accept="application/json,.json" required/></label></Form>}
        </Details>
        {readings.length>0&&<label className="field">Saved invoice reading<select aria-label="Saved invoice reading" value={selected?.id??''} onChange={e=>choose(e.target.value)}>{readings.map((reading:D)=><option key={reading.id} value={reading.id}>{reading.sourceDescriptor.name} · review {reading.version} · {reading.status}</option>)}</select></label>}
        {selected&&<InvoiceReadingReview key={selected.id+':'+selected.version} reading={selected} order={order} data={data} mutate={mutate}/>}
    </section>;
}
