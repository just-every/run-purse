import { AgentRecords } from './agent-records';
import { RecurringScenarios } from './recurring-scenarios';
import { quoteMatchesRequestLine } from '../purse/price-benchmark';
import { useState } from 'react';
import { Form, Field, Table, money, when, type D } from './shared';

function PriceBenchmark({ data, mutate }: { data: D; mutate: (op: string, b: D) => Promise<any> }) {
    const [requestId, setRequestId] = useState('');
    const choices = (data.request as D[]).filter(request => request.mayManagePurchasing).map(request => {
        const quotes: D[] = data.quote.filter((quote: D) => quote.request === request.id && quote.revision === request.revision);
        const options = quotes.flatMap(quote => {
            const supplier = data.supplier.find((row: D) => row.id === quote.supplier)?.name ?? 'Supplier';
            return quote.lines.flatMap((quoted: D) => request.lines.flatMap((line: D, index: number) =>
                quoteMatchesRequestLine(request, line, quote, quoted) ? [{ value: JSON.stringify([line.id, quote.id, quoted.id]),
                    label: `Line ${index + 1}: ${line.description} · ${supplier} · quote ${quote.sequence} · ${money(quoted.unitMinor, quote.currency)} per unit` }] : []));
        });
        return { request, options };
    }).filter(choice => choice.options.length);
    const selected = choices.find(choice => choice.request.id === requestId) ?? choices[0];
    const runs: D[] = data.agentRun.filter((run: D) => run.agent === 'AGENT-009');
    return <section className="panel" aria-label="Price benchmark and negotiation brief">
        <h2>Price benchmark and negotiation brief</h2>
        <p>Compare a recorded quote with issued purchase orders and other quotes for the same item, unit and currency. The brief is for buyer review.</p>
        {selected ? <>
            <label className="field">Benchmark request<select value={selected.request.id} onChange={event => setRequestId(event.target.value)}>
                {choices.map(({ request }) => <option key={request.id} value={request.id}>{request.title}</option>)}
            </select></label>
            <Form key={selected.request.id + ':' + selected.request.revision} label="Draft negotiation brief" onSubmit={body => {
                const [line, quote, quoteLine] = JSON.parse(body.quotedLine);
                return mutate('price-benchmark-run', { request: selected.request.id, revision: selected.request.revision, line, quote, quoteLine });
            }}>
                <Field label="Quoted request line" name="quotedLine" options={selected.options}/>
            </Form>
        </> : <p>Record a quote for a current request line to draft a brief.</p>}
        {[...runs].sort((a, b) => b.at.localeCompare(a.at)).map(run => <article className="record" key={run.id}>
            <h3>{data.request.find((request: D) => request.id === run.request)?.title ?? 'Negotiation brief'} · {when(run.at)}</h3>
            <p>Quoted unit price {money(run.brief.quotedUnitMinor, run.brief.currency)} · {run.brief.targetUnitMinor === null
                ? 'No evidence-backed target' : <>Target unit price <strong>{money(run.brief.targetUnitMinor, run.brief.currency)}</strong></>}</p>
            <p>{run.draft}</p>
            <Table heads={['Source', 'Date', 'Quantity', 'Unit price']} figures={['Quantity', 'Unit price']}>
                {run.sources.map((source: D, index: number) => <tr key={source.kind + ':' + source.id + ':' + source.line}>
                    <td>{source.kind === 'order'
                        ? <a href={'/api/purse/download/order/' + encodeURIComponent(source.id)}>PO {source.number}</a>
                        : <a href={'/app?' + new URLSearchParams({ tab: 'Requests', request: source.request, quote: source.id, quoteLine: source.line })}>{index === 0 ? 'Selected quote' : 'Comparable quote'} {source.id.slice(0, 8)}</a>}
                    </td>
                    <td>{when(source.at)}</td><td>{source.quantity}</td><td>{money(source.unitMinor, source.currency)}</td>
                </tr>)}
            </Table>
        </article>)}
    </section>;
}

const required: D = { intake: ['need', 'supplied evidence', 'supplier', 'quantity', 'project', 'need date'], rfq: ['nominated suppliers', 'scope', 'response deadline', 'supplied offers'], renewal: ['agreement', 'usage evidence', 'notice date', 'keep/change/cancel options'], exception: ['PO', 'receipt or invoice evidence', 'correction or escalation'], negotiation: ['known counterparty', 'owner price bounds', 'owner term bounds', 'nonbinding draft'] };
export function Preparation({ data, actor, mutate }: {
    data: D; actor: D;
    mutate: (op: string, b: D) => Promise<any>;
}) { const [workflow, setWorkflow] = useState('intake'); return <>{actor.permissions.includes('procurement.manage') && <PriceBenchmark data={data} mutate={mutate}/>}<RecurringScenarios data={data} actor={actor} mutate={mutate}/><h2 className="page-title">Prepare the next action</h2><p className="lead">Write a human draft and link its evidence. Proposed actions check current authority again when executed. Governed execution records are retained below.</p><label className="field field-solo">Workflow<select value={workflow} onChange={e => setWorkflow(e.target.value)}>{Object.keys(required).map(w => <option key={w}>{w}</option>)}</select></label><Form key={workflow} label="Save preparation" onSubmit={b => mutate('prepare', { workflow, draft: b.draft, fields: Object.fromEntries(required[workflow].map((k: string) => [k, b[k]])), references: b.reference ? [{ kind: b.reference.split('|')[0], id: b.reference.split('|')[1] }] : [] })}>{required[workflow].map((f: string) => <Field key={f} label={f} required={false}/>)}<Field label="Source record" name="reference" required={false} options={['request', 'supplier', 'order', 'invoice', 'attachment'].flatMap(kind => data[kind].map((r: D) => ({ value: `${kind}|${r.id}`, label: `${kind}: ${r.title || r.name || r.number || r.reference || r.id}` })))}/><Field label="Editable draft" name="draft" type="textarea"/></Form>{data.agentRun.filter((r:D)=>r.mode==='human-preparation').map((run: D) => <section key={run.id} className="record"><h3>{run.workflow} · version {run.version}</h3><p>Missing: {run.missing.join(', ') || 'No listed fields missing'}</p><p>Sources: {run.references.map((r: D) => r.kind + ' ' + r.id).join(', ') || 'No linked record'}</p><Form label="Save draft edits" initial={{ id: run.id, version: run.version }} onSubmit={b => mutate('edit-preparation', b)}><Field label="Draft" name="draft" type="textarea" defaultValue={run.draft}/></Form><a className="btn-secondary" href={`/api/purse/download/agentRun/${run.id}`}>Download draft</a></section>)}<AgentRecords data={data}/></>; }
