import { operationalOrder } from './adoption-position';
import { allowed } from './access';
import type { Bindings } from '../auth.server';
import { mayReceive } from './receipt-routing';
import { all, get, type Actor, type Data, type State } from './types';

export async function invoiceExceptionDirectory(env: Bindings, s: State) {
    const rows = (await env.DB.prepare("SELECT id,email,display_name,role,version FROM oa_operators WHERE status='active'").all<Data>()).results;
    const members = new Map(all(s, 'member').filter(m => m.active).map(m => [m.email.toLowerCase(), m]));
    return rows.flatMap(o => {
        const member = members.get(o.email.toLowerCase());
        if (o.role !== 'owner' && !member) return [];
        return [{ id: o.id, email: o.email, name: member?.name ?? o.display_name,
            version: o.version, owner: o.role === 'owner', session: '', dev: false } as Actor & { name: string }];
    });
}

export function mayReceiveExceptionTask(s: State, a: Actor, order: Data) {
    return order.status === 'issued' && allowed(s, a, 'po.read', order) && mayReceive(s, a, order);
}

export function exceptionOrder(s: State, record: Data) {
    const source = get(s, 'order', record.order);
    return all(s, 'order').filter(o => o.request === source.request && o.revision >= source.revision && operationalOrder(s, o))
        .reduce((latest, o) => o.revision > latest.revision ? o : latest, source);
}
/** Historical invoice scope never lends access to a newer receiving context. */
export function mayReadInvoiceException(s: State, a: Actor, record: Data) {
    const invoice = s.get('invoice:' + record.invoice)?.value;
    return Boolean(invoice && allowed(s, a, 'invoice.read', invoice) && allowed(s, a, 'po.read', exceptionOrder(s, record)));
}
