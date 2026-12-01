import { Field, Form, when, type D } from './shared';

export function ApprovalAbsenceSettings({ settings, mutate }: { settings: D; mutate: (op: string, input: D) => Promise<unknown> }) {
    const window = settings.window;
    const delegates = settings.delegates.map((person: D) => ({ value: person.email, label: `${person.name} · ${person.email}` }));
    return <section className="panel">
        <h2>Out-of-office approvals</h2>
        <p>Route your single-approver steps to a delegate with the same approval scope during a scheduled absence.</p>
        {window && <p>{window.start.replace('T', ' ')} to {window.end.replace('T', ' ')} ({window.timezone}) · {window.delegate}</p>}
        {delegates.length > 0 ? <Form key={settings.version} label="Save absence" initial={{ version: settings.version, enabled: true }}
            onSubmit={input => mutate('approval-absence', input)}>
            <Field label="Start" name="start" type="datetime-local" defaultValue={window?.start}/>
            <Field label="End" name="end" type="datetime-local" defaultValue={window?.end}/>
            <Field label="Time zone" name="timezone" defaultValue={window?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone}/>
            <Field label="Delegate" name="delegate" options={delegates} defaultValue={window?.delegate}/>
        </Form> : <p>No active approver has the same approval scope.</p>}
        {window && <Form label="Clear absence" onSubmit={() => mutate('approval-absence', { version: settings.version, enabled: false })}>
            <p>Return any undecided steps to your queue now.</p>
        </Form>}
    </section>;
}

export function PendingApproval({ steps }: { steps?: D[] }) {
    if (!steps?.length) return null;
    return <section aria-label="Pending approval">
        <h4>Pending approval</h4>
        <ul>{steps.map(step => <li key={step.id}>
            {step.emails.join(', ') || 'Awaiting reassignment'}
            {step.reason && <> · {step.reason}</>}
            {step.since && <> · Queued since {when(step.since)}</>}
        </li>)}</ul>
    </section>;
}
