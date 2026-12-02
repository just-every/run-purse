import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { withFirstRun } from '@runeditrun/rer/modules/first-run';
import { createPortability } from '@runeditrun/rer/modules/portability';
import { exportArchive, importArchive } from '@runeditrun/rer/modules/portability/files';
import portability from '../scripts/installer/portability.mjs';
import { unverifiedHistory } from '../scripts/installer/restore-history.mjs';
import { reauthenticateErasure } from './erasure-flow.mjs';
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

const start = (h, content, env = {}) => withFirstRun({ fetch: () => new Response('OK') }, { content, apply: applyFirstRun })
    .fetch(new Request(h.origin), { DB: h.db, ...env });

test('company setup refuses currencies outside Purse’s two-decimal money model before writing any records', async t => {
    const h = await harness();
    t.after(() => h.close());
    for (const currency of ['JPY', 'KWD', 'ZZZ']) {
        await assert.rejects(applyFirstRun({ DB: h.db }, { ...company, currency }), { status: 400 });
        assert.equal((await h.db.prepare("SELECT COUNT(*) AS count FROM p_records WHERE business='main'").first()).count, 0);
    }
});

test('company setup writes one audited set of native settings and forms and preserves subsequent edits', async t => {
    const h = await harness();
    t.after(() => h.close());
    assert.equal(await companySetupComplete(h.db), false);
    await assert.rejects(applyFirstRun({ DB: h.db }, { ...company, purchaseCategories: [{ name: 'Invalid' }] }), /Choose a purchase type/);
    assert.equal((await h.state()).data.business.length, 0);
    assert.equal(await companySetupComplete(h.db), false);

    await start(h, company, { RER_DEMO: '1' });
    assert.equal(await companySetupComplete(h.db), false);
    const snapshot = () => h.db.prepare('SELECT kind, id, revision, value FROM p_records ORDER BY kind, id').all();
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

test('a held journal-less restore stays empty through owner setup and restores the original forms and audit', async t => {
    const source = await harness(), target = await harness();
    t.after(() => Promise.all([source.close(), target.close()]));
    const previousSignal = process.env.PURSE_RESTORE_JOURNAL;
    process.env.PURSE_RESTORE_JOURNAL = 'none';
    t.after(() => {
        if (previousSignal === undefined) delete process.env.PURSE_RESTORE_JOURNAL;
        else process.env.PURSE_RESTORE_JOURNAL = previousSignal;
    });
    const service = h => createPortability({ db: h.db, buckets: { ORIGINALS: h.originals }, policy: portability });
    const records = h => h.db.prepare("SELECT kind, id, value FROM p_records WHERE kind <> 'supplierMatchingKey' ORDER BY kind, id").all();
    await start(source, company);
    const archive = join(source.dir, 'company.rer');
    await exportArchive(await service(source), archive, []);
    const expected = await records(source);

    const restore = await service(target);
    await assert.rejects(importArchive(restore, archive, []), /erasure_history_unacknowledged/);
    await start(target, { ...company, name: 'Destination defaults' });
    const before = await target.send('/api/purse/erasure', undefined, target.owner);
    assert.equal(before.status, 200);
    assert.equal(before.value.empty, true);
    assert.equal(before.value.history.state, 'native');
    await reauthenticateErasure(target);
    const acknowledgment = await target.send('/api/purse/erasure/history', {
        revision: before.value.revision, acknowledgment: unverifiedHistory,
    }, target.owner);
    assert.equal(acknowledgment.status, 200);
    await importArchive(restore, archive, []);
    await start(target, company);
    assert.deepEqual((await records(target)).results, expected.results);
    const matching = await target.db.prepare("SELECT value FROM p_records WHERE kind='supplierMatchingKey'").first();
    assert.deepEqual(JSON.parse(matching.value), { id: 'main', secret: null, notRestored: true });
    assert.equal(await companySetupComplete(target.db), true);
});
