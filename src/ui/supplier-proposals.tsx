import { useRef, useState } from 'react';
import { SupplierOnboarding } from './supplier-onboarding';
import { call, Details, Field, Form, when, type D } from './shared';

export function ProposalMatches({review,onChoose}:{review:D;onChoose:(id:string)=>void}) {
    return <div className="wide" aria-label="Existing supplier choices">
        {review.matches.length===0&&!review.needsAdministrator&&<p>No possible existing supplier found.</p>}
        {review.needsAdministrator&&<p>A possible match requires native owner review. Private supplier details are not shown.</p>}
        {review.matches.map((match:D)=><p key={match.id}>{match.name} · {match.status}
            {match.selectable ? <> · <button type="button" onClick={()=>onChoose(match.id)}>Use existing supplier</button></> : <> · Cannot select this supplier</>}
        </p>)}
    </div>;
}
export function SupplierProposals({data,actor,mutate,reload,onChoose}:{data:D;actor:D;mutate:(op:string,b:D)=>Promise<any>;reload:()=>Promise<void>;onChoose:(id:string)=>void}) {
    const checkedVersion=useRef(0);
    const [review,setReview]=useState<D>(),[input,setInput]=useState<D>(),[chosen,setChosen]=useState('');
    const policy = data.supplierApprovalPolicy;
    return <section className="panel" aria-label="Supplier proposals"><h3>Supplier proposals</h3>
        {policy && <Details label="Configure vendor approval chain">
            <Form key={policy.version} label="Save vendor approval chain" initial={{version:policy.version}} onSubmit={b=>mutate('supplier-approval-policy',{
                version:b.version, reviewers:b.reviewers.split(/\r?\n/).map((email:string)=>email.trim()).filter(Boolean), consent:b.consent==='on',
            })}>
                <Field label="Reviewer emails in order" name="reviewers" type="textarea" defaultValue={policy.reviewers.join('\n')} required={false}/>
                <p className="wide">Enter one email per line, starting with the first reviewer. Changes apply to new proposals. Leave blank to use the default supplier review.</p>
                <label className="wide"><input type="checkbox" name="consent" required/> I confirm this reviewer order for new proposals</label>
            </Form>
        </Details>}
        {actor.permissions.includes('request.create')&&<Details label="Propose a supplier without a request">
            <div onChange={()=>{checkedVersion.current++;setReview(undefined);setInput(undefined);setChosen('');}}><Form label="Check existing suppliers" onSubmit={async b=>{const version=checkedVersion.current,choices=await call('command/supplier-proposal-choices',b);if(version!==checkedVersion.current)return;setReview(choices);setInput(b);setChosen('');}}>
                <Field label="Proposed supplier name" name="name"/><Field label="Proposed contact name" name="contactName" required={false}/>
                <Field label="Proposed contact email" name="contactEmail" type="email"/><Field label="Proposed website" name="website" required={false}/>
                <Field label="Proposed phone" name="phone" required={false}/><Field label="Why this supplier" name="reason"/>
            </Form></div>
            {review&&<ProposalMatches review={review} onChoose={id=>{setChosen('Existing supplier selected. No proposal was created.');setInput(undefined);onChoose(id);}}/>}
            {chosen&&<p role="status">{chosen}</p>}
            {review&&input&&review.matches.length===0&&!review.needsAdministrator&&<Form label="Send supplier proposal" onSubmit={async b=>{await mutate('supplier-propose',{...input,consent:b.consent==='on'});setReview(undefined);setInput(undefined);}}>
                <label className="wide"><input type="checkbox" name="consent" required/> I confirm this supplier should be reviewed</label>
            </Form>}
        </Details>}
        {(data.supplierProposal??[]).map((proposal:D)=><section key={proposal.id} aria-label={'Supplier review '+proposal.name}>
            <h4>{proposal.name}</h4><SupplierReviewStatus review={proposal}/>
            {proposal.onboardingStatus&&<p>Onboarding · {proposal.onboardingStatus}</p>}
            <p>Needed because: {proposal.reason}</p>
            {proposal.contactEmail && <p>Proposed contact: {proposal.contactName} · {proposal.contactEmail}</p>}
            {proposal.reviewReason&&<p>Rejection reason: {proposal.reviewReason}</p>}
            {proposal.mayApprove&&<Form key={'approve-'+proposal.version} label="Approve vendor step" initial={{id:proposal.id,version:proposal.version,basis:proposal.basis}} onSubmit={b=>mutate('supplier-proposal-approve',b)}>
                <Field label="Approval reason" name="reason"/>
            </Form>}
            {proposal.mayReject&&<Form key={'reject-'+proposal.version} label="Reject supplier proposal" initial={{id:proposal.id,version:proposal.version??1,basis:proposal.basis}} onSubmit={b=>mutate('supplier-proposal-reject',b)}>
                <Field label="Rejection reason" name="reason"/>
                <p>Return wholly unissued requests with this reason and release their outstanding reservations.</p>
            </Form>}
        </section>)}
        {!(data.supplierProposal??[]).length&&<p>No supplier proposals in your scope.</p>}
        {data.supplierOnboarding?.length > 0 && <section aria-label="Supplier onboarding">
            <h3>Supplier onboarding</h3>
            {data.supplierOnboarding.map((entry:D) => <SupplierOnboarding key={entry.id} entry={entry} mutate={mutate} reload={reload}/>)}
        </section>}
    </section>;
}
const reviewStatuses: Record<string, string> = {
    vendor_approval: 'in vendor approval', awaiting_activation: 'awaiting activation', pending_review: 'pending OFAC compliance review',
};
function SupplierReviewStatus({review}:{review:D}) {
    return <>
        <p>Status: {reviewStatuses[review.status] ?? review.status} · {review.holder} · Since {when(review.at)}</p>
        {review.steps && <ol aria-label="Vendor approval chain">{review.steps.map((step:D)=><li key={step.reviewer}>{step.reviewer} · {step.status}</li>)}</ol>}
        {review.activationHold && <p>{review.activationHold}</p>}
    </>;
}
export function RequestSupplierReview({request}:{request:D}) {
    const review=request.supplierReview;
    return review ? <section className="panel" aria-label="Pending supplier review"><h4>Supplier review</h4>
        <SupplierReviewStatus review={review}/>
        {review.status==='rejected' ? <p>The outstanding reservation was released. A replacement supplier needs a revised draft and fresh purchase approval.</p>
            : ['active','preferred'].includes(review.status) ? <p>A buyer can convert this request once it has purchase approval.</p>
            : <p>Purchase approval reserves the request amount. Purchasing waits for supplier activation.</p>}
        {review.reason&&<p>Rejection reason: {review.reason}. Select another active supplier in a revised draft and submit for fresh purchase approval.</p>}
    </section> : null;
}
