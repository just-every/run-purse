import { Hono } from 'hono';
import type { Bindings } from '../auth.server';
import { operatorMail } from '../mail.server.mjs';
import { accessGrants, requirePermission } from './access';
import { visible } from './documents';
import { spendReport } from './spend-report';
import { reportExport } from './report-exports';
import { actor, authority, load, readFence, save } from './store';
import { all, audit, Fault, get, put, requireThat, text, uid, type Actor, type Data, type State } from './types';
import branding from '../branding';

type Cadence = 'weekly' | 'monthly';
type Schedule = { version: number; cadence: Cadence | 'off'; next_at: number | null };
type DueSchedule = { report_id: string; version: number; cadence: Cadence; next_at: number };
type NativeOperator = Pick<Actor, 'id' | 'email' | 'version'> & { role: string };

function nextDelivery(now: number, cadence: Cadence) {
    const date = new Date(now);
    date.setUTCHours(9, 0, 0, 0);
    if (cadence === 'weekly') {
        date.setUTCDate(date.getUTCDate() + (8 - date.getUTCDay()) % 7);
        if (+date <= now) date.setUTCDate(date.getUTCDate() + 7);
    } else {
        date.setUTCDate(1);
        if (+date <= now) date.setUTCMonth(date.getUTCMonth() + 1);
    }
    return +date;
}

function reportSender(env: Bindings) {
    // The managed RER relay accepts messages without attachments only.
    const provider = env.MAIL_PROVIDER;
    if (provider === 'development') {
        if (env.AUTH_LOCAL !== 'true' && env.RER_DEMO !== '1') return;
    } else {
        if (provider !== 'resend' && provider !== 'sendgrid' && provider !== 'cloudflare') return;
        if (!env.MAIL_API_KEY?.trim()) return;
        if (provider === 'cloudflare' && !/^[a-f0-9]{32}$/i.test(env.MAIL_ACCOUNT_ID ?? '')) return;
    }
    const sender = operatorMail(env);
    if (sender?.from?.trim()) return { ...sender, from: sender.from, suppressed: provider === 'development' };
}

function scheduleView(row?: Schedule | null) {
    return { cadence: row?.cadence ?? 'off', version: row?.version ?? 0, nextAt: row?.next_at == null ? null : new Date(row.next_at).toISOString() };
}

// A definition is a private preference, never a snapshot or an access grant.
function filtersFor(data: Data, input: Data) {
    requireThat(input && typeof input === 'object' && !Array.isArray(input), 'Report filters required');
    const choices = spendReport(data), dimensions = Object.keys(choices.choices);
    requireThat(Object.keys(input).every(key => ['from', 'through', 'groupBy', ...dimensions].includes(key)), 'Unsupported report filter');
    const filters: Data = {};
    for (const [key, value] of Object.entries(input)) {
        requireThat(typeof value === 'string' && value.length <= 2000, 'Report filters must be text');
        if (value === '') continue;
        if (dimensions.includes(key)) requireThat(choices.choices[key].some((choice: Data) => String(choice.value) === value), 'Saved filter is unavailable in your current scope', 403);
        filters[key] = value;
    }
    spendReport(data, filters);
    return filters;
}
function ownDefinition(state: State, a: Actor, id: string) {
    requirePermission(state, a, 'report.read');
    const definition = get(state, 'savedReport', id);
    requireThat(definition.actor === a.id, 'Saved report belongs to another member', 403);
    return definition;
}
function maySaveReport(state: State, a: Actor) {
    return accessGrants(state, a).some(grant => grant.role !== 'auditor' && grant.permissions.includes('report.read'));
}
function currentReport(state: State, a: Actor, definition: Data) {
    const data = visible(state, a).data;
    return spendReport(data, filtersFor(data, definition.filters));
}

export const savedReportsApi = new Hono<{ Bindings: Bindings }>();
savedReportsApi.get('/api/purse/saved-reports', async c => {
    const a = await actor(c.req.raw, c.env), { state, revision } = await load(c.env.DB);
    requirePermission(state, a, 'report.read');
    const data = visible(state, a).data;
    const definitions = all(state, 'savedReport').filter(row => row.actor === a.id).flatMap(row => {
        try { filtersFor(data, row.filters); return [row]; } catch { return []; }
    });
    await readFence(c.env.DB, a, revision);
    return c.json({ definitions, maySave: maySaveReport(state, a) });
});
savedReportsApi.post('/api/purse/saved-reports', async c => {
    const a = await actor(c.req.raw, c.env), { state, revision } = await load(c.env.DB), before = structuredClone(state);
    requirePermission(state, a, 'report.read');
    requireThat(maySaveReport(state, a), 'Read-only auditors cannot change saved reports', 403);
    const body = await c.req.json();
    requireThat(body && Object.keys(body).every(key => ['id', 'version', 'name', 'filters', 'remove'].includes(key)), 'Unsupported saved report field');
    const prior = body.id ? ownDefinition(state, a, text(body.id, 'Saved report id', 100)) : undefined;
    if (prior) requireThat(body.version === prior.version, 'Saved report changed; reopen it before saving', 409);
    const id = prior?.id ?? uid();
    if (body.remove === true) {
        requireThat(prior, 'Saved report required', 404);
        state.delete('savedReport:' + id);
        audit(state, a, 'saved-report-remove', id);
        await save(c.env.DB, a, before, state, revision);
        return c.json({ removed: id });
    }
    requireThat(prior || all(state, 'savedReport').filter(row => row.actor === a.id).length < 100, 'Remove an unused saved report first', 409);
    const definition = { id, actor: a.id, name: text(body.name, 'View name', 100), filters: filtersFor(visible(state, a).data, body.filters), version: (prior?.version ?? 0) + 1 };
    put(state, 'savedReport', id, definition);
    audit(state, a, 'saved-report-save', id, { version: definition.version });
    await save(c.env.DB, a, before, state, revision);
    return c.json(definition);
});
savedReportsApi.post('/api/purse/saved-reports/:id/restore', async c => {
    const { DB } = c.env;
    const a = await actor(c.req.raw, c.env), { state, revision } = await load(DB);
    requirePermission(state, a, 'report.read');
    requireThat(maySaveReport(state, a), 'Read-only auditors cannot change saved reports', 403);
    const body = await c.req.json(), id = c.req.param('id');
    requireThat(body && typeof body === 'object' && !Array.isArray(body)
        && Object.keys(body).every(key => ['version', 'name', 'filters'].includes(key)), 'Unsupported saved report restore field');
    requireThat(Number.isSafeInteger(body.version) && body.version > 0
        && body.version < Number.MAX_SAFE_INTEGER, 'Backup version required');
    const history = all(state, 'audit').filter(row => row.record === id && row.actor === a.id);
    requireThat(history.some(row => row.action === 'saved-report-remove'), 'Deleted saved report not found', 404);
    requireThat(!state.has('savedReport:' + id), 'Saved report already exists', 409);
    const definitions = history.filter(row => row.action === 'saved-report-save' || row.action === 'saved-report-restore');
    requireThat(definitions.some(row => row.version === body.version) && definitions.every(row => row.version <= body.version),
        'Backup version does not match the deleted view', 409);
    requireThat(all(state, 'savedReport').filter(row => row.actor === a.id).length < 100, 'Remove an unused saved report first', 409);
    const before = structuredClone(state);
    const definition = { id, actor: a.id, name: text(body.name, 'View name', 100),
        filters: filtersFor(visible(state, a).data, body.filters), version: body.version + 1 };
    put(state, 'savedReport', id, definition);
    audit(state, a, 'saved-report-restore', id, { version: definition.version });
    await save(DB, a, before, state, revision);
    return c.json(definition);
});
savedReportsApi.post('/api/purse/saved-reports/:id/schedule', async c => {
    const { DB } = c.env, a = await actor(c.req.raw, c.env), { state, revision } = await load(DB);
    const definition = ownDefinition(state, a, c.req.param('id'));
    requireThat(maySaveReport(state, a), 'Read-only auditors cannot change report schedules', 403);
    const body = await c.req.json();
    requireThat(body && typeof body === 'object' && !Array.isArray(body)
        && Object.keys(body).every(key => ['version', 'scheduleVersion', 'cadence'].includes(key)), 'Unsupported schedule field');
    const { cadence, scheduleVersion } = body;
    requireThat(cadence === 'off' || cadence === 'weekly' || cadence === 'monthly', 'Choose off, weekly or monthly delivery');
    requireThat(Number.isSafeInteger(scheduleVersion) && scheduleVersion >= 0 && scheduleVersion < Number.MAX_SAFE_INTEGER, 'Schedule version required');
    requireThat(body.version === definition.version, 'Saved report changed; reopen it before scheduling', 409);
    if (cadence !== 'off') {
        requireThat(reportSender(c.env), 'CSV delivery requires an attachment-capable mail sender', 409);
        filtersFor(visible(state, a).data, definition.filters);
    }
    const next_at = cadence === 'off' ? null : nextDelivery(Date.now(), cadence);
    const auth = authority(a);
    const updated = await DB.prepare(`INSERT INTO p_saved_report_schedules(business,report_id,version,cadence,next_at)
        SELECT 'main',?,?,?,?
        WHERE (${auth.sql}) AND (SELECT revision FROM p_meta WHERE id=1)=?
          AND COALESCE((SELECT version FROM p_saved_report_schedules WHERE business='main' AND report_id=?),0)=?
        ON CONFLICT(business,report_id) DO UPDATE SET version=excluded.version,cadence=excluded.cadence,next_at=excluded.next_at`)
        .bind(definition.id, scheduleVersion + 1, cadence, next_at, ...auth.params, revision, definition.id, scheduleVersion).run();
    requireThat(updated.meta.changes === 1, 'State, schedule or authority changed; reopen the saved view', 409);
    return c.json(scheduleView({ version: scheduleVersion + 1, cadence, next_at }));
});
savedReportsApi.get('/api/purse/saved-reports/:id/:format', async c => {
    const a = await actor(c.req.raw, c.env), { state, revision } = await load(c.env.DB);
    const definition = ownDefinition(state, a, c.req.param('id'));
    const format = c.req.param('format');
    requireThat(['view', 'csv', 'xlsx'].includes(format), 'Unknown report format', 404);
    // Every download uses the same fresh native scope and final revision fence as report reads.
    const report = currentReport(state, a, definition);
    const sender = format === 'view' ? reportSender(c.env) : undefined;
    const result = format === 'view' ? c.json({
        definition, report,
        schedule: scheduleView(await c.env.DB.prepare("SELECT * FROM p_saved_report_schedules WHERE business='main' AND report_id=?").bind(definition.id).first<Schedule>()),
        mailAvailable: Boolean(sender),
        mailSuppressed: sender?.suppressed ?? false,
    }) : reportExport(report, format);
    await readFence(c.env.DB, a, revision);
    return result;
});

export async function runSavedReportDeliveries(env: Bindings, now: number) {
    const { DB } = env, sender = reportSender(env);
    const due = await DB.prepare("SELECT * FROM p_saved_report_schedules WHERE business='main' AND next_at<=? ORDER BY next_at,report_id")
        .bind(now).all<DueSchedule>();
    for (const slot of due.results) {
        const { state, revision } = await load(DB);
        const definition = state.get('savedReport:' + slot.report_id)?.value;
        let delivery: { recipient: NativeOperator; content: Uint8Array; name: string } | undefined;
        if (sender && definition) {
            const live = await DB.prepare("SELECT id,email,role,version FROM oa_operators WHERE id=? AND status='active'")
                .bind(definition.actor).first<NativeOperator>();
            if (live) {
                const a: Actor = { ...live, owner: live.role === 'owner', session: '', dev: false };
                if (maySaveReport(state, a)) {
                    try {
                        const csv = reportExport(currentReport(state, a, definition), 'csv');
                        delivery = { recipient: live, content: new Uint8Array(await csv.arrayBuffer()), name: definition.name };
                    } catch (error) {
                        if (!(error instanceof Fault)) throw error;
                    }
                }
            }
        }
        // Advance the durable slot before mailing. This is also the final fence for the
        // report snapshot and live recipient. A lost response cannot cause a resend.
        const recipient = delivery?.recipient;
        const nativeFence = recipient ? "AND EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND version=? AND email=? AND role=? AND status='active')" : '';
        const claim = await DB.prepare(`UPDATE p_saved_report_schedules SET next_at=?
            WHERE business='main' AND report_id=? AND version=? AND next_at=?
              AND (SELECT revision FROM p_meta WHERE id=1)=? ${nativeFence}`)
            .bind(nextDelivery(now, slot.cadence), slot.report_id, slot.version, slot.next_at, revision,
                ...(recipient ? [recipient.id, recipient.version, recipient.email, recipient.role] : [])).run();
        if (claim.meta.changes !== 1 || !delivery || !sender) continue;
        try {
            const text = `Attached is the current CSV for your saved view “${delivery.name}”. Manage delivery under Reports in ${branding.name}.`;
            const html = '<p>' + text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '</p>';
            const message = {
                deliveryId: `saved-report:${slot.report_id}:${slot.next_at}`,
                from: sender.from, to: [delivery.recipient.email], subject: `Your ${branding.name} spend report`,
                text, html, headers: {},
                attachments: [{ filename: 'purse-report.csv', contentType: 'text/csv', content: delivery.content }],
            };
            await sender.send(message);
        } catch {
            // A provider may have accepted an interrupted attempt. Leave the slot consumed.
        }
    }
}
