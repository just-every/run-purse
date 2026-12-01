import * as presentation from './ui/seed.mjs';
import { adapter } from './local.mjs';
import { brandingDefaults, readBranding } from './branding.mjs';
export async function createSeed(root) {
 // The installer's buttons use the colour chosen at setup; public/rer-theme.css supplies the rest.
 const { primaryColor } = await readBranding(root);
 return { ...adapter, features: presentation.features, branding: { ...presentation.branding, accent: primaryColor }, theme: 'public/rer-theme.css', product: presentation.product.name, setup: { manifestFile: 'rer-setup.json' }, browserModule: 'scripts/installer/ui/seed.mjs', background: 'scripts/installer/ui/background.svg',
  defaults: () => brandingDefaults(root),
 };
}
