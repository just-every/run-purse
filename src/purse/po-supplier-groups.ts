import { apportionSupplied, purchaseChargeParts } from './po-charge-apportion.mjs';
import { all, Fault, get, requireThat, type Data, type State } from './types';
export const hasSupplierGroups = (request: Data) => new Set(request.lines.map((line: Data) => line.supplier ?? request.supplier)).size > 1;

export function supplierLineExposure(request: Data): number[] {
    const frozen=request.supplierGroup?.lineExposure;
    if(frozen?.length===request.lines.length && request.lines.every((line:Data,index:number)=>frozen[index].line===line.id&&frozen[index].baseMinor===line.totalMinor))return frozen.map((line:Data)=>line.amountMinor);
    const {apportioned}=purchaseChargeParts(request);
    return request.lines.map((line:Data,index:number)=>line.totalMinor+apportioned.reduce((sum,parts)=>sum+parts[index],0));
}
export function supplierLineRemaining(order: Data,line: Data,outstanding: number) {
    const exposure=order.supplierGroup.lineExposure.find((source:Data)=>source.line===line.id).amountMinor;
    return Number((BigInt(exposure)*BigInt(Math.max(0,outstanding))+BigInt(line.q)/2n)/BigInt(line.q));
}
export function supplierGroupFaces(request: Data): Data[] {
    const ids = [...new Set<string>(request.lines.map((line: Data) => line.supplier ?? request.supplier))];
    if (ids.length < 2) return [request];
    const {charges,apportioned}=purchaseChargeParts(request);
    const exposure=supplierLineExposure(request);
    return ids.map((supplier, index) => {
        const selected = request.lines.map((line: Data, at: number) => ({line, at})).filter(({line}: Data) => (line.supplier ?? request.supplier) === supplier);
        const lines = selected.map(({line}: Data) => structuredClone(line));
        const groupCharges: Data[] = charges.map((charge, ci) => ({ ...charge, amountMinor: selected.reduce((sum: number, {at}: Data) => sum + apportioned[ci][at], 0) }));
        const sum = (kind: string) => groupCharges.filter(charge => charge.kind === kind).reduce((total, charge) => total + charge.amountMinor, 0);
        return { ...request, supplier, supplierSnapshot: structuredClone(lines[0].supplierSnapshot ?? request.supplierSnapshot), lines,
            charges: groupCharges, freightMinor: sum('freight'), taxMinor: sum('tax'), otherChargesMinor: sum('other'),
            totalMinor: lines.reduce((sum: number, line: Data) => sum + line.totalMinor, 0) + groupCharges.reduce((sum, charge) => sum + charge.amountMinor, 0),
            supplierGroup: { key: request.id + ':' + request.revision, index, count: ids.length, requestTotalMinor: request.totalMinor, lineExposure:selected.map(({line,at}:Data)=>({line:line.id,baseMinor:line.totalMinor,amountMinor:exposure[at]})) } };
    });
}
export function supplierGroupRestriction(s: State, request: Data) {
    if (request.imported || request.adoption || request.adoptedDisposition || request.amends || request.recurring || request.recurringSeries || request.cancellation
        || (request.purchaseType && request.purchaseType !== 'goods') || request.poDetails?.blanket || request.poDetails?.deposit || request.poDetails?.depositTerms
        || request.lines.some((line: Data) => line.service || line.carriedAccepted || line.carriedCancelled))
        return 'Supplier groups support only wholly unissued native ordinary goods; existing liabilities require their original disposition';
    if (all(s, 'order').some(order => order.request === request.id))
        return 'Supplier group source lines are already allocated to purchase orders';
}
export function requireGroupable(s: State, request: Data) {
    const restriction = supplierGroupRestriction(s, request);
    if (restriction) throw new Fault(409, restriction);
}
export function supplierGroupOrders(s: State, order: Data) {
    return all(s, 'order').filter(candidate => candidate.request === order.request && candidate.supplierGroup?.key === order.supplierGroup.key).sort((a,b) => a.supplierGroup.index - b.supplierGroup.index);
}
export function requireGroupFace(s: State, order: Data) {
    const request = get(s, 'revision', order.request + ':' + order.revision);
    const expected = supplierGroupFaces({ ...request, id: order.request }).find(face => face.supplier === order.supplier);
    const face = (value: Data) => ({supplier:value.supplier,supplierSnapshot:value.supplierSnapshot,lines:value.lines.map(({sourceLine,...line}: Data)=>line),charges:value.charges,freightMinor:value.freightMinor,taxMinor:value.taxMinor,otherChargesMinor:value.otherChargesMinor,totalMinor:value.totalMinor,supplierGroup:value.supplierGroup});
    requireThat(expected && JSON.stringify(face(expected)) === JSON.stringify(face(order)), 'Supplier group face or source changed; renew approval', 409);
    const siblings = supplierGroupOrders(s, order);
    requireThat(siblings.length === expected.supplierGroup.count && siblings.every((sibling,index) => sibling.supplierGroup.index === index) && new Set(siblings.flatMap(sibling=>sibling.lines.map((line:Data)=>line.id))).size === request.lines.length && siblings.reduce((sum,sibling)=>sum+sibling.totalMinor,0) === request.totalMinor,
        'Supplier group allocation is incomplete or duplicated', 409);
    return siblings;
}
