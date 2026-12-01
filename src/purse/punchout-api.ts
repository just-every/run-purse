import { Hono } from 'hono';
import { createHmac } from 'node:crypto';
import { runtimeBindings, type Bindings } from '../auth.server';
import { canonicalJson, sha256 } from '../modules/import-kit/src/d1/index';
import { currency, supplier } from './admin';
import { requireCatalogueAccess } from './catalogue-access';
import { guardedBatch } from './integration-tokens';
import { punchoutCatalogues, punchoutUrl, type PunchoutCatalogue } from './punchout-config';
import { returnCart, setupRequest, setupResponse, type PunchoutCart } from './punchout-cxml';
import { requests } from './requests';
import { actor, authority, load, readFence, save } from './store';
import { all, allowed, audit, date, Fault, get, requirePermission, requireThat, text, uid, type Actor, type Data, type State } from './types';

const sessionMinutes = 30;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const configHash = (env: Bindings, catalogue: PunchoutCatalogue) =>
    createHmac('sha256', env.SESSION_SECRET).update('punchout-config:').update(canonicalJson(catalogue)).digest('hex');

export function punchoutChoices(env: Bindings, state: State, a: Actor) {
    if (!env.PURSE_PUNCHOUT_CATALOGUES || !allowed(state, a, 'request.create')) return {};
    try {
        const punchoutCataloguesAvailable = punchoutCatalogues(env, state).flatMap(catalogue => {
            try { checkCatalogue(state, a, catalogue); }
            catch (error) { if (error instanceof Fault) return []; throw error; }
            return [{ id: catalogue.id, name: catalogue.name, currency: catalogue.currency }];
        });
        return { punchoutCatalogues: punchoutCataloguesAvailable };
    } catch (error) {
        if (!(error instanceof Fault)) throw error;
        return { punchoutError: error.message };
    }
}

type Session = {
    id: string; catalogue: string; config_hash: string; coding: string;
    expired: number; cart_hash: string | null; cart: string | null; request_id: string | null;
};

function checkCatalogue(state: State, a: Actor, catalogue: PunchoutCatalogue) {
    requireCatalogueAccess(state, a, catalogue);
    supplier(state, catalogue.supplier);
    currency(state, catalogue.currency);
}

function sessionCatalogue(env: Bindings, state: State, session: Session) {
    const catalogue = punchoutCatalogues(env, state).find(row => row.id === session.catalogue);
    requireThat(catalogue && configHash(env, catalogue) === session.config_hash, 'PunchOut catalogue changed. Start again from Requests.', 409);
    return catalogue;
}

function draftLines(state: State, catalogue: PunchoutCatalogue, cart: PunchoutCart, project: string) {
    const hosted = all(state, 'catalogue').filter(item => item.supplier === catalogue.supplier && item.currency === cart.currency);
    return cart.lines.map(line => {
        const matches = hosted.filter(item => item.partNumber === line.partNumber);
        requireThat(matches.length <= 1, 'PunchOut SKU matches more than one hosted catalogue item', 409);
        const item = matches[0];
        requireThat(!item || item.unit === line.unit, 'PunchOut unit differs from the matching hosted catalogue item', 409);
        return { ...line, catalogue: item?.id, category: catalogue.category, project };
    });
}

function checkCoding(state: State, a: Actor, input: Data) {
    const business = get(state, 'business', 'main');
    const coding = { needDate: date(input.needDate), location: text(input.location, 'Location'),
        costCentre: text(input.costCentre, 'Cost centre'), project: text(input.project, 'Project') };
    requireThat(business.locations.includes(coding.location) && business.costCentres.includes(coding.costCentre) &&
        business.projects.includes(coding.project), 'Use configured location, cost centre and project');
    requirePermission(state, a, 'request.create', coding);
    return coding;
}

const prefix = '/api/purse/punchout';
export const punchoutApi = new Hono<{ Bindings: Bindings }>();
punchoutApi.use(prefix + '/*', async (c, next) => {
    c.header('referrer-policy', 'no-referrer');
    c.header('cache-control', 'no-store');
    await next();
});

punchoutApi.post(prefix + '/start', async c => {
    const env = runtimeBindings(c.env), a = await actor(c.req.raw, env), { state, revision } = await load(env.DB);
    requirePermission(state, a, 'request.create');
    const input = await c.req.json();
    const catalogue = punchoutCatalogues(env, state).find(row => row.id === input?.catalogue);
    requireThat(catalogue, 'PunchOut catalogue unavailable', 404);
    checkCatalogue(state, a, catalogue);
    const coding = checkCoding(state, a, input);
    await readFence(env.DB, a, revision);

    const buyerCookie = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
    let startUrl: string;
    try {
        const response = await fetch(catalogue.setupUrl, {
            method: 'POST', headers: { 'content-type': 'text/xml; charset=utf-8' },
            body: setupRequest(catalogue, buyerCookie, env.AUTH_ORIGIN + prefix + '/return'),
            redirect: 'manual', signal: AbortSignal.timeout(12_000),
        });
        requireThat(response.ok, 'Supplier setup failed');
        startUrl = punchoutUrl(await setupResponse(response), env).href;
    } catch {
        throw new Fault(502, 'The supplier catalogue could not be opened. Try again or contact your buyer.');
    }
    const db = env.DB, auth = authority(a);
    await guardedBatch(db, [
        db.prepare(`INSERT INTO p_guard SELECT CASE WHEN (${auth.sql}) AND (SELECT revision FROM p_meta WHERE id=1)=? THEN 1 ELSE 0 END`).bind(...auth.params, revision),
        db.prepare('DELETE FROM p_punchout_sessions WHERE expires_at<=unixepoch()-86400'),
        db.prepare(`INSERT INTO p_punchout_sessions(id,cookie_hash,operator_id,session_id,catalogue,config_hash,coding,expires_at)
            VALUES(?,?,?,?,?,?,?,unixepoch()+?)`).bind(uid(), sha256(buyerCookie), a.id, a.session, catalogue.id, configHash(env, catalogue), JSON.stringify(coding), sessionMinutes * 60),
        db.prepare('DELETE FROM p_guard'),
    ]);
    return c.json({ startUrl });
});

punchoutApi.post(prefix + '/return', async c => {
    const env = runtimeBindings(c.env), db = env.DB;
    requireThat(new URL(c.req.url).origin === env.AUTH_ORIGIN, 'Invalid host', 403);
    // Supplier pages post across sites. The opaque BuyerCookie can stage a cart;
    // creating a request requires a subsequent same-origin native-session write.
    const { buyerCookie, cart } = await returnCart(c.req.raw);
    requireThat(/^[a-f0-9]{64}$/.test(buyerCookie), 'PunchOut session unavailable', 404);
    const cookieHash = sha256(buyerCookie), cartHash = sha256(canonicalJson(cart));
    const session = await db.prepare(`SELECT id, catalogue, config_hash, expires_at<=unixepoch() AS expired
        FROM p_punchout_sessions WHERE cookie_hash=?`).bind(cookieHash).first<Session>();
    requireThat(session, 'PunchOut session unavailable', 404);
    requireThat(!session.expired, 'PunchOut session has expired. Start again from Requests.', 410);
    const { state } = await load(db);
    const catalogue = sessionCatalogue(env, state, session);
    requireThat(cart.currency === catalogue.currency, 'PunchOut cart currency differs from the configured catalogue', 409);
    const staged = await db.prepare(`UPDATE p_punchout_sessions
        SET cart=CASE WHEN cart_hash IS NULL THEN ? ELSE cart END, cart_hash=?
        WHERE cookie_hash=? AND expires_at>unixepoch() AND (cart_hash IS NULL OR cart_hash=?)
        RETURNING id`).bind(JSON.stringify(cart), cartHash, cookieHash, cartHash).first<{id:string}>();
    if (!staged) {
        const current = await db.prepare('SELECT expires_at<=unixepoch() AS expired FROM p_punchout_sessions WHERE id=?').bind(session.id).first<Session>();
        requireThat(current && !current.expired, 'PunchOut session has expired. Start again from Requests.', 410);
        throw new Fault(409, 'This PunchOut session already returned a different cart');
    }
    return c.redirect('/app?tab=Requests&punchout=' + staged.id, 303);
});

async function complete(env: Bindings, a: Actor, id: string) {
    const db = env.DB, { state, revision } = await load(db);
    const session = await db.prepare(`SELECT *, expires_at<=unixepoch() AS expired FROM p_punchout_sessions
        WHERE id=? AND operator_id=? AND session_id=?`).bind(id, a.id, a.session).first<Session>();
    requireThat(session, 'PunchOut session unavailable', 404);
    requireThat(!session.expired, 'PunchOut session has expired. Start again from Requests.', 410);
    if (session.request_id) {
        const draft = get(state, 'request', session.request_id);
        requirePermission(state, a, 'request.read', draft);
        await readFence(db, a, revision);
        return { request: draft.id, duplicate: true };
    }

    requireThat(session.cart, 'No supplier cart has returned for this session', 409);
    const catalogue = sessionCatalogue(env, state, session);
    checkCatalogue(state, a, catalogue);
    const { project, ...coding } = checkCoding(state, a, JSON.parse(session.coding));
    const cart: PunchoutCart = JSON.parse(session.cart);
    requireThat(cart.currency === catalogue.currency, 'PunchOut cart currency differs from the configured catalogue', 409);
    const before = structuredClone(state);
    const draft = requests(state, a, 'request', {
        ...coding, title: catalogue.name + ' cart', supplier: catalogue.supplier, terms: catalogue.terms,
        currency: cart.currency, freightMinor: cart.freightMinor, taxMinor: cart.taxMinor,
        lines: draftLines(state, catalogue, cart, project),
    }, { currency: cart.currency, reportedTotalMinor: cart.reportedTotalMinor, omittedFields: cart.omittedFields })!;
    audit(state, a, 'punchout-cart-returned', draft.id, { catalogue: catalogue.id, supplier: catalogue.supplier });
    await save(db, a, before, state, revision, { requireOwner: false, statements: [
        db.prepare(`INSERT INTO p_guard SELECT CASE WHEN EXISTS(
            SELECT 1 FROM p_punchout_sessions WHERE id=? AND cart_hash=? AND request_id IS NULL AND expires_at>unixepoch()
        ) THEN 1 ELSE 0 END`).bind(id, session.cart_hash),
        db.prepare('UPDATE p_punchout_sessions SET request_id=?, cart=NULL WHERE id=?').bind(draft.id, id),
    ] });
    return { request: draft.id, duplicate: false };
}

punchoutApi.post(prefix + '/complete', async c => {
    const env = runtimeBindings(c.env), a = await actor(c.req.raw, env);
    const id = (await c.req.json())?.session;
    requireThat(typeof id === 'string' && uuid.test(id), 'PunchOut session unavailable', 404);
    try { return c.json(await complete(env, a, id)); }
    catch (error) {
        // A simultaneous completion can win the native revision fence. Replay
        // against the committed state, under the same current session checks.
        if (!(error instanceof Fault) || error.message !== 'State or authority changed; reload before trying again') throw error;
        return c.json(await complete(env, a, id));
    }
});
