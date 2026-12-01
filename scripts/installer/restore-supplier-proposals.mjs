/** Review records restore as history; no decision restores activation authority. */
export function validateSupplierProposals(all,get,check) {
    for(const proposal of all('supplierProposal')) {
        const supplier=get('supplier',proposal.supplier);
        const guidedStatus = proposal.source !== 'standalone' && proposal.status === 'pending' && ['active','preferred','pending_review','blocked'].includes(supplier.status);
        check(proposal.id===supplier.id&&['pending','rejected'].includes(proposal.status)&&(['proposed','rejected'].includes(supplier.status)||guidedStatus),'supplier_proposal_status');
        check(Number.isSafeInteger(proposal.version??1)&&(proposal.version??1)>0&&typeof proposal.requesterEmail==='string'&&Number.isFinite(Date.parse(proposal.at)),'supplier_proposal');
        if(proposal.onboardingInvitedAt!==undefined)check(Number.isFinite(Date.parse(proposal.onboardingInvitedAt)),'supplier_onboarding_invite');
        if(proposal.onboarding) {
            const entry=proposal.onboarding;
            check(Number.isFinite(Date.parse(entry.submittedAt))&&Number.isFinite(Date.parse(proposal.onboardingInvitedAt))
                &&Date.parse(proposal.onboardingInvitedAt)<=Date.parse(entry.submittedAt)&&entry.w9!==entry.insurance
                &&Array.isArray(entry.business?.contacts)&&entry.business.contacts.length===1&&typeof entry.business.contacts[0]?.email==='string'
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
                    check(doc.supplier===supplier.id&&initial.type===type&&initial.attachment===attachment,'supplier_onboarding_review_original');
                }
            }
        }
        if(proposal.status==='rejected')check(get('supplierProposalReview',proposal.review).proposal===proposal.id&&supplier.status==='rejected','supplier_proposal_rejection');
        else check(!proposal.review&&(supplier.status==='proposed'||guidedStatus),'supplier_proposal_pending');
    }
    for(const review of all('supplierProposalReview')) {
        const proposal=get('supplierProposal',review.proposal);
        check(review.supplier===proposal.supplier&&proposal.review===review.id&&review.decision==='rejected'&&typeof review.reason==='string'&&review.reason.trim()&&typeof review.actor==='string'&&Number.isInteger(review.operatorVersion)&&Number.isFinite(Date.parse(review.at)),'supplier_proposal_review');
        check(Array.isArray(review.requests)&&Array.isArray(review.releases)&&new Set(review.releases).size===review.releases.length,'supplier_proposal_sources');
        for(const source of review.requests)check(get('revision',source.id+':'+source.revision).supplier===review.supplier,'supplier_proposal_request');
        for(const id of review.releases) {
            const event=get('commitment',id);
            check(event.review===review.id&&event.kind==='supplier-rejection-release'&&event.amountMinor<0&&review.requests.some(r=>r.id===event.request&&r.revision===event.revision),'supplier_proposal_release');
        }
        check(all('audit').some(event=>event.action==='supplier-proposal-reject'&&event.review===review.id),'supplier_proposal_review_audit');
    }
}
