import { Hono } from 'hono';
import type { Bindings } from '../auth.server';
import { csvCell } from './report-exports';
import { actor, load, readFence } from './store';
import { supplierTaxReport } from './supplier-tax-report';
import { requireThat } from './types';

export const supplierTaxReportApi = new Hono<{ Bindings: Bindings }>();
supplierTaxReportApi.get('/api/purse/supplier-tax-report/:format', async c => {
    const a = await actor(c.req.raw, c.env);
    requireThat(a.owner, 'Current native owner required', 403);
    const format = c.req.param('format');
    requireThat(format === 'view' || format === 'csv', 'Unknown 1099 report format', 404);
    const { state, revision } = await load(c.env.DB);
    const report = supplierTaxReport(state, a, c.req.query('year') ?? '');
    await readFence(c.env.DB, a, revision);
    if (format === 'view') return c.json(report);

    const rows = [['year', 'supplier', 'supplierName', 'box', 'currency', 'paidMinor'],
        ...report.rows.map(row => [report.year, row.supplier, row.supplierName, row.box, report.currency, row.paidMinor])];
    const csv = rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
    return c.body(csv, 200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="purse-1099-${report.year}.csv"`,
    });
});
