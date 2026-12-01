import { canonicalJson, sha256 } from '../modules/import-kit/src/d1/index';
import { proposedSupplier, proposalChoices, mayReadProposal } from './supplier-proposals';
import { unrestrictedPermission } from './access-records';
import { duplicateReview } from './supplier-matching';
import { supplierDocuments } from './supplier-documents';
import { all, audit, can, get, put, requireThat, text, uid, type Actor, type Data, type State } from './types';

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
    return proposal.requester !== a.id && proposal.requesterEmail !== a.email;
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

export function proposalView(s: State, a: Actor, proposal: Data) {
    requireThat(mayReadProposal(s,a,proposal),'Proposal outside your scope',403);
    const { onboarding, onboardingInvitedAt, ...summary } = proposal;
    return {...summary, onboardingStatus: onboarding?.reviewedAt ? 'Reviewed' : onboarding ? 'Submitted for private review' : onboardingInvitedAt ? 'Invited' : undefined, reviewReason:proposal.review?s.get('supplierProposalReview:'+proposal.review)?.value.reason:undefined, statusSince:proposal.review?s.get('supplierProposalReview:'+proposal.review)?.value.at:proposal.at, basis:reviewBasis(s,proposal), holder:proposal.status==='pending'?'Native owner review':'Review complete',
        mayReject:a.owner && proposal.requester!==a.id && proposal.requesterEmail!==a.email && !proposal.erasure && proposal.status==='pending',
        activationHold: onboarding ? 'Vendor approval and bank verification are required before activation.' : 'Onboarding and verified-bank prerequisites remain unproved. Activation is unavailable.'};
}
export function supplierReview(s: State, a: Actor, op: string, b: Data): Data | undefined {
    if(op==='supplier-onboarding-review')return reviewOnboarding(s,a,b);
    if(op==='supplier-proposal-choices')return proposalChoices(s,a,b);
    if(op==='supplier-propose')return proposalView(s,a,get(s,'supplierProposal',proposedSupplier(s,a,b,'standalone')));
    if(op!=='supplier-proposal-reject')return;
    can(s,a,'owner');
    const proposal = get(s,'supplierProposal',b.id), value=get(s,'supplier',proposal.supplier);
    requireThat(proposal.requester!==a.id && proposal.requesterEmail!==a.email,'The proposer cannot decide their own supplier review',403);
    requireThat(proposal.status==='pending' && !proposal.erasure && value.status==='proposed' && !value.mergedInto,'Proposal is no longer pending review',409);
    requireThat(b.version===(proposal.version??1) && b.basis===reviewBasis(s,proposal),'Supplier review changed; reload and review again',409);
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
    audit(s,a,op,proposal.id,{review,reason,decision:'rejected'});
    return proposalView(s,a,get(s,'supplierProposal',proposal.id));
}
