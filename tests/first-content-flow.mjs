import assert from 'node:assert/strict';
import { verifyFirstContentSize } from './first-content-size.mjs';
import { harness } from './purse-harness.mjs';
import { validatePurchasingArchive } from '../scripts/installer/restore-validation.mjs';

export async function companyFirstContent() {
    const h = await harness({ empty: true, worker: 'tests/first-run-worker.ts' });
    try {
        const decision = () => h.db.prepare('SELECT pending FROM p_first_content WHERE id=1').first('pending');
        assert.equal((await h.send('/fixture/invalid-health')).status, 500);
        assert.equal(await decision(), -1);
        assert.equal(await h.db.prepare('SELECT count(*) AS n FROM p_records').first('n'), 0);
        assert.equal((await h.send('/health')).status, 200);
        await verifyFirstContentSize(h, 'health');
        assert.equal(await decision(), 1);
        await h.send('/app');
        assert.equal(await decision(), 1);
        assert.equal(await h.db.prepare('SELECT count(*) FROM p_records').first('count(*)'), 0);
        const owner = await h.claimOwner('Morgan Bell');
        assert.equal(owner.status, 303);
        const opens = await Promise.all([1, 2].map(() => h.send('/app', undefined, owner.cookie)));
        assert.deepEqual(opens.map(r => r.status), [204, 204]);
        await verifyFirstContentSize(h, 'owner');
        assert.equal(await decision(), 0);
        const state = async () => (await h.send('/api/purse/state', undefined, owner.cookie)).value.data;
        const data = await state();
        assert.equal(data.business[0].name, 'Cedar Quay Studio');
        assert.deepEqual(data.request, []);
        const [draft] = data.intakeForm;
        assert.deepEqual([draft.name, draft.active, draft.defaults.currency], ['Lighting components', false, 'CAD']);
        const rows = (await h.db.prepare('SELECT * FROM p_records').all()).results;
        assert.equal(validatePurchasingArchive(rows), true);
        const forged = rows.map(row => row.kind === 'intakeFormDraft' ? { ...row, kind: 'intakeForm' } : row);
        assert.throws(() => validatePurchasingArchive(forged), /intake_form_publication/);
        const publish = { ...draft, name: 'Studio lighting', active: true };
        assert.equal((await h.send('/api/purse/command/intake-form', publish, owner.cookie)).status, 400);
        assert.equal((await h.send('/api/purse/command/intake-form', { ...publish, consent: true }, owner.cookie)).status, 200);
        await h.send('/app', undefined, owner.cookie);
        assert.deepEqual((await state()).intakeForm.map(f => [f.id, f.name, f.version]), [[draft.id, 'Studio lighting', 2]]);
    } finally { await h.close(); }

    for (const sql of [
        "INSERT INTO p_restore_history(id) VALUES('main')",
        'UPDATE p_agent_artifact_revision SET revision=1 WHERE id=1',
        "UPDATE p_search_fold SET replacement='other' WHERE code=65",
        'CREATE TABLE independent_records(id INTEGER)',
    ]) {
        const h = await harness({ empty: true, worker: 'tests/first-run-worker.ts' });
        try {
            await h.db.prepare(sql).run();
            if (sql.startsWith('CREATE')) await h.db.prepare('INSERT INTO independent_records VALUES(1)').run();
            assert.equal((await h.send('/health')).status, 200);
            assert.equal(await h.db.prepare('SELECT pending FROM p_first_content').first('pending'), 0);
            assert.equal(await h.db.prepare('SELECT count(*) AS n FROM p_records').first('n'), 0);
        } finally { await h.close(); }
    }
    console.log('First content passed private company drafts, publication consent, concurrent opens and four occupied-store refusals.');
}

export async function nativeFirstContent(origin, setupToken) {
    const claim = await fetch(origin + '/auth/bootstrap', { method:'POST', redirect:'manual',
        headers:{origin,'content-type':'application/json'}, body:JSON.stringify({token:setupToken,displayName:'Morgan Bell'}) });
    assert.equal(claim.status,303);
    const cookie = claim.headers.get('set-cookie').split(';')[0];
    const open = () => fetch(origin + '/app', {headers:{cookie}});
    const state = async () => (await (await fetch(origin + '/api/purse/state',{headers:{cookie}})).json()).data;
    assert.deepEqual((await state()).request, []);
    assert.equal((await open()).status, 200);
    const data = await state(), [draft] = data.request;
    assert.deepEqual([draft.title,draft.status,draft.revision,draft.totalMinor], ['Plan a supplier visit','draft',1,2500]);
    assert.equal(data.revision[0].request, draft.id);
    assert.ok(data.audit.some(e=>e.action==='travel-request'&&e.record===draft.id&&e.actor==='installer'));
    for(const kind of ['decision','commitment','order','supplier']) assert.deepEqual(data[kind],[]);
    assert.equal((await fetch(origin+'/api/purse/state')).status,401);
    await open();
    assert.deepEqual((await state()).request, data.request);
}
