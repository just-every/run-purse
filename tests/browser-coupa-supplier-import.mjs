import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import { nativeWebContext } from './native-web-fixture.mjs';
import { harness } from './purse-harness.mjs';

const filename = 'coupa-supplier-information.csv';
const csv = '\uFEFF' + (await readFile(new URL('./fixtures/' + filename, import.meta.url), 'utf8')).replaceAll('\n', '\r\n');
const bytes = Buffer.from(csv);
const bundle = await build({
    stdin: {
        contents: "import {createRoot} from 'react-dom/client'; import {App} from './src/ui/app'; createRoot(document.getElementById('root')).render(<App/>);",
        resolveDir: process.cwd(),
        loader: 'tsx',
    },
    bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
});
const h = await harness();
let browser;
try {
    browser = await chromium.launch({ headless: true, executablePath: process.env.PURSE_CHROMIUM_EXECUTABLE_PATH });
    const pages = [];
    for (const width of [1440, 390]) {
        const context = await nativeWebContext(browser, h, width, bundle.outputFiles[0].text);
        const page = await context.newPage();
        await page.goto(h.origin + '/app?tab=Imports');
        await page.getByText('Import suppliers from Coupa', { exact: true }).click();
        await page.getByLabel('Coupa Supplier Information CSV').setInputFiles({ name: filename, mimeType: 'text/csv', buffer: bytes });
        await page.getByRole('button', { name: 'Preview Coupa suppliers' }).click();
        const review = page.getByRole('region', { name: 'Coupa supplier review' });
        await review.getByText('15 CSV records · 14 distinct SIM IDs · 1 repeats').waitFor();
        await review.getByText(/Kept in the original CSV only:.*Supplier Number/).waitFor();
        const match = review.getByRole('row').filter({ has: page.getByText('21041', { exact: true }) });
        await match.getByText('Northshore Precision Distribution Inc.', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        pages.push(page);
    }
    assert.deepEqual((await h.state()).data.supplier, []);
    const [desktop, phone] = pages;
    await desktop.getByRole('button', { name: 'Commit reviewed Coupa suppliers' }).click();
    await desktop.getByRole('status').filter({ hasText: 'completed · 14/14' }).waitFor();
    assert.equal((await h.state()).data.supplier.length, 14);
    await phone.reload();
    await phone.getByRole('button', { name: 'Open batch', exact: true }).click();
    const source = phone.getByRole('region', { name: 'Coupa source files' });
    await source.getByText(filename).waitFor();
    const download = phone.waitForEvent('download');
    await source.getByRole('button', { name: 'Download original CSV' }).click();
    const original = await download;
    assert.equal(original.suggestedFilename(), filename);
    assert.deepEqual(await readFile(await original.path()), bytes);

    await phone.getByRole('button', { name: 'Undo untouched imported records' }).click();
    await phone.getByRole('heading', { name: 'Undo disposition report' }).waitFor();
    assert.deepEqual((await h.state()).data.supplier, []);
    await source.getByRole('button', { name: 'Download original CSV' }).waitFor();
    await phone.context().clearCookies();
    await source.getByRole('button', { name: 'Download original CSV' }).click();
    await source.getByRole('alert').getByText('Sign in required').waitFor();
    console.log('Coupa browser flow passed at 1440 and 390 pixels, including original download and undo.');
} finally {
    await browser?.close();
    await h.close();
}
