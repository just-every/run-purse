import { ImportHistory } from './import-history';
import { Separated } from './separated';
import { useRef, useState } from 'react';
import { Form, Field, call, type D } from './shared';

function ImportFileForm({ review, clear }: { review: (input: D, revision: number) => Promise<void>; clear: () => number }) {
    const [vendors, setVendors] = useState(false);
    return <Form label="Preview without writes" onSubmit={async b => {
        const revision = clear();
        const file = b.file as File;
        const filename = file.name;
        if (vendors) {
            const bytes = await file.arrayBuffer();
            let csv: string;
            try {
                csv = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
            } catch {
                throw new Error('Upload the Procurify Vendors CSV as UTF-8.');
            }
            await review({ csv, filename, format: 'procurify-vendors' }, revision);
            return;
        }
        const pairs = (value: string) => Object.fromEntries(value.split('\n').filter(Boolean).map(line => line.split('=').map(x => x.trim())));
        const mapping = { columns: pairs(b.columns), decimal: b.decimal, date: b.date, statuses: pairs(b.statuses) };
        await review({ csv: await file.text(), filename, mapping }, revision);
    }}>
        <label className="field">CSV format
            <select aria-label="CSV format" value={vendors ? 'procurify-vendors' : 'mapped'} onChange={event => {
                setVendors(event.target.value === 'procurify-vendors');
                clear();
            }}>
                <option value="mapped">Mapped historical CSV</option>
                <option value="procurify-vendors">Procurify Vendors CSV</option>
            </select>
        </label>
        <label>CSV file<input required type="file" accept=".csv" name="file" onChange={clear}/></label>
        {vendors
            ? <p className="field field-wide">In Procurify, open Procure → Vendors → Export CSV. Purse imports suppliers for review.</p>
            : <>
                <Field label="Column mappings (field=CSV header, one per line; blank uses documented headers)" name="columns" type="textarea" required={false}/>
                <Field label="Decimal convention" name="decimal" defaultValue="." options={[{ value: '.', label: 'Decimal point' }, { value: ',', label: 'Decimal comma' }]}/>
                <Field label="Date convention" name="date" defaultValue="YYYY-MM-DD" options={['YYYY-MM-DD', 'DD/MM/YYYY'].map(x => ({ value: x, label: x }))}/>
                <Field label="Status mappings (source=historical meaning, one per line)" name="statuses" type="textarea" defaultValue={'active=active\napproved=historical-approved\nissued=historical-issued\nreceived=historical-received'}/>
            </>}
    </Form>;
}

export function Imports({ reload,jobs=[] }: {
    reload: () => Promise<void>; jobs?:D[];
}) { const [preview, setPreview] = useState<D>(), [input, setInput] = useState<D>(), [job, setJob] = useState<D>(), [error, setError] = useState(''),[undo,setUndo]=useState<D>(),[report,setReport]=useState<D>();
const reviewRevision = useRef(0);
function clearReview() {
    reviewRevision.current++;
    setPreview(undefined);
    setInput(undefined);
    return reviewRevision.current;
}
async function run(op: string, selected = job) { setError(''); try {
    const result = await call('import/' + op, op === 'commit' ? { ...input, fingerprint: preview!.plan.fingerprint } : { id: selected!.id, mappingVersion: selected!.mappingVersion });
    const active=result.job??result;setJob(active);const status=await call('import/status',{id:active.id,mappingVersion:active.mappingVersion});setUndo(status.undo);setReport(status.report);
    await reload();
}
catch (e) {
    setError((e as Error).message);
} } return <Separated><><h2 className="page-title">Move in from CSV</h2>{jobs.length > 0 && <><h3>Retained import batches</h3><p>After an archive restore, a current owner can explicitly take custody of a restored batch. The original importer and source stay in history; only the claiming owner can continue that batch.</p><ul className="ruled-list">{jobs.map(j=><li key={j.id}>{j.id} · {j.state} · {j.checkpoint}/{j.total} {j.canResume?<button onClick={()=>{setJob(j);setUndo(undefined);setReport(undefined);void call('import/status',{id:j.id,mappingVersion:j.mappingVersion}).then(status=>{setReport(status.report);setUndo(status.undo)}).catch(e=>setError(e.message))}}>Open batch</button>:j.canClaim?<button onClick={()=>run('claim',j)}>Take custody of restored batch</button>:" · Owned by another importing owner"}</li>)}</ul></>}<p>Upload a Procurify Vendors export or a mapped historical CSV. For purchasing history, export the intended full period and collect attachments separately. Imported records do not grant purchasing authority.</p><p><a className="btn-secondary" href="/fixtures/procurify-shape.csv" download>Download documented example CSV</a> <a className="btn-secondary" href="/fixtures/procurify-multiline.csv" download>Download multi-line historical example</a></p><p>Supplier TIN and bank columns are used only for duplicate matching. Stored source copies redact those cells and retain the original digest and redacted-column list. Other CSVs keep exact bytes. Map nonstandard sensitive headers as tin, bankRouting and bankAccount.</p><button onClick={async () => { try { await call('command/supplier-matching-setup', {}); setError(''); } catch(e) { setError((e as Error).message); } }}>Initialize private supplier matching for an upgraded workspace</button><ImportFileForm
    clear={clearReview}
    review={async (input, revision) => {
        if (reviewRevision.current !== revision) return;
        const result = await call('import/preview', input);
        if (reviewRevision.current !== revision) return;
        setInput(input);
        setPreview(result);
        setJob(undefined);
        setReport(undefined);
    }}
/>{preview && <section className="record"><h3>Review this exact batch</h3><p>{preview.report.inputRows} CSV rows · {preview.plan.counts.unique} source headers · {preview.plan.counts.duplicates} repeated source records · {preview.plan.counts.rejected} rejected</p>{preview.report.fixtureOnly
    ? <p>Currencies: {preview.report.currencies.join(', ')}</p>
    : <details>
        <summary>Suppliers in this batch</summary>
        <ul>{preview.plan.entries.flatMap((entry: D) => entry.effects.map((effect: D) => <li key={effect.targetId}>{effect.value.name}</li>))}</ul>
    </details>}{preview.report.supplierRedaction && <p>Source custody exception: redacted {preview.report.supplierRedaction.redactedColumns.join(', ')}. Original SHA-256: <span style={{overflowWrap:'anywhere'}}>{preview.report.supplierRedaction.originalSha256}</span>. Retained redacted SHA-256: <span style={{overflowWrap:'anywhere'}}>{preview.report.supplierRedaction.retainedSha256}</span>. The custody JSON accompanies the stored original.</p>}<p>Unresolved: {preview.report.unresolved.join('; ') || 'None'}</p><p>Missing attachments: {preview.report.missingAttachments.join('; ') || 'None reported'}</p>{preview.report.supplierDuplicates?.length > 0 && <><h4>Possible duplicate suppliers · review before creation</h4><ul>{preview.report.supplierDuplicates.map((d: D) => <li key={d.supplier}>{d.sourceId}: {d.matches.map((m: D) => m.name + ' (' + m.reasons.join(', ') + ')').join('; ')}. Import keeps the source row and its history; merge from Suppliers after reviewing.</li>)}</ul></>}{preview.report.fixtureOnly && <ul>{preview.report.statusMappings.map((x: D, i: number) => <li key={i}>{x.source} → {x.mapped}</li>)}</ul>}<ImportHistory report={preview.report}/><button className="btn-primary" onClick={() => run('commit')}>Commit reviewed batch</button></section>}{job && <section className="record"><h3>Batch {job.id}</h3><p>{job.state} · {job.checkpoint} / {job.total}</p><button onClick={() => run('resume')}>Resume / refresh</button><button onClick={() => run('undo')}>Undo untouched imported records</button><p>Downstream edits or uses remain intact and produce a visible conflict. Undo retains original bytes and import history.</p></section>}{job && <ImportHistory report={report}/>} {undo && undo.dispositions.length > 0 && <section className="record"><h3>Undo disposition report</h3><ul>{undo.dispositions.map((d:D)=><li key={d.effectId}>{d.targetKind} {d.targetId} · {d.disposition} · {d.reason}{d.protectedBy.map((p:D)=>' · used by '+p.cause.recordId).join('')}</li>)}</ul></section>}{error && <p role="alert">{error}</p>}</></Separated>; }
