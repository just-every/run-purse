import { useState } from 'react';
import type { SupplierTaxReport as Report } from '../purse/supplier-tax-report';
import { call, Field, Form, money, Table } from './shared';

export function SupplierTaxReport({ timezone = 'America/New_York' }: { timezone?: string }) {
    const [report, setReport] = useState<Report>();
    const year = new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: timezone }).format(new Date());
    return <section aria-label="Year-end 1099 report">
        <h2>Year-end 1099 report</h2>
        <p>Totals cover posted USD bills from the main Pantry connection. They use Pantry’s payment date and the supplier’s current reviewed W-9 classification. Refresh payment status in Settings to include recent payments or reversals.</p>
        <Form label="Run 1099 report" onSubmit={async input => {
            setReport(undefined);
            setReport(await call('supplier-tax-report/view?' + new URLSearchParams({ year: input.year })));
        }}>
            <Field label="Calendar year" name="year" type="number" defaultValue={year}/>
        </Form>
        {report && <>
            <p role="status">Calendar year {report.year} · {report.currency}</p>
            <p><a href={'/api/purse/supplier-tax-report/csv?year=' + report.year}>Download 1099 CSV</a></p>
            {report.rows.length ? <Table heads={['Supplier', '1099 box', 'Payments']} figures={['Payments']}>
                {report.rows.map(row => <tr key={row.supplier}>
                    <td>{row.supplierName}</td><td>{row.box}</td><td className="figure">{money(row.paidMinor, report.currency)}</td>
                </tr>)}
            </Table> : <p>No eligible Pantry payments for {report.year}.</p>}
        </>}
    </section>;
}
