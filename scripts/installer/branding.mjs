import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const brandingFile = '.rer/local/purse-branding.json';

export function readLocalBranding(root) {
    try {
        return JSON.parse(readFileSync(join(root, brandingFile), 'utf8'));
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
}

export function brandingDefaults(root) {
    const seed = JSON.parse(readFileSync(join(root, 'src/branding.json'), 'utf8'));
    const { name, primaryColor, requestPrompt } = { ...seed, ...readLocalBranding(root) };
    return { APP_NAME: name, PRIMARY_COLOR: primaryColor, REQUEST_PROMPT: requestPrompt };
}

export async function saveBranding(root, input) {
    const defaults = brandingDefaults(root);
    const file = join(root, brandingFile);
    const branding = {
        name: input.APP_NAME ?? defaults.APP_NAME,
        primaryColor: input.PRIMARY_COLOR ?? defaults.PRIMARY_COLOR,
        requestPrompt: input.REQUEST_PROMPT ?? defaults.REQUEST_PROMPT,
    };
    await mkdir(dirname(file), { recursive: true });
    const prepared = file + '.' + randomUUID();
    try {
        await writeFile(prepared, JSON.stringify(branding, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
        await rename(prepared, file);
    } finally {
        await rm(prepared, { force: true });
    }
}
