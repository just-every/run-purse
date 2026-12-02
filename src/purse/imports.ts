import { planD1Import, createD1ImportJob, applyD1ImportBatches, resumeD1Import, undoD1Import, readD1ImportJob, readD1ImportOriginals, readD1ImportUndoReport, type D1ImportContext } from '../modules/import-kit/src/d1/index';
import { supplierPublicValue } from './supplier-identity';
import { procurifyTargets, targets } from './import-target';
import { historicalReport } from './procurify-lines';
import { coupaNamespace, coupaSupplierConflicts, coupaSupplierFormat, coupaSupplierSource } from './coupa-supplier-import';
import { mappedSource } from './import-mapping';
import { procurifyFormat, procurifyNamespace, procurifyReceiptFile } from './procurify-export';
import { procurifyPurchasing, procurifyConflicts } from './procurify-purchasing';
import { reviewVendorSources, vendorOriginalOnly } from './procurify-vendors';
import { authority } from './store';
import { ensureSearchStorage } from './search-storage';
import { claimImport, importAuthorization, findImportJob } from './import-custody';
import { can, requireThat, type Actor, type State, type Data } from './types';
export async function imports(db: D1Database, s: State, a: Actor, op: string, b: Data) {
    can(s, a, 'owner');
    // Import-kit writes bypass store.save, including restored-batch reversal.
    if (['commit', 'resume', 'undo'].includes(op)) await ensureSearchStorage(db);
    const context = (version: string, namespace = 'procurify'): D1ImportContext => ({ destination: 'main', reversalPolicy:'preserve-conflicts', namespace, mappingVersion: version, storage: { database: db as any, targets: namespace === procurifyNamespace ? procurifyTargets : targets }, authorization: { principalId: a.id, predicate: () => authority(a, true) }, batchSize: 20, maxBatches: 2 });
    if (op === 'preview' || op === 'commit') {
        const coupa = b.format === coupaSupplierFormat;
        const procurify = b.format === procurifyFormat;
        const { source, mapping, report } = coupa ? coupaSupplierSource(s, b) : procurify ? procurifyPurchasing(s, b) : mappedSource(s, b);
        const vendorReview = b.format === 'procurify-vendors' ? await reviewVendorSources(db, s, source, mapping) : null;
        const ctx = context(mapping.version, coupa ? coupaNamespace : procurify ? procurifyNamespace : 'procurify');
        const plan = await planD1Import(source, vendorReview?.mapping ?? mapping, ctx);
        if (coupa) report.unresolved.push(...await coupaSupplierConflicts(db, plan));
        if (procurify) report.unresolved.push(...await procurifyConflicts(db, plan));
        const reviewReport = vendorReview
            ? { ...report, vendor: { previouslyImported: vendorReview.previouslyImported, originalOnly: vendorOriginalOnly } }
            : report;
        if (op === 'preview')
            return { plan: { ...plan, entries: plan.entries.map(entry => ({ ...entry, effects: entry.effects.map(effect => ({ ...effect, value: effect.targetKind === 'supplier' ? supplierPublicValue(effect.value as Data) : effect.value })) })) }, report: reviewReport };
        requireThat(report.unresolved.length === 0 && plan.counts.rejected === 0,
            (coupa || procurify) && report.unresolved.length ? report.unresolved[0] : 'Resolve import errors first', 409);
        requireThat(b.fingerprint === plan.fingerprint, 'Preview changed; review these exact bytes and mapping again', 409);
        const job = await createD1ImportJob(plan, { ...ctx, reviewedFingerprint: b.fingerprint, operationKey: b.operationKey || b.fingerprint });
        return { job: await applyD1ImportBatches(job.id, ctx), report: reviewReport };
    }
    requireThat(typeof b.id === 'string' && typeof b.mappingVersion === 'string', 'Job and mapping version required');
    if (op === 'claim') return claimImport(db, a, b);
    const storedJob = await findImportJob(db, b);
    const ctx = { ...context(b.mappingVersion, storedJob?.namespace), authorization: await importAuthorization(db, a, b.id) };
    if (op === 'resume')
        return resumeD1Import(b.id, ctx);
    if (op === 'undo')
        return undoD1Import(b.id, ctx);
    if (op === 'status') {
        const job = await readD1ImportJob(b.id, ctx), originals = await readD1ImportOriginals(b.id, ctx), undo = await readD1ImportUndoReport(b.id, ctx);
        const { results } = await db.prepare('SELECT target_kind,target_id FROM ik_provenance WHERE job_id=? AND reversed=0').bind(b.id).all<{ target_kind: string; target_id: string }>();
        const values = results.map(row => s.get(row.target_kind + ':' + row.target_id)?.value).filter((value): value is Data => !!value);
        const report = historicalReport(values);
        const receipt = job.namespace === procurifyNamespace
            ? originals.find(file => file.name === procurifyReceiptFile)?.original : undefined;
        return { job, originals, undo, report: receipt?.status === 'retained' ? {
            ...report, procurify: JSON.parse(Buffer.from(receipt.base64, 'base64').toString('utf8')),
        } : job.namespace === coupaNamespace ? {
            ...report,
            coupaOriginals: {
                id: job.id, mappingVersion: job.mappingVersion,
                files: originals.map(({ key, name, original }) => ({ key, name, status: original.status })),
            },
        } : report };
    }
    throw new Error('Unknown import action');
}
