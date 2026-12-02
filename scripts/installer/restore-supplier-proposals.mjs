/** Review records restore as history; no decision restores activation authority. */
export function validateSupplierProposals(all,get,check) {
    const validReviewers = reviewers => Array.isArray(reviewers) && reviewers.length <= 20
        && reviewers.every(reviewer => typeof reviewer?.operator === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(reviewer.email))
        && new Set(reviewers.map(reviewer => reviewer.email)).size === reviewers.length
        && new Set(reviewers.map(reviewer => reviewer.operator)).size === reviewers.length;
    const events = all('audit');
    const policy = all('supplierApprovalPolicy')[0];
    if (policy) check(policy.id === 'main' && Number.isSafeInteger(policy.version) && policy.version > 0 && validReviewers(policy.reviewers),
        'supplier_approval_policy');
    for(const proposal of all('supplierProposal')) {
        const supplier=get('supplier',proposal.supplier);
        const route = proposal.vendorRoute;
        if (route) {
            check(validReviewers(route.reviewers) && route.reviewers.length > 0 && Array.isArray(route.approvals)
                && route.approvals.length <= route.reviewers.length && new Set(route.approvals).size === route.approvals.length
                && Number.isSafeInteger(route.policyVersion) && route.policyVersion > 0 && route.policyVersion <= policy?.version
                && route.reviewers.every(reviewer => reviewer.operator !== proposal.requester && reviewer.email !== proposal.requesterEmail)
                && proposal.version === 1 + route.approvals.length + (proposal.status === 'rejected' ? 1 : 0), 'supplier_vendor_route');
            for (const [step, id] of route.approvals.entries()) {
                const review = get('supplierProposalReview', id);
                check(review.proposal === proposal.id && review.decision === 'approved' && review.step === step, 'supplier_vendor_route_review');
            }
        }
        const guidedStatus = proposal.source !== 'standalone' && proposal.status === 'pending'
            && (!route || route.approvals.length === route.reviewers.length)
            && ['active','preferred','pending_review','blocked',...(route ? ['merged'] : [])].includes(supplier.status);
        check(proposal.id===supplier.id&&['pending','rejected'].includes(proposal.status)&&(['proposed','rejected'].includes(supplier.status)||guidedStatus),'supplier_proposal_status');
        check(Number.isSafeInteger(proposal.version??1)&&(proposal.version??1)>0&&typeof proposal.requesterEmail==='string'&&Number.isFinite(Date.parse(proposal.at)),'supplier_proposal');
        if(proposal.onboardingInvitedAt!==undefined)check(Number.isFinite(Date.parse(proposal.onboardingInvitedAt)),'supplier_onboarding_invite');
        if(proposal.onboarding) {
            const entry=proposal.onboarding;
            const business=entry.business;
            check(business && ['name','dba','entityType','address','phone','remitTo','postalState','paymentTerms']
                .every(field=>typeof business[field]==='string') && ['name','entityType','address'].every(field=>business[field].trim())
                && Array.isArray(business.contacts) && business.contacts.length===1
                && ['name','email'].every(field=>typeof business.contacts[0]?.[field]==='string' && business.contacts[0][field].trim()),'supplier_onboarding_business');
            check(Number.isFinite(Date.parse(entry.submittedAt))&&Number.isFinite(Date.parse(proposal.onboardingInvitedAt))
                &&Date.parse(proposal.onboardingInvitedAt)<=Date.parse(entry.submittedAt)&&entry.w9!==entry.insurance
                &&typeof entry.insuranceExpiry==='string'&&Number.isFinite(Date.parse(entry.insuranceExpiry))
                &&['proposed','rejected'].includes(supplier.status),'supplier_onboarding');
            for(const id of [entry.w9,entry.insurance]) {
                const file=get('attachment',id);
                check(file.record===supplier.id&&file.kind==='supplier'&&file.privateSupplierDocument===true&&file.onboardingEvidence===true,'supplier_onboarding_original');
            }
            if(entry.reviewedAt) {
                check(Number.isFinite(Date.parse(entry.reviewedAt))&&Date.parse(entry.reviewedAt)>=Date.parse(entry.submittedAt)
                    &&typeof entry.reviewedBy==='string'&&typeof entry.reason==='string','supplier_onboarding_review');
                for(const [type,id,attachment] of [['w9',entry.w9Document,entry.w9],['insurance',entry.insuranceDocument,entry.insurance]]) {
                    const doc=get('supplierDocument',id);
                    const initial=doc.history?.[0]??doc;
                    check(doc.supplier===supplier.id&&initial.type===type&&initial.attachment===attachment
                        &&[doc,...(doc.history??[])].every(version=>version.onboardingEvidence===true),'supplier_onboarding_review_original');
                }
            }
        }
        if(proposal.status==='rejected')check(get('supplierProposalReview',proposal.review).proposal===proposal.id&&supplier.status==='rejected','supplier_proposal_rejection');
        else check(!proposal.review&&(supplier.status==='proposed'||guidedStatus),'supplier_proposal_pending');
    }
    for(const review of all('supplierProposalReview')) {
        const proposal=get('supplierProposal',review.proposal);
        const route = proposal.vendorRoute;
        check(review.supplier===proposal.supplier&&typeof review.reason==='string'&&review.reason.trim()&&typeof review.actor==='string'&&Number.isInteger(review.operatorVersion)&&Number.isFinite(Date.parse(review.at)),'supplier_proposal_review');
        if (review.decision === 'approved') {
            check(route && route.approvals[review.step] === review.id && route.reviewers[review.step]?.operator === review.actor
                && review.proposalVersion === review.step + 1, 'supplier_vendor_approval');
            check(events.some(event => event.action === 'supplier-proposal-approve' && event.review === review.id
                && event.record === proposal.id && event.actor === review.actor && event.step === review.step), 'supplier_vendor_approval_audit');
            continue;
        }
        check(proposal.review===review.id&&review.decision==='rejected'&&(!route || route.reviewers[route.approvals.length]?.operator===review.actor),'supplier_proposal_rejection');
        check(Array.isArray(review.requests)&&Array.isArray(review.releases)&&new Set(review.releases).size===review.releases.length,'supplier_proposal_sources');
        for(const source of review.requests)check(get('revision',source.id+':'+source.revision).supplier===review.supplier,'supplier_proposal_request');
        for(const id of review.releases) {
            const event=get('commitment',id);
            check(event.review===review.id&&event.kind==='supplier-rejection-release'&&event.amountMinor<0&&review.requests.some(r=>r.id===event.request&&r.revision===event.revision),'supplier_proposal_release');
        }
        check(events.some(event=>event.action==='supplier-proposal-reject'&&event.review===review.id),'supplier_proposal_review_audit');
    }
}
