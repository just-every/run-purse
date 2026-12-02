import { requireReviews } from './cross-team-reviews';
import { chainApproval } from './approval-chain';
import { currentScimAssignment, scimAssignmentAllows } from './scim-approvals';
import { all, allowed, get, requireThat, type Data, type State } from './types';
import { policies } from './requests';
import { validateAbsenceDecision } from './approval-absence';
/** Issuance is a fresh check against current business policy and capability. */
export function currentDecision(s: State, r: Data) { requireReviews(s,r); if(r.approvalRoute) return chainApproval(s,r); const policy = policies(s, r).find(p => p.id === r.policy); requireThat(policy, 'Approval policy changed', 409); const decision = all(s, 'decision').find(d => d.request === r.id && d.revision === r.revision && d.decision === 'approved'); requireThat(decision, 'Approval decision missing', 409); requireThat(decision.policyVersion === s.get('policy:' + policy.id)?.revision, 'Approval policy changed; renew authority', 409); if (!decision.owner) {
    requireThat(allowed(s, { id: decision.actor, email: decision.email, owner: false, dev: false, session: '', version: decision.operatorVersion }, 'request.approve', r), 'Approver capability or scope revoked', 409);
} if (decision.scimTransfer) {
    const assignment = currentScimAssignment(s, r);
    requireThat(assignment?.id === decision.scimTransfer && scimAssignmentAllows(s, {id: decision.actor, email: decision.email, owner: decision.owner === true, dev: false, session: '', version: decision.operatorVersion}, r), 'Approval transfer changed or recipient authority ended; renew approval', 409);
} else if (decision.outOfOffice) {
    requireThat(!currentScimAssignment(s, r), 'Approval transfer changed; renew approval', 409);
    validateAbsenceDecision(s, r, { email: policy.approver }, decision);
} else if (decision.delegation) {
    const d = get(s, 'delegation', decision.delegation);
    requireThat(d.active && d.from === policy.approver && d.delegate === decision.email && Date.parse(d.expires) > Date.now(), 'Delegation expired or revoked; renew authority', 409);
}
else
    requireThat(decision.email === policy.approver, 'Designated approver changed; renew authority', 409); return decision; }
