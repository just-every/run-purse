import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readPrivateFile, writePrivateFile } from '@runeditrun/rer/private-files';

// These public values affect production output and must be visible to the
// preview cache, which excludes .seed and other private state directories.
const savedBranding = '.purse-branding.json';

function validateBranding({ name, primaryColor, requestPrompt }) {
    if (typeof name !== 'string' || !name.trim()
        || typeof primaryColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(primaryColor)
        || (requestPrompt !== undefined && typeof requestPrompt !== 'string')) {
        throw new Error('Purse branding needs a name, a six-digit hex colour and optional request wording.');
    }
    return { name, primaryColor, requestPrompt: requestPrompt?.trim() || undefined };
}

export async function readBranding(root) {
    for (const file of [savedBranding, '.seed/branding.json']) {
        try {
            return validateBranding(JSON.parse(await readPrivateFile(join(root, file))));
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
    }
    return validateBranding(JSON.parse(await readFile(join(root, 'src/branding.json'), 'utf8')));
}

export async function brandingDefaults(root) {
    const { name, primaryColor, requestPrompt } = await readBranding(root);
    return { APP_NAME: name, PRIMARY_COLOR: primaryColor, REQUEST_PROMPT: requestPrompt };
}

export async function saveBranding(root, input) {
    const { APP_NAME, PRIMARY_COLOR, REQUEST_PROMPT } = input;
    const branding = validateBranding({ name: APP_NAME, primaryColor: PRIMARY_COLOR, requestPrompt: REQUEST_PROMPT });
    await writePrivateFile(join(root, savedBranding), JSON.stringify(branding, null, 2) + '\n');
}
