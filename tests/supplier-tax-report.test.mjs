import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parse} from 'csv-parse/sync';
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
    assert.deepEqual((await get('view', '2026')).value, report('2026', [row(f.nec, 'NEC-1', 14500), row(f.misc, 'MISC-1', 8100)]));
    assert.deepEqual((await get('view', '2027')).value, january);

    f.reverse();
    for (let i = 0; i < 2; i++) {
        await f.refresh(f.first);
        assert.deepEqual((await get('view', '2026')).value, december);
        assert.deepEqual((await get('view', '2027')).value, january);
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
});
