import { Form, Field, when, type D } from './shared';

export function OrderClosure({ order, closures, mutate, timeZone }: { order: D; closures: D[]; mutate: (op: string, b: D) => Promise<any>; timeZone: string }) {
    const active = closures.filter(c => c.active);
    const outstanding = order.lines.flatMap((line: D, index: number) => {
        const balance = order.positions.find((p: D) => p.line === line.id).outstanding;
        return balance > 0 ? [{ value: line.id, label: `Line ${index + 1} · ${line.description} · ${balance / 1000} outstanding` }] : [];
    });
    if (!outstanding.length && !closures.length) return null;
    const reviewed = { id: order.id, version: order.closureVersion ?? 0, receiptVersion: order.receiptVersion };
    const summary = (closure: D) => closure.lines.map((entry: D) => {
        const index = order.lines.findIndex((l: D) => l.id === entry.line);
        return `Line ${index + 1} · ${order.lines[index].description} · ${entry.q / 1000}`;
    }).join(', ');
    return <section><h4>Close or reopen a balance</h4>
        <p>Close locally with a reason to release the remaining commitment. No supplier cancellation is sent.</p>
        {order.status === 'issued' && outstanding.length > 0 && <Form key={`close-${order.receiptVersion}`} label="Close PO balance" initial={reviewed} onSubmit={b => mutate('close-order', b)}>
            <Field label="Line to close" name="line" required={false} options={outstanding}/>
            <Field label="Quantity to close" name="quantity" required={false}/>
            <p>Leave both blank to close all outstanding lines; select a line with no quantity to close that line.</p>
            <Field label="Closure reason" name="reason"/>
        </Form>}
        {active.length > 0 && <Form key={`reopen-${order.receiptVersion}`} label="Reopen PO balance" initial={reviewed} onSubmit={b => mutate('reopen-order', b)}>
            <Field label="Balance to reopen" name="closure" required={false} options={active.map(c => ({ value: c.id, label: summary(c) + ' · ' + c.reason }))}/>
            <p>Leave blank to reopen every closed balance. Current approval and available budget are checked.</p>
            <Field label="Reopen reason" name="reason"/>
        </Form>}
        <ul className="ruled-list">{closures.map(c => <li key={c.id}>
            <div>{summary(c)}<div>Closed · {c.reason} · {when(c.at, timeZone)}</div>
                {c.reopenReason && <div>Reopened · {c.reopenReason} · {when(c.reopenedAt, timeZone)}</div>}
            </div>
        </li>)}</ul>
    </section>;
}
