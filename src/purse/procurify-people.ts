import { canonicalJson, sha256 } from '../modules/import-kit/src/d1/index';
import { builtinRoles } from './access';
import { exception, exportReport, groupExportRows, identity, object, readProcurifyFiles, sourceId, string, type Exception, type TargetLink } from './procurify-export';
import { readFence, save } from './store';
import { all, audit, put, requireThat, uid, type Actor, type Data, type State } from './types';

export async function procurifyPeople(db: D1Database, state: State, revision: number, actor: Actor, op: string, input: Data) {
    requireThat(op === 'preview' || op === 'commit', 'Choose preview or commit for the Procurify roster');
    const roles = input.roles;
    requireThat(object(roles) && Object.entries(roles).every(([id, role]) => !!sourceId(Number(id)) && (role === null || builtinRoles.includes(role) && !['admin', 'owner'].includes(role))),
        'Map source role IDs to reviewed Purse purchasing roles or null');
    const { artifacts, rows } = readProcurifyFiles(input.files, true);
    const exceptions: Exception[] = [], carried = new Map<string, TargetLink>();
    const unique = groupExportRows(rows, exceptions);
    const native = await db.prepare('SELECT id,email,display_name,role,status FROM oa_operators').all<Data>();
    const operators = new Map(native.results.map(row => [row.email, row]));
    const members = new Map([...state.values()].filter(row => row.kind === 'member' && row.value.procurify).map(row => [row.value.procurify.id, row.value]));
    const ownerLinks = all(state, 'audit').filter(row => row.action === 'procurify-owner-link');
    const addressCounts = new Map<string, number>();
    const emailFor = (value: Data) => string(value.email).trim().toLowerCase();
    for (const { row } of unique) addressCounts.set(emailFor(row), (addressCounts.get(emailFor(row)) ?? 0) + 1);
    const after = new Map(state), inserts: Data[] = [], changes: Data[] = [];
    let unchanged = 0;
    for (const entry of unique) {
        const { row, sourceId: id } = entry;
        const email = emailFor(row), name = [string(row.firstName), string(row.lastName)].filter(Boolean).join(' ').trim();
        const status = row.is_active === true ? 'active' : 'inactive', existing = operators.get(email);
        const roleId = sourceId(row.role?.id), role = roles[roleId];
        const member = state.get('member:' + email)?.value, linked = members.get(id);
        const reject = (reason: string) => exceptions.push(exception(entry, reason));
        if (!/^[^\s@<>\x00-\x1f]+@[^\s@<>\x00-\x1f]+\.[^\s@<>\x00-\x1f]+$/.test(email) || email.length > 254 || !name.trim() || name.length > 201 || typeof row.is_active !== 'boolean') {
            reject('Invalid name, email or source activity state');
            continue;
        }
        if (entry.pending) { reject('Procurify invitation was pending; no active Purse account was created'); continue; }
        if (addressCounts.get(email) !== 1) { reject('Email belongs to multiple Procurify user IDs'); continue; }
        const ownerLink = ownerLinks.find(link => link.sourceId === id);
        if (linked && linked.email !== email || ownerLink && (ownerLink.email !== email || ownerLink.record !== existing?.id)) {
            reject('Source ID is already bound to another Purse identity');
            continue;
        }
        if (existing?.id === actor.id && existing.role === 'owner' && status === 'active') {
            if (ownerLinks.some(link => link.record === existing.id && link.sourceId !== id)) {
                reject('Purse owner is already bound to another Procurify user ID');
                continue;
            }
            if (!ownerLink) audit(after, actor, 'procurify-owner-link', existing.id, { sourceId: id });
            carried.set(identity('user', id), { targetId: existing.id });
            changes.push({ sourceId: id, reason: 'Matched current Purse owner by email. Native owner identity and authority retained.' });
            unchanged++;
            continue;
        }
        if (role === undefined && !(status === 'inactive' && !roleId)) { reject('Source role has no owner-reviewed mapping'); continue; }
        if (role && (row.legal_entity_access != null && row.legal_entity_access !== 'all'
            || row.location_access != null && row.location_access !== 'all' || row.legal_entities?.length && row.legal_entity_access !== 'all')) {
            reject('Source access is scoped. Review entity and location grants before provisioning this member.');
            continue;
        }
        const grants = role ? [{ role, scope: {} }] : [];
        const provenance = {
            id, hash: sha256(canonicalJson(row)), roleId, roleName: string(row.role?.name), firstName: string(row.firstName),
            lastName: string(row.lastName), position: string(row.position), phone: string(row.phone),
            department: string(row.department?.name), location: string(row.location?.name), sourceEmail: row.email,
        };
        const value = { email, name, roles: role ? [role] : [], grants, active: status === 'active', procurify: provenance };
        if (existing || member || linked) {
            if (!existing || existing.role !== 'member' || existing.status !== status || existing.display_name !== name
                || !member || linked?.email !== email || member.procurify?.operator !== existing.id
                || canonicalJson(member) !== canonicalJson({ ...value, id: email, procurify: { ...provenance, operator: existing.id } })) {
                reject('Purse identity exists or has changed. Reconcile the account or roster entry explicitly.');
                continue;
            }
            unchanged++;
        } else {
            const operator = uid();
            inserts.push({ operator, email, name, status });
            const created = { ...value, procurify: { ...provenance, operator } };
            put(after, 'member', email, created);
            audit(after, actor, 'member', email, { before: null, after: created, operation: 'procurify-people-import' });
        }
        carried.set(identity('user', id), { targetId: email });
        if (!role && status === 'active') changes.push({ sourceId: id, reason: 'Active account retained. The reviewed role mapping grants no purchasing access.' });
        const sourceOnly = ['profile_image', 'approval_delegatee', 'expected_return_date', 'pending_approvals_count', 'user_tier', 'legal_entities', 'legal_entity_access', 'location_access']
            .filter(field => row[field] != null && row[field] !== '' && (!Array.isArray(row[field]) || row[field].length > 0));
        if (sourceOnly.length) changes.push({ sourceId: id, reason: 'Fields without a native roster equivalent: ' + sourceOnly.join(', ') });
    }
    const report = { ...exportReport(rows, exceptions, carried), changes, alreadyPresent: unchanged, toCreate: inserts.length };
    const fingerprint = sha256(canonicalJson({ version: 1, actor: actor.id, roles, files: artifacts.map(({ name, sha256 }) => ({ name, sha256 })), exceptions }));
    if (op === 'commit') {
        requireThat(input.fingerprint === fingerprint, 'Preview changed; review this roster again', 409);
        if (after.size !== state.size) {
            const statements = [db.prepare(`INSERT INTO oa_operators(id,email,display_name,role,status,version,created_at)
                SELECT value->>'operator',value->>'email',value->>'name','member',value->>'status',1,? FROM json_each(?)`)
                .bind(Date.now(), JSON.stringify(inserts))];
            audit(after, actor, 'procurify-people-import', fingerprint, {
                sourceFiles: artifacts.map(({ name, sha256 }) => ({ name, sha256 })), counts: report.counts, exceptions, sourceIds: report.records.map(row => row.sourceId),
            });
            await save(db, actor, state, after, revision, { statements });
        } else await readFence(db, actor, revision, true);
    } else await readFence(db, actor, revision, true);
    return { fingerprint, report, created: op === 'commit' ? inserts.length : 0 };
}
