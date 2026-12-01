import { Hono } from 'hono';
import { runtimeBindings, type Bindings } from '../auth.server';
import { activeKeyAvailable, encryptProtected, unavailable, writeProtected } from './protected-crypto';
import { actor, authority, load } from './store';
import { initializeSupplierMatching, matchingInputs } from './supplier-identity';
import { onboardingForm, onboardingPage, readOnboardingForm } from './supplier-onboarding-form';
import { mayReviewOnboarding, onboardingCandidate } from './supplier-review';
import { hashToken, randomToken, supplierLinkForm, validSupplierLinkToken } from './supplier-refresh';
import { Fault, get, requireThat, text, uid, type Data } from './types';

const liveLink = `SELECT l.proposal FROM p_supplier_onboarding_links l
    JOIN p_records p ON p.business='main' AND p.kind='supplierProposal' AND p.id=l.proposal AND p.revision=l.proposal_revision
    JOIN p_records s ON s.business='main' AND s.kind='supplier' AND s.id=l.proposal AND s.revision=l.supplier_revision
    WHERE l.hash=? AND l.consumed_at IS NULL AND l.expires_at>?`;
const gone = () => onboardingPage('<h1>This onboarding link is unavailable</h1><p>Ask your purchasing contact for a new link.</p>', 410);
const changed = (error: unknown) => /CHECK constraint failed:\s*(?:ok\s*=\s*1\b|p_guard\b)/i.test(String(error));
const insert = (db: D1Database, kind: string, value: Data, revision = uid()) =>
    db.prepare("INSERT INTO p_records(business,kind,id,revision,value) VALUES('main',?,?,?,?)")
        .bind(kind, value.id, revision, JSON.stringify(value));
const update = (db: D1Database, kind: string, value: Data, revision = uid()) =>
    db.prepare("UPDATE p_records SET revision=?,value=? WHERE business='main' AND kind=? AND id=?")
        .bind(revision, JSON.stringify(value), kind, value.id);

export const supplierOnboardingApi = new Hono<{ Bindings: Bindings }>();
supplierOnboardingApi.post('/api/purse/supplier-onboarding-invite', async c => {
    const env = runtimeBindings(c.env), a = await actor(c.req.raw, env), { state, revision } = await load(env.DB);
    requireThat(mayReviewOnboarding(state, a), 'Unrestricted procurement permission required', 403);
    const id = text((await c.req.json())?.id, 'Supplier proposal', 200);
    const proposal = get(state, 'supplierProposal', id), supplier = get(state, 'supplier', id);
    requireThat(onboardingCandidate(proposal, supplier) && !proposal.onboarding && !supplier.protectedOnFile?.tin, 'Proposal is unavailable for onboarding', 409);
    if (!activeKeyAvailable(env)) throw unavailable();
    requireThat(!state.get('supplierMatchingKey:main')?.value.notRestored,
        'Restore the protected supplier data archive before issuing onboarding links', 503);
    const token = randomToken(), hash = await hashToken(token), now = Date.now(), expires = now + 7 * 86400000;
    const at = new Date(now).toISOString(), proposalRevision = uid(), auth = authority(a);
    try {
        await env.DB.batch([
            env.DB.prepare(`INSERT INTO p_guard SELECT CASE WHEN (${auth.sql}) AND (SELECT revision FROM p_meta WHERE id=1)=? THEN 1 ELSE 0 END`)
                .bind(...auth.params, revision),
            env.DB.prepare('DELETE FROM p_supplier_onboarding_links WHERE proposal=?').bind(id),
            update(env.DB, 'supplierProposal', { ...proposal, onboardingInvitedAt: at }, proposalRevision),
            env.DB.prepare('INSERT INTO p_supplier_onboarding_links(hash,proposal,proposal_revision,supplier_revision,expires_at) VALUES(?,?,?,?,?)')
                .bind(hash, id, proposalRevision, state.get('supplier:' + id)!.revision, expires),
            insert(env.DB, 'audit', { id: uid(), actor: a.id, action: 'supplier-onboarding-invite', record: id, at }),
            env.DB.prepare('DELETE FROM p_guard'),
        ]);
    } catch (error) {
        if (changed(error)) throw new Fault(409, 'Proposal or authority changed; reload and try again');
        throw error;
    }
    return c.json({ url: new URL('/api/purse/supplier-onboarding/' + token, env.AUTH_ORIGIN).href,
        expiresAt: new Date(expires).toISOString(), recipient: proposal.contactEmail });
});

supplierOnboardingApi.all('/api/purse/supplier-onboarding/:token', async c => {
    const request = c.req.raw, env = runtimeBindings(c.env), token = c.req.param('token');
    if (!validSupplierLinkToken(token)) return gone();
    if (new URL(request.url).origin !== env.AUTH_ORIGIN)
        return onboardingPage('<h1>Request could not be accepted</h1>', 403);
    if (!['GET', 'POST'].includes(request.method)) return onboardingPage('<h1>Method not allowed</h1>', 405, { allow: 'GET, POST' });
    const hash = await hashToken(token);
    const link = () => env.DB.prepare(liveLink).bind(hash, Date.now()).first<{ proposal: string }>();
    const refusal = async (status: number) => {
        // Only attempts using a capability issued here warrant a refusal audit.
        const id = uid();
        await env.DB.prepare(`INSERT INTO p_records(business,kind,id,revision,value)
            SELECT 'main','audit',?,?,json_object('id',?,'actor','supplier-link','action','supplier-onboarding-refused',
            'record',proposal,'status',?,'at',?) FROM p_supplier_onboarding_links WHERE hash=?`)
            .bind(id, uid(), id, status, new Date().toISOString(), hash).run();
    };
    if (request.method === 'POST' && (request.headers.get('origin') !== env.AUTH_ORIGIN || request.headers.get('sec-fetch-site') === 'cross-site')) {
        await refusal(403);
        return onboardingPage('<h1>Request could not be accepted</h1>', 403);
    }
    const live = await link();
    if (!live) {
        if (request.method === 'POST') await refusal(410);
        return gone();
    }
    if (request.method === 'GET') return onboardingForm();
    try {
        const form = await supplierLinkForm(request), { state, revision } = await load(env.DB);
        const proposal = get(state, 'supplierProposal', live.proposal), supplier = get(state, 'supplier', live.proposal);
        if (!onboardingCandidate(proposal, supplier) || proposal.onboarding || supplier.protectedOnFile?.tin) {
            await refusal(410);
            return gone();
        }
        const at = new Date().toISOString(), { business, w9, tin, insurance, insuranceExpiry } = readOnboardingForm(form, at);
        const w9Id = uid(), insuranceId = uid();
        const encrypted = encryptProtected(env, supplier.id, 'tin', { value: tin, reason: 'Supplier signed W-9', evidence: w9Id });
        initializeSupplierMatching(state);
        const matching = matchingInputs(state, { tin }, supplier.matching);
        const matchingKey = state.get('supplierMatchingKey:main')!;
        const attachment = { kind: 'supplier', record: supplier.id, privateSupplierDocument: true, onboardingEvidence: true, actor: 'supplier-link', at };
        const signedW9 = Buffer.from(JSON.stringify({ ...w9, tin: 'Stored separately in protected tax values' }, null, 2) + '\n');
        const insuranceBytes = Buffer.from(await insurance.arrayBuffer());
        const now = Date.now();
        await env.DB.batch([
            env.DB.prepare(`INSERT INTO p_guard SELECT CASE WHEN EXISTS(${liveLink}) AND (SELECT revision FROM p_meta WHERE id=1)=? THEN 1 ELSE 0 END`)
                .bind(hash, now, revision),
            env.DB.prepare('UPDATE p_supplier_onboarding_links SET consumed_at=? WHERE hash=?').bind(now, hash),
            env.DB.prepare("INSERT OR IGNORE INTO p_records(business,kind,id,revision,value) VALUES('main','supplierMatchingKey','main',?,?)")
                .bind(matchingKey.revision, JSON.stringify(matchingKey.value)),
            writeProtected(env, encrypted),
            update(env.DB, 'supplier', { ...supplier, matching, protectedOnFile: { ...supplier.protectedOnFile, tin: true } }),
            update(env.DB, 'supplierProposal', { ...proposal, version: (proposal.version ?? 1) + 1,
                onboarding: { business, w9: w9Id, insurance: insuranceId, insuranceExpiry, submittedAt: at } }),
            insert(env.DB, 'attachment', { ...attachment, id: w9Id, name: 'Signed W-9.json', mediaType: 'application/json',
                size: signedW9.length, base64: signedW9.toString('base64') }),
            insert(env.DB, 'attachment', { ...attachment, id: insuranceId, name: insurance.name.trim(), mediaType: insurance.type || 'application/octet-stream',
                size: insurance.size, base64: insuranceBytes.toString('base64') }),
            ...[w9Id, insuranceId].map(id => insert(env.DB, 'audit',
                { id: uid(), actor: 'supplier-link', action: 'attachment', record: supplier.id, attachment: id, at })),
            insert(env.DB, 'audit', { id: uid(), actor: 'supplier-link', action: 'supplier-onboarding-submit', record: proposal.id, at }),
            env.DB.prepare('DELETE FROM p_guard'),
        ]);
        return onboardingPage('<h1>Onboarding submitted</h1><p>Your documents are pending private review by your purchasing contact.</p>');
    } catch (error) {
        if (changed(error)) {
            const stillLive = await link();
            await refusal(stillLive ? 409 : 410);
            if (!stillLive) return gone();
            return onboardingPage('<h1>Submission could not be accepted</h1><p>Reload the form and try again.</p><p><a href="">Return to the form</a></p>', 409);
        }
        // Never reflect sensitive form values or storage errors in the public response.
        const status = error instanceof Fault ? error.status : 503;
        await refusal(status);
        const message = status === 413 ? 'Choose one insurance file up to 1 MB.'
            : status === 503 ? 'Onboarding storage is temporarily unavailable. Contact your purchasing team.'
            : 'Check that the business details, tax certification and insurance information are complete.';
        return onboardingPage(`<h1>Submission could not be accepted</h1><p>${message}</p><p><a href="">Return to the form</a></p>`, status);
    }
});
