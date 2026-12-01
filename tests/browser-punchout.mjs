import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createPortability } from '@runeditrun/rer/modules/portability';
import { exportArchive, importArchive } from '@runeditrun/rer/modules/portability/files';
import { DOMParser } from '@xmldom/xmldom';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import portability from '../scripts/installer/portability.mjs';
import { harness } from './purse-harness.mjs';
import { nativeWebResponse } from './native-web-fixture.mjs';

const bundle = await build({
    stdin: {
        contents: "import {createRoot} from 'react-dom/client'; import {App} from './src/ui/app'; createRoot(document.getElementById('root')).render(<App/>);",
        resolveDir: process.cwd(), loader: 'tsx',
    },
    bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
});
const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PURSE_CHROMIUM_EXECUTABLE_PATH || undefined,
    args: process.env.PURSE_CHROMIUM_EXECUTABLE_PATH ? ['--no-sandbox'] : [],
});

const path = '/api/purse/punchout';
const carts = [];
const vendorCredential = crypto.randomUUID() + ' & fixture';
const formValue = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
let vendorOrigin;
let purseOrigin;
let fixtureError;
const vendor = createServer(async (req, res) => {
    try {
        if (req.method === 'POST' && req.url === '/setup') {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const setup = new DOMParser().parseFromString(Buffer.concat(chunks).toString(), 'application/xml');
            const value = name => setup.getElementsByTagName(name).item(0).textContent;
            assert.equal(value('SharedSecret') === vendorCredential, true);
            assert.equal(value('URL'), purseOrigin + path + '/return');
            assert.equal(setup.getElementsByTagName('PunchOutSetupRequest').item(0).getAttribute('operation'), 'create');
            const cookie = value('BuyerCookie');
            assert.match(cookie, /^[a-f0-9]{64}$/);
            const fixture = { cookie, action: value('URL') };
            carts.push(fixture);
            res.writeHead(200, { 'content-type': 'application/xml' });
            res.end(`<cXML><Response><Status code="200" text="OK"/><PunchOutSetupResponse><StartPage><URL>${vendorOrigin}/cart/${carts.length}</URL></StartPage></PunchOutSetupResponse></Response></cXML>`);
            return;
        }
        const fixture = carts[Number(req.url.split('/').at(-1)) - 1];
        if (req.method !== 'GET' || !fixture) { res.writeHead(404).end(); return; }
        const source = `<?xml version="1.0"?>
<!DOCTYPE cXML SYSTEM "https://xml.cxml.org/schemas/cXML/1.2.067/cXML.dtd">
<cXML><Header/><Message><PunchOutOrderMessage><BuyerCookie>${fixture.cookie}</BuyerCookie>
<PunchOutOrderMessageHeader operationAllowed="edit"><Total><Money currency="USD">33.88</Money></Total>
<Shipping><Money currency="USD">3.20</Money><Description>Ground</Description></Shipping>
<Tax><Money currency="USD">1.10</Money><Description>Sales tax</Description></Tax>
</PunchOutOrderMessageHeader>
<ItemIn quantity="2.5"><ItemID><SupplierPartID>BX-17</SupplierPartID><SupplierPartAuxiliaryID>quote-17</SupplierPartAuxiliaryID></ItemID><ItemDetail>
<UnitPrice><Money currency="USD">12.3400</Money></UnitPrice><Description xml:lang="en">Box &amp; lid</Description><UnitOfMeasure>BX</UnitOfMeasure>
</ItemDetail></ItemIn>
<ItemIn quantity="3"><ItemID><SupplierPartID>LB-02</SupplierPartID></ItemID><ItemDetail>
<UnitPrice><Money currency="USD">1.01</Money></UnitPrice><Description xml:lang="en">Labels</Description><UnitOfMeasure>EA</UnitOfMeasure>
</ItemDetail></ItemIn></PunchOutOrderMessage></Message></cXML>`;
        fixture.source = source;
        const field = req.url.endsWith('/2') ? 'cXML-base64' : 'cXML-urlencoded';
        const cart = field === 'cXML-base64' ? Buffer.from(source).toString('base64') : source;
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><title>Local test catalog</title><h1>Local test catalog</h1>
<form action="${fixture.action}" method="post"><input type="hidden" name="${field}" value="${formValue(cart)}"><button>Return cart to Purse</button></form>`);
    } catch (error) {
        fixtureError = error.message;
        res.writeHead(500).end();
    }
});

let h, restored;
try {
    await new Promise(resolve => vendor.listen(0, resolve));
    vendorOrigin = 'http://localhost:' + vendor.address().port;
    h = await harness({ servePage: path => nativeWebResponse(path, bundle.outputFiles[0].text), mailRequest: async request => {
        if (new URL(request.url).origin !== vendorOrigin) return;
        try {
            return await fetch(request.url, {
                method: 'POST', headers: { 'content-type': request.headers.get('content-type') },
                body: await request.text(), redirect: 'manual',
            });
        }
        catch (error) { fixtureError = error.cause?.code ?? error.name; throw error; }
    } });
    purseOrigin = h.origin;
    await h.command('business', { name: 'PunchOut test company', currencies: ['USD'], locations: ['Denver'], costCentres: ['Operations'], projects: ['Office'] });
    const supplier = await h.command('supplier', { name: 'Local Supply', status: 'active', reason: 'Reviewed test supplier' });
    const requesterEmail = ['punchout-requester', 'example.test'].join('@');
    const requester = await h.member(requesterEmail, ['requester']);
    const other = await h.member(['punchout-other', 'example.test'].join('@'), ['requester']);
    await h.command('catalogue-grant', { email: requesterEmail, locations: ['Denver'] });
    await h.configureMail({ PURSE_PUNCHOUT_CATALOGUES: JSON.stringify([{
        id: 'local-supply', name: 'Local Supply', supplier: supplier.id, currency: 'USD',
        category: 'Office supplies', terms: 'Net 30', setupUrl: vendorOrigin + '/setup',
        from: { domain: 'NetworkID', identity: 'test-buyer' }, to: { domain: 'NetworkID', identity: 'test-supplier' },
        sharedSecret: vendorCredential, access: { locations: ['Denver'] },
    }]) });

    const input = { catalogue: 'local-supply', needDate: '2099-12-01', location: 'Denver', costCentre: 'Operations', project: 'Office' };
    assert.equal((await h.send(path + '/start', input)).status, 401);
    assert.equal((await h.send(path + '/complete', { session: crypto.randomUUID() })).status, 401);
    assert.deepEqual((await h.state(other)).data.punchoutCatalogues, []);
    assert.deepEqual((await h.state(requester)).data.punchoutCatalogues, [{ id: 'local-supply', name: 'Local Supply', currency: 'USD' }]);
    assert.equal((await h.send(path + '/start', input, other)).status, 403);
    assert.equal(carts.length, 0);

    async function pageFor(width) {
        const context = await browser.newContext({ viewport: { width, height: 1000 } });
        const [name, value] = requester.split('=');
        await context.addCookies([{ name, value, url: h.origin, sameSite: 'Lax' }]);
        return context.newPage();
    }

    async function shop(page) {
        await page.goto(h.origin + '/app?tab=Requests');
        await page.getByText('Shop a supplier catalog', { exact: true }).click();
        await page.getByLabel('Supplier catalog', { exact: true }).selectOption('local-supply');
        await page.getByLabel('Cart need date').fill(input.needDate);
        await page.getByLabel('Cart location').selectOption(input.location);
        await page.getByLabel('Cart cost centre').selectOption(input.costCentre);
        await page.getByLabel('Cart project').selectOption(input.project);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        const started = page.waitForResponse(r => r.url() === h.origin + path + '/start');
        await page.getByRole('button', { name: 'Open supplier catalog' }).click();
        const response = await started;
        assert.equal(response.status(), 200, fixtureError ?? (response.ok() ? undefined : await response.text()));
        await page.getByRole('heading', { name: 'Local test catalog' }).waitFor();
    }

    const page = await pageFor(1440);
    await shop(page);
    const postCart = (source, origin = h.origin) => page.request.post(origin + path + '/return', { form: { 'cXML-urlencoded': source } });
    for (const invalid of [
        { source: carts[0].source.replace('33.88', '33.89'), status: 400, error: /reported total differs/ },
        { source: carts[0].source.replaceAll('"USD"', '"EUR"'), status: 409, error: /currency differs/ },
        { source: carts[0].source.replace('</ItemDetail>', '</Mismatched>'), status: 400, error: /Invalid PunchOut cXML/ },
    ]) {
        const refusal = await postCart(invalid.source);
        assert.equal(refusal.status(), invalid.status);
        assert.match(await refusal.text(), invalid.error);
    }
    assert.equal((await h.state(requester)).data.request.length, 0);
    const returned = page.waitForResponse(r => r.url() === h.origin + path + '/return');
    const completed = page.waitForResponse(r => r.url() === h.origin + path + '/complete', { timeout: 10_000 }).catch(async error => {
        const current = new URL(page.url());
        throw new Error('Cart completion did not run on ' + current.pathname + ' (' +
            [...current.searchParams.keys()].join(', ') + '): ' +
            (await page.getByRole('alert').allTextContents()).join(' '), { cause: error });
    });
    await page.getByRole('button', { name: 'Return cart to Purse' }).click();
    const callback = await returned;
    assert.equal(callback.status(), 303);
    assert.equal(await callback.request().headerValue('cookie'), null, 'The cross-site form has no Purse session cookie');
    assert.equal((await completed).status(), 200);
    await page.waitForURL(url => url.searchParams.has('request'));
    const draftUrl = page.url();
    const draftId = new URL(draftUrl).searchParams.get('request');
    await page.getByRole('heading', { name: 'Local Supply cart · revision 1' }).waitFor();
    await page.getByRole('cell', { name: /BX-17/ }).waitFor();
    const disclosure = page.getByRole('region', { name: 'Supplier cart import' });
    await disclosure.getByText(/Supplier cart reported .*33.88/).waitFor();
    await disclosure.getByText(/ItemID\/SupplierPartAuxiliaryID/).waitFor();
    const initial = (await h.state(requester)).data.request;
    assert.equal(initial.length, 1);
    assert.equal(initial[0].id, draftId);
    assert.equal(initial[0].supplier, supplier.id);
    assert.equal(initial[0].status, 'draft');
    assert.equal(initial[0].totalMinor, 3818);
    assert.deepEqual(initial[0].lines.map(({ partNumber, description, quantity, unit, unitMinor }) => ({ partNumber, description, quantity, unit, unitMinor })), [
        { partNumber: 'BX-17', description: 'Box & lid', quantity: '2.5', unit: 'BX', unitMinor: 1234 },
        { partNumber: 'LB-02', description: 'Labels', quantity: '3', unit: 'EA', unitMinor: 101 },
    ]);

    await page.getByText('Revise or amend request', { exact: true }).click();
    await page.getByLabel('Quantity', { exact: true }).first().fill('4');
    assert.equal(await page.getByLabel('Unit price', { exact: true }).first().inputValue(), '12.34');
    await page.getByLabel('Amendment reason').fill('Update the quantity after reviewing the cart');
    await page.getByRole('button', { name: 'Save revised draft' }).click();
    await page.getByRole('heading', { name: 'Local Supply cart · revision 2' }).waitFor();
    await disclosure.getByText(/ItemID\/SupplierPartAuxiliaryID/).waitFor();

    await page.goto(vendorOrigin + '/cart/1');
    const replay = page.waitForResponse(r => r.url() === h.origin + path + '/complete');
    await page.getByRole('button', { name: 'Return cart to Purse' }).click();
    assert.equal((await replay).status(), 200);
    await page.waitForURL(draftUrl);
    assert.equal((await h.state(requester)).data.request.length, 1);
    assert.equal((await h.state(requester)).data.request[0].lines[0].quantity, '4');

    const session = new URL(await callback.headerValue('location'), h.origin).searchParams.get('punchout');
    assert.deepEqual((await h.send(path + '/complete', { session }, requester)).value, { request: draftId, duplicate: true });
    assert.equal((await h.send(path + '/complete', { session }, other)).status, 404);
    const crossSiteComplete = await page.request.post(h.origin + path + '/complete', {
        headers: { origin: vendorOrigin }, data: { session },
    });
    assert.equal(crossSiteComplete.status(), 403);
    const changed = await postCart(carts[0].source.replace('quantity="2.5"', 'quantity="1"').replace('33.88', '15.37'));
    assert.equal(changed.status(), 409);

    const restricted = await h.command('catalogue', {
        supplier: supplier.id, currency: 'USD', partNumber: 'BX-17', unit: 'BX', description: 'Hosted Box',
        unitMinor: 1200, category: 'Office supplies', approved: true, access: { departments: ['Operations'] },
        requiredAttachments: ['box-spec.pdf'],
    });
    const phone = await pageFor(390);
    await shop(phone);
    const secondReturn = phone.waitForResponse(r => r.url() === h.origin + path + '/return');
    const restrictedComplete = phone.waitForResponse(r => r.url() === h.origin + path + '/complete');
    await phone.getByRole('button', { name: 'Return cart to Purse' }).click();
    const staged = await secondReturn;
    assert.equal(staged.status(), 303);
    assert.equal((await restrictedComplete).status(), 403);
    await phone.getByRole('alert').filter({ hasText: 'Catalogue selection is outside requester access' }).waitFor();
    assert.equal((await h.state(requester)).data.request.length, 1);

    const archive = join(h.dir, 'punchout.rer');
    const archiveService = app => createPortability({ db: app.db, buckets: { ORIGINALS: app.originals }, policy: portability });
    const exported = await exportArchive(await archiveService(h), archive, []);
    assert.ok(exported.exclusions.tables.includes('p_punchout_sessions'));
    assert.ok(!exported.tables.some(table => table.name === 'p_punchout_sessions'));
    restored = await harness();
    await importArchive(await archiveService(restored), archive, []);
    assert.equal(await restored.db.prepare('SELECT count(*) FROM p_punchout_sessions').first('count(*)'), 0);
    const restoredDraft = (await restored.state()).data.request[0];
    assert.equal(restoredDraft.id, draftId);
    assert.equal(restoredDraft.lines[0].quantity, '4');
    assert.deepEqual(restoredDraft.punchout, (await h.state(requester)).data.request[0].punchout);
    assert.equal((await postCart(carts[1].source, restored.origin)).status(), 404);

    await h.command('catalogue-grant', { email: requesterEmail, locations: ['Denver'], departments: ['Operations'] });
    const secondSession = new URL(await staged.headerValue('location'), h.origin).searchParams.get('punchout');
    const concurrent = await Promise.all([
        h.send(path + '/complete', { session: secondSession }, requester),
        h.send(path + '/complete', { session: secondSession }, requester),
    ]);
    assert.deepEqual(concurrent.map(result => result.status), [200, 200]);
    assert.deepEqual(concurrent.map(result => result.value.duplicate).sort(), [false, true]);
    assert.equal(concurrent[0].value.request, concurrent[1].value.request);
    const matched = (await h.state(requester)).data.request.find(request => request.id === concurrent[0].value.request);
    assert.equal(matched.lines[0].catalogue, restricted.id);
    assert.equal(matched.lines[0].unitMinor, 1234);
    assert.deepEqual(matched.lines[0].requiredAttachments, ['box-spec.pdf']);
    const stopped = await h.send('/api/purse/command/submit', { id: matched.id, revision: 1 }, requester);
    assert.equal(stopped.status, 409);
    assert.match(stopped.value.error, /Required catalogue attachment missing/);

    await shop(phone);
    // Advance only the fixture session's deadline; the browser still uses the native return door.
    await h.db.prepare('UPDATE p_punchout_sessions SET expires_at=unixepoch()-1 WHERE request_id IS NULL').run();
    const expired = phone.waitForResponse(r => r.url() === h.origin + path + '/return');
    await phone.getByRole('button', { name: 'Return cart to Purse' }).click();
    assert.equal((await expired).status(), 410);
    assert.match(await (await expired).text(), /PunchOut session has expired/);
    const state = (await h.state()).data;
    assert.equal(state.request.length, 2);
    assert.equal(state.order.length, 0);
    assert.equal(state.commitment.length, 0);
    console.log('PunchOut browser journey passed at 1440 and 390: draft edits, corrected returns, catalogue access, concurrent replay, portable restore and expiry.');
} finally {
    await browser.close();
    await restored?.close();
    await h?.close();
    await new Promise(resolve => vendor.close(resolve));
}
