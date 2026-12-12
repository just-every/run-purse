import assert from 'node:assert/strict';
import { randomUUID, webcrypto } from 'node:crypto';
import { join } from 'node:path';
import test from 'node:test';
import { createPortability } from '@runeditrun/rer/modules/portability';
import { exportArchive, importArchive } from '@runeditrun/rer/modules/portability/files';
import { accessToken, autonomousPolicy, policyEnvelope, signJws } from '../src/modules/agent-door/conformance/crypto.mjs';
import { VERSION } from '../src/modules/agent-door/conformance/protocol.mjs';
import portability from '../scripts/installer/portability.mjs';
import { harness } from './purse-harness.mjs';

const origin = 'https://synthetic-purse-recovery.invalid';
const email = 'owner@example.test';
const business = 'synthetic-purse-recovery';
const uuid = () => randomUUID();
const seconds = () => Math.floor(Date.now() / 1000);
const service = h => createPortability({ db: h.db, buckets: { ORIGINALS: h.originals }, policy: portability });
const revocations = async h => (await h.db.prepare('SELECT * FROM agent_door_access_revocations').all()).results;
const agent = (h, id) => h.db.prepare('SELECT * FROM agent_door_agents WHERE id=?').bind(id).first();
const operators = async h => (await h.db.prepare('SELECT id FROM oa_operators').all()).results.map(row => row.id);

test('Fresh Purse recovery preserves a bearer revocation and requires fresh agent authorization', async t => {
    const { privateKey, publicKey } = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const signer = { privateKey, kid: uuid(), issuer: 'https://synthetic-issuer.invalid', installationId: uuid() };
    const publicKeys = { [signer.kid]: await webcrypto.subtle.exportKey('jwk', publicKey) };
    const sign = (type, payload) => signJws(privateKey, signer.kid, type, payload);
    const bindings = {
        AUTH_ORIGIN: origin, AUTH_LOCAL: 'false', MAIL_PROVIDER: 'none',
        RER_OWNER_CLAIM_ISSUER: signer.issuer,
        RER_OWNER_CLAIM_INSTALLATION_ID: signer.installationId,
        RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify(publicKeys),
        RER_BUSINESS_TRUST: JSON.stringify({
            v: 1, issuer: signer.issuer, audience: origin, subject: signer.installationId, email, keys: publicKeys,
        }),
    };
    // Keep the signed audience and trust fixed across two empty, independent Workers.
    const open = async () => {
        const h = await harness({ empty: true, worker: 'tests/agent-door-worker.ts', bindings: { ...bindings, SESSION_SECRET: uuid() } });
        t.after(() => h.close());
        return h;
    };
    const claim = async (h, displayName) => {
        const iat = seconds();
        const token = await sign('rer-owner-claim+jwt', {
            v: 1, iss: signer.issuer, aud: origin, installationId: signer.installationId, email, jti: uuid(), iat, exp: iat + 300,
        });
        const result = await h.send('/auth/owner-claim', { token, displayName });
        assert.equal(result.status, 303);
        assert.ok(result.cookie);
        const state = await h.send('/api/purse/state', undefined, result.cookie);
        assert.equal(state.status, 200);
        return { id: state.value.actor.id, cookie: result.cookie };
    };

    const source = await open();
    const original = await claim(source, 'Synthetic source owner');
    const iat = seconds(), exp = iat + 300;
    const subject = uuid(); // The Business owner subject is separate from the native operator id.
    const settings = await sign('rer-business-settings+jwt', {
        v: 1, iss: signer.issuer, aud: origin, sub: signer.installationId, business, email, owner_id: subject,
        jti: uuid(), iat, exp, rev: 1, values: {}, logo: null, team: [],
    });
    assert.equal((await source.send('/api/rer/business-settings', { settings })).status, 200);
    const access = {
        signer, origin, business, person: { sub: subject, email }, seq: 0, revision: 0,
        agentId: uuid(), consent: uuid(), surface: { specialist: 'procurement', tools: [{ scope: 'purchasing:read' }] },
    };
    const { policy } = await policyEnvelope(access, autonomousPolicy());
    assert.equal((await source.send('/api/rer/agent-policy', { policy })).status, 200);

    const workspace = await source.send('/api/purse/command/business', {
        name: 'Synthetic recovery workspace', currencies: ['USD'], locations: ['Denver'], costCentres: ['Operations'], projects: ['Workshop'],
    }, original.cookie);
    assert.equal(workspace.status, 200);
    const supplier = await source.send('/api/purse/command/supplier', {
        name: 'Synthetic recovery supplier', status: 'active', reason: 'Synthetic native review', contacts: [],
    }, original.cookie);
    assert.equal(supplier.status, 200);
    const { id: supplierId, name: supplierName } = supplier.value;
    const tokenId = uuid();
    const retired = await accessToken(access, { jti: tokenId, iat, exp });
    const sibling = await accessToken(access, { iat, exp });
    const read = async (h, token) => {
        const method = 'tools/call', name = 'purse.records.read', id = uuid();
        const response = await h.mf.dispatchFetch(origin + '/mcp', {
            method: 'POST',
            headers: {
                origin, authorization: 'Bearer ' + token, 'content-type': 'application/json',
                'mcp-protocol-version': VERSION, 'mcp-method': method, 'mcp-name': name,
            },
            body: JSON.stringify({ jsonrpc: '2.0', id, method, params: {
                name, arguments: { kind: 'supplier', id: supplierId },
                _meta: { 'io.modelcontextprotocol/protocolVersion': VERSION },
            } }),
        });
        return { status: response.status, body: await response.json(), id };
    };
    const readable = ({ status, body, id }) => {
        assert.equal(status, 200);
        assert.equal(body.id, id);
        assert.equal(body.result.isError, false);
        assert.equal(body.result.structuredContent.record.id, supplierId);
        assert.equal(body.result.structuredContent.record.name, supplierName);
    };
    const refused = ({ status, body, id }, phase) => {
        assert.equal(status, 401, phase);
        assert.equal(body.id, phase === 'admission' ? id : null, phase);
        assert.equal(body.error.code, -32001);
        assert.equal(body.result, undefined);
        if (phase === 'admission') assert.equal(body.error.data.code, 'unauthenticated');
    };

    readable(await read(source, retired));
    readable(await read(source, sibling));
    const retirement = {
        issuer: signer.issuer, origin, business, installation_id: signer.installationId, token_id: tokenId, token_exp: exp,
    };
    const revocation = await sign('rer-agent-access-revocation+jwt', {
        iss: retirement.issuer, aud: origin, business, installation_id: retirement.installation_id, token_id: tokenId, token_exp: exp, iat, exp,
    });
    const revoke = await source.send('/api/rer/agent-access/revoke', { revocation });
    assert.equal(revoke.status, 200);
    assert.deepEqual(revoke.value, { business, installation_id: retirement.installation_id, token_id: tokenId, revoked: true });
    refused(await read(source, retired), 'credential');
    readable(await read(source, sibling));
    assert.deepEqual(await revocations(source), [retirement]);
    const originalAgent = await agent(source, access.agentId);
    assert.equal(originalAgent.sponsor, original.id);
    assert.equal(originalAgent.revoked, 0);

    const archive = join(source.dir, 'agent-access-recovery.rer');
    const exported = await exportArchive(await service(source), archive, []);
    assert.deepEqual(exported.tables.find(table => table.name === 'agent_door_access_revocations'), {
        name: 'agent_door_access_revocations', count: 1,
    });
    for (const table of ['oa_operators', 'oa_sessions', 'oc_owner_claims', 'agent_door_installer_grants']) {
        assert.ok(!exported.tables.some(entry => entry.name === table), table + ' must stay local');
    }
    const restored = await open();
    await importArchive(await service(restored), archive, []);
    assert.deepEqual(await operators(restored), []);
    assert.deepEqual(await revocations(restored), [retirement]);
    assert.equal((await restored.db.prepare('SELECT COUNT(*) AS count FROM agent_door_installer_grants').first()).count, 0);
    assert.deepEqual(await agent(restored, access.agentId), originalAgent);
    assert.equal((await restored.send('/api/purse/state', undefined, original.cookie)).status, 401);
    refused(await read(restored, sibling), 'credential');

    const current = await claim(restored, 'Synthetic recovered owner');
    assert.notEqual(current.id, original.id);
    assert.deepEqual(await operators(restored), [current.id]);
    const status = await restored.send('/agents/api/state', undefined, current.cookie);
    assert.equal(status.status, 200);
    assert.equal(status.value.policy.business, business);
    assert.equal(status.value.policy.complete, true);
    assert.ok(seconds() < retirement.token_exp, 'The old bearers must still be unexpired');

    // Authentication rejects the retired token before parsing the RPC id.
    // Its sibling authenticates but the old agent's recorded sponsor fails admission.
    refused(await read(restored, retired), 'credential');
    refused(await read(restored, sibling), 'admission');
    assert.deepEqual(await agent(restored, access.agentId), originalAgent);

    const fresh = { ...access, agentId: uuid(), consent: uuid() };
    const newBearer = await accessToken(fresh);
    readable(await read(restored, newBearer));
    assert.equal((await agent(restored, fresh.agentId)).sponsor, current.id);
    assert.equal((await restored.send('/api/purse/state', undefined, original.cookie)).status, 401);
    refused(await read(restored, retired), 'credential');
    refused(await read(restored, sibling), 'admission');
    assert.deepEqual(await agent(restored, access.agentId), originalAgent);
    assert.deepEqual(await revocations(restored), [retirement]);
    assert.equal(source.messages.length + restored.messages.length, 0);
});
