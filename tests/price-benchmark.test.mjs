import assert from 'node:assert/strict';
import test from 'node:test';
import { createPortability } from '@runeditrun/rer/modules/portability';
import { exportArchive, importArchive } from '@runeditrun/rer/modules/portability/files';
import portability from '../scripts/installer/portability.mjs';
import { validatePurchasingArchive } from '../scripts/installer/restore-validation.mjs';
import { harness } from './purse-harness.mjs';

test('AGENT-009 drafts a buyer-scoped, same-currency negotiation target from cited purchase prices', async t => {
    const h = await harness();
    t.after(() => h.close());
    const cmd = h.command;
    await cmd('business', { name: 'Benchmark workshop', currencies: ['USD', 'CAD'], locations: ['Denver'],
        costCentres: ['Operations', 'Sourcing', 'Research'], projects: ['Safety'] });
    const requester = await h.member('requester@example.test', ['requester']);
    const approver = await h.member('approver@example.test', ['approver']);
    const buyer = await h.member('buyer@example.test', ['buyer']);
    const grant = scope => cmd('member', { email: 'buyer@example.test', name: 'Buyer', grants: [{ role: 'buyer', scope }] });
    await grant({ departments: ['Operations', 'Sourcing'] });
    const supplier = await cmd('supplier', { name: 'Bench Supply', status: 'active', reason: 'Reviewed supplier' });
    for (const currency of ['USD', 'CAD']) {
        await cmd('policy', { name: currency + ' equipment', category: 'Equipment', project: '*', currency,
            approver: 'approver@example.test', limitMinor: 100000, budgetMinor: 1000000 });
    }

    const makeRequest = (title, unitMinor, { currency = 'USD', costCentre = 'Operations', unit = 'kit', partNumber = 'KIT-1' } = {}) =>
        cmd('request', { title, supplier: supplier.id, currency, location: 'Denver', costCentre, needDate: '2026-12-15',
            terms: 'Net 30', lines: [{ description: 'Safety kit', quantity: '2', unit, partNumber,
                unitMinor, category: 'Equipment', project: 'Safety' }] }, requester);
    const recordQuote = (request, unitMinor, currency = request.currency) => cmd('quote', {
        request: request.id, revision: request.revision, supplier: supplier.id, currency,
        source: 'Recorded supplier quotation', freightMinor: 0, taxMinor: 0, lines: [{ ...request.lines[0], unitMinor }],
    }, requester);
    const makeOrder = async (request, issue = true) => {
        await cmd('submit', { id: request.id, revision: request.revision }, requester);
        await cmd('decision', { id: request.id, revision: request.revision, decision: 'approved', reason: 'Reviewed equipment purchase' }, approver);
        const order = await cmd('convert', { id: request.id, revision: request.revision });
        return issue ? cmd('issue', { id: order.id, revision: order.revision, reason: 'Recorded supplier issuance' }) : order;
    };

    const previous = await makeOrder(await makeRequest('Earlier purchase', 8500, { costCentre: 'Sourcing' }));
    const other = await recordQuote(await makeRequest('Alternative quotation', 9000), 9000);
    const privateRequest = await makeRequest('Private research purchase', 1000, { costCentre: 'Research' });
    const privateQuote = await recordQuote(privateRequest, 1100);
    const privateOrder = await makeOrder(privateRequest);
    const cadOrder = await makeOrder(await makeRequest('Canadian PO', 1200, { currency: 'CAD' }));
    const cadQuote = await recordQuote(await makeRequest('Canadian quote', 1300), 1300, 'CAD');
    const unissued = await makeOrder(await makeRequest('Prepared but unissued', 1400), false);
    const wrongUnit = await recordQuote(await makeRequest('Different unit', 1500, { unit: 'case' }), 1500);
    const wrongSku = await recordQuote(await makeRequest('Different SKU', 1600, { partNumber: 'KIT-2' }), 1600);

    const current = await makeRequest('New safety kit quote', 10000);
    const quote = await recordQuote(current, 10000);
    const args = { request: current.id, revision: current.revision, line: current.lines[0].id, quote: quote.id, quoteLine: quote.lines[0].id };
    await cmd('price-benchmark-run', args, '', 401);
    await cmd('price-benchmark-run', args, requester, 403);
    await cmd('price-benchmark-run', args, buyer, 409);
    await cmd('agent-policy', { agent: 'AGENT-009', purchaseType: 'Equipment', enabled: true, cadenceDays: 1, maxChases: 2,
        version: 0, reason: 'Enable buyer price comparisons' });
    await cmd('price-benchmark-run', { ...args, revision: 2 }, buyer, 409);
    await cmd('price-benchmark-run', { ...args, quote: privateQuote.id }, buyer, 404);
    await cmd('price-benchmark-run', { ...args, bankAccount: 'synthetic-protected-input' }, buyer, 400);

    const before = (await h.state()).data, sent = h.messages.length;
    const run = await cmd('price-benchmark-run', args, buyer);
    assert.equal(run.mode, 'deterministic v1');
    assert.equal(run.model, 'none');
    assert.equal(run.provider, 'none');
    assert.equal(run.brief.currency, 'USD');
    assert.equal(run.brief.quotedUnitMinor, 10000);
    assert.equal(run.brief.targetUnitMinor, 8500);
    assert.equal(run.brief.binding, false);
    assert.deepEqual(run.brief.targetSource, { kind: 'order', id: previous.id, line: previous.lines[0].id });
    assert.ok(run.draft.includes(previous.number));
    assert.ok(run.draft.includes('USD 85.00'));
    assert.deepEqual(run.sources.map(({ kind, id, unitMinor }) => [kind, id, unitMinor]), [
        ['quote', quote.id, 10000], ['order', previous.id, 8500], ['quote', other.id, 9000],
    ]);
    for (const excluded of [privateOrder, privateQuote, cadOrder, cadQuote, unissued, wrongUnit, wrongSku]) {
        assert.ok(!JSON.stringify(run).includes(excluded.id), 'Excluded sources cannot appear in the brief or its provenance');
    }
    assert.deepEqual(run.messages, []);
    assert.equal(h.messages.length, sent);
    const after = (await h.state()).data;
    for (const kind of ['request', 'order', 'quote', 'quoteAward', 'decision', 'commitment']) assert.deepEqual(after[kind], before[kind]);
    assert.deepEqual((await h.state(buyer)).data.agentRun.find(row => row.id === run.id), run);
    const download = '/api/purse/download/agentRun/' + run.id;
    assert.deepEqual((await h.send(download, undefined, buyer)).value, run);
    assert.equal((await h.send(download, undefined, requester)).status, 403);
    await cmd('propose-action', { run: run.id, action: 'quote-award', input: {} }, buyer, 409);

    const lowQuote = await recordQuote(await makeRequest('Existing competitive price', 8000), 8000);
    const noTarget = await cmd('price-benchmark-run', { request: lowQuote.request, revision: 1,
        line: lowQuote.lines[0].id, quote: lowQuote.id, quoteLine: lowQuote.lines[0].id }, buyer);
    assert.equal(noTarget.brief.targetUnitMinor, null);
    assert.match(noTarget.draft, /No lower comparable unit price/);
    const rerun = await cmd('price-benchmark-run', args, buyer);
    assert.equal(rerun.brief.targetUnitMinor, 8000);
    assert.deepEqual(rerun.brief.targetSource, { kind: 'quote', id: lowQuote.id, line: lowQuote.lines[0].id });

    await cmd('agent-pause', { agent: 'AGENT-009', reason: 'Pause new runs' });
    await cmd('price-benchmark-run', args, buyer, 409);
    await grant({ departments: ['Operations'] });
    assert.ok((await h.state(buyer)).data.request.some(row => row.id === current.id));
    assert.ok(!(await h.state(buyer)).data.agentRun.some(row => row.id === run.id));
    assert.equal((await h.send(download, undefined, buyer)).status, 403);
    assert.deepEqual((await h.send(download, undefined, h.owner)).value, run);
    const archive = (await h.db.prepare('SELECT * FROM p_records').all()).results;
    assert.equal(validatePurchasingArchive(archive), true);
    const row = archive.find(row => row.kind === 'agentRun' && row.id === run.id), altered = JSON.parse(row.value);
    altered.brief.targetUnitMinor = 1000;
    row.value = JSON.stringify(altered);
    assert.throws(() => validatePurchasingArchive(archive), /price_benchmark_target/);
    altered.brief = run.brief;
    altered.references = run.references.filter(ref => ref.kind !== 'revision');
    row.value = JSON.stringify(altered);
    assert.throws(() => validatePurchasingArchive(archive), /price_benchmark_reference/);

    const archivePath = h.dir + '/benchmark.rer';
    const adapter = installation => createPortability({ db: installation.db, buckets: { ORIGINALS: installation.originals }, policy: portability });
    await exportArchive(await adapter(h), archivePath, []);
    const restored = await harness();
    t.after(() => restored.close());
    await importArchive(await adapter(restored), archivePath, []);
    assert.deepEqual((await restored.send(download, undefined, restored.owner)).value, run);
    assert.equal((await restored.send(download, undefined, buyer)).status, 401);

    await cmd('agent-policy', { agent: 'AGENT-009', purchaseType: 'Equipment', enabled: true, cadenceDays: 1, maxChases: 2,
        version: 2, reason: 'Resume buyer price comparisons' });
    const lines = [{ ...current.lines[0], id: 'large-lot', quantity: '10' }, { ...current.lines[0], id: 'small-lot', quantity: '1' }];
    const repeated = await cmd('request', { ...current, id: undefined, title: 'Two lots of the same item', lines }, requester);
    const offer = (quoteLines, source) => cmd('quote', { request: repeated.id, revision: repeated.revision, supplier: supplier.id, currency: 'USD',
        source, freightMinor: 0, taxMinor: 0, lines: quoteLines }, requester);
    const selected = await offer(lines.map(line => ({ ...line, unitMinor: 10000 })), 'Two-price supplier offer');
    const otherLots = await offer([{ ...lines[0], unitMinor: 9500 }, { ...lines[1], unitMinor: 400 }], 'Revised prices for two lots');
    const unlinked = await offer([{ ...lines[0], id: undefined, unitMinor: 300 }], 'Unmapped offer for one lot');
    const lotArgs = { ...args, request: repeated.id, revision: repeated.revision, line: lines[0].id, quote: selected.id, quoteLine: lines[0].id };
    await cmd('price-benchmark-run', { ...lotArgs, quoteLine: lines[1].id }, buyer, 400);
    await cmd('price-benchmark-run', { ...lotArgs, quote: unlinked.id, quoteLine: unlinked.lines[0].id }, buyer, 400);
    const lotRun = await cmd('price-benchmark-run', lotArgs, buyer);
    assert.equal(lotRun.brief.targetUnitMinor, 8000);
    assert.deepEqual(lotRun.sources.filter(source => source.id === otherLots.id).map(source => source.line), [lines[0].id]);
    assert.ok(!lotRun.sources.some(source => source.id === unlinked.id));
});
