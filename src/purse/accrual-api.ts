import { Hono } from 'hono';
import { runtimeBindings, type Bindings } from '../auth.server';
import { accrualDimensions, accrualReport } from './accrual-report';
import { accrualExport } from './accrual-exports';
import { accrualDifferences, accrualJournal, accrualPosting, canPostAccrual, planAccrual, type AccrualPosting } from './accrual-posting';
import { confirmPantryJournal, findPantryJournal, loadPantry } from './pantry-client';
import { pantryFingerprint } from './pantry-plan';
import { protectedBody } from './protected-controls';
import { actor, load, readFence, save } from './store';
import { audit, date, put, requireThat, text, type Data } from './types';

export const accrualApi = new Hono<{ Bindings: Bindings }>();
accrualApi.get('/api/purse/accrual-report/:format', async c => {
    const a = await actor(c.req.raw,c.env), { state, revision } = await load(c.env.DB);
    const input = c.req.query(), format = c.req.param('format');
    requireThat(['view','csv','xlsx','xero'].includes(format), 'Unknown accrual format', 404);
    const report = accrualReport(state,a,input);
    const canPost = format === 'view' && canPostAccrual(state,a);
    const posting = canPost ? accrualPosting(state,report.cutoff) : undefined;
    const differences = posting ? accrualDifferences(posting, accrualDimensions.some(key => input[key])
        ? accrualReport(state,a,{cutoff:report.cutoff}) : report) : [];
    const result = format === 'view' ? c.json({ ...report, canPostPantry: canPost,
        pantryPosting: posting && { ...posting, differences } }) : accrualExport(report,format,input);
    await readFence(c.env.DB,a,revision);
    return result;
});

accrualApi.post('/api/purse/accrual-report/pantry/:operation', async c => {
    const operation = c.req.param('operation');
    requireThat(operation === 'preview' || operation === 'post', 'Unknown accrual operation', 404);
    const env = runtimeBindings(c.env), a = await actor(c.req.raw,env);
    const loadAuthorized = async () => {
        const snapshot = await load(env.DB);
        requireThat(canPostAccrual(snapshot.state,a), 'Company-wide accrual posting and finance read permissions required', 403);
        return snapshot;
    };
    const initial = await loadAuthorized();
    const input = await protectedBody(c.req.raw), period = date(input.cutoff, 'Period end');
    const prior = accrualPosting(initial.state,period), credential = await loadPantry(env);
    const config = initial.state.get('pantryConfig:main')?.value;
    requireThat(config?.currency === 'USD' && config.origin === credential.origin, 'Connect an owner-confirmed USD Pantry book', 409);
    const liabilityCode = text(input.liabilityAccount, 'Accrued liabilities account code', 100);
    if (prior) requireThat(prior.plan.origin === credential.origin && prior.plan.liability.code === liabilityCode,
        'This period is bound to its saved Pantry book and liability account', 409);
    const plan = prior?.plan ?? await planAccrual(env,initial.state,a,credential,period,liabilityCode);
    const fingerprint = pantryFingerprint({ plan, session: a.session, generation: credential.generation, nonce: credential.nonce });
    const reference = prior?.reference ?? 'purse-accrual:' + period + ':' + crypto.randomUUID();
    if (operation === 'preview') {
        if (!prior) await findPantryJournal(env,credential,reference);
        await readFence(env.DB,a,initial.revision);
        return c.json({ plan, fingerprint });
    }

    requireThat(input.confirmed === true, 'Explicit approval of the exact accrual and reversal required');
    const reason = text(input.reason, 'Posting approval reason');
    requireThat(input.fingerprint === fingerprint, 'Review the current exact accrual preview before posting', 409);
    const posting: AccrualPosting = prior ?? { plan, reference, approvedBy: a.id, reason };
    const evidence = { entity: plan.entity, period, currency: plan.currency, amountMinor: plan.amountMinor, approvedBy: posting.approvedBy, reason: posting.reason };
    const persist = async (snapshot: Awaited<ReturnType<typeof load>>, value: AccrualPosting, action: string, detail: Data) => {
        const before = structuredClone(snapshot.state);
        put(snapshot.state,'accrualPosting',period,value);
        audit(snapshot.state,a,action,period,{ ...evidence, ...detail });
        await save(env.DB,a,before,snapshot.state,snapshot.revision);
    };
    const current = async () => {
        const snapshot = await loadAuthorized(), saved = accrualPosting(snapshot.state,period);
        requireThat(saved?.reference === posting.reference, 'Saved accrual changed; review the current posting', 409);
        await readFence(env.DB,a,snapshot.revision);
        return { snapshot, saved };
    };
    const advance = async (reversal: boolean) => {
        const firstWrite = !prior && !reversal;
        const saved = firstWrite ? posting : (await current()).saved;
        const field = reversal ? 'reversalId' : 'journalId';
        if (saved[field]) return saved;
        const journal = accrualJournal(saved,reversal);
        const externalId = await confirmPantryJournal(env,credential,journal,async () => {
            if (firstWrite) await persist(initial,posting,'accrual-post-attempt',
                { reference: posting.reference, reversalDate: plan.reversalDate });
            await current();
        });
        const result = await current();
        if (result.saved[field]) {
            requireThat(result.saved[field] === externalId, 'Pantry returned a different journal identity', 409);
            return result.saved;
        }
        requireThat(!reversal || result.saved.journalId && result.saved.journalId !== externalId, 'Pantry reversal identity must differ from its journal', 502);
        const updated = { ...result.saved, [field]: externalId };
        await persist(result.snapshot,updated,reversal ? 'accrual-reversed' : 'accrual-posted',
            { reference: journal.reference, date: journal.date, externalId, lines: journal.lines });
        return updated;
    };
    const journal = await advance(false);
    if (prior?.journalId && !journal.reversalId) {
        const externalId = await confirmPantryJournal(env,credential,accrualJournal(journal,false));
        requireThat(externalId === journal.journalId, 'Pantry returned a different journal identity', 409);
    }
    return c.json({ posting: await advance(true) });
});
