import { useState } from 'react';
import { Details, Form, Table, call, type D } from './shared';

export function CoupaImportOriginals({ batch }: { batch: D }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    async function download(key: string) {
        setBusy(true);
        setError('');
        try {
            const { originals } = await call('import/status', { id: batch.id, mappingVersion: batch.mappingVersion });
            const file = (originals as D[]).find(original => original.key === key);
            if (file?.original.status !== 'retained') throw new Error('The retained source file is no longer available.');
            const bytes = Uint8Array.from(atob(file.original.base64), character => character.charCodeAt(0));
            const url = URL.createObjectURL(new Blob([bytes], { type: 'text/csv' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = file.name;
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (error) {
            setError((error as Error).message);
        } finally {
            setBusy(false);
        }
    }
    return <section className="record" aria-label="Coupa source files">
        <h4>Coupa source files</h4>
        <ul className="ruled-list">{batch.files.map((file: D) => <li key={file.key}>
            {file.name}{' '}
            {file.status === 'retained' ? <button type="button" disabled={busy} onClick={() => download(file.key)}>Download original CSV</button> : '· Original unavailable'}
        </li>)}</ul>
        {error && <p role="alert">{error}</p>}
    </section>;
}

export function CoupaSupplierImport({ reload }: { reload: () => Promise<void> }) {
    const [review, setReview] = useState<D>();
    const [job, setJob] = useState<D>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    async function preview(file: File) {
        setReview(undefined);
        setJob(undefined);
        setError('');
        setBusy(true);
        try {
            if (!file.size || file.size > 1_000_000) throw new Error('Choose a CSV file up to 1 MB');
            const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
            let csv: string;
            try { csv = decoder.decode(await file.arrayBuffer()); }
            catch { throw new Error('Export the Coupa CSV as UTF-8'); }
            const input = { format: 'coupa-supplier-information', filename: file.name, csv };
            setReview({ input, ...await call('import/preview', input) });
        } finally {
            setBusy(false);
        }
    }

    async function commit() {
        if (!review) return;
        setBusy(true);
        setError('');
        try {
            const { job } = await call('import/commit', { ...review.input, fingerprint: review.plan.fingerprint });
            setJob(job);
            setReview(undefined);
            await reload();
        } catch (error) {
            setError((error as Error).message);
        } finally {
            setBusy(false);
        }
    }

    return <Details label="Import suppliers from Coupa">
        <p>Upload the Coupa Supplier Information CSV with SIM ID, SIM Status and Company Name. The optional columns are RecordType, Supplier ID, Supplier Number, Display Name, Preferred Currency, Created Date and Time, Updated Date and Time, and Website. Export the supplier profile only.</p>
        <Form label="Preview Coupa suppliers" onSubmit={async input => { if (!busy) await preview(input.file); }}>
            <label>Coupa Supplier Information CSV
                <input name="file" type="file" accept=".csv,text/csv" required disabled={busy}
                    onChange={() => { setReview(undefined); setJob(undefined); setError(''); }}/>
            </label>
        </Form>
        {review && <section aria-label="Coupa supplier review">
            <h3>Review Coupa suppliers</h3>
            <p>{review.plan.counts.input} CSV records · {review.plan.counts.unique} distinct SIM IDs · {review.plan.counts.duplicates} repeats</p>
            {review.report.retainedOnly.length > 0 && <p>Kept in the original CSV only: {review.report.retainedOnly.join(', ')}.</p>}
            {review.report.unresolved.length > 0 && <ul className="ruled-list" aria-label="Coupa import conflicts">
                {review.report.unresolved.map((issue: string) => <li key={issue}>{issue}</li>)}
            </ul>}
            <Table heads={['SIM ID', 'Supplier', 'Coupa status', 'Purse status', 'Possible matches']}>
                {review.report.suppliers.map((supplier: D) => <tr key={supplier.id}>
                    <td>{supplier.id}</td>
                    <td>{supplier.name}{supplier.dba && <div>{supplier.dba}</div>}
                        {supplier.displayNameRetainedOnly && <div>Display Name exceeds the DBA limit and stays in the original CSV.</div>}
                    </td>
                    <td>{supplier.sourceStatus.replaceAll('_', ' ')}</td>
                    <td>{supplier.status === 'blocked' ? 'Blocked' : 'Pending review'}</td>
                    <td>{supplier.matches.map((match: D) => match.name).join(', ') || 'None'}</td>
                </tr>)}
            </Table>
            <button className="btn-primary" disabled={busy || review.report.unresolved.length > 0} onClick={commit}>Commit reviewed Coupa suppliers</button>
        </section>}
        {job && <p role="status">Batch {job.id} · {job.state} · {job.checkpoint}/{job.total}. Open the retained batch to resume or undo it.</p>}
        {error && <p role="alert">{error}</p>}
    </Details>;
}
