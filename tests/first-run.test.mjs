import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { withFirstRun } from '@runeditrun/rer/modules/first-run';
import { harness } from './purse-harness.mjs';

const { outputFiles } = await build({
    entryPoints: ['src/purse/first-run.ts'], bundle: true, write: false, platform: 'node', format: 'esm',
});
const { applyFirstRun, companySetupComplete } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'));

const company = {
    name: 'Cedar Quay Studio', timeZone: 'America/Halifax', currency: 'CAD',
    locations: ['Halifax workshop'], costCentres: ['Operations', 'Fabrication'], projects: ['Studio operations'],
    purchaseCategories: [{ name: 'Lighting components', purchaseType: 'goods' }],
};

test('company setup writes one audited set of native settings and forms and preserves subsequent edits', async t => {
    const h = await harness();
    t.after(() => h.close());
    assert.equal(await companySetupComplete(h.db), false);
    await assert.rejects(applyFirstRun({ DB: h.db }, { ...company, purchaseCategories: [{ name: 'Invalid' }] }), /Choose a purchase type/);
    assert.equal((await h.state()).data.business.length, 0);
    assert.equal(await companySetupComplete(h.db), false);

    const start = (content, env = {}) => withFirstRun({ fetch: () => new Response('OK') }, { content, apply: applyFirstRun })
        .fetch(new Request(h.origin), { DB: h.db, ...env });
    await start(company, { RER_DEMO: '1' });
    assert.equal(await companySetupComplete(h.db), false);
    const snapshot = () => h.db.prepare('SELECT kind, id, revision, value FROM p_records ORDER BY kind, id').all();
    await Promise.all([start(company), start(company)]);
    const initial = await snapshot();
    await start(company);
    assert.deepEqual((await snapshot()).results, initial.results);

    const { data } = await h.state();
    assert.deepEqual(data.business, [{
        id: 'main', name: company.name, timezone: company.timeZone, currencies: ['CAD'],
        locations: company.locations, costCentres: company.costCentres, projects: company.projects,
    }]);
    assert.deepEqual(data.intakeForm.map(form => ({ name: form.name, updatedBy: form.updatedBy, defaults: form.defaults })), [{
        name: 'Lighting components', updatedBy: 'installer',
        defaults: { category: 'Lighting components', currency: 'CAD', location: 'Halifax workshop',
            costCentre: '', project: 'Studio operations', allocations: [] },
    }]);
    for (const kind of ['member', 'supplier', 'policy', 'request', 'order']) assert.deepEqual(data[kind], []);
    const audit = await h.send('/api/purse/audit?action=company-first-run', undefined, h.owner);
    assert.equal(audit.status, 200);
    assert.deepEqual(audit.value.events.map(event => [event.actor, event.actorLabel, event.forms]), [
        ['installer', 'Purse setup', [data.intakeForm[0].id]],
    ]);
    const publication = await h.send('/api/purse/audit?action=intake-form', undefined, h.owner);
    assert.equal(publication.status, 200);
    assert.deepEqual(publication.value.events.map(event => [event.actor, event.record, event.version, event.consent]), [
        ['installer', data.intakeForm[0].id, 1, true],
    ]);
    assert.equal(await companySetupComplete(h.db), true);
    assert.equal((await h.send('/api/purse/state')).status, 401);

    await h.command('intake-form', { ...data.intakeForm[0], name: 'Owner-edited components', active: false, consent: true });
    await h.command('business', { ...data.business[0], name: 'Owner-edited studio' });
    const edited = await snapshot();
    await start({ ...company, name: 'Different setup name', currency: 'USD' });
    assert.deepEqual((await snapshot()).results, edited.results);
});

test('company setup preserves an existing owner-configured workspace', async t => {
    const h = await harness();
    t.after(() => h.close());
    const existing = await h.command('business', {
        name: 'Existing workspace', locations: ['Workshop'], costCentres: ['Operations'], projects: ['General'], currencies: ['USD'],
    });
    await applyFirstRun({ DB: h.db }, company);
    assert.equal(await companySetupComplete(h.db), false);
    const { data } = await h.state();
    assert.deepEqual(data.business, [existing]);
    assert.deepEqual(data.intakeForm, []);
});
