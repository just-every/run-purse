import { createHash } from 'node:crypto';
import { actorStep, currentRoute } from './approval-chain';
import { stepAuthority } from './approval-chain-authority';
import { notificationView } from './notifications';
import { notificationId } from './notification-preferences';
import { authorizedApproval } from './requests';
import { all, requireThat, type Actor, type Data, type State } from './types';

function isPool(step?: Data): step is Data & { mode: 'any'; emails: string[] } {
    return step?.mode === 'any' && Array.isArray(step.emails);
}

/** A locator for a native confirmation screen, never a bearer purchasing grant. */
export function approvalEmailBinding(s: State, a: Actor, n: Data): Data | undefined {
    if (n.type !== 'approval-needed' || n.recipient !== a.id || n.erasure) return;
    const r = s.get('request:' + n.record)?.value;
    if (!r || r.imported || r.adoption || r.integration || r.emailIntake || r.amends || r.erasure || r.purchaseType === 'travel'
        || r.poDetails?.blanket || r.poDetails?.recurring || r.budgetDisposition
        || all(s, 'order').some(order => order.request === r.id)) return;
    const view = notificationView(s, a, n);
    if (!view.canRead || !view.actionable) return;
    const step = actorStep(s, a, r);
    if ((r.approvalRoute && step?.id !== n.step) || step?.parallelGroup || (step?.emails && !isPool(step))) return;
    let proof: Data | undefined;
    try {
        if (step) {
            currentRoute(s, r);
            proof = stepAuthority(s, a, r, step);
        } else {
            proof = authorizedApproval(s, a, r);
        }
    } catch { return; }
    if (!proof) return;
    const member = all(s, 'member').find(m => m.email?.toLowerCase() === a.email.toLowerCase());
    const policy = s.get('policy:' + r.policy);
    const assignment = proof.scimTransfer ?? proof.assignment?.id;
    const delegation = proof.delegation ?? proof.delegated?.id;
    // Row versions fence changed-then-restored assignments, scopes and policies as well.
    const fingerprint = createHash('sha256').update(JSON.stringify([
        n.id, n.sourceKind, n.source, n.recipient, a.version, n.sourceRevision, n.approvalAttempt, n.step,
        s.get('request:' + r.id)?.revision, policy?.revision,
        member && s.get('member:' + member.id)?.revision,
        step?.id ?? 'primary', assignment && s.get('scimApprovalTransfer:' + assignment)?.revision,
        delegation && s.get('delegation:' + delegation)?.revision,
        all(s,'delegation').filter(d => d.policy === r.policy && d.from === (proof.authorityEmail ?? step?.email ?? policy?.value.approver))
            .map(d => [d.id,s.get('delegation:' + d.id)?.revision]).sort()
    ])).digest('hex');
    return { fingerprint, recipientVersion: a.version };
}

function approvalEmailSource(s: State, a: Actor, id: string, source: string) {
    const n = s.get('notification:' + id)?.value;
    const delivery = s.get('notificationDelivery:' + notificationId(['delivery', id]))?.value;
    requireThat(n && n.recipient === a.id && delivery?.recipient === a.id && !delivery.erasure
        && delivery.channel === 'email' && ['accepted', 'uncertain'].includes(delivery.status)
        && delivery.approvalEmail?.fingerprint === source
        && delivery.approvalEmail.recipientVersion === a.version, 'Email approval unavailable for this signed-in recipient', 403);
    const request = s.get('request:' + n.record)?.value;
    const step = request?.approvalRoute?.find((step: Data) => step.id === n.step);
    // The decision advances the request row version, so resolve the outcome against the exact submission.
    if (request && isPool(step) && !request.erasure && request.revision === n.sourceRevision
        && request.approvalAttempt === n.approvalAttempt
        && request.approvalPolicyVersion === s.get('policy:' + request.policy)?.revision
        && notificationView(s, a, n).canRead && stepAuthority(s, a, request, step)) {
        const recorded = all(s, 'decision').find(d => d.request === request.id && d.revision === n.sourceRevision
            && d.approvalAttempt === n.approvalAttempt && d.chainStep === n.step);
        if (recorded) return { n, request, decided: { decision: recorded.decision, by: recorded.email, at: recorded.at } };
    }
    const binding = approvalEmailBinding(s, a, n);
    requireThat(request && binding?.fingerprint === source, 'Email approval source or authority changed; open your current request', 409);
    return { n, request };
}

export function approvalEmailView(s: State, a: Actor, id: string, source: string) {
    const { n, request, decided } = approvalEmailSource(s, a, id, source);
    return { title: request.title, revision: request.revision, totalMinor: request.totalMinor, currency: request.currency,
        step: n.step, url: '/app?request=' + encodeURIComponent(request.id), decided };
}

export function approvalEmailDecision(s: State, a: Actor, id: string, source: string, input: Data) {
    const { n, request, decided } = approvalEmailSource(s, a, id, source);
    requireThat(!decided, 'Approval pool step already decided', 409);
    requireThat(input.confirm === true, 'Explicit confirmation required');
    // Only the three existing native decision verbs enter the ordinary command.
    requireThat(['approved', 'rejected', 'returned'].includes(input.decision), 'Choose approve, reject or return');
    return { id: request.id, revision: n.sourceRevision, approvalAttempt: n.approvalAttempt,
        chainStep: n.step, decision: input.decision, reason: input.reason };
}
