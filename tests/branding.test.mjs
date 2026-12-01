import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { brandingDefaults, readBranding, saveBranding } from '../scripts/installer/branding.mjs';
import harbour from '../examples/harbour-and-vine/branding.json' with { type: 'json' };
import seed from '../src/branding.json' with { type: 'json' };

test('installation branding is isolated by checkout and preserves existing defaults', async t => {
    const sandbox = await mkdtemp(join(tmpdir(), 'purse-branding-'));
    t.after(() => rm(sandbox, { recursive: true, force: true }));
    const first = join(sandbox, 'harbour');
    const second = join(sandbox, 'another-company');
    for (const root of [first, second]) {
        await mkdir(join(root, 'src'), { recursive: true });
        await writeFile(join(root, 'src/branding.json'), JSON.stringify(seed));
    }

    const original = await brandingDefaults(second);
    await mkdir(join(first, '.seed'));
    const legacy = { name: 'Earlier installation', primaryColor: '#474747' };
    await writeFile(join(first, '.seed/branding.json'), JSON.stringify(legacy), { mode: 0o600 });
    assert.deepEqual(await readBranding(first), { ...legacy, requestPrompt: undefined });

    await saveBranding(first, { ...harbour, OTHER_ANSWER: 'ignored' });
    assert.deepEqual(await brandingDefaults(first), harbour);
    assert.deepEqual(await brandingDefaults(second), original);
    await assert.rejects(saveBranding(first, { ...harbour, PRIMARY_COLOR: ['#abcdef'] }), /six-digit hex colour/);
    assert.deepEqual(await brandingDefaults(first), harbour);

    await saveBranding(first, { ...harbour, REQUEST_PROMPT: '' });
    assert.deepEqual(await brandingDefaults(first), { ...harbour, REQUEST_PROMPT: undefined });
});
