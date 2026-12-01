import { Details, Field, Form, Table, money, when, type D } from './shared';

/** Uses the queue's existing forms and report presentation. Controls live in Settings. */
export function InvoiceExceptionAgent({ item, data, mutate }: { item: D; data: D; mutate: (op: string, body: D) => Promise<any> }) {
    const runs = (data.agentRun ?? []).filter((r: D) => r.agent === 'AGENT-004' && r.exception === item.id);
    const task = item.agent?.receivingTask;
    const receivers = item.agent?.receivers ?? [];
    if (!item.mayAssign && !runs.length && !task) return null;
    return <Details label="Invoice exception agent">
        <p>Deterministic v1 · Model: none · Provider: none. Drafts require human review. Receivers confirm goods; AP decides variances and payments.</p>
        {item.agent?.sourceVersion && item.agent.enabled ? <Form key={item.agent.sourceVersion} label="Prepare exception drafts"
            initial={{ id: item.id, sourceVersion: item.agent.sourceVersion }} onSubmit={b => mutate('invoice-exception-agent-run', b)}><p>Prepare source-cited drafts for review.</p></Form>
            : <p>{item.agent?.reason ?? 'Paused or not enabled for this purchase type. The owner manages agent controls in Settings.'}</p>}
        {task && <p role="status">{task.status === 'clear' ? 'Receiving task cleared by recorded receipts.'
            : task.status === 'pending' ? 'Receiving task assigned to ' + task.assigneeName + '.'
            : 'Receiving task needs a current receiver. Prepare a new draft to send it again.'}</p>}
        {runs.map((run: D) => {
            const current = run.sourceVersion === item.agent?.sourceVersion && item.agent?.enabled && !run.sourceValuesErased;
            const shortfalls = run.proposals.filter((p: D) => p.type === 'receiver-review');
            const canSend = current && shortfalls.some((p: D) => task?.status !== 'pending' || !task.lines.includes(p.line));
            const choices = task?.status === 'pending' ? receivers.filter((r: D) => r.id === task.assignee) : receivers;
            return <section key={run.id} aria-label="Exception agent report">
                <h4>Exception drafts · {when(run.at)}</h4>
                <p>Original exception recorded {when(run.openedAt)}. Purchasing and payment records are unchanged.</p>
                <Table heads={['Line', 'Invoice', 'Issued-price amount', 'Difference', 'Explanation']}>
                    {run.explanations.map((row: D, index: number) => <tr key={row.line}><td>Line {index + 1}</td><td>{money(row.invoiceMinor, run.currency)}</td>
                        <td>{money(row.expectedMinor, run.currency)}</td><td>{money(row.priceDifferenceMinor, run.currency)}</td><td>{row.text}</td></tr>)}
                </Table>
                <ul className="ruled-list">{run.proposals.map((proposal: D, index: number) => <li key={index}><h4>{proposal.type === 'receiver-review' ? 'Receiver review draft' : 'Corrected invoice or credit request draft'}</h4><p>{proposal.draft}</p></li>)}</ul>
                {canSend && (choices.length ? <Form label="Send receiving task" initial={{ run: run.id }} onSubmit={b => mutate('invoice-exception-agent-send-receiving', b)}>
                    <Field label="Receiver" name="assignee" options={choices.map((r: D) => ({ value: r.id, label: r.name }))}/>
                    <p>The receiver gets a purchase order link and a request to check recorded receipts.</p>
                </Form> : <p>No authorized receiver is available for this purchase order.</p>)}
                <p>Unresolved risk holds: {run.holds.riskCodes.join(', ') || 'None recorded'}. {run.holds.disputed && 'Invoice remains disputed.'}</p>
                <Details label="Cited source evidence"><ul className="ruled-list">{run.sources.map((source: D) => <li key={source.kind + source.id}>
                    <p>{source.kind} · {source.id} · version {source.version}</p>
                    <pre>{JSON.stringify(source.value, null, 2)}</pre>
                </li>)}</ul></Details>
                {current
                    ? <a href={'/api/purse/download/agentRun/' + run.id}>Download exception report</a>
                    : <p>Historical report. Sources or controls changed; prepare a new report for current use.</p>}
                <p>{run.limitations.join(' ')}</p>
            </section>;
        })}
    </Details>;
}
