import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createPortability } from '@runeditrun/rer/modules/portability';
import { exportArchive, importArchive } from '@runeditrun/rer/modules/portability/files';
import portability from '../scripts/installer/portability.mjs';
import { harness } from './purse-harness.mjs';

const format = 'coupa-supplier-information';
const filename = 'coupa-supplier-information.csv';
const fixture = await readFile(new URL('./fixtures/' + filename, import.meta.url), 'utf8');
const csvWithBomAndCrlf = '\uFEFF' + fixture.replaceAll('\n', '\r\n');

async function importCall(h, action, body, status = 200, cookie = h.owner) {
    const result = await h.send('/api/purse/import/' + action, body, cookie);
    assert.equal(result.status, status, JSON.stringify(result.value));
    return result.value;
}

test('Coupa Supplier Information CSV is reviewed, retained, idempotent and isolated', async t => {
    const h = await harness();
    t.after(() => h.close());
    await h.command('business', {
        name: 'Synthetic Coupa workspace', currencies: ['USD'], locations: ['Denver'],
        costCentres: ['Operations'], projects: ['Facilities'],
    });
    const input = { format, filename, csv: csvWithBomAndCrlf };
    const initial = (await h.state()).data;
    const preview = await importCall(h, 'preview', input);
    assert.equal(preview.plan.namespace, 'coupa');
    assert.deepEqual(
        [preview.plan.counts.input, preview.plan.counts.unique, preview.plan.counts.duplicates, preview.plan.counts.rejected],
        [15, 14, 1, 0],
    );
    assert.equal(preview.plan.source.records[0].payload['Created Date and Time'], '2026-08-21T09:42:19-04:00');
    assert.equal(preview.plan.source.records.find(row => row.sourceId === '21048').payload['Supplier Number'], '000138');
    assert.deepEqual(preview.report.retainedOnly.sort(), ['Created Date and Time', 'Preferred Currency', 'Supplier ID', 'Supplier Number', 'Updated Date and Time', 'Website']);
    assert.deepEqual(preview.plan.entries[0].unmapped.map(field => field.field).sort(), preview.report.retainedOnly);
    assert.equal(preview.report.suppliers.find(supplier => supplier.id === '21041').matches[0].id, 'coupa:supplier:21053');
    assert.deepEqual((await h.state()).data.supplier, initial.supplier);
    assert.deepEqual((await h.state()).data.importJobs, initial.importJobs);

    const changed = { ...input, csv: input.csv + '\r\n', fingerprint: preview.plan.fingerprint };
    assert.match((await importCall(h, 'commit', changed, 409)).error, /Preview changed/);
    const member = await h.member('coupa-requester@example.test', ['requester']);
    await importCall(h, 'preview', input, 401, '');
    await importCall(h, 'preview', input, 403, member);

    const committed = await importCall(h, 'commit', { ...input, fingerprint: preview.plan.fingerprint });
    const { id, mappingVersion } = committed.job;
    const ref = { id, mappingVersion };
    assert.equal(committed.job.state, 'completed');
    const state = (await h.state()).data;
    const suppliers = state.supplier.filter(supplier => supplier.id.startsWith('coupa:supplier:'));
    assert.equal(suppliers.length, 14);
    const bySimId = new Map(suppliers.map(supplier => [supplier.sourceId, supplier]));
    assert.equal(bySimId.get('21041').name, 'Northshore "Precision", LLC');
    assert.equal(bySimId.get('21043').dba, '森佐藤商会');
    assert.equal(bySimId.get('21043').status, 'pending_review');
    assert.equal(bySimId.get('21045').dba, '');
    assert.equal(bySimId.get('21046').status, 'blocked');
    assert.equal(bySimId.get('21054').name, 'Café Industrial de São Paulo Ltda.');
    assert.ok(suppliers.every(supplier => supplier.imported && ['pending_review', 'blocked'].includes(supplier.status)));
    for (const kind of ['decision', 'commitment', 'order']) assert.deepEqual(state[kind], initial[kind]);
    assert.equal(state.importJobs.find(job => job.id === id).namespace, 'coupa');

    const repeated = await importCall(h, 'preview', input);
    assert.equal(repeated.plan.fingerprint, preview.plan.fingerprint);
    assert.equal((await importCall(h, 'commit', { ...input, fingerprint: repeated.plan.fingerprint })).job.id, id);
    await importCall(h, 'resume', ref);
    assert.deepEqual((await h.state()).data.supplier, state.supplier);
    const status = await importCall(h, 'status', ref);
    assert.equal(status.originals[0].name, filename);
    assert.equal(status.originals[0].original.status, 'retained');
    assert.deepEqual(Buffer.from(status.originals[0].original.base64, 'base64'), Buffer.from(input.csv));
    await importCall(h, 'status', ref, 403, member);
    const anotherOwner = await h.member('coupa-other-owner@example.test', [], 'owner');
    for (const action of ['status', 'resume', 'undo', 'claim']) {
        const attempt = await h.send('/api/purse/import/' + action, ref, anotherOwner);
        assert.ok(attempt.status >= 400);
        assert.equal(attempt.value.originals, undefined);
    }

    const other = await harness();
    t.after(() => other.close());
    for (const action of ['status', 'resume', 'undo']) {
        const attempt = await other.send('/api/purse/import/' + action, ref, other.owner);
        assert.ok(attempt.status >= 400);
        assert.ok(!JSON.stringify(attempt.value).includes('Northshore'));
    }
    await importCall(other, 'status', ref, 401, h.owner);
    const otherState = (await other.state()).data;
    assert.deepEqual(otherState.supplier, []);
    assert.deepEqual(otherState.importJobs, []);

    // An explicit portable restore is the only way these originals enter the second installation.
    const archive = join(h.dir, 'coupa-suppliers.rer');
    const portable = installation => createPortability({
        db: installation.db, buckets: { ORIGINALS: installation.originals }, policy: portability,
    });
    await exportArchive(await portable(h), archive, []);
    await importArchive(await portable(other), archive, []);
    assert.ok((await other.state()).data.importJobs.find(job => job.id === id).canClaim);
    await importCall(other, 'claim', ref);
    const claimed = await importCall(other, 'status', ref);
    assert.equal(claimed.originals[0].original.base64, status.originals[0].original.base64);
    await importCall(other, 'undo', ref);
    assert.deepEqual((await other.state()).data.supplier, []);
    assert.equal((await importCall(other, 'status', ref)).originals[0].original.base64, status.originals[0].original.base64);
    assert.equal((await h.state()).data.supplier.length, 14);
});

test('Coupa reuses unchanged SIM profiles in overlapping exports after a fresh match review', async t => {
    const h = await harness();
    t.after(() => h.close());
    const [header, first, second, third] = fixture.split('\n');
    const input = (...rows) => ({ format, filename, csv: [header, ...rows, ''].join('\n') });
    const commit = async source => {
        const { plan } = await importCall(h, 'preview', source);
        return importCall(h, 'commit', { ...source, fingerprint: plan.fingerprint });
    };

    const beginning = await commit(input(first));
    const overlap = input(first, second);
    const next = await commit(overlap);
    assert.equal(next.job.state, 'completed');
    assert.deepEqual((await h.state()).data.supplier.map(row => row.sourceId).sort(), ['21041', '21042']);

    const source = input(second, third);
    const { plan } = await importCall(h, 'preview', source);
    const native = await h.command('supplier', { name: 'Mori Sato & Co.', status: 'active', reason: 'Reviewed supplier' });
    const { report } = await importCall(h, 'preview', source);
    assert.equal(report.suppliers[1].matches[0].id, native.id);
    assert.match((await importCall(h, 'commit', { ...source, fingerprint: plan.fingerprint }, 409)).error, /Preview changed/);
    assert.equal((await commit(source)).job.state, 'completed');
    assert.deepEqual((await h.state()).data.supplier.filter(row => row.imported).map(row => row.sourceId).sort(), ['21041', '21042', '21043']);

    const changed = input(first.replace('https://northshore.example', 'https://updated.example'));
    const changedPreview = await importCall(h, 'preview', changed);
    assert.match(changedPreview.report.unresolved[0], /SIM ID 21041 differs from its retained import/);
    const priorJobs = (await h.state()).data.importJobs;
    await importCall(h, 'commit', { ...changed, fingerprint: changedPreview.plan.fingerprint }, 409);
    assert.deepEqual((await h.state()).data.importJobs, priorJobs);

    await importCall(h, 'undo', { id: next.job.id, mappingVersion: next.job.mappingVersion });
    const retained = (await h.state()).data.supplier;
    assert.ok(retained.some(supplier => supplier.sourceId === '21041'));
    assert.ok(retained.some(supplier => supplier.id === native.id));
    assert.equal((await importCall(h, 'status', { id: beginning.job.id, mappingVersion: beginning.job.mappingVersion })).job.state, 'completed');
});

test('Coupa resumes a partial batch, retains a full-length display name and preserves edits on undo', async t => {
    const h = await harness();
    t.after(() => h.close());
    const longDisplayName = 'A'.repeat(255);
    const rows = Array.from({ length: 41 }, (_, index) => `Supplier Information,${32000 + index},approved,Packing Supplier ${index},${index === 0 ? longDisplayName : ''}`);
    const csv = ['RecordType,SIM ID,SIM Status,Company Name,Display Name', ...rows, ''].join('\r\n');
    const input = { format, filename, csv };
    const preview = await importCall(h, 'preview', input);
    assert.deepEqual(preview.report.retainedOnly, ['RecordType']);
    assert.equal(preview.report.suppliers[0].displayNameRetainedOnly, true);
    assert.equal(preview.plan.entries[0].source.payload['Display Name'], longDisplayName);

    const { job } = await importCall(h, 'commit', { ...input, fingerprint: preview.plan.fingerprint });
    const ref = { id: job.id, mappingVersion: job.mappingVersion };
    assert.equal(job.checkpoint, 40);
    assert.equal(job.total, 41);
    const resumed = await importCall(h, 'resume', ref);
    assert.equal(resumed.state, 'completed');
    assert.equal(resumed.checkpoint, 41);
    const supplier = (await h.state()).data.supplier.find(value => value.sourceId === '32000');
    assert.equal(supplier.dba, '');
    await h.command('supplier', { id: supplier.id, name: 'Edited packing supplier', status: 'blocked', reason: 'Supplier review' });
    assert.equal((await importCall(h, 'undo', ref)).state, 'undoing');
    assert.equal((await importCall(h, 'resume', ref)).state, 'undone');
    const status = await importCall(h, 'status', ref);
    assert.deepEqual(Buffer.from(status.originals[0].original.base64, 'base64'), Buffer.from(csv));
    assert.ok(status.undo.dispositions.some(row => row.targetId === supplier.id && row.reason === 'edited' && row.disposition === 'retained'));
    const remaining = (await h.state()).data.supplier;
    assert.deepEqual(remaining.map(value => value.name), ['Edited packing supplier']);
});

test('Coupa CSV refuses malformed rows, conflicting SIM IDs and out-of-profile columns', async t => {
    const h = await harness();
    t.after(() => h.close());
    const cases = [
        ['SIM ID,SIM Status,Company Name\n,approved,Supplier\n', /record 2.*SIM ID/],
        ['SIM ID,SIM Status,Company Name\n21041,unknown,Supplier\n', /record 2.*SIM Status/],
        ['SIM ID,SIM Status,Company Name\n21041,approved, \n', /record 2.*Company Name/],
        ['SIM ID,SIM Status,Company Name\n21041,approved,First\n21041,approved,Second\n', /records 2 and 3.*conflicting/],
        ['SIM ID,SIM Status,Company Name\n21041,approved,"Unclosed\n', /Unclosed CSV quote/],
        ['SIM ID,SIM Status,Company Name,International Tax ID\n21041,approved,Supplier,\n', /Exclude tax, bank, contact and custom columns/],
        ['Supplier ID,SIM Status,Company Name\n90122,approved,Supplier\n', /requires SIM ID/],
    ];
    for (const [csv, message] of cases) {
        assert.match((await importCall(h, 'preview', { format, filename, csv }, 400)).error, message);
    }
    const state = (await h.state()).data;
    assert.deepEqual(state.supplier, []);
    assert.deepEqual(state.importJobs, []);
});
