import { useEffect, useRef, useState } from 'react';
import { call, Field, Form, Table, money, calendarDay, type D } from './shared';
import { TopBar } from './top-bar';

/** Search has its own lightweight session door so a large workspace need not download every record. */
export function SearchWorkspace() {
    const [business,setBusiness]=useState<string>(),[actor,setActor]=useState<D>(),[error,setError]=useState(''),[result,setResult]=useState<D>(),[query,setQuery]=useState<D>(),[opened,setOpened]=useState<D|null>();
    const searchVersion = useRef(0);
    useEffect(() => {
        let active = true;
        const location = new URLSearchParams(window.location.search), q = location.get('q');
        call('search/meta').then(value => {
            if (!active) return;
            setActor(value.actor);
            setBusiness(value.business);
            if (q) search({ q }).catch(error => { if (active) setError(error.message); });
        }).catch(error => { if (active) setError(error.message); });
        const open = location.get('open');
        if (open) {
            const colon = open.indexOf(':'), params = new URLSearchParams({ kind: open.slice(0, colon), id: open.slice(colon + 1) });
            call('search?' + params).then(value => { if (active) setOpened(value.results[0] ?? null); })
                .catch(error => { if (active) setError(error.message); });
        }
        return () => { active = false; searchVersion.current++; };
    }, []);
    async function search(fields: D, offset = 0) {
        const version = ++searchVersion.current, params = new URLSearchParams();
        for (const [key, value] of Object.entries(fields)) if (typeof value === 'string' && value.trim()) params.set(key, value.trim());
        params.set('offset', String(offset));
        try {
            const value = await call('search?' + params);
            // Navigation, the initial query and pagination can overlap a form submission.
            if (version !== searchVersion.current) return;
            setQuery(fields);
            setResult(value);
        } catch (error) {
            if (version === searchVersion.current) throw error;
        }
    }
    return <div className="app"><TopBar actor={actor} business={business} tab="Search" onAsk={business ? () => window.location.assign('/app?ask=1') : undefined}/><main className="workspace"><h1 className="page-title">Search purchasing records</h1>
        {error?<p role="alert">{error} · <a href="/signin">Sign in</a></p>:!actor?<p>Opening search…</p>:<><p className="quiet">Find records by number, supplier, description or readable document text. Search respects your current purchasing access. Invoice document text is private to owners and buyers; bank and tax identifiers are excluded.</p>
        {opened!==undefined&&<section className="panel" aria-label="Purchasing record">{opened?<><h2>{opened.title||opened.number||opened.id}</h2><p className="record-id" style={{whiteSpace:'normal',overflowWrap:'anywhere'}}>{opened.kind} · {opened.id}</p><dl><dt>Supplier</dt><dd>{opened.supplier||'—'}</dd><dt>Amount</dt><dd>{opened.amountMinor==null?'—':money(opened.amountMinor,opened.currency)}</dd><dt>Status</dt><dd>{opened.status||'—'}</dd><dt>Date</dt><dd>{calendarDay(opened.date)}</dd></dl>{opened.excerpt&&<p>{opened.excerpt}</p>}{opened.sourceUrl&&<p><a href={opened.sourceUrl}>Read source original</a></p>}<p className="quiet">Read-only record. Purchasing decisions use the ordinary request and order workflows.</p></>:<p>This record is unavailable inside your current access.</p>}</section>}
        <Form label="Search records" onSubmit={b=>search(b)}><Field label="Number, supplier or text" name="q" required={false} defaultValue={new URLSearchParams(window.location.search).get('q') ?? ''}/><Field label="Record type" name="kind" required={false} options={['request','order','invoice','supplier','catalogue','receipt','supplierDocument','agreement'].map(value=>({value,label:({request:'Requests',order:'Purchase orders',invoice:'Invoices',supplier:'Suppliers',catalogue:'Catalog items',receipt:'Receipts',supplierDocument:'Supplier agreement files',agreement:'Agreements'}as D)[value]}))}/><Field label="Minimum amount" name="amountMin" required={false}/><Field label="Maximum amount" name="amountMax" required={false}/><Field label="Currency" name="currency" required={false}/><Field label="From date (inclusive)" name="dateFrom" type="date" required={false}/><Field label="Through date (inclusive)" name="dateTo" type="date" required={false}/><Field label="Requester email" name="requester" type="email" required={false}/><Field label="Record status" name="status" required={false}/><Field label="Coding or project" name="coding" required={false}/><Field label="Header choice (exact value)" name="headerChoice" required={false}/></Form>
        {result&&<section aria-label="Search results" aria-live="polite"><h2>{result.total} matching records</h2><Table heads={['Record','Type','Supplier','Amount','Status']} figures={['Amount']}>{result.results.map((item:D)=><tr key={item.kind+':'+item.id}><td><a href={item.url}>{item.title||item.number||item.id}</a>{item.number&&item.number!==item.title&&<div>{item.number}</div>}{item.excerpt&&<p className="quiet">{item.excerpt}</p>}</td><td>{item.kind}</td><td>{item.supplier||'—'}</td><td className="figure">{item.amountMinor==null?'—':money(item.amountMinor,item.currency)}</td><td>{item.status||'—'}</td></tr>)}</Table>{result.total===0&&<p>No records in your scope match these filters.</p>}{query&&<div className="record-end">{result.offset>0&&<button onClick={()=>search(query,Math.max(0,result.offset-result.limit)).catch(error=>setError(error.message))}>Previous results</button>}{result.offset+result.limit<result.total&&<button onClick={()=>search(query,result.offset+result.limit).catch(error=>setError(error.message))}>Next results</button>}</div>}</section>}</>}
    </main></div>;
}
