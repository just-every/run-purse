import { budgetApportion } from './budget-allocations';
import { all, type Data, type State } from './types';

export function ordersForRequest(s: State, request: string) {
    return all(s, 'order').filter(order => orderHasRequest(order, request));
}

export function orderHasRequest(order: Data, request: string) {
    return order.sourceRequests ? order.sourceRequests.some((source: Data) => source.request === request) : order.request === request;
}

export function unallocatedLines(s: State, request: Data): Data[] {
    const orders = ordersForRequest(s, request.id);
    if (orders.some(order => !order.sourceRequests && order.revision === request.revision)) return [];
    const allocated = new Set(orders.flatMap(order => order.sourceRequests
        ? order.lines.filter((line: Data) => line.sourceRequest === request.id).map((line: Data) => line.sourceLine)
        : []));
    return request.lines.filter((line: Data) => !allocated.has(line.id));
}

export function sameOrderLineage(order: Data, candidate: Data) {
    if (order.sourceRequests || candidate.sourceRequests) return order.id === candidate.id;
    return order.request === candidate.request;
}

export function sourceBudgetAmounts(request: Data) {
    // Undated budgets reserve the whole request at approval. When the first
    // line cannot absorb the rounding remainder, keep every later share exact.
    return budgetApportion(request.totalMinor, request.lines.map((line: Data) => line.totalMinor), true);
}

export function sourceOrderFace(order: Data, request: Data, source: Data): Data {
    const approved = sourceBudgetAmounts(request);
    const amounts = new Map<string, number>(request.lines.map((line: Data, index: number) => [line.id, approved[index]]));
    const lines: Data[] = order.lines.filter((line: Data) => line.sourceRequest === source.request)
        .map((line: Data) => ({ ...line, sourceBudgetMinor: amounts.get(line.sourceLine) }));
    return {
        ...order, request: source.request, revision: source.revision, policy: source.policy,
        location: request.location, costCentre: request.costCentre, glAccount: request.glAccount,
        intakeForm: request.intakeForm, customFields: request.customFields, needDate: request.needDate,
        lines, totalMinor: lines.reduce((sum, line) => sum + line.sourceAmountMinor, 0),
    };
}

export function sourceLineRemaining(line: Data, outstanding: number, amount = line.sourceAmountMinor) {
    return Number((BigInt(amount) * BigInt(Math.max(0, outstanding)) + BigInt(line.q) / 2n) / BigInt(line.q));
}
