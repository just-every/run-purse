import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { DOMParser } from '@xmldom/xmldom';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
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
<ItemIn quantity="2.5"><ItemID><SupplierPartID>BX-17</SupplierPartID></ItemID><ItemDetail>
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

let h;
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
    const changed = await page.request.post(h.origin + path + '/return', { form: { 'cXML-urlencoded': carts[0].source.replace('quantity="2.5"', 'quantity="1"') } });
    assert.equal(changed.status(), 409);

    const phone = await pageFor(390);
    await shop(phone);
    // Advance only the fixture session's deadline; the browser still uses the native return door.
    await h.db.prepare('UPDATE p_punchout_sessions SET expires_at=unixepoch()-1 WHERE request_id IS NULL').run();
    const expired = phone.waitForResponse(r => r.url() === h.origin + path + '/return');
    await phone.getByRole('button', { name: 'Return cart to Purse' }).click();
    assert.equal((await expired).status(), 410);
    assert.match(await (await expired).text(), /PunchOut session has expired/);
    const state = (await h.state()).data;
    assert.equal(state.request.length, 1);
    assert.equal(state.order.length, 0);
    assert.equal(state.commitment.length, 0);
    console.log('PunchOut browser journey passed at 1440 and 390: native draft, edit, replay, and expired return.');
} finally {
    await browser.close();
    await h?.close();
    await new Promise(resolve => vendor.close(resolve));
}
