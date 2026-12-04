import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { withFirstRun } from '@runeditrun/rer/modules/first-run';
import { harness } from './purse-harness.mjs';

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

export async function verifyCompanyFirstRun() {
    const { applyFirstRun, companySetupComplete, start } = await companyStart();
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
        await start(h, { ...company, name: 'Different setup name', currency: 'USD' });
        assert.deepEqual((await snapshot()).results, edited.results);
    } finally {
        await h.close();
    }
    console.log('Company first run passed: native settings and published request forms, refused currencies, demo isolation, replay and owner edits');
}
