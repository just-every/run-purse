import { useState } from 'react';
import { call, Field, Form, when, type D } from './shared';

export function SupplierOnboarding({ entry, mutate, reload }: {
    entry: D;
    mutate: (op: string, input: D) => Promise<unknown>;
    reload: () => Promise<void>;
}) {
    const [link, setLink] = useState<D>();
    const { onboarding } = entry;
    if (!entry.mayInvite && !onboarding) return null;
    const business = onboarding?.business;
    return <section aria-label={'Supplier onboarding for ' + entry.name}>
        <h4>{entry.name}</h4>
        {entry.mayInvite && <Form label={entry.invitedAt ? 'Replace onboarding link' : 'Create onboarding link'} onSubmit={async () => {
            setLink(undefined);
            const issued = await call('supplier-onboarding-invite', { id: entry.id });
            setLink(issued);
            await reload();
        }}>
            <p>Share a private link with the proposed contact. It expires after seven days and accepts one submission.</p>
        </Form>}
        {entry.mayInvite && link && <label className="field">
            Onboarding link for {link.recipient} · expires {when(link.expiresAt)}
            <input aria-label="Supplier onboarding link" value={link.url} readOnly onFocus={event => event.currentTarget.select()}/>
        </label>}
        {onboarding && <>
            <p>{onboarding.reviewedAt ? 'Evidence reviewed' : 'Submitted for private review'} · {when(onboarding.reviewedAt ?? onboarding.submittedAt)}</p>
            <dl>
                <dt>Legal name</dt><dd>{business.name}</dd>
                {business.dba && <><dt>Doing business as</dt><dd>{business.dba}</dd></>}
                <dt>Entity type</dt><dd>{business.entityType}</dd>
                <dt>Business address</dt><dd>{business.address}</dd>
                <dt>Contact</dt><dd>{business.contacts[0].name} · {business.contacts[0].email}{business.phone && ' · ' + business.phone}</dd>
                {business.remitTo && <><dt>Remit-to address</dt><dd>{business.remitTo}</dd></>}
                {business.paymentTerms && <><dt>Requested terms</dt><dd>{business.paymentTerms}</dd></>}
            </dl>
            <ul>
                <li><a href={'/api/purse/download/attachment/' + onboarding.w9}>Download signed W-9</a></li>
                <li><a href={'/api/purse/download/attachment/' + onboarding.insurance}>Download certificate of insurance</a></li>
            </ul>
            {entry.possibleMatches.length > 0 && <>
                <p>Possible duplicate suppliers</p>
                <ul>{entry.possibleMatches.map((match: D) => <li key={match.id}>{match.name} · {match.status} · {match.reasons.join(', ')}</li>)}</ul>
            </>}
            {onboarding.reason && <p>Review reason{' '}{onboarding.reason}</p>}
            {entry.status === 'pending' && <p>Vendor approval and bank verification are required before activation.</p>}
            {entry.mayReview && <Form label="Record onboarding review"
                initial={{ id: entry.id, version: entry.version, basis: entry.basis }}
                onSubmit={input => mutate('supplier-onboarding-review', { ...input, confirm: input.confirm === 'on' })}>
                <Field label="Reviewed insurance expiration date" name="insuranceExpiry" type="date" defaultValue={onboarding.insuranceExpiry}/>
                <Field label="Onboarding review reason" name="reason"/>
                <label className="wide"><input type="checkbox" name="confirm" required/> I reviewed the signed W-9 and the certificate of insurance</label>
            </Form>}
        </>}
    </section>;
}
