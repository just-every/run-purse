import assert from 'node:assert/strict';
import {mkdir, readFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {build} from 'esbuild';
import {parse} from 'csv-parse/sync';
import {nativeWebContext} from './native-web-fixture.mjs';
import {supplierTaxReportFixture} from './supplier-tax-report-fixture.mjs';

const {chromium} = await import(process.env.PURSE_PLAYWRIGHT_MODULE || '@playwright/test');
const evidence = resolve(process.env.PURSE_EVIDENCE || '.cache/supplier-tax-report');
await mkdir(evidence, {recursive:true});
const bundle = await build({stdin:{contents:"import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./src/ui/app';createRoot(document.getElementById('root')).render(<App/>);",resolveDir:process.cwd(),loader:'tsx'},
    bundle:true, write:false, format:'esm', platform:'browser', jsx:'automatic', define:{'process.env.NODE_ENV':'"production"'}});
const f = await supplierTaxReportFixture();
let browser;
try {
    browser = await chromium.launch({headless:true, args:['--use-mock-keychain','--password-store=basic'],
        executablePath:process.env.PURSE_CHROMIUM_EXECUTABLE_PATH});
    const open = async (width, cookie) => {
        const context = await nativeWebContext(browser, f.h, width, bundle.outputFiles[0].text, cookie);
        const page = await context.newPage();
        await page.clock.setFixedTime(new Date('2027-01-01T02:00:00Z'));
        await page.goto(f.h.origin + '/app?tab=Reports');
        return page;
    };
    const nav = (page, tab) => page.getByRole('navigation', {name:'Workspace'}).getByRole('button', {name:tab, exact:true});
    const ownerPage = async width => {
        const page = await open(width);
        await page.getByRole('button', {name:'Year-end 1099 report', exact:true}).click();
        const panel = page.getByRole('region', {name:'Year-end 1099 report', exact:true});
        assert.equal(await panel.getByLabel('Calendar year', {exact:true}).inputValue(), '2026');
        const run = async year => {
            await panel.getByLabel('Calendar year', {exact:true}).fill(year);
            await panel.getByRole('button', {name:'Run 1099 report', exact:true}).click();
            await panel.getByText(`Calendar year ${year} · USD`, {exact:true}).waitFor();
        };
        const assertRow = async (supplier, box, amount) => {
            const row = panel.getByRole('row').filter({hasText:supplier.name});
            await row.waitFor();
            assert.deepEqual(await row.locator('td').allTextContents(), [supplier.name, box, amount]);
        };
        return {page, panel, run, assertRow};
    };
    const desktop = await ownerPage(1440);
    await desktop.run('2026');
    await desktop.assertRow(f.nec, 'NEC-1', '$160.00');
    await desktop.assertRow(f.misc, 'MISC-1', '$81.00');
    assert.equal(await desktop.panel.getByRole('row').filter({hasText:f.ineligible.name}).count(), 0);
    await desktop.run('2027');
    await desktop.assertRow(f.nec, 'NEC-1', '$65.00');
    assert.equal(await desktop.panel.getByRole('row').filter({hasText:f.misc.name}).count(), 0);

    f.reverse();
    for (let attempt = 0; attempt < 2; attempt++) {
        await nav(desktop.page, 'Settings').click();
        const pantry = desktop.page.getByRole('region', {name:'Pantry connection', exact:true});
        const bill = pantry.getByRole('row').filter({hasText:f.first.reference});
        const returned = desktop.page.waitForResponse(response => response.url().endsWith('/api/purse/pantry/refresh'));
        await bill.getByRole('button', {name:'Refresh payment status', exact:true}).click();
        assert.equal((await returned).status(), 200);
        await bill.getByRole('cell', {name:'$140.00', exact:true}).waitFor();
        await nav(desktop.page, 'Reports').click();
        await desktop.run('2026');
        await desktop.assertRow(f.nec, 'NEC-1', '$120.00');
        await desktop.assertRow(f.misc, 'MISC-1', '$81.00');
        f.omitReversedPayments();
    }
    const downloadEvent = desktop.page.waitForEvent('download');
    await desktop.panel.getByRole('link', {name:'Download 1099 CSV', exact:true}).click();
    const download = await downloadEvent;
    assert.equal(download.suggestedFilename(), 'purse-1099-2026.csv');
    assert.deepEqual(parse(await readFile(await download.path()), {columns:true}).map(row => [row.year,row.supplierName,row.box,row.currency,row.paidMinor]),
        [['2026',f.nec.name,'NEC-1','USD','12000'], ['2026',f.misc.name,'MISC-1','USD','8100']]);

    const mobile = await ownerPage(390);
    await mobile.run('2026');
    await mobile.assertRow(f.nec, 'NEC-1', '$120.00');
    await mobile.assertRow(f.misc, 'MISC-1', '$81.00');
    for (const [width, {page, panel}] of [[1440,desktop],[390,mobile]]) {
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        await panel.screenshot({path:join(evidence, `SUPPLIER-006-report-${width}.png`)});
    }
    const auditor = await open(1440, f.auditor);
    await auditor.getByRole('heading', {name:'Spend and commitments', exact:true}).waitFor();
    assert.equal(await auditor.getByRole('button', {name:'Year-end 1099 report', exact:true}).count(), 0);
    console.log('Year-end 1099 report, payment refresh, and CSV passed at 1440px and 390px.');
} finally {
    await browser?.close();
    await f.h.close();
}
