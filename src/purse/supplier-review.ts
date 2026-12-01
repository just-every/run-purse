import { canonicalJson, sha256 } from '../modules/import-kit/src/d1/index';
import { unrestrictedPermission } from './access-records';
import { nativeActor, nativeOperators } from './scim-storage';
import { screenSupplier, type ScreeningList } from './screening';
import { proposedSupplier, proposalChoices, mayReadProposal, requireProposalDuplicatesClear } from './supplier-proposals';
import { duplicateReview } from './supplier-matching';
import { supplierDocuments } from './supplier-documents';
import { all, audit, can, get, put, requireThat, text, uid, type Actor, type Data, type State } from './types';

const policyId = 'supplierApprovalPolicy:main';
const proposer = (a: Actor, proposal: Data) => proposal.requester === a.id || proposal.requesterEmail.toLowerCase() === a.email.toLowerCase();
const activeStep = (proposal: Data) => proposal.vendorRoute?.reviewers[proposal.vendorRoute.approvals.length];
const reviewRecord = (s: State, id: string | undefined) => id ? s.get('supplierProposalReview:' + id)?.value : undefined;
const reviewerAuthority = (s: State, a: Actor) => !a.agent && ['request.approve', 'procurement.manage', 'payable.approve']
    .some(permission => unrestrictedPermission(s, a, permission));
const assigned = (a: Actor, reviewer: Data | undefined) => reviewer?.operator === a.id && reviewer.email === a.email.toLowerCase();

export function vendorApprovalPolicyView(s: State, a: Actor) {
    if (!a.owner) return;
    const policy = s.get(policyId)?.value;
    return { version: policy?.version ?? 0, reviewers: (policy?.reviewers ?? []).map((reviewer: Data) => reviewer.email) };
}

async function configureVendorApproval(s: State, a: Actor, b: Data, db?: D1Database) {
    can(s, a, 'owner');
    requireThat(!a.agent, 'A native owner session must configure vendor approval', 403);
    const version = s.get(policyId)?.value.version ?? 0;
    requireThat(b.version === version, 'Vendor approval settings changed; reload', 409);
    requireThat(b.consent === true, 'Confirm changing vendor approval settings');
    requireThat(Array.isArray(b.reviewers) && b.reviewers.length <= 20, 'Use up to 20 sequential vendor reviewers');
    const emails: string[] = b.reviewers.map((email: unknown) => text(email, 'Reviewer email', 254).toLowerCase());
    requireThat(new Set(emails).size === emails.length, 'Each vendor reviewer must be different');
    requireThat(db, 'Native reviewer directory is unavailable', 503);
    const operators = await nativeOperators(db);
    const reviewers = emails.map(email => {
        const operator = operators.find(candidate => candidate.status === 'active' && candidate.email.toLowerCase() === email);
        requireThat(operator && reviewerAuthority(s, nativeActor(operator)),
            'Choose active native reviewers with unrestricted purchasing, purchase approval or payable approval permission');
        return { operator: operator.id, email };
    });
    put(s, 'supplierApprovalPolicy', 'main', { version: version + 1, reviewers });
    audit(s, a, 'supplier-approval-policy', 'main', { version: version + 1, reviewers: emails, consent: true });
    return vendorApprovalPolicyView(s, a);
}

function affectedRequests(s: State, id: string) {
    return all(s,'request').filter(r=>r.supplier===id);
}
/** Bind the supplier, every affected request and exact ledger events, including changes after approval. */
function reviewBasis(s: State, proposal: Data, matches?: string) {
    const requests = affectedRequests(s,proposal.id), ids = new Set(requests.map(r=>r.id));
    const evidence = new Set([proposal.onboarding?.w9, proposal.onboarding?.insurance]);
    const rows = [...s.values()].filter(row=>
        row.kind==='attachment' && evidence.has(row.id) ||
        row.kind==='supplierProposal' && row.id===proposal.id || row.kind==='supplier' && row.id===proposal.id ||
        ['request','order','commitment','decision'].includes(row.kind) && (ids.has(row.id) || ids.has(row.value.request)));
    const revisions = rows.sort((a,b)=>(a.kind+':'+a.id).localeCompare(b.kind+':'+b.id)).map(row=>[row.kind,row.id,row.revision]);
    return sha256(canonicalJson(matches ? { revisions, matches } : revisions));
}
export function mayReviewOnboarding(s: State, a: Actor) {
    return !a.agent && unrestrictedPermission(s, a, 'procurement.manage');
}

export function onboardingCandidate(proposal: Data, supplier: Data) {
    return proposal.status === 'pending' && !proposal.erasure && supplier.status === 'proposed' && !supplier.mergedInto;
}

function independentReviewer(a: Actor, proposal: Data) {
    return !proposer(a, proposal);
}

function onboardingDuplicateReview(s: State, supplier: Data, onboarding: Data) {
    return duplicateReview(s, { ...onboarding.business, id: supplier.id, matching: supplier.matching });
}

function onboardingView(s: State, a: Actor, proposal: Data) {
    const supplier = get(s, 'supplier', proposal.supplier);
    const { onboarding } = proposal;
    const pending = onboardingCandidate(proposal, supplier);
    const duplicates = onboarding && !proposal.erasure ? onboardingDuplicateReview(s, supplier, onboarding) : undefined;
    return { id: proposal.id, name: proposal.name, invitedAt: proposal.onboardingInvitedAt, status: proposal.status,
        onboarding: proposal.erasure ? undefined : onboarding, possibleMatches: duplicates?.matches ?? [],
        version: proposal.version ?? 1, basis: reviewBasis(s, proposal, duplicates?.fingerprint),
        mayInvite: pending && !onboarding && !supplier.protectedOnFile?.tin, mayReview: pending && Boolean(onboarding && !onboarding.reviewedAt) && independentReviewer(a, proposal) };
}

export function visibleSupplierOnboarding(s: State, a: Actor) {
    return mayReviewOnboarding(s, a) ? all(s, 'supplierProposal')
        .filter(p => p.onboardingInvitedAt || onboardingCandidate(p, get(s, 'supplier', p.supplier)))
        .map(p => onboardingView(s, a, p)) : [];
}

function reviewOnboarding(s: State, a: Actor, b: Data) {
    requireThat(mayReviewOnboarding(s, a), 'Unrestricted procurement permission required', 403);
    const proposal = get(s, 'supplierProposal', text(b.id, 'Supplier proposal', 200));
    const supplier = get(s, 'supplier', proposal.supplier), { onboarding } = proposal;
    requireThat(independentReviewer(a, proposal), 'The proposer cannot review their own onboarding', 403);
    requireThat(onboardingCandidate(proposal, supplier) && onboarding && !onboarding.reviewedAt, 'Onboarding is no longer pending review', 409);
    const duplicates = onboardingDuplicateReview(s, supplier, onboarding);
    requireThat(b.version === (proposal.version ?? 1) && b.basis === reviewBasis(s, proposal, duplicates.fingerprint), 'Supplier review changed; reload and review again', 409);
    requireThat(b.confirm === true, 'Confirm you reviewed the signed W-9 and certificate of insurance');
    requireThat([onboarding.w9, onboarding.insurance].every(id => !get(s, 'attachment', id).erasure),
        'Onboarding evidence was withdrawn', 409);
    const reason = text(b.reason, 'Review reason');
    const insurance = supplierDocuments(s, a, 'supplier-document', { supplier: supplier.id, version: 0, type: 'insurance',
        attachment: onboarding.insurance, expires: b.insuranceExpiry, required: true, reminderDays: [] }, true)!;
    const w9 = supplierDocuments(s, a, 'supplier-document', { supplier: supplier.id, version: 0, type: 'w9',
        attachment: onboarding.w9, expires: '', required: false, reminderDays: [] }, true)!;
    put(s, 'supplierProposal', proposal.id, { ...proposal, version: (proposal.version ?? 1) + 1,
        onboarding: { ...onboarding, reviewedAt: new Date().toISOString(), reviewedBy: a.id, reason,
            insuranceDocument: insurance.id, w9Document: w9.id } });
    audit(s, a, 'supplier-onboarding-review', proposal.id, { w9: w9.id, insurance: insurance.id });
    return onboardingView(s, a, get(s, 'supplierProposal', proposal.id));
}

export function mayViewSupplierReview(s: State, a: Actor, proposal: Data) {
    return mayReadProposal(s, a, proposal) || !proposal.erasure && reviewerAuthority(s, a)
        && proposal.vendorRoute?.reviewers.some((reviewer: Data) => assigned(a, reviewer));
}
export function requestSupplierReview(s: State, proposal: Data) {
    const value = get(s, 'supplier', proposal.supplier);
    const route = proposal.vendorRoute, step = activeStep(proposal);
    const rejection = reviewRecord(s, proposal.review), lastApproval = reviewRecord(s, route?.approvals.at(-1));
    let status = value.status;
    if (status === 'proposed') status = !route ? 'pending' : step ? 'vendor_approval' : 'awaiting_activation';
    const holder = rejection ? 'Review complete'
        : proposal.erasure ? 'Review unavailable'
        : step ? step.email.endsWith('@erased.invalid') ? 'Reviewer unavailable' : step.email
        : status === 'pending_review' ? 'Native owner compliance review'
        : status === 'pending' ? 'Native owner review'
        : 'Review complete';
    // A completed standalone route still waits for its separate activation prerequisites.
    const clearedAt = status === 'active' ? value.screenings?.at(-1)?.review?.at : undefined;
    return { status, holder, at: rejection?.at ?? clearedAt ?? lastApproval?.at ?? proposal.at, reason: rejection?.reason,
        steps: !proposal.erasure && route?.reviewers.map((reviewer: Data, index: number) => ({
            reviewer: reviewer.email, status: index < route.approvals.length ? 'approved'
                : index === route.approvals.length ? rejection ? 'rejected' : 'current' : 'waiting',
        })),
        activationHold: (proposal.source === 'standalone' || proposal.onboardingInvitedAt || proposal.onboarding) && status !== 'rejected'
            ? 'Activation requires supplier onboarding and verified-bank evidence.' : undefined };
}
export function proposalView(s: State, a: Actor, proposal: Data) {
    requireThat(mayViewSupplierReview(s, a, proposal), 'Proposal outside your scope', 403);
    const { vendorRoute, onboarding, onboardingInvitedAt, ...privateProposal } = proposal;
    const review = requestSupplierReview(s, proposal), pending = proposal.status === 'pending' && !proposal.erasure
        && s.get('supplier:' + proposal.supplier)?.value.status === 'proposed';
    const assignedReviewer = Boolean(!proposal.erasure && reviewerAuthority(s, a)
        && vendorRoute?.reviewers.some((reviewer: Data) => assigned(a, reviewer)));
    const mayDecide = pending && !a.agent && !proposer(a, proposal)
        && (vendorRoute ? assignedReviewer && assigned(a, activeStep(proposal)) : a.owner);
    const details = mayReadProposal(s, a, proposal) ? privateProposal
        : { id: proposal.id, supplier: proposal.supplier, name: proposal.name, reason: proposal.reason, version: proposal.version };
    const onboardingStatus = onboarding?.reviewedAt ? 'Reviewed' : onboarding ? 'Submitted for private review' : onboardingInvitedAt ? 'Invited' : undefined;
    return { ...details, ...review, onboardingStatus, reason: proposal.reason, reviewReason: review.reason, statusSince: review.at,
        basis: reviewBasis(s, proposal), assignedReviewer, mayApprove: Boolean(mayDecide && vendorRoute), mayReject: Boolean(mayDecide) };
}
export async function supplierReview(s: State, a: Actor, op: string, b: Data, db?: D1Database, list?: ScreeningList): Promise<Data | undefined> {
    if (op==='supplier-approval-policy') return configureVendorApproval(s,a,b,db);
    if (op==='supplier-onboarding-review') return reviewOnboarding(s,a,b);
    if(op==='supplier-proposal-choices')return proposalChoices(s,a,b);
    if(op==='supplier-propose')return proposalView(s,a,get(s,'supplierProposal',proposedSupplier(s,a,b,'standalone')));
    if(op!=='supplier-proposal-reject' && op!=='supplier-proposal-approve')return;
    const proposal = get(s,'supplierProposal',b.id), value=get(s,'supplier',proposal.supplier);
    requireThat(!a.agent && !proposer(a, proposal), 'The proposer cannot decide their own supplier review', 403);
    const route = proposal.vendorRoute;
    if (route) {
        requireThat(reviewerAuthority(s, a) && route.reviewers.some((reviewer: Data) => assigned(a, reviewer)),
            'Supplier review is outside your assignment', 403);
    } else can(s,a,'owner');
    requireThat(proposal.status==='pending' && !proposal.erasure && value.status==='proposed' && !value.mergedInto,'Proposal is no longer pending review',409);
    requireThat(b.version===(proposal.version??1) && b.basis===reviewBasis(s,proposal),'Supplier review changed; reload and review again',409);
    if (route) requireThat(assigned(a, activeStep(proposal)), 'Only the current vendor reviewer may decide this step', 409);
    if (op === 'supplier-proposal-approve') {
        requireThat(route, 'This proposal has no configured vendor approval chain', 409);
        return approveProposal(s, a, proposal, value, b, list);
    }
    return rejectProposal(s, a, proposal, value, b);
}

async function approveProposal(s: State, a: Actor, proposal: Data, value: Data, b: Data, list?: ScreeningList) {
    const { vendorRoute: route } = proposal;
    const reason = text(b.reason, 'Approval reason'), id = uid(), step = route.approvals.length;
    const final = step === route.reviewers.length - 1;
    let screening;
    if (final && proposal.source === 'guided-intake' && !proposal.onboardingInvitedAt && !proposal.onboarding) {
        requireProposalDuplicatesClear(s, proposal);
        screening = await screenSupplier(proposal.name, proposal.address, list);
    }
    const at = new Date().toISOString();
    put(s, 'supplierProposalReview', id, { proposal: proposal.id, supplier: proposal.supplier, decision: 'approved', step,
        actor: a.id, operatorVersion: a.version, reason, at, basis: b.basis, proposalVersion: proposal.version });
    put(s, 'supplierProposal', proposal.id, { ...proposal, version: proposal.version + 1,
        vendorRoute: { ...route, approvals: [...route.approvals, id] } });
    if (screening) {
        put(s, 'supplier', value.id, { ...value, address: proposal.address, status: screening.status === 'clear' ? 'active' : 'pending_review',
            requestedStatus: 'active', reason: 'Vendor approval complete', screenings: [...value.screenings, screening],
            vendorActivationPending: screening.status === 'pending_review' });
        audit(s, a, 'supplier-proposal-screened', proposal.id, { screening: screening.id, status: screening.status });
    }
    audit(s, a, 'supplier-proposal-approve', proposal.id, { review: id, reason, step });
    return proposalView(s, a, get(s, 'supplierProposal', proposal.id));
}

function rejectProposal(s: State, a: Actor, proposal: Data, value: Data, b: Data) {
    const reason=text(b.reason,'Rejection reason'), requests=affectedRequests(s,proposal.id);
    requireThat(requests.every(r=>!r.imported && !r.adoption && !r.amends &&
        !all(s,'order').some(o=>o.request===r.id && (o.issuedAt || o.imported || o.adoption || !['prepared','superseded'].includes(o.status)))),
        'Only wholly unissued native requests may be returned by supplier rejection',409);
    const at=new Date().toISOString(), review=uid(), releases:string[]=[];
    for(const request of requests) {
        // Reverse outstanding recorded allocations; current policies cannot redirect old reservations.
        const groups=new Map<string,Data>();
        for(const event of all(s,'commitment').filter(e=>e.request===request.id)) {
            const key=event.policy+':'+event.currency;
            const group=groups.get(key)??{policy:event.policy,currency:event.currency,amountMinor:0,shares:new Map<string,number>()};
            group.amountMinor+=event.amountMinor;
            for(const share of event.budgetAllocations??[{policy:event.policy,amountMinor:event.amountMinor}])
                group.shares.set(share.policy,(group.shares.get(share.policy)??0)+share.amountMinor);
            groups.set(key,group);
        }
        for(const group of groups.values()) {
            requireThat(Number.isSafeInteger(group.amountMinor) && group.amountMinor>=0,'Reservation evidence is inconsistent',409);
            requireThat([...group.shares.values()].every(n=>Number.isSafeInteger(n)&&Number(n)>=0),'Reservation allocations are inconsistent',409);
            if(!group.amountMinor)continue;
            const id=uid();releases.push(id);
            put(s,'commitment',id,{request:request.id,revision:request.revision,policy:group.policy,currency:group.currency,
                amountMinor:-group.amountMinor,budgetAllocations:[...group.shares].map(([policy,amountMinor])=>({policy,amountMinor:-Number(amountMinor)})),
                kind:'supplier-rejection-release',review,actor:a.id,at});
        }
        put(s,'request',request.id,{...request,status:'returned',supplierRejection:{review,reason,at}});
        for(const order of all(s,'order').filter(o=>o.request===request.id&&o.status==='prepared'))put(s,'order',order.id,{...order,status:'superseded'});
        audit(s,a,'supplier-rejection-return',request.id,{review,reason,revision:request.revision});
    }
    const decision={id:review,proposal:proposal.id,supplier:proposal.supplier,decision:'rejected',reason,actor:a.id,operatorVersion:a.version,at,
        basis:b.basis,proposalVersion:proposal.version??1,requests:requests.map(r=>({id:r.id,revision:r.revision})),releases};
    put(s,'supplierProposalReview',review,decision);
    put(s,'supplierProposal',proposal.id,{...proposal,status:'rejected',version:(proposal.version??1)+1,review});
    put(s,'supplier',value.id,{...value,status:'rejected',requestedStatus:'rejected',reason});
    audit(s,a,'supplier-proposal-reject',proposal.id,{review,reason,decision:'rejected'});
    return proposalView(s,a,get(s,'supplierProposal',proposal.id));
}
