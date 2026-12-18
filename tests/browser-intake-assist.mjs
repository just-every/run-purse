import assert from 'node:assert/strict';
import { join } from 'node:path';

export async function intakeAssistJourney({ h, context, width, evidence, requester, supplier }) {
    const cmd = h.command;
    const approverEmail = 'equipment-approver@example.test';
    const approver = await h.member(approverEmail, ['approver']);
    const outsider = await h.member('another-requester@example.test', ['requester']);
    const finance = await h.member('equipment-finance@example.test', ['finance-viewer']);
    await cmd('policy', { name: 'Equipment authority', currency: 'USD', category: 'Laptop hardware', project: 'Office',
        approver: approverEmail, limitMinor: 1000000, budgetMinor: 5000000,
        approvalSteps: [{ email: 'synthetic-purse-1602@example.test', minMinor: 400000 }] });
    const laptop = await cmd('catalogue', { description: 'Engineering Laptop 14 inch', partNumber: 'LT-14', supplier: supplier.id,
        currency: 'USD', unitMinor: 129900, category: 'Laptop hardware', project: 'Office', approved: true });
    const oldPurchase = async (title, cookie) => {
        const request = await cmd('request', { title, supplier: supplier.id, currency: 'USD', needDate: '2026-11-01',
            location: 'Denver', costCentre: 'Operations', terms: 'Historical supplier terms',
            lines: [{ catalogue: laptop.id, quantity: '1', glAccount: '6420' }] }, cookie);
        const revision = { id: request.id, revision: request.revision };
        await cmd('submit', revision, cookie);
        await cmd('decision', { ...revision, decision: 'approved', reason: 'Reviewed equipment purchase' }, approver);
        const order = await cmd('convert', revision);
        return cmd('issue', { id: order.id, revision: order.revision, reason: 'Record past issuance' });
    };
    const past = await oldPurchase('Requester equipment order', requester);
    const privateOrder = await oldPurchase('Another requester’s equipment order', outsider);
    const current = await cmd('catalogue', { ...laptop, unitMinor: 148900 });
    const restricted = await cmd('catalogue', { ...laptop, id: undefined, description: 'Aardvark restricted laptop',
        access: { roles: ['buyer'] }, unitMinor: 500 });
    await cmd('catalogue', { ...laptop, id: undefined, description: 'Aardvark expired laptop', validUntil: '2000-01-01' });

    const description = 'I need laptops for new hires';
    const commandPath = '/api/purse/command/intake-assist';
    assert.equal((await h.send(commandPath, { description })).status, 401);
    await cmd('intake-assist', { description }, finance, 403);
    await cmd('intake-assist', { description }, requester, 409);
    const ownerDevice = await context(h.owner, width);
    const settingsPage = await ownerDevice.newPage();
    await settingsPage.goto(h.origin + '/app?tab=Settings');
    const controls = settingsPage.getByRole('region', { name: 'Agent controls', exact: true });
    await controls.getByLabel('Native agent').selectOption('AGENT-001');
    await controls.getByLabel('Agent purchase type').fill('Laptop hardware');
    await controls.getByLabel('Agent state').selectOption('yes');
    await controls.getByLabel('Agent control reason').fill('Enable local drafting of equipment requests');
    await controls.getByRole('button', { name: 'Save agent controls' }).click();
    await controls.getByRole('row').filter({ hasText: 'Request drafting' }).getByText('Enabled', { exact: true }).waitFor();
    await cmd('intake-assist', { description, quantity: '3', bankAccount: 'synthetic-protected-value' }, requester, 400);
    await cmd('intake-assist', { description, quantity: '3', submit: true }, requester, 400);
    await cmd('intake-assist', { description, quantity: null }, requester, 400);
    assert.ok((await cmd('intake-assist', { description: 'I need 14-inch laptops' }, requester)).question);

    const device = await context(requester, width);
    const page = await device.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const state = async () => (await h.state()).data;
    const before = await state();
    await page.goto(h.origin + '/app?tab=Requests');
    const panel = page.getByRole('region', { name: 'Guided purchase intake' });
    const entry = panel.getByRole('form', { name: 'Draft from a description' });
    const draftForm = panel.getByRole('form', { name: 'Assisted purchase draft' });
    const sources = draftForm.getByRole('region', { name: 'Drafting sources' });
    const route = draftForm.getByRole('region', { name: 'Predicted approval route' });
    await panel.locator('summary').filter({ hasText: 'Draft from a description' }).click();
    await entry.getByLabel('Describe what you need').fill(description);
    await entry.getByRole('button', { name: 'Draft my request' }).click();
    const followUp = entry.getByLabel('How many do you need?');
    await followUp.waitFor();
    assert.equal((await h.state(requester)).data.intakeDraft.length, 0);
    assert.equal((await state()).audit.length, before.audit.length);
    await followUp.fill('3');
    const drafting = page.waitForResponse(response => response.url().endsWith(commandPath));
    await entry.getByRole('button', { name: 'Use quantity and draft' }).click();
    const response = await drafting;
    assert.equal(response.status(), 200);
    const { draft } = await response.json();
    assert.deepEqual(draft.assistance.sources.map(source => [source.kind, source.id, source.unitMinor]),
        [['catalogue', current.id, 148900], ['order', past.id, 129900]]);
    assert.ok(!JSON.stringify(draft).includes(privateOrder.id));
    assert.ok(!JSON.stringify(draft).includes(restricted.id));
    const { agentRun, proposedAction } = await state();
    const run = agentRun.find(row => row.id === draft.id);
    const proposal = proposedAction.find(row => row.id === run.proposals[0].id);
    assert.deepEqual(run.inputs, { description, quantity: '3' });
    assert.deepEqual(run.references.map(source => source.id), [current.id, past.id]);
    assert.deepEqual(run.messages, []);
    assert.deepEqual(run.outcomes, [{ status: 'draft-saved', draft: draft.id, version: 1 }]);
    assert.equal(proposal.status, 'executed');
    assert.equal(proposal.executedBy, draft.requester);
    const download = '/api/purse/download/agentRun/' + run.id;
    assert.deepEqual((await h.send(download, undefined, h.owner)).value, run);
    assert.equal((await h.send(download, undefined, requester)).status, 403);
    await cmd('execute-action', { id: proposal.id }, requester, 403);
    await cmd('execute-action', { id: proposal.id }, h.owner, 403);
    await sources.getByText('Current catalogue price · Engineering Laptop 14 inch · LT-14 · $1,489.00 per unit').waitFor();
    assert.equal(await sources.getByRole('link', { name: past.number, exact: true }).getAttribute('href'), '/app?tab=Orders&receipt=' + past.id);
    await sources.getByText(/\$1,299\.00 per unit/).waitFor();
    await route.getByText('Equipment authority · ' + approverEmail).waitFor();
    await route.getByText(/synthetic-purse-1602@example\.test/).waitFor();
    assert.equal(await draftForm.getByLabel('Quantity', { exact: true }).inputValue(), '3');
    assert.equal(await draftForm.getByLabel('Unit price', { exact: true }).inputValue(), '1489.00');
    await draftForm.getByText('Coding and cost split', { exact: true }).click();
    assert.equal(await draftForm.getByLabel('GL account', { exact: true }).inputValue(), '6420');
    assert.equal(await panel.getByRole('button', { name: 'Submit for approval', exact: true }).count(), 0);
    await cmd('intake-route', { id: draft.id, version: draft.version }, outsider, 403);
    assert.ok(!(await h.state(outsider)).data.intakeDraft.some(row => row.id === draft.id));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: join(evidence, `AGENT-001-draft-${width}.png`), fullPage: true });

    await page.reload();
    await panel.getByRole('button', { name: 'Resume ' + description, exact: true }).click();
    await sources.getByRole('link', { name: past.number, exact: true }).waitFor();
    await draftForm.getByLabel('Request title', { exact: true }).fill('Four laptops for new hires');
    await draftForm.getByLabel('Quantity', { exact: true }).fill('4');
    await draftForm.getByLabel('Need date', { exact: true }).fill('2026-12-15');
    await draftForm.getByLabel('Supplier-supplied terms', { exact: true }).fill('Reviewed quote, net 30');
    await draftForm.getByRole('button', { name: 'Preview approval route' }).click();
    await route.getByText('Predicted from current policy. Submission checks it again.').waitFor();
    const unchanged = await state();
    for (const kind of ['request', 'decision', 'commitment', 'order']) assert.deepEqual(unchanged[kind], before[kind]);
    const creating = page.waitForResponse(result => result.url().endsWith('/command/intake-complete'));
    await draftForm.getByRole('button', { name: 'Create purchase request draft' }).click();
    const createdResponse = await creating;
    assert.equal(createdResponse.status(), 200);
    const created = await createdResponse.json();
    await panel.getByRole('status').filter({ hasText: 'Purchase request draft created; not submitted' }).waitFor();
    assert.equal(created.status, 'draft');
    assert.equal(created.title, 'Four laptops for new hires');
    assert.equal(created.totalMinor, 595600);
    assert.equal((await state()).request.find(row => row.id === created.id).status, 'draft');
    for (const kind of ['decision', 'commitment', 'order']) assert.deepEqual((await state())[kind], before[kind]);
    await panel.getByRole('button', { name: 'Submit for approval', exact: true }).click();
    await panel.getByRole('status').filter({ hasText: 'Submitted for approval' }).waitFor();
    const submitted = await state();
    assert.equal(submitted.request.find(row => row.id === created.id).status, 'pending');
    assert.deepEqual(submitted.decision, before.decision);
    assert.deepEqual(submitted.order, before.order);
    assert.deepEqual(errors, []);

    const inferred = await cmd('intake-assist', { description: 'Order three laptops for 2026-12-15' }, requester);
    assert.equal(inferred.draft.fields.lines[0].quantity, '3');
    assert.equal(inferred.draft.fields.needDate, '2026-12-15');
    const decimal = await cmd('intake-assist', { description: 'Order 2.5 laptops' }, requester);
    assert.equal(decimal.draft.fields.lines[0].quantity, '2.5');
    const forged = await cmd('intake-draft', { id: decimal.draft.id, version: decimal.draft.version,
        fields: { ...decimal.draft.fields, lines: [{ ...decimal.draft.fields.lines[0], catalogue: restricted.id }] } }, requester);
    const inaccessible = await cmd('intake-route', { id: forged.id, version: forged.version }, requester);
    assert.equal(inaccessible.ready, false);
    assert.match(inaccessible.message, /outside requester access/);
    await cmd('intake-complete', { id: forged.id, version: forged.version, consent: true }, requester, 403);
    await cmd('catalogue', { ...current, unitMinor: 149900 });
    const saved = await cmd('intake-draft', { id: inferred.draft.id, version: inferred.draft.version,
        fields: { ...inferred.draft.fields, terms: 'Reviewed quote' } }, requester);
    assert.ok(saved.assistance.unavailable);
    await cmd('intake-complete', { id: saved.id, version: saved.version, consent: true }, requester, 409);
    await page.reload();
    await panel.getByRole('button', { name: 'Resume Order three laptops for 2026-12-15', exact: true }).click();
    await sources.getByText('Some original sources changed or are unavailable.', { exact: false }).waitFor();
    await draftForm.getByLabel('Description', { exact: true }).fill('Laptop with reviewed specification');
    await draftForm.getByRole('button', { name: 'Review current catalogue price' }).click();
    assert.equal(await draftForm.getByLabel('Unit price', { exact: true }).inputValue(), '1499.00');
    assert.equal(await draftForm.getByLabel('Description', { exact: true }).inputValue(), 'Laptop with reviewed specification');
    await draftForm.getByRole('button', { name: 'Preview approval route' }).click();
    await route.getByText('Predicted from current policy. Submission checks it again.').waitFor();
    await cmd('agent-pause', { agent: 'AGENT-001', reason: 'Pause after local review' });
    await cmd('intake-assist', { description, quantity: '3' }, requester, 409);
    console.log('AGENT-001 assisted drafting and explicit submission passed at ' + width);
}
