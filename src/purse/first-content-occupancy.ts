// The native installer writes through Purse's triggers. Its empty-database
// check includes even unknown product tables and the FTS shadow tables.
import { createHash } from 'node:crypto';
import { companyContent, configureCompany } from './company-first-content';

const tables = "SELECT name FROM pragma_table_list WHERE schema='main' AND type IN ('table','virtual','shadow') ORDER BY name";
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const bootstrap: Record<string, { columns: string[]; values?: string; sha256?: string }> = {
    p_meta: { columns: ['id', 'revision'], values: '[[1,0]]' },
    p_agent_artifact_revision: { columns: ['id', 'revision'], values: '[[1,0]]' },
    // Historical Unicode tables inserted by 0027. Compare every pair in primary-key order.
    p_search_fold: { columns: ['code', 'replacement'], sha256: '715a2438fa9ff91d32e97364e7b9b782c32146d3475afacca2d32423a3b35ff3' },
    p_search_drop: { columns: ['lo', 'hi'], sha256: 'd6d808eab9cdf2e2b29bc0f9068d9fd557731977a98336b4b5e2164720b532ca' },
    p_search_fts_config: { columns: ['k', 'v'], values: '[["version",4]]' },
    p_search_fts_data: { columns: ['id', 'block'], values: '[[1,"blob:"],[10,"blob:00000000000000"]]' },
};
const bookkeeping = new Set(['d1_migrations', 'rer_migrations', '_rer_deploy_migrations', '_rer_portability_migrations']);

// Between first health and first open only the original owner's claim,
// first-run receipt and sign-in bookkeeping may appear.
const claim = '(SELECT claim_id FROM oa_bootstrap WHERE singleton=1)';
const signIn: Record<string, string> = {
    oa_bootstrap: 'singleton=1',
    oa_operators: `id=${claim} AND role='owner' AND status='active'`,
    oa_first_run: `singleton=1 AND completed_by=${claim}`,
    oa_sessions: `operator_id=${claim}`,
    oa_tokens: `operator_id=${claim} AND kind='magic'`,
    oa_owner_signins: `operator_id=${claim}`,
    oa_auth_audit: `actor_id=${claim} AND action='owner:signin-link' AND EXISTS(SELECT 1 FROM oa_owner_signins g WHERE g.id=oa_auth_audit.value AND g.operator_id=oa_auth_audit.actor_id AND g.consumed_at IS NOT NULL)`,
    oa_step_up_challenges: `operator_id=${claim} AND action='owner:signin-link' AND consumed_at IS NOT NULL AND EXISTS(SELECT 1 FROM oa_sessions s WHERE s.id=oa_step_up_challenges.session_id AND s.operator_id=oa_step_up_challenges.operator_id)`,
    oa_owner_mailboxes: `operator_id=${claim}`,
    oa_local_mail_authority: `operator_id=${claim}`,
    oc_owner_claims: `operator_id=${claim}`,
    oa_limits: '1',
    oa_auth_settings: 'singleton=1 AND idp_sign_in=0 AND generation=0 AND first_setup IN (0,1)',
};

type Condition = { sql: string; params: string[] };
export async function emptyInstallation(db: D1Database, owner?: string): Promise<Condition[]> {
    const names = (await db.prepare(tables).all<{ name: string }>()).results.map(row => row.name);
    const checks: Condition[] = [];
    const add = (sql: string, ...params: string[]) => checks.push({ sql, params });
    add(`(SELECT json_group_array(name) FROM (${tables}))=?`, JSON.stringify(names));
    if (owner) add(`${claim}=?`, owner);
    for (const name of names) {
        if (name.startsWith('sqlite_') || name.startsWith('_cf_') || bookkeeping.has(name)) continue;
        const table = quote(name);
        const initial = Object.hasOwn(bootstrap, name) ? bootstrap[name] : undefined;
        if (initial) {
            const columns = initial.columns.map(quote);
            const shape = `SELECT json_group_array(name) FROM (SELECT name FROM pragma_table_xinfo('${name}') ORDER BY cid)`;
            if ((await db.prepare(shape).raw<string>())[0][0] !== JSON.stringify(initial.columns)) return [{ sql: '0', params: [] }];
            const fields = name === 'p_search_fts_data' ? "id,typeof(block)||':'||hex(block)" : columns.join(',');
            const image = `SELECT json_group_array(json_array(${fields})) FROM (SELECT * FROM ${table} ORDER BY ${columns[0]})`;
            const value = (await db.prepare(image).raw<string>())[0][0];
            if (initial.sha256 ? createHash('sha256').update(value).digest('hex') !== initial.sha256 : value !== initial.values) return [{ sql: '0', params: [] }];
            add(`(${shape})=? AND (${image})=?`, JSON.stringify(initial.columns), value);
        } else if (owner && name === 'rer_first_run') {
            add(`(SELECT count(*) FROM ${table})=1 AND EXISTS(SELECT 1 FROM ${table} WHERE hash=?)`, planHash);
        } else if (name === 'p_first_content') {
            add(`(SELECT json_group_array(json_array(id,pending)) FROM p_first_content)='${owner ? '[[1,1]]' : '[[1,-1]]'}'`);
        } else {
            const allowed = owner && Object.hasOwn(signIn, name) && signIn[name];
            add(`NOT EXISTS(SELECT 1 FROM ${table}${allowed ? ' WHERE (' + allowed + ') IS NOT TRUE' : ''})`);
        }
    }
    // A D1 statement must stay below rer's 90-FROM ceiling. Keep every
    // condition in the same transaction, in groups of at most twelve tables.
    const groups: Condition[] = [];
    for (let offset = 0; offset < checks.length; offset += 12) {
        const group = checks.slice(offset, offset + 12);
        groups.push({ sql: group.map(check => '(' + check.sql + ')').join(' AND '), params: group.flatMap(check => check.params) });
    }
    return groups;
}

export function guards(db: D1Database, conditions: Condition[], query: (sql: string) => string) {
    return conditions.map(({ sql, params }) => db.prepare(query(sql)).bind(...params));
}

export async function eligible(db: D1Database, conditions: Condition[]) {
    const checks = await db.batch(guards(db, conditions, sql => `SELECT 1 WHERE ${sql}`));
    return checks.every(check => check.results.length > 0);
}

const nativePlan = { purse: 'native-first-content-v1' };
const planHash = createHash('sha256').update(JSON.stringify(nativePlan)).digest('hex');
export function firstContentPlan(company = companyContent) {
    return { content: nativePlan, async apply({ DB }: { DB: D1Database }) {
        const conditions = await emptyInstallation(DB);
        if (company && await eligible(DB, conditions)) configureCompany(new Map(), company);
        // Only a still-undecided installation can advance. Any failing guard
        // closes the decision before the final UPDATE in the same D1 batch.
        await DB.batch([...guards(DB, conditions, sql => `UPDATE p_first_content SET pending=0 WHERE id=1 AND pending=-1 AND (${sql}) IS NOT TRUE`),
            DB.prepare('UPDATE p_first_content SET pending=1 WHERE id=1 AND pending=-1')]);
    } };
}
