import { createHmac } from 'node:crypto';
import { mayReadProtectedSupplier, protectedReadCapabilities } from './access-records';
import { Hono } from 'hono';
import { runtimeBindings, type Bindings } from '../auth.server';
import { actor, load, readFence, save } from './store';
import { bankOwnershipHold, matchingInputs } from './supplier-identity';
import { allowed, audit, get, put, requireThat, roles, uid, type Actor, type Data, type State } from './types';
import { protectedFields, protectedRows, decryptProtected, encryptProtected, writeProtected, type CipherRow, type ProtectedField } from './protected-crypto';
import { privateText, protectedBody, protectedProof, protectedRefusal } from './protected-controls';
import { protectedKeysApi } from './protected-keys';

const fields = protectedFields;
type Field = ProtectedField;
const rows = protectedRows;
const decrypt = (env: Bindings, row: CipherRow) => decryptProtected(env, row).value;

type BankReview = { actor: string; at: string };
type BankChange = {
    id: string;
    submittedBy: string;
    at?: string;
    knownContacts: string[];
    callback?: BankReview & { contact: number };
    signoff?: BankReview;
};

function bankContacts(state: State, supplier: Data, changeId: string) {
    const secret = state.get('supplierMatchingKey:main')?.value.secret;
    const phone = supplier.phone;
    if (!secret || typeof phone !== 'string' || phone.replace(/\D/g, '').length < 7) return [];
    const contacts = (supplier.contacts as Data[] ?? []).filter(contact => contact.name && contact.email).map(contact => ({
        name: contact.name,
        email: contact.email,
        phone,
        fingerprint: createHmac('sha256', Buffer.from(secret, 'hex'))
            .update(JSON.stringify(['supplier-bank-callback', changeId, contact.name, contact.email, phone])).digest('hex'),
    }));
    return [...new Map(contacts.map(contact => [contact.fingerprint, contact])).values()];
}

function knownBankContacts(state: State, supplier: Data, change: BankChange) {
    return bankContacts(state, supplier, change.id).flatMap(({ fingerprint, ...contact }) => {
        const index = change.knownContacts.indexOf(fingerprint);
        return index === -1 ? [] : [{ ...contact, index }];
    });
}

function reviewableBankChange(supplier: Data, stored: CipherRow[]): BankChange | undefined {
    if (supplier.mergedInto || supplier.erasure || supplier.erased || supplier.status === 'proposed') return;
    if (stored.some(row => row.field === 'bankAccount') && stored.some(row => row.field === 'bankRouting')) return supplier.bankChange;
}

function independentReviewer(a: Actor, change: BankChange) {
    return a.id !== change.submittedBy && a.id !== change.callback?.actor;
}

function bankReviewView(state: State, a: Actor, supplier: Data, stored: CipherRow[]) {
    if (!allowed(state, a, 'payable.approve', supplier)) return;
    const change = reviewableBankChange(supplier, stored);
    if (!change) return;
    const contacts = knownBankContacts(state, supplier, change);
    return {
        id: change.id, at: change.at, contacts,
        callback: change.callback && { at: change.callback.at, name: contacts.find(contact => contact.index === change.callback?.contact)?.name },
        signoff: change.signoff && { at: change.signoff.at },
        maySignOff: Boolean(change.callback && !change.signoff && independentReviewer(a, change)),
    };
}

function reviewBankChange(state: State, a: Actor, supplier: Data, stored: CipherRow[], operation: string, body: Data) {
    const change = reviewableBankChange(supplier, stored);
    requireThat(change && body.change === change.id, 'Bank details changed or are unavailable; reload before reviewing', 409);
    requireThat(body.confirmed === true, 'Confirm the manual review');
    const review = { actor: a.id, at: new Date().toISOString() };
    if (operation === 'record-callback') {
        requireThat(!change.callback, 'Callback already recorded for this bank change', 409);
        requireThat(knownBankContacts(state, supplier, change).some(contact => contact.index === body.contact), 'Choose a contact from before the bank change', 409);
        const callback = { ...review, contact: body.contact };
        put(state, 'supplier', supplier.id, { ...supplier, bankChange: { ...change, callback } });
    } else {
        requireThat(change.callback && !change.signoff, 'A recorded callback and an unsigned bank change are required', 409);
        requireThat(independentReviewer(a, change), 'Sign-off requires a reviewer who did not enter the details or record the callback', 403);
        put(state, 'supplier', supplier.id, { ...supplier, bankChange: { ...change, signoff: review } });
    }
    audit(state, a, operation === 'record-callback' ? 'supplier-bank-callback' : 'supplier-bank-signoff', supplier.id, {
        change: change.id, ...(operation === 'record-callback' ? { contact: body.contact } : {}),
    });
}

function protectedBankStatus(supplier: Data, stored: CipherRow[]) {
    if (stored.some(row => row.field === 'bankAccount' || row.field === 'bankRouting')) return 'Recorded, not verified – not active for payment';
    return supplier.protectedOnFile?.bankAccount || supplier.protectedOnFile?.bankRouting ? 'Not restored – re-enter' : 'Not recorded';
}

function protectedMasks(env: Bindings, supplier: Data, a: Actor, capabilities: string[], stored: CipherRow[], showUnavailable = false) {
    const masks: Data = {};
    for (const field of fields) {
        const row = stored.find(r => r.field === field), existed = supplier.protectedOnFile?.[field];
        if (!row) { if (existed && (field !== 'bankRouting' || a.owner || capabilities.includes('buyer'))) masks[field] = 'Not restored – re-enter'; continue; }
        if (a.owner || capabilities.includes('buyer')) {
            try { masks[field] = '••••' + decrypt(env, row).slice(-4); }
            catch (error) { if (!showUnavailable) throw error; masks[field] = 'Key unavailable – re-enter'; }
        }
        else if (field !== 'bankRouting') masks[field] = 'On file';
    }
    return masks;
}
export async function protectedSupplierState(env: Bindings, a: Actor, suppliers: Data[], state:State) {
    const stored = (await env.DB.prepare("SELECT * FROM p_supplier_protected WHERE business='main'").all<CipherRow>()).results;
    return new Map(suppliers.map(supplier => [supplier.id, protectedMasks(env,supplier,a,protectedReadCapabilities(state,a,supplier),stored.filter(row => row.supplier === supplier.id),true)]));
}

export const supplierProtectedApi = new Hono<{ Bindings: Bindings }>();
supplierProtectedApi.route('/', protectedKeysApi);
supplierProtectedApi.get('/api/purse/supplier-protected/:supplier', async c => {
    const env = runtimeBindings(c.env); let a: Actor | undefined;
    try {
        a = await actor(c.req.raw, env); const {state, revision} = await load(env.DB);
        const capabilities = roles(state, a); requireThat(capabilities.length, 'No active business membership', 403);
        const supplier = get(state, 'supplier', c.req.param('supplier')); requireThat(mayReadProtectedSupplier(state,a,supplier),'Supplier protected state outside your scope',403); const stored = await rows(env, supplier.id);
        const masks = protectedMasks(env,supplier,a,protectedReadCapabilities(state,a,supplier),stored);
        await readFence(env.DB, a, revision);
        return c.json({
            revision, supplier: supplier.id, masks, bankStatus: protectedBankStatus(supplier,stored),
            paymentHold: bankOwnershipHold(state, supplier.id), bankChange: bankReviewView(state, a, supplier, stored),
        });
    } catch (error) { return protectedRefusal(env, c.req.raw, 'read', error, a); }
});
supplierProtectedApi.post('/api/purse/supplier-protected/:supplier/:operation', async c => {
    const env = runtimeBindings(c.env); let a: Actor | undefined;
    const operation = c.req.param('operation');
    try {
        a = await actor(c.req.raw, env);
        const {state, revision} = await load(env.DB), before = structuredClone(state), supplierId = c.req.param('supplier');
        const manualReview = ['record-callback', 'sign-off-bank-change'].includes(operation);
        if (!manualReview) requireThat(a.owner, 'Current native owner required', 403);
        requireThat(manualReview || ['store', 'reveal'].includes(operation), 'Protected operation unavailable', 404);
        const supplier = get(state, 'supplier', supplierId);
        if (manualReview) requireThat(allowed(state, a, 'payable.approve', supplier) && mayReadProtectedSupplier(state, a, supplier), 'AP authority for this supplier required', 403);
        const body = await protectedBody(c.req.raw);
        requireThat(body.revision === revision, 'State changed; reload before trying again', 409);
        if (manualReview) {
            const stored = await rows(env, supplier.id);
            reviewBankChange(state, a, supplier, stored, operation, body);
            // Verify both protected fields remain readable before committing a review.
            for (const row of stored) if (row.field !== 'tin') decrypt(env, row);
            await save(env.DB, a, before, state, revision);
            return c.json({ change: body.change, paymentHold: bankOwnershipHold(state, supplier.id) });
        }
        requireThat(privateText(body.reason), 'Private reason required');
        if (operation === 'store') {
            requireThat(!supplier.mergedInto, 'Merged supplier cannot receive new protected values', 409);
            requireThat(privateText(body.evidence), 'Private evidence reference required');
            requireThat(body.values && typeof body.values === 'object' && !Array.isArray(body.values), 'Protected values required');
            const supplied = Object.keys(body.values);
            requireThat(supplied.length > 0 && supplied.every(f => fields.includes(f as Field)), 'Protected fields invalid');
            requireThat(Boolean(body.values.bankAccount) === Boolean(body.values.bankRouting), 'Bank account and routing must be changed together');
            const values: Data = {};
            for (const field of supplied as Field[]) {
                const value = body.values[field];
                requireThat(typeof value === 'string' && (field === 'bankAccount' ? /^\d{4,17}$/ : /^\d{9}$/).test(value), 'Protected value format invalid');
                values[field] = value;
            }
            // Encrypt first: missing keys never commit a partial matching or product update.
            const encrypted = (supplied as Field[]).map(field => encryptProtected(env,supplier.id,field,{value:values[field],reason:body.reason,evidence:body.evidence}));
            const matching = matchingInputs(state, values, supplier.matching);
            const changeId = values.bankAccount ? uid() : undefined;
            const bankChange = changeId ? {
                id: changeId, submittedBy: a.id, at: new Date().toISOString(), knownContacts: bankContacts(state, supplier, changeId).map(contact => contact.fingerprint),
            } satisfies BankChange : supplier.bankChange;
            const updated = { ...supplier, matching, bankChange, protectedOnFile: { ...supplier.protectedOnFile, ...Object.fromEntries(supplied.map(f => [f,true])) } };
            put(state, 'supplier', supplier.id, updated);
            audit(state, a, 'protected-store', supplier.id, {
                fields: supplied, reason: 'Private reason and evidence retained encrypted', ...(changeId ? { change: changeId } : {}),
            });
            const statements = encrypted.map(row => writeProtected(env, row));
            await save(env.DB,a,before,state,revision,{statements});
            return c.json({ stored: supplied, bankStatus: protectedBankStatus(updated, await rows(env,supplier.id)) });
        }
        requireThat(fields.includes(body.field), 'Choose one protected field');
        const since = Date.now()-10*60*1000;
        await protectedProof(env,a,since);
        const stored = await rows(env,supplier.id), row = stored.find(r => r.field === body.field);
        requireThat(row,'Protected value not restored; re-enter',404);
        const value = decrypt(env,row);
        audit(state,a,'protected-reveal',supplier.id,{field:body.field,reason:'Private reason supplied'});
        // Same transaction settles current owner/session, product revision and fresh proof.
        await save(env.DB,a,before,state,revision,{statements:[],proofSince:since});
        return c.json({field:body.field,value});
    } catch (error) { return protectedRefusal(env, c.req.raw, operation, error, a); }
});
