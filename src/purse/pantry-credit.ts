import type { Bindings } from '../auth.server';
import { pantryCall, type PantryCredential } from './pantry-client';
import type { pantryCreditPlan } from './supplier-credits';
import { requireThat, type Data } from './types';

type CreditPlan = ReturnType<typeof pantryCreditPlan>;

export const pantryCreditAccountEligible = (account: Data) => account.active && ['expense', 'asset'].includes(account.type)
    && !['bank', 'receivable', 'payable'].includes(account.subtype);

export async function readPantryCredit(env: Bindings, credential: PantryCredential, plan: CreditPlan) {
    const ref = new URLSearchParams({ vendorId: plan.vendorId, reference: plan.reference });
    const candidates = plan.existingCreditId ? null : await pantryCall(env, credential, '/vendor-credits?' + ref);
    requireThat(!candidates || (candidates.nextCursor === null && Array.isArray(candidates.vendorCredits)
        && candidates.vendorCredits.length <= 1 && candidates.vendorCredits.every((row: unknown) => row && typeof row === 'object')),
    'Ambiguous Pantry credit reference; reconcile before retrying', 409);
    const existingPath = plan.existingCreditId && '/vendor-credits/' + encodeURIComponent(plan.existingCreditId);
    const credit: Data | undefined = existingPath ? await pantryCall(env, credential, existingPath) : candidates?.vendorCredits[0];
    if (!credit) return null;
    const matched = matchCredit(credit, plan);
    requireThat(matched || existingPath, 'An existing Pantry credit has this reference but lacks the exact approved allocation', 409);
    return matched;
}

export async function writePantryCredit(env: Bindings, credential: PantryCredential, plan: CreditPlan) {
    const allocations = [{ targetId: plan.billId, amount: (plan.allocationMinor / 100).toFixed(2) }];
    const credit = plan.existingCreditId
        ? await pantryCall(env, credential, '/vendor-credits/' + encodeURIComponent(plan.existingCreditId) + '/allocations', {
            key: 'purse-credit-allocation:' + plan.application, body: { date: plan.allocationDate, allocations, post: true },
        })
        : await pantryCall(env, credential, '/vendor-credits', {
            key: 'purse-credit:' + plan.credit,
            body: { vendorId: plan.vendorId, date: plan.creditDate, reference: plan.reference, accountId: plan.accountId,
                amount: (plan.creditMinor / 100).toFixed(2), allocations, post: true },
        });
    const matched = matchCredit(credit, plan);
    requireThat(matched, 'Pantry did not return the exact approved credit allocation', 502);
    return matched;
}

function matchCredit(credit: Data, plan: CreditPlan) {
    requireThat(typeof credit.id === 'string' && credit.id && (!plan.existingCreditId || credit.id === plan.existingCreditId)
        && credit.vendor_id === plan.vendorId && credit.reference === plan.reference && credit.credit_date === plan.creditDate
        && credit.account_id === plan.accountId && credit.amount_cents === plan.creditMinor && !credit.write_off
        && Array.isArray(credit.allocations),
    'The Pantry credit differs from the reviewed memo or accounting mapping', 409);
    const targets = credit.allocations.filter((row: Data) => row?.target_id === plan.billId);
    if (!targets.length) return null;
    const [allocation] = targets;
    requireThat(targets.length === 1 && allocation.source_kind === 'credit' && allocation.source_id === credit.id
        && allocation.target_kind === 'bill' && allocation.amount_cents === plan.allocationMinor
        && allocation.allocation_date === plan.allocationDate && typeof allocation.id === 'string' && allocation.id
        && !allocation.voided_on && !allocation.voided_by,
    'The Pantry allocation differs from the approved bill and amount', 409);
    return { externalId: credit.id, externalAllocationId: allocation.id };
}
