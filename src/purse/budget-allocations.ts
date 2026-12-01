import { hasSupplierGroups, supplierLineExposure } from './po-supplier-groups';
import { budgetCoding, budgetScopeMatches, selectBudgetPolicy } from './budget-dimensions';
import { coveringPolicies } from './policy-match';
import { all, Fault, requireThat, type Data, type State } from './types';

/** Half-up shares; the first allocation receives the remainder cent. */
export function budgetApportion(amount: number, weights: number[]) {
    if (!weights.length) return [];
    const total = weights.reduce((sum, value) => sum + value, 0);
    if (!total) return weights.map((_, index) => index ? 0 : amount);
    const values = weights.map(weight => Number((BigInt(amount) * BigInt(weight) * 2n + BigInt(total)) / (2n * BigInt(total))));
    values[0] += amount - values.reduce((sum, value) => sum + value, 0);
    requireThat(values.every(value => value >= 0), 'Allocation rounding cannot produce a negative share');
    return values;
}

function allocationPolicy(request: Data, line: Data, code: Data, primary: Data, policies: Data[]) {
    const coding = budgetCoding(request,line,code);
    const candidates = policies.filter(policy=>policy.budgetPeriod && budgetScopeMatches(policy,request,coding));
    // Amount limits select approval authority; each allocation still selects its own budget.
    return selectBudgetPolicy(candidates,primary.id);
}
export function requestBudgetReview(request: Data, policies: Data[]) {
    try { return budgetReview(request,policies); }
    catch(error) { if(error instanceof Fault && error.status===409 && error.message.includes('unambiguous policy'))return {dated:true,complete:false,ids:[],reason:error.message}; throw error; }
}
function budgetReview(request: Data, policies: Data[]) {
    if(request.imported)return {dated:false,complete:true,ids:[]};
    const primary=policies.find(policy=>policy.id===request.policy) ?? coveringPolicies(policies,request)[0];
    if(!primary?.budgetPeriod)return {dated:false,complete:Boolean(primary),ids:primary?[primary.id]:[]};
    const ids=new Set<string>();let complete=true;
    for(const line of request.lines)for(const code of line.allocations?.length?line.allocations:[{costCentre:line.costCentre??request.costCentre,project:line.project}]){
        const policy=allocationPolicy(request,line,code,primary,policies);if(policy)ids.add(policy.id);else complete=false;
    }
    return {dated:true,complete,ids:[...ids]};
}

/** Authority remains one request; each dated allocation consumes its own budget. */
export function requestBudgetShares(s: State, request: Data, amount: number, historicalIds?: Set<string>): Data[] {
    const policies=all(s,'policy').filter(policy=>historicalIds ? !historicalIds.size || historicalIds.has(policy.id) : policy.active===true),primary = s.get('policy:' + request.policy)?.value;
    if (!primary?.budgetPeriod) return [{ policy: request.policy, amountMinor: amount }];
    return datedBudgetShares(request, amount, primary, policies);
}

export function departmentBudgetShares(s: State, request: Data, primary: Data) {
    return datedBudgetShares(request, request.totalMinor, primary, all(s, 'policy').filter(policy => policy.active === true), true);
}

function datedBudgetShares(request: Data, amount: number, primary: Data, policies: Data[], byDepartment = false) {
    const exposure=hasSupplierGroups(request)||request.supplierGroup?supplierLineExposure(request):undefined;
    const lineAmounts = exposure && amount===request.totalMinor?exposure:budgetApportion(amount,exposure??request.lines.map((line: Data) => line.totalMinor));
    const result = new Map<string, Data>();
    request.lines.forEach((line: Data, index: number) => {
        const codes = line.allocations?.length ? line.allocations : [{ costCentre: line.costCentre ?? request.costCentre, project: line.project, amountMinor: line.totalMinor }];
        const parts = budgetApportion(lineAmounts[index], codes.map((code: Data) => code.amountMinor));
        codes.forEach((code: Data, at: number) => {
            const policy=allocationPolicy(request,line,code,primary,policies);
            requireThat(policy, 'No dated budget covers an allocation', 409);
            const department = code.costCentre;
            const key = byDepartment ? JSON.stringify([department, policy.id]) : policy.id;
            const share = result.get(key) ?? { policy: policy.id, amountMinor: 0, ...(byDepartment ? { department } : {}) };
            share.amountMinor += parts[at];
            result.set(key, share);
        });
    });
    return [...result.values()];
}
export function budgetPortion(s: State, request: Data, amount: number, policy: string) {
    if(request.budgetDisposition) {const shares=request.budgetDisposition.destination;return budgetApportion(amount,shares.map((share:Data)=>share.amountMinor))[shares.findIndex((share:Data)=>share.policy===policy)]??0;}
    const ids=new Set<string>(all(s,'commitment').filter(event=>event.request===(request.request??request.id)&&event.revision===request.revision&&(event.amountMinor>0||event.kind==='buyer-conversion-reservation')).flatMap(event=>(event.budgetAllocations??[]).map((share:Data)=>share.policy)));
    return requestBudgetShares(s, request, amount, ids).find(share => share.policy === policy)?.amountMinor ?? 0;
}
export function eventBudgetPortion(event: Data, policy: string) {
    return event.budgetAllocations ? event.budgetAllocations.find((share: Data) => share.policy === policy)?.amountMinor ?? 0
        : event.policy === policy ? event.amountMinor : 0;
}
