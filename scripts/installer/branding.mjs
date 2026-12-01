import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readPrivateFile, writePrivateFile } from '@runeditrun/rer/private-files';

const savedBranding = '.seed/branding.json';

export async function readBranding(root) {
    let source;
    try {
        source = await readPrivateFile(join(root, savedBranding));
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        source = await readFile(join(root, 'src/branding.json'), 'utf8');
    }
    const { name, primaryColor, requestPrompt } = JSON.parse(source);
    if (typeof name !== 'string' || !name.trim() || !/^#[0-9a-f]{6}$/i.test(primaryColor)
        || (requestPrompt !== undefined && typeof requestPrompt !== 'string')) {
        throw new Error('Purse branding needs a name, a six-digit hex colour and optional request wording.');
    }
    return { name, primaryColor, requestPrompt };
}

export async function brandingDefaults(root) {
    const { name, primaryColor, requestPrompt } = await readBranding(root);
    return { APP_NAME: name, PRIMARY_COLOR: primaryColor, REQUEST_PROMPT: requestPrompt };
}

export async function saveBranding(root, input) {
    const { APP_NAME, PRIMARY_COLOR, REQUEST_PROMPT } = input;
    const branding = { name: APP_NAME, primaryColor: PRIMARY_COLOR, requestPrompt: REQUEST_PROMPT?.trim() || undefined };
    await writePrivateFile(join(root, savedBranding), JSON.stringify(branding, null, 2) + '\n');
}
