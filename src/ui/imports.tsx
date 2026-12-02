import { ImportHistory } from './import-history';
import { Separated } from './separated';
import { useRef, useState } from 'react';
import { Form, Field, call, type D } from './shared';
import type { RetainedOriginal } from '../modules/import-kit/src/types';

function ImportFileForm({ review, clear }: { review: (input: D, revision: number) => Promise<void>; clear: () => number }) {
    const [vendors, setVendors] = useState(false);
    return <Form label="Preview without writes" onChange={clear} onSubmit={async b => {
        const revision = clear();
        const file = b.file as File;
        const filename = file.name;
        if (vendors) {
            if (file.size > 1000000) throw new Error('CSV files may be at most 1 MB.');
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
            <select aria-label="CSV format" value={vendors ? 'procurify-vendors' : 'mapped'} onChange={event => setVendors(event.target.value === 'procurify-vendors')}>
                <option value="mapped">Mapped historical CSV</option>
                <option value="procurify-vendors">Procurify Vendors CSV</option>
            </select>
        </label>
        <label>CSV file<input required type="file" accept=".csv" name="file"/></label>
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

function ImportReview({ preview, commit, busy }: { preview: D; commit: () => void; busy: boolean }) {
    const { plan, report } = preview;
    const vendor = report.vendor;
    return <section className="record">
        <h3>Review this exact batch</h3>
        <p>{report.inputRows} CSV rows · {plan.counts.unique} source headers · {plan.counts.duplicates} repeated source records · {plan.counts.rejected} rejected</p>
        {vendor ? <>
            <p>{plan.counts.effects - vendor.previouslyImported} new suppliers · {vendor.previouslyImported} already imported</p>
            <p>Kept in the source CSV only: {vendor.originalOnly.join(', ')}. The original also keeps both phone numbers and any contact name without an email.</p>
            <details>
                <summary>Suppliers in this batch</summary>
                <ul>{plan.entries.flatMap((entry: D) => entry.effects.map((effect: D) => <li key={effect.targetId}>{effect.value.name}</li>))}</ul>
            </details>
            {plan.counts.rejected > 0 && <ul>{plan.entries.filter((entry: D) => entry.rejection).map((entry: D) => <li key={entry.identity}>Row {entry.source.location.row}: {entry.rejection}</li>)}</ul>}
        </> : <p>Currencies: {report.currencies.join(', ')}</p>}
        {report.supplierRedaction && <p>Source custody exception: redacted {report.supplierRedaction.redactedColumns.join(', ')}. Original SHA-256: <span style={{overflowWrap:'anywhere'}}>{report.supplierRedaction.originalSha256}</span>. Retained redacted SHA-256: <span style={{overflowWrap:'anywhere'}}>{report.supplierRedaction.retainedSha256}</span>. The custody JSON accompanies the stored original.</p>}
        <p>Unresolved: {report.unresolved.join('; ') || 'None'}</p>
        <p>Missing attachments: {report.missingAttachments.join('; ') || 'None reported'}</p>
        {report.supplierDuplicates?.length > 0 && <>
            <h4>Possible duplicate suppliers · review before creation</h4>
            <ul>{report.supplierDuplicates.map((d: D) => <li key={d.supplier}>{d.sourceId}: {d.matches.map((m: D) => m.name + ' (' + m.reasons.join(', ') + ')').join('; ')}. Import keeps the source row and its history. Merge from Suppliers after reviewing.</li>)}</ul>
        </>}
        {!vendor && <ul>{report.statusMappings.map((x: D, i: number) => <li key={i}>{x.source} → {x.mapped}</li>)}</ul>}
        <ImportHistory report={report}/>
        <button className="btn-primary" disabled={busy || plan.counts.rejected > 0 || report.unresolved.length > 0} onClick={commit}>Commit reviewed batch</button>
    </section>;
}

type OriginalSummary = Omit<RetainedOriginal, 'original'> & { status: RetainedOriginal['original']['status'] };

export function Imports({ reload, jobs = [] }: { reload: () => Promise<void>; jobs?: D[] }) {
    const [review, setReview] = useState<{ input: D; preview: D }>();
    const [job, setJob] = useState<D>(), [report, setReport] = useState<D>(), [undo, setUndo] = useState<D>();
    const [originals, setOriginals] = useState<OriginalSummary[]>([]);
    const [error, setError] = useState(''), [busy, setBusy] = useState(false);
    const reviewRevision = useRef(0);

    function clearReview() {
        setReview(undefined);
        return ++reviewRevision.current;
    }

    function clearBatch() {
        setJob(undefined);
        setReport(undefined);
        setUndo(undefined);
        setOriginals([]);
    }

    function jobRef(selected: D) {
        return { id: selected.id, mappingVersion: selected.mappingVersion };
    }

    async function showBatch(selected: D) {
        const status = await call('import/status', jobRef(selected));
        setJob(status.job);
        setReport(status.report);
        setUndo(status.undo);
        setOriginals(status.originals.map(({ original, ...metadata }: RetainedOriginal) => ({ ...metadata, status: original.status })));
    }

    async function run(action: string, selected = job) {
        setBusy(true);
        setError('');
        try {
            if (action === 'open' && selected) {
                await showBatch(selected);
                return;
            }
            const revision = reviewRevision.current;
            const body = action === 'commit' && review
                ? { ...review.input, fingerprint: review.preview.plan.fingerprint }
                : selected && jobRef(selected);
            if (!body) return;
            const result = await call('import/' + action, body);
            if (action === 'commit' && revision === reviewRevision.current) clearReview();
            await showBatch(result.job ?? result);
            await reload();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function downloadOriginal(selected: D, file: OriginalSummary) {
        setBusy(true);
        setError('');
        try {
            const status = await call('import/status', jobRef(selected));
            const source = (status.originals as RetainedOriginal[]).find(original => original.key === file.key && original.kind === file.kind);
            if (source?.original.status !== 'retained') throw new Error('The retained source file is no longer available.');
            const bytes = Uint8Array.from(atob(source.original.base64), character => character.charCodeAt(0));
            const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = source.name;
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    return <Separated><>
        <h2 className="page-title">Move in from CSV</h2>
        {jobs.length > 0 && <>
            <h3>Retained import batches</h3>
            <p>After an archive restore, a current owner can take custody of a restored batch to continue it.</p>
            <ul className="ruled-list">{jobs.map(j => <li key={j.id}>{j.id} · {j.state} · {j.checkpoint}/{j.total} {j.canResume
                ? <button disabled={busy} onClick={() => run('open', j)}>Open batch</button>
                : j.canClaim ? <button disabled={busy} onClick={() => run('claim', j)}>Take custody of restored batch</button>
                : ' · Owned by another importing owner'}</li>)}</ul>
        </>}
        <p>Upload a Procurify Vendors export or a mapped historical CSV. For purchasing history, export the intended full period and collect attachments separately. Imported records do not grant purchasing authority.</p>
        <p><a className="btn-secondary" href="/fixtures/procurify-shape.csv" download>Download documented example CSV</a> <a className="btn-secondary" href="/fixtures/procurify-multiline.csv" download>Download multi-line historical example</a></p>
        <p>Supplier TIN and bank columns are used only for duplicate matching. Stored source copies redact those cells and retain the original digest and redacted-column list. Other CSVs keep exact bytes. Map nonstandard sensitive headers as tin, bankRouting and bankAccount.</p>
        <button onClick={async () => {
            try {
                await call('command/supplier-matching-setup', {});
                setError('');
            } catch (e) {
                setError((e as Error).message);
            }
        }}>Initialize private supplier matching for an upgraded workspace</button>
        <ImportFileForm clear={clearReview} review={async (input, revision) => {
            if (reviewRevision.current !== revision) return;
            const preview = await call('import/preview', input);
            if (reviewRevision.current !== revision) return;
            clearBatch();
            setReview({ input, preview });
        }}/>
        {review && <ImportReview preview={review.preview} busy={busy} commit={() => run('commit')}/>}
        {job && <>
            <section className="record">
                <h3>Batch {job.id}</h3>
                <p>{job.state} · {job.checkpoint} / {job.total}</p>
                <button disabled={busy} onClick={() => run('resume')}>Resume / refresh</button>
                <button disabled={busy} onClick={() => run('undo')}>Undo untouched imported records</button>
                <p>Downstream edits or uses remain intact and produce a visible conflict. Undo retains original bytes and import history.</p>
                {originals.length > 0 && <>
                    <h4>Retained source files</h4>
                    <ul>{originals.map(file => <li key={file.kind + ':' + file.key}>{file.status === 'retained'
                        ? <button disabled={busy} onClick={() => downloadOriginal(job, file)}>Download {file.name}</button>
                        : <>{file.name} · original unavailable</>}</li>)}</ul>
                </>}
            </section>
            <ImportHistory report={report}/>
        </>}
        {undo && undo.dispositions.length > 0 && <section className="record">
            <h3>Undo disposition report</h3>
            <ul>{undo.dispositions.map((d: D) => <li key={d.effectId}>{d.targetKind} {d.targetId} · {d.disposition} · {d.reason}{d.protectedBy.map((p: D) => ' · used by ' + p.cause.recordId).join('')}</li>)}</ul>
        </section>}
        {error && <p role="alert">{error}</p>}
    </></Separated>;
}
