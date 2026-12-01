import assert from 'node:assert/strict';
import test from 'node:test';
import { harness } from './purse-harness.mjs';
import { rows, refuseUnchanged } from './approval-email-fixture.mjs';
import { validatePurchasingArchive } from '../scripts/installer/restore-validation.mjs';

const approverEmail = 'away@example.test';
const delegateEmail = 'cover@example.test';
const managerEmail = 'manager@example.test';
const memberScope = department => ({ role: 'approver', scope: { departments: [department] } });

async function managedApprover(h) {
    const confirm = email => {
        const message = h.messages.findLast(m => m.to.includes(email));
        const url = new URL(message.text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]);
        return h.send('/auth/confirm', { token: url.searchParams.get('token') }, email === 'owner@example.test' ? h.owner : '');
    };
    assert.equal((await h.send('/auth/step-up', { action: 'export' }, h.owner)).status, 202);
    assert.equal((await confirm('owner@example.test')).status, 303);
    const settings = async input => {
        const current = await h.send('/api/purse/scim', undefined, h.owner);
        assert.equal(current.status, 200);
        const response = await h.send('/api/purse/scim', { ...input, revision: current.value.revision }, h.owner);
        assert.equal(response.status, 200);
        return response.value;
    };
    await settings({ action: 'configure', issuer: 'https://absence.example.test', enabled: true, consent: true,
        mappings: [{ department: 'Operations', grants: [memberScope('Operations')] }] });
    const { token } = await settings({ action: 'create-token' });
    const user = 'urn:ietf:params:scim:schemas:core:2.0:User', enterprise = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
    const provision = async (email, manager) => {
        const response = await h.mf.dispatchFetch(h.origin + '/scim/v2/Users', {
            method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/scim+json' },
            body: JSON.stringify({ schemas: [user, enterprise], externalId: email, userName: email,
                [enterprise]: { department: 'Operations', ...(manager ? { manager: { value: manager } } : {}) } })
        });
        assert.equal(response.status, 201);
        return (await response.json()).id;
    };
    await provision(approverEmail, await provision(managerEmail));
    const login = async email => {
        assert.equal((await h.send('/auth/magic-link', { email })).status, 202);
        const response = await confirm(email);
        assert.equal(response.status, 303);
        assert.ok(response.cookie);
        return response.cookie;
    };
    return { approver: await login(approverEmail), manager: await login(managerEmail) };
}

test('APPROVAL-002 singleton approvals follow the local absence window and keep their queue age', async t => {
    const before = '2026-11-01T04:29:58.000Z', nextStepAt = '2026-11-01T04:29:59.000Z';
    const start = '2026-11-01T04:30:00.000Z', end = '2026-11-01T07:30:00.000Z';
    const h = await harness({ worker: 'tests/accrual-worker.ts', clock: before });
    t.after(() => h.close());
    await h.command('business', { name: 'Absence routing', currencies: ['USD'], locations: ['Denver'],
        costCentres: ['Operations', 'Finance'], projects: ['Office'] });
    const { approver, manager } = await managedApprover(h);
    const requester = await h.member('requester@example.test', ['requester']);
    const delegate = await h.member(delegateEmail, ['requester', 'approver']);
    const setDelegateScope = department => h.command('member', { email: delegateEmail, name: 'Coverage', active: true,
        grants: [{ role: 'requester' }, memberScope(department)] });
    await setDelegateScope('Operations');
    const outsiderEmail = 'different-scope@example.test';
    await h.member(outsiderEmail, ['approver']);
    await h.command('member', { email: outsiderEmail, name: 'Finance', active: true, grants: [memberScope('Finance')] });
    const supplier = await h.command('supplier', { name: 'Absence fixture supplier', status: 'active', reason: 'Reviewed supplier' });
    const policy = { currency: 'USD', project: 'Office', limitMinor: 100000, budgetMinor: 1000000 };
    await h.command('policy', { ...policy, name: 'Single approval', category: 'Office', approver: approverEmail });
    await h.command('policy', { ...policy, name: 'Sequential approval', category: 'Software', approver: managerEmail,
        approvalSteps: [{ email: approverEmail }] });
    await h.command('policy', { ...policy, name: 'Approval pool', category: 'Pool', approver: managerEmail,
        approvalSteps: [{ emails: [approverEmail, managerEmail], mode: 'any' }] });
    const submit = async (category = 'Office', cookie = requester) => {
        const request = await h.command('request', { title: category + ' purchase', supplier: supplier.id, currency: 'USD',
            needDate: '2026-12-01', location: 'Denver', costCentre: 'Operations', terms: 'Net 30',
            lines: [{ description: 'Requested item', quantity: '1', unitMinor: 100, category, project: 'Office' }] }, cookie);
        return h.command('submit', { id: request.id, revision: request.revision }, cookie);
    };
    const decide = (request, cookie, status = 200) => h.command('decision', {
        id: request.id, revision: request.revision, decision: 'approved', reason: 'Reviewed exact request'
    }, cookie, status);
    const view = async (request, cookie = requester) => (await h.state(cookie)).data.request.find(r => r.id === request.id);
    const window = { version: 0, enabled: true, delegate: delegateEmail, timezone: 'America/New_York',
        start: '2026-11-01T00:30', end: '2026-11-01T02:30' };
    const settingsPath = '/api/purse/command/approval-absence';
    await refuseUnchanged(h, settingsPath, window, '', 401);
    await refuseUnchanged(h, settingsPath, window, requester, 403);
    await refuseUnchanged(h, settingsPath, { ...window, delegate: outsiderEmail }, approver, 409);
    await refuseUnchanged(h, settingsPath, { ...window, start: '2026-11-01T01:30' }, approver, 400);
    await refuseUnchanged(h, settingsPath, { ...window, start: '2027-03-14T02:30', end: '2027-03-14T04:00' }, approver, 400);
    const saved = await h.command('approval-absence', window, approver);
    assert.equal(saved.window.startsAt, start);
    assert.equal(saved.window.endsAt, end, 'The UTC offset changes during this local window');
    assert.equal((await h.state(delegate)).data.approvalAbsence.window, undefined);
    await refuseUnchanged(h, settingsPath, window, approver, 409);

    const pending = await submit(), chain = await submit('Software'), pool = await submit('Pool');
    await h.setClock(nextStepAt);
    await decide(chain, manager);
    await decide(pool, manager);
    assert.equal((await view(pending)).approvalHolder, approverEmail);
    assert.equal((await view(chain)).pendingApproval[0].since, nextStepAt);
    await decide(pending, delegate, 403);

    await h.setClock(start);
    for (const [request, since] of [[pending, before], [chain, nextStepAt]]) {
        const state = await view(request);
        assert.equal(state.approvalHolder, delegateEmail);
        assert.match(state.pendingApproval[0].reason, /Out of office/);
        assert.equal(state.pendingApproval[0].since, since);
        assert.equal((await view(request, approver)).mayApprove, false);
        assert.equal((await view(request, delegate)).mayApprove, true);
        await decide(request, approver, 403);
    }
    assert.deepEqual((await view(pool)).pendingApproval[0].emails, [approverEmail, managerEmail]);
    const newPending = await submit(), decided = await submit(), self = await submit('Office', delegate);
    const decidedChain = await submit('Software');
    await decide(decidedChain, manager);
    await decide(decidedChain, delegate);
    assert.equal((await view(newPending)).approvalHolder, delegateEmail);
    assert.equal((await view(newPending)).pendingApproval[0].since, start);
    assert.equal((await view(self, delegate)).approvalHolder, managerEmail);
    assert.match((await view(self, delegate)).pendingApproval[0].reason, /manager reviewing/);
    await decide(self, delegate, 403);
    await decide(self, manager);
    await decide(decided, delegate);

    await setDelegateScope('Finance');
    assert.deepEqual((await view(pending)).pendingApproval[0].emails, []);
    await decide(pending, delegate, 403);
    await decide(pending, approver, 403);
    await setDelegateScope('Operations');
    assert.equal((await view(pending)).approvalHolder, delegateEmail);
    const cleared = await h.command('approval-absence', { version: saved.version, enabled: false }, approver);
    assert.equal((await view(pending)).approvalHolder, approverEmail);
    assert.equal((await view(pending)).pendingApproval[0].since, before);
    await h.command('approval-absence', { ...window, version: cleared.version }, approver);
    assert.equal((await view(pending)).approvalHolder, delegateEmail);

    await h.setClock(end);
    for (const [request, since] of [[pending, before], [chain, nextStepAt], [newPending, start]]) {
        const state = await view(request);
        assert.equal(state.approvalHolder, approverEmail);
        assert.equal(state.pendingApproval[0].since, since);
        assert.equal(state.pendingApproval[0].outOfOffice, undefined);
        await decide(request, delegate, 403);
        assert.equal((await decide(request, approver)).status, 'approved');
    }
    assert.equal((await h.command('convert', { id: decided.id, revision: 1 })).status, 'prepared');
    assert.equal((await h.command('convert', { id: decidedChain.id, revision: 1 })).status, 'prepared');
    assert.equal((await h.command('convert', { id: self.id, revision: 1 })).status, 'prepared');
    const decisions = (await h.state()).data.decision;
    assert.equal(decisions.find(d => d.request === decided.id).outOfOffice.mode, 'delegate');
    assert.equal(decisions.find(d => d.request === self.id).outOfOffice.mode, 'manager');
    assert.equal(validatePurchasingArchive(await rows(h)), true);
});
