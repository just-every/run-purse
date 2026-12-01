import { accessGrants } from './access';
import { scopeDimensions } from './access-permissions';
import { dimensionValues } from './access-zero';
import { all, allowed, audit, put, requireThat, text, type Actor, type Data, type State } from './types';

type AbsenceProof = {
    version: number;
    from: string;
    mode: 'delegate' | 'manager';
    startsAt: string;
    endsAt: string;
};

function approvalScope(s: State, a: Actor) {
    // Compare effective scopes by grant. Combining grants dimension by dimension would
    // incorrectly equate, for example, two department/location pairs with their cross product.
    const scopes = accessGrants(s, a).filter(g => g.permissions.includes('request.approve')).map(grant =>
        scopeDimensions.map(dimension => {
            const values = dimensionValues(grant, dimension);
            return values ? [...new Set(values)].sort() : null;
        })
    ).filter(scope => scope.every(values => values === null || values.length));
    return [...new Set(scopes.map(scope => JSON.stringify(scope)))].sort();
}

function sameApprovalScope(s: State, from: Actor, delegate: Actor) {
    const source = approvalScope(s, from), target = approvalScope(s, delegate);
    return source.length > 0 && JSON.stringify(source) === JSON.stringify(target);
}

function localInstant(input: unknown, zone: Intl.DateTimeFormat, label: string) {
    const wall = text(input, label, 16);
    requireThat(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(wall), `Use a local date and time for ${label}`);
    const time = Date.parse(wall + ':00Z');
    requireThat(Number.isFinite(time) && new Date(time).toISOString().slice(0, 16) === wall, `Use a valid local date and time for ${label}`);
    const localTime = (instant: number) => {
        const parts = Object.fromEntries(zone.formatToParts(instant).map(p => [p.type, p.value]));
        return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
    };
    const candidates = new Set<number>();
    // Sample the offsets around the boundary, then verify each candidate against the
    // zone. A clock change may give the selected wall time zero or two real instants.
    for (const hours of [-36, -12, 0, 12, 36]) {
        const sample = time + hours * 3600000;
        const offset = Date.parse(localTime(sample) + 'Z') - sample;
        const candidate = time - offset;
        if (localTime(candidate) === wall + ':00') candidates.add(candidate);
    }
    requireThat(candidates.size === 1, `${label} is skipped or repeated in this time zone. Choose a different time.`);
    return new Date([...candidates][0]).toISOString();
}

export function approvalAbsenceSettings(s: State, a: Actor) {
    if (!allowed(s, a, 'request.approve')) return;
    const saved = s.get('approvalAbsence:' + a.id)?.value;
    return {
        version: saved?.version ?? 0,
        window: saved?.enabled ? { delegate: saved.delegate, timezone: saved.timezone, start: saved.start, end: saved.end,
            startsAt: saved.startsAt, endsAt: saved.endsAt } : undefined,
        delegates: all(s, 'nativeApprovalOperator').filter(o => o.id !== a.id && sameApprovalScope(s, a, o as Actor))
            .map(o => ({ email: o.email, name: o.name }))
    };
}

export function approvalAbsenceCommand(s: State, a: Actor, op: string, input: Data) {
    if (op !== 'approval-absence') return;
    requireThat(!a.agent && allowed(s, a, 'request.approve'), 'Current native approver required', 403);
    const existing = s.get('approvalAbsence:' + a.id)?.value, version = (existing?.version ?? 0) + 1;
    requireThat(input.version === version - 1, 'Out-of-office settings changed. Reload and try again.', 409);
    requireThat(typeof input.enabled === 'boolean', 'Choose whether the absence is enabled');
    let settings: Data = { enabled: false, version };
    if (input.enabled) {
        const delegate = text(input.delegate, 'Delegate email', 254).toLowerCase();
        const recipient = s.get('nativeApprovalOperator:' + delegate)?.value as Actor | undefined;
        requireThat(recipient && recipient.id !== a.id && sameApprovalScope(s, a, recipient), 'Choose an active delegate with the same approval scope', 409);
        const timezone = text(input.timezone, 'Time zone', 80);
        let zone: Intl.DateTimeFormat;
        try {
            requireThat(!/^[+-]/.test(timezone), 'Use an IANA time zone');
            zone = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, year: 'numeric', month: '2-digit',
                day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
        } catch {
            requireThat(false, 'Use an IANA time zone');
        }
        const startsAt = localInstant(input.start, zone, 'Start'), endsAt = localInstant(input.end, zone, 'End');
        requireThat(endsAt > startsAt && Date.parse(endsAt) > Date.now(), 'End must be after the start and in the future');
        settings = { enabled: true, version, delegate, delegateId: recipient.id, delegateVersion: recipient.version,
            timezone, start: input.start.trim(), end: input.end.trim(), startsAt, endsAt };
    }
    put(s, 'approvalAbsence', a.id, settings);
    audit(s, a, op, a.id, { enabled: input.enabled, version });
    return approvalAbsenceSettings(s, a)!;
}

const eligible = (s: State, a: Actor, r: Data) => a.id !== r.requester && a.email !== r.requesterEmail
    && allowed(s, a, 'request.approve', r) && allowed(s, a, 'request.read', r);

export function absenceRouting(s: State, request: Data, step: Data, now = Date.now()) {
    if (request.status !== 'pending' || request.imported || step.emails || step.parallelGroup) return;
    const source = s.get('nativeApprovalOperator:' + step.email)?.value as Actor | undefined;
    if (!source) return;
    const window = s.get('approvalAbsence:' + source.id)?.value;
    if (!window?.enabled || now < Date.parse(window.startsAt) || now >= Date.parse(window.endsAt)
        || !allowed(s, source, 'request.approve', request)) return;

    let recipient = s.get('nativeApprovalOperator:' + window.delegate)?.value as Actor | undefined;
    const selfRequest = window.delegateId === request.requester || window.delegate === request.requesterEmail;
    if (selfRequest) {
        const manager = s.get('member:' + source.email)?.value.manager;
        recipient = manager ? all(s, 'nativeApprovalOperator').find(o => o.id === manager) as Actor | undefined : undefined;
    } else if (!recipient || recipient.id !== window.delegateId || recipient.version !== window.delegateVersion
        || !sameApprovalScope(s, source, recipient)) {
        recipient = undefined;
    }
    if (recipient && (recipient.id === source.id || !eligible(s, recipient, request))) recipient = undefined;
    const proof: AbsenceProof = { version: window.version, from: source.email, mode: selfRequest ? 'manager' : 'delegate',
        startsAt: window.startsAt, endsAt: window.endsAt };
    return { recipient, proof, reason: selfRequest
        ? recipient ? 'Out of office · manager reviewing the delegate’s request' : 'Out of office · no eligible manager for the delegate’s request'
        : recipient ? 'Out of office · delegated approval' : 'Out of office · delegate no longer eligible' };
}

/** A completed decision retains its at-time authority when the window ends. */
export function validateAbsenceDecision(s: State, request: Data, step: Data, decision: Data) {
    const proof = decision.outOfOffice as AbsenceProof, at = Date.parse(decision.at);
    const recipient = s.get('nativeApprovalOperator:' + decision.email)?.value as Actor | undefined;
    requireThat(!step.emails && !step.parallelGroup && proof.from === step.email && decision.email !== step.email
        && at >= Date.parse(proof.startsAt) && at < Date.parse(proof.endsAt)
        && recipient && recipient.id === decision.actor && recipient.version === decision.operatorVersion
        && eligible(s, recipient, request), 'Out-of-office approval no longer has current approver authority', 409);
}
