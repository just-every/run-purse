import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { withFirstRun } from '@runeditrun/rer/modules/first-run';
import { harness } from './purse-harness.mjs';
import declaration from '../src/first-run.json' with { type: 'json' };

const firstRun = async () => {
    const { outputFiles } = await build({
        entryPoints: ['src/purse/first-run.ts'], bundle: true, write: false, platform: 'node', format: 'esm',
    });
    return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'));
};

export const company = {
    name: 'Cedar Quay Studio', timeZone: 'America/Halifax', currency: 'CAD',
    locations: ['Halifax workshop'], costCentres: ['Operations', 'Fabrication'], projects: ['Studio operations'],
    purchaseCategories: [{ name: 'Lighting components', purchaseType: 'goods' }],
};

export async function companyStart() {
    const { applyFirstRun, companySetupComplete } = await firstRun();
    const start = (h, content = company, env = {}) => withFirstRun(
        { fetch: () => new Response(null, { status: 204 }) }, { content, apply: applyFirstRun },
    ).fetch(new Request(h.origin), { DB: h.db, ...env });
    return { applyFirstRun, companySetupComplete, start };
}

async function publications(h) {
    const response = await h.send('/api/purse/audit?action=intake-form', undefined, h.owner);
    assert.equal(response.status, 200);
    return response.value.events;
}

async function verifyBrandingOnly(start) {
    const h = await harness();
    try {
        await start(h, null);
        assert.deepEqual((await h.state()).data.intakeForm, []);
        assert.deepEqual(await publications(h), []);

        const defaults = Object.fromEntries(Object.entries(declaration.takes).map(([field, take]) => [field, take.default]));
        await start(h, { name: 'Cedar Quay Studio', timeZone: 'America/Halifax', currency: 'CAD', ...defaults });
        const { data } = await h.state();
        assert.deepEqual(data.intakeForm.map(form => [form.name, form.active]).sort(), [['Goods', false], ['Services', false]]);
        assert.deepEqual(await publications(h), []);
        const requester = await h.member('default-requester@example.test', ['requester']);
        assert.deepEqual((await h.state(requester)).data.intakeForm, []);
    } finally {
        await h.close();
    }
}

export async function verifyCompanyFirstRun() {
    const { applyFirstRun, companySetupComplete, start } = await companyStart();
    await verifyBrandingOnly(start);
    const h = await harness();
    try {
        const snapshot = () => h.db.prepare('SELECT kind, id, revision, value FROM p_records ORDER BY kind, id').all();
        for (const currency of ['JPY', 'KWD', 'ZZZ']) {
            await assert.rejects(applyFirstRun({ DB: h.db }, { ...company, currency }), { status: 400 });
            assert.deepEqual((await snapshot()).results, []);
        }
        assert.equal(await companySetupComplete(h.db), false);
        await assert.rejects(applyFirstRun({ DB: h.db }, { ...company, purchaseCategories: [{ name: 'Invalid' }] }), /Choose a purchase type/);
        assert.equal((await h.state()).data.business.length, 0);
        assert.equal(await companySetupComplete(h.db), false);

        await start(h, company, { RER_DEMO: '1' });
        assert.equal(await companySetupComplete(h.db), false);
        await Promise.all([start(h, company), start(h, company)]);
        const initial = await snapshot();
        await start(h, company);
        assert.deepEqual((await snapshot()).results, initial.results);

        const { data, actor } = await h.state();
        assert.deepEqual(data.business, [{
            id: 'main', name: company.name, timezone: company.timeZone, currencies: ['CAD'],
            locations: company.locations, costCentres: company.costCentres, projects: company.projects,
        }]);
        assert.deepEqual(data.intakeForm.map(form => ({ name: form.name, active: form.active, updatedBy: form.updatedBy, defaults: form.defaults })), [{
            name: 'Lighting components', active: false, updatedBy: 'installer',
            defaults: { category: 'Lighting components', currency: 'CAD', location: 'Halifax workshop',
                costCentre: '', project: 'Studio operations', allocations: [] },
        }]);
        for (const kind of ['member', 'supplier', 'policy', 'request', 'order']) assert.deepEqual(data[kind], []);
        const audit = await h.send('/api/purse/audit?action=company-first-run', undefined, h.owner);
        assert.equal(audit.status, 200);
        assert.deepEqual(audit.value.events.map(event => [event.actor, event.actorLabel, event.forms]), [
            ['installer', 'Purse setup', [data.intakeForm[0].id]],
        ]);
        assert.equal(Object.hasOwn(audit.value.events[0], 'consent'), false);
        assert.deepEqual(await publications(h), []);
        assert.equal(await companySetupComplete(h.db), true);
        assert.equal((await h.send('/api/purse/state')).status, 401);

        const requester = await h.member('configured-requester@example.test', ['requester']);
        const draft = data.intakeForm[0];
        assert.deepEqual((await h.state(requester)).data.intakeForm, []);
        const useDraft = await h.send('/api/purse/command/intake-draft', { fields: { intakeForm: draft.id } }, requester);
        assert.equal(useDraft.status, 409);
        const publish = { ...draft, name: 'Owner-edited components', active: true };
        assert.equal((await h.send('/api/purse/command/intake-form', publish, h.owner)).status, 400);
        assert.equal((await h.send('/api/purse/command/intake-form', { ...publish, consent: true }, requester)).status, 403);
        assert.deepEqual(await publications(h), []);
        assert.deepEqual((await h.state()).data.intakeForm, [draft]);

        const approved = await h.command('intake-form', { ...publish, consent: true });
        assert.equal(approved.id, draft.id);
        assert.equal(approved.version, draft.version + 1);
        assert.equal(approved.active, true);
        assert.equal(approved.updatedBy, actor.id);
        assert.deepEqual((await h.state(requester)).data.intakeForm, [approved]);
        assert.deepEqual((await publications(h)).map(event => [event.actor, event.record, event.version, event.consent]), [
            [actor.id, approved.id, approved.version, true],
        ]);
        await h.command('business', { ...data.business[0], name: 'Owner-edited studio' });
        const edited = await snapshot();
        await start(h, { ...company, name: 'Different setup name', currency: 'USD' });
        assert.deepEqual((await snapshot()).results, edited.results);
    } finally {
        await h.close();
    }
    console.log('Company first run passed: private default and configured category drafts, confirmed native publish, refused currencies, demo isolation and replay');
}
