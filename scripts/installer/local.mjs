import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { operatorInstaller, developmentTarget, previewTarget } from '@runeditrun/rer/operator-installer';
import { selectLocalState } from '@runeditrun/rer/local/state';
import { commandAdapter as createCommandAdapter } from '@runeditrun/rer/adapter';
import { ownerDeploy } from '@runeditrun/rer/deploy';
import { localPortability } from '@runeditrun/rer/portability';
import { journalSignal, unverifiedHistory } from './restore-history.mjs';
import * as model from './ui/seed.mjs';

export { selectLocalState };
const localArchive = localPortability({ database: 'foundation', buckets: { ORIGINALS: 'ORIGINALS' }, policyModule: 'scripts/installer/portability.mjs', transient: ['local runtime caches and logs'] });
const portability = {
 ...localArchive,
 async export(context) {
  const receipt = await localArchive.export(context);
  context.store.report('For a Purse restore, use the same adapted source in an empty installation and add --journal with the newest archive from the source. If this is the newest backup, use it as both input and journal. See docs/backup-and-restore.md for the optional protected supplier supplement.');
  return receipt;
 },
 async import(context) {
  // The archive policy runs in rer's own child process.
  process.env[journalSignal] = context.journal ? 'supplied' : 'none';
  try {
   const receipt = await localArchive.import(context);
   if (!context.journal) context.store.report(`${unverifiedHistory}. Erasures made after this backup may be unknown; the restore report with its acknowledgment and archive time is in Settings.`);
   return receipt;
  } catch (error) {
   if (/erasure_history_unacknowledged/.test(error?.message ?? '')) error.message = `Restore held (erasure_history_unacknowledged): ${unverifiedHistory}. Supply the latest archive of the source installation with --journal, or have the current native owner acknowledge this limit in Settings of this empty installation, then run the import again. Nothing was restored.`;
   throw error;
  }
 },
};
const lifecycle = operatorInstaller({
 database: 'foundation', features: model.features,
 async prepare({ root, input, store }) {
  // export and import run prepare without answers; the saved branding stays.
  if (input.APP_NAME === undefined && input.PRIMARY_COLOR === undefined) return;
  await store.step('Saving application branding');
  await writeFile(join(root, 'src/branding.json'), JSON.stringify({ name: input.APP_NAME, primaryColor: input.PRIMARY_COLOR }, null, 2) + '\n');
 },
});
export const adapter = lifecycle;
export const { install } = lifecycle;
export const commandAdapter = createCommandAdapter(lifecycle, {
 dev: developmentTarget, preview: previewTarget, verify: ['pnpm', ['run', 'verify:app']], deploy: ownerDeploy('deploy.json', lifecycle),
 mailOffSignIn: 'rer signin',
 portability,
 setup: { manifestFile: 'rer-setup.json' }, browserModule: 'scripts/installer/ui/seed.mjs',
 // The run site (run-purse.com): the approved homepage, /run and the docs, static; `rer build --site` writes it.
 site: { entry: 'src/site/pages.tsx', output: 'dist/site', declaration: 'deploy-site.json', config: 'vite.site.config.ts' },
 // Local dev identity: the local-only Worker entry, the build output rer build
 // scans for the dev layer, with no deployed dev layer.
 devIdentity: { entry: 'src/server.dev.ts', output: ['dist'] },
 localOnlyKeys: ['RER_DEV_ORIGIN', 'RER_DEV_IDENTITY'],
 product: model.product.name, input: { names: { email: 'OWNER_EMAIL', name: 'displayName' }, async defaults(root) { const { readFile } = await import('node:fs/promises'); const branding = JSON.parse(await readFile(join(root, 'src/branding.json'), 'utf8')); return { APP_NAME: branding.name, PRIMARY_COLOR: branding.primaryColor }; } },
});
