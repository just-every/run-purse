import assert from 'node:assert/strict';
import {join} from 'node:path';
import {test} from 'node:test';
import {parse} from 'csv-parse/sync';
import {createPortability} from '@runeditrun/rer/modules/portability';
import {exportArchive, importArchive} from '@runeditrun/rer/modules/portability/files';
import portability from '../scripts/installer/portability.mjs';
import {harness} from './purse-harness.mjs';
import {supplierTaxReportFixture} from './supplier-tax-report-fixture.mjs';

test('owner 1099 report and CSV count current eligible Pantry allocations by calendar year', async t => {
    const f = await supplierTaxReportFixture();
    t.after(() => f.h.close());
    const path = (format, year) => `/api/purse/supplier-tax-report/${format}?year=${year}`;
    const get = async (format, year, cookie = f.h.owner, status = 200) => {
        const result = await f.h.send(path(format, year), undefined, cookie);
        assert.equal(result.status, status, JSON.stringify(result.value));
        assert.equal(result.headers.get('cache-control'), 'no-store');
        return result;
    };
    const row = (supplier, box, paidMinor) => ({supplier:supplier.id, supplierName:supplier.name, box, paidMinor});
    const report = (year, rows) => ({year, currency:'USD', rows});
    const january = report('2027', [row(f.nec, 'NEC-1', 6500)]);
    const december = report('2026', [row(f.nec, 'NEC-1', 12000), row(f.misc, 'MISC-1', 8100)]);
    assert.deepEqual((await get('view', '2026')).value, report('2026', [row(f.nec, 'NEC-1', 16000), row(f.misc, 'MISC-1', 8100)]));
    assert.deepEqual((await get('view', '2027')).value, january);

    f.reverse();
    for (let i = 0; i < 2; i++) {
        await f.refresh(f.first);
        assert.deepEqual((await get('view', '2026')).value, december);
        assert.deepEqual((await get('view', '2027')).value, january);
        f.omitReversedPayments();
    }
    for (const expected of [december, january, report('2025', [])]) {
        const csv = await get('csv', expected.year);
        assert.equal(csv.headers.get('content-disposition'), `attachment; filename="purse-1099-${expected.year}.csv"`);
        assert.deepEqual(parse(csv.value, {columns:true}), expected.rows.map(row => ({...row, year:expected.year, currency:'USD', paidMinor:String(row.paidMinor)})));
    }
    for (const format of ['view', 'csv']) {
        await get(format, '2026', '', 401);
        await get(format, '2026', f.auditor, 403);
        await get(format, '2026.5', f.h.owner, 400);
    }
    await f.misc.review('unknown', null);
    assert.deepEqual((await get('view', '2026')).value, report('2026', [row(f.nec, 'NEC-1', 12000)]));

    const portabilityFor = h => createPortability({db:h.db,buckets:{ORIGINALS:h.originals},policy:portability});
    const archive = join(f.h.dir, 'tax-report.rer');
    await exportArchive(await portabilityFor(f.h), archive, []);
    const copy = await harness({empty:true});
    t.after(() => copy.close());
    await importArchive(await portabilityFor(copy), archive, []);
    const boot = await copy.bootstrap();
    const restored = async (cookie, status = 200) => {
        const result = await copy.send(path('view', '2026'), undefined, cookie);
        assert.equal(result.status, status, JSON.stringify(result.value));
        return result.value;
    };
    await restored(f.h.owner, 401);
    assert.deepEqual(await restored(boot.cookie), report('2026', []));
    await f.nec.review('eligible', 'MISC-6', copy, boot.cookie);
    assert.deepEqual(await restored(boot.cookie), report('2026', [row(f.nec, 'MISC-6', 12000)]));
    assert.deepEqual((await get('view', '2026')).value, report('2026', [row(f.nec, 'NEC-1', 12000)]));
});

test('an older in-flight Pantry refresh cannot overwrite newer reversal evidence', {timeout:60_000}, async t => {
    const f = await supplierTaxReportFixture();
    t.after(() => f.h.close());
    const pending = f.pauseNextPaymentReturn(f.first);
    const refresh = () => f.h.send('/api/purse/pantry/refresh', {invoice:f.first.invoice}, f.h.owner);
    const older = refresh();
    try {
        await pending.captured;
        f.reverse();
        assert.equal((await refresh()).status, 200);
    } finally {
        pending.release();
    }
    const stale = await older;
    assert.equal(stale.status, 409);
    assert.match(stale.value.error, /changed during refresh/);
    const report = await f.h.send('/api/purse/supplier-tax-report/view?year=2026', undefined, f.h.owner);
    assert.equal(report.status, 200);
    assert.equal(report.value.rows.find(row => row.supplier === f.nec.id).paidMinor, 12000);
});
