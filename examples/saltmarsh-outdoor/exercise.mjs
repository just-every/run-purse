import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { current, session } from '../../tests/browser-journey.mjs';

const [mode, checkout, port] = process.argv.slice(2);
assert.ok(['seed', 'check', 'recover-view'].includes(mode) && checkout && /^\d{1,5}$/.test(port ?? '') && Number(port) > 0 && Number(port) <= 65535,
    'Usage: node examples/saltmarsh-outdoor/exercise.mjs seed|check|recover-view CHECKOUT PORT');

const root = resolve(checkout);
const origin = 'http://127.0.0.1:' + port;
const settings = JSON.parse(await readFile(new URL('./settings.json', import.meta.url)));
const category = settings.intakeForm.defaults.category;
const title = 'Restock recycled shipping cartons';
const hiddenTitle = 'Portland product photography props';
const attachmentBytes = Buffer.from('Synthetic Maine packaging quote\r\n20 carton bundles for USD 164.00\r\n');
const browser = await chromium.launch({ headless: true, executablePath: process.env.PURSE_CHROMIUM_EXECUTABLE_PATH });
const signIn = who => session(browser, root, origin, who, 1440);

async function post(context, path, data, status) {
    const response = await context.request.post(origin + path, { headers: { origin }, data });
    assert.equal(response.status(), status, path + ' returned an unexpected status');
    return response.json();
}

const command = (context, operation, data) => post(context, '/api/purse/command/' + operation, data, 200);

try {
    const { context: owner, page: ownerPage } = await signIn('owner');
    if (mode === 'seed') {
        const { data } = await current(owner, origin);
        for (const kind of ['business', 'request', 'order', 'supplier', 'member', 'policy', 'intakeForm']) {
            assert.equal(data[kind].length, 0, 'Use a fresh disposable installation. Found existing ' + kind + ' data.');
        }
        await command(owner, 'business', settings.business);
        for (const member of [settings.requester, settings.approver]) {
            await command(owner, 'member', { ...member, createOnly: true });
        }
        await command(owner, 'policy', settings.policy);
        const form = await command(owner, 'intake-form', settings.intakeForm);
        const supplier = await command(owner, 'supplier', {
            name: 'Kennebec Packaging Supply', status: 'preferred', reason: 'Synthetic approved Maine carton vendor',
        });
        await command(owner, 'request', {
            title: hiddenTitle, supplier: supplier.id, currency: 'USD', location: 'Portland office, ME',
            costCentre: 'E-commerce', needDate: '2027-01-15', terms: 'Net 30',
            lines: [{ description: 'Paper backdrops', quantity: '1', unitMinor: 2000, category: 'Studio supplies', project: 'Retail operations' }],
        });

        const { context: requester, page } = await signIn('requester');
        await page.getByLabel('Start a category request', { exact: true }).selectOption(form.id);
        const guided = page.getByRole('form', { name: 'Category request form' });
        await guided.getByText('Coding and cost split', { exact: true }).click();
        assert.equal(await guided.getByLabel('Category', { exact: true }).inputValue(), category);
        for (const [label, value] of Object.entries({
            'Request title': title, 'Need date': '2027-01-15', Description: 'Recycled carton bundles',
            Quantity: '20', 'Unit price': '8.20', 'Supplier-supplied terms': 'Net 30',
        })) await guided.getByLabel(label, { exact: true }).fill(value);
        await guided.getByLabel('Supplier', { exact: true }).selectOption(supplier.id);
        await guided.getByRole('button', { name: 'Create purchase request draft' }).click();
        const completed = page.getByRole('region', { name: 'Completed category draft' });
        await completed.getByRole('button', { name: 'Submit for approval' }).click();
        await completed.getByRole('alert').filter({ hasText: 'Attach required file: supplier-quote' }).waitFor();
        const request = (await current(requester, origin)).data.request.find(row => row.title === title);
        await command(requester, 'attachment', {
            kind: 'request', record: request.id, name: 'supplier-quote.txt', mediaType: 'text/plain', base64: attachmentBytes.toString('base64'),
        });
        await completed.getByRole('button', { name: 'Submit for approval' }).click();
        await completed.getByText('Submitted for approval', { exact: true }).waitFor();
        const { context: approver } = await signIn('approver');
        await command(approver, 'decision', { id: request.id, revision: request.revision, decision: 'approved', reason: 'Checked quoted cartons against the warehouse budget' });
        await post(owner, '/api/purse/saved-reports', settings.report, 200);
    }

    const { data } = await current(owner, origin);
    const request = data.request.find(row => row.title === title);
    const hidden = data.request.find(row => row.title === hiddenTitle);
    assert.ok(request && hidden, 'The two Saltmarsh requests must be present');
    for (const [field, value] of Object.entries(settings.business)) {
        assert.deepEqual(data.business[0][field], value, 'Business field changed: ' + field);
    }
    assert.equal(request.lines[0].category, category);
    const form = data.intakeForm.find(row => row.name === settings.intakeForm.name);
    assert.deepEqual(form.requiredFiles, settings.intakeForm.requiredFiles);
    assert.equal(form.defaults.category, category);
    assert.equal(request.status, 'approved');
    assert.ok(data.decision.some(decision => decision.request === request.id && decision.revision === request.revision && decision.decision === 'approved'));
    const policy = data.policy.find(policy => policy.name === settings.policy.name);
    assert.equal(policy.limitMinor, 75000);
    assert.equal(policy.budgetMinor, 450000);
    assert.deepEqual(data.member.find(member => member.email === settings.requester.email).grants[0].scope, settings.requester.grants[0].scope);

    const { context: requester, page } = await signIn('requester');
    const lobby = await (await ownerPage.request.get(origin + '/')).text();
    assert.ok(lobby.includes(settings.branding.APP_NAME) && lobby.includes(settings.branding.PRIMARY_COLOR));
    assert.ok((await (await ownerPage.request.get(origin + '/signin')).text()).includes(settings.branding.APP_NAME));
    await page.getByRole('article').filter({ hasText: title }).getByText(category, { exact: false }).waitFor();
    const state = await current(requester, origin);
    assert.deepEqual(state.actor.roles, ['requester']);
    assert.deepEqual(state.data.request.map(row => row.id), [request.id]);
    const results = await requester.request.get(origin + '/api/purse/search?' + new URLSearchParams({ kind: 'request', coding: category }));
    assert.equal(results.status(), 200);
    assert.deepEqual((await results.json()).results.map(row => row.id), [request.id]);
    const hiddenSearch = await requester.request.get(origin + '/api/purse/search?' + new URLSearchParams({ kind: 'request', id: hidden.id }));
    assert.equal(hiddenSearch.status(), 200);
    assert.equal((await hiddenSearch.json()).total, 0);
    await post(requester, '/api/purse/command/decision', { id: request.id, revision: request.revision, decision: 'approved', reason: 'Verify approval authority' }, 403);
    await post(requester, '/api/purse/command/request', {
        title: 'Out-of-scope order', supplier: request.supplier, currency: 'USD', location: 'Portland office, ME',
        costCentre: 'E-commerce', needDate: '2027-01-15', terms: 'Net 30',
        lines: [{ description: 'Paper backdrops', quantity: '1', unitMinor: 2000, category: 'Studio supplies', project: 'Retail operations' }],
    }, 403);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('region', { name: 'Notification preferences', exact: true }).waitFor();
    assert.equal(await page.getByRole('region', { name: 'People', exact: true }).count(), 0);
    const original = data.attachment.find(file => file.record === request.id && file.name === 'supplier-quote.txt');
    const download = await requester.request.get(origin + '/api/purse/download/attachment/' + original.id);
    assert.equal(download.status(), 200);
    assert.deepEqual(await download.body(), attachmentBytes);
    const reports = await owner.request.get(origin + '/api/purse/saved-reports');
    assert.equal(reports.status(), 200);
    const saved = await reports.json();
    const matchingView = view => view.name === settings.report.name
        && Object.keys(view.filters).length === Object.keys(settings.report.filters).length
        && Object.entries(settings.report.filters).every(([name, value]) => view.filters[name] === value);
    let report = saved.definitions.find(matchingView);
    if (mode === 'recover-view' && !report) {
        report = await post(owner, '/api/purse/saved-reports', settings.report, 200);
        console.log('Recreated the configured saved view under the current native owner');
    }
    if (report) {
        assert.ok(matchingView(report));
        const csv = await owner.request.get(origin + '/api/purse/saved-reports/' + report.id + '/csv');
        assert.equal(csv.status(), 200);
        assert.ok((await csv.text()).includes(category));
        console.log('Saved CSV includes the warehouse category');
    } else {
        assert.equal(mode, 'check', 'The source or newly recovered view should be visible to its creator');
        const response = await owner.request.get(origin + '/api/purse/spend-report?' + new URLSearchParams(settings.report.filters));
        assert.equal(response.status(), 200);
        assert.ok((await response.json()).rows.some(row => row.category === category));
        console.log('Warehouse spend survived; use recover-view to recreate the source owner’s private view');
    }
    console.log('Saltmarsh verified: brand, scoped requester, category search, required quote, approval and original bytes');
} finally {
    await browser.close();
}
