import { useEffect, useState } from 'react';
import { call, Details, Field, Form, Table, money, options, type D } from './shared';

export function PunchoutReturn() {
    const [session] = useState(() => new URLSearchParams(window.location.search).get('punchout'));
    const [error, setError] = useState('');
    useEffect(() => {
        if (!session) return;
        call('punchout/complete', { session })
            .then(result => window.location.replace('/app?tab=Requests&request=' + encodeURIComponent(result.request)))
            .catch(e => setError(e.message));
    }, [session]);
    if (!session) return null;
    return error ? <p role="alert">{error} <a href="/app?tab=Requests">Back to Requests</a></p>
        : <p role="status">Opening your supplier cart as a draft…</p>;
}

function PunchoutShop({ data }: { data: D }) {
    const business = data.business[0], catalogues: D[] = data.punchoutCatalogues ?? [];
    if (data.punchoutError) return <p role="alert">{data.punchoutError}</p>;
    if (!catalogues.length) return null;
    const choices = (field: string) => (business[field] as string[]).map(value => ({ value, label: value }));
    return <Details label="Shop a supplier catalog">
        <Form label="Open supplier catalog" onSubmit={async input => {
            const result = await call('punchout/start', input);
            window.location.assign(result.startUrl);
        }}>
            <Field label="Supplier catalog" name="catalogue" options={catalogues.map(row => ({ value: row.id, label: row.name + ' · ' + row.currency }))}/>
            <Field label="Cart need date" name="needDate" type="date"/>
            <Field label="Cart location" name="location" options={choices('locations')}/>
            <Field label="Cart cost centre" name="costCentre" options={choices('costCentres')}/>
            <Field label="Cart project" name="project" options={choices('projects')}/>
            <p className="quiet wide">Return your cart within 30 minutes to review and edit the draft before submitting it for approval.</p>
        </Form>
    </Details>;
}

export function CatalogueRequest({ data, mutate }: { data: D; mutate: (op: string, b: D) => Promise<any> }) {
    if (!data.business[0]) return null;
    return <><PunchoutShop data={data}/><BundleRequest data={data} mutate={mutate}/></>;
}

function BundleRequest({ data, mutate }: Parameters<typeof CatalogueRequest>[0]) {
    const [bundleId, setBundleId] = useState(''), [created, setCreated] = useState<D[]>([]);
    const business = data.business[0];
    const bundles = (data.catalogueBundle ?? []).filter((b: D) => b.requestable);
    const bundle = bundles.find((b: D) => b.id === bundleId);
    if (!bundles.length) return null;
    return <Details label="Request a catalogue bundle">
        <Form label="Create bundle drafts" onSubmit={async b => { const result = await mutate('request-bundle', { ...b, bundle: bundleId }); setCreated(result.requests); }}>
            <label className="field">Catalogue bundle<select aria-label="Catalogue bundle" required value={bundleId} onChange={e => { setBundleId(e.target.value); setCreated([]); }}><option value="">Choose…</option>{options(bundles).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
            <Field label="Bundle request title" name="title" required={false}/>
            <Field label="Bundle need date" name="needDate" type="date"/>
            {(['location', 'costCentre'] as const).map(name => <Field key={name} label={'Bundle ' + (name === 'location' ? 'location' : 'cost centre')} name={name} options={(business[name === 'location' ? 'locations' : 'costCentres'] ?? []).map((value: string) => ({ value, label: value }))}/>)}
            <Field label="Bundle project (blank uses each item's default)" name="project" required={false} options={(business.projects ?? []).map((value: string) => ({ value, label: value }))}/>
            <Field label="Bundle supplier-supplied terms" name="terms" type="textarea"/>
            {bundle && <div className="wide"><Table heads={['Item', 'Quantity', 'Price', 'Required files']}>{bundle.items.map((i: D) => { const c = data.catalogue.find((c: D) => c.id === i.catalogue); return <tr key={i.catalogue}><td>{c?.description}</td><td>{i.quantity} {c?.unit ?? 'each'}</td><td>{c && money(c.unitMinor, c.currency)}</td><td>{c?.requiredAttachments?.join(', ') || 'None'}</td></tr>; })}</Table></div>}
            <p className="quiet wide">One draft per supplier and currency. Upload required files and submit each draft for approval.</p>
        </Form>
        {created.length > 0 && <p role="status">Created {created.length} draft{created.length === 1 ? '' : 's'}: {created.map(r => r.title).join('; ')}. Open each in Requests to review and submit.</p>}
    </Details>;
}
