import { ink } from './base/theme-frame';
import defaults from './branding.json';

type Branding = { name: string; primaryColor: string; requestPrompt?: string };
declare const __PURSE_BRANDING__: Branding;

// Non-Vite consumers, including the isolated Worker tests, use the seed defaults.
const branding: Branding = typeof __PURSE_BRANDING__ === 'undefined' ? defaults : __PURSE_BRANDING__;
export default branding;

export const requestPrompt = branding.requestPrompt || `Ask ${branding.name} for something to buy`;
// Compare to the shipped stylesheet, since a fork may edit the JSON defaults.
const customColor = branding.primaryColor.toLowerCase() !== '#0067db';
export const themePath = customColor ? '/purse-theme.css' : '/rer-theme.css';

export function brandingStyles(request: Request) {
    if (!customColor || new URL(request.url).pathname !== themePath || !['GET', 'HEAD'].includes(request.method)) return null;
    const color = branding.primaryColor;
    const text = ink(color);
    const readable = text === '#ffffff' ? color : `color-mix(in srgb, ${color} 45%, black)`;
    const css = `@import url("/rer-theme.css");
:root {
  --rer-accent: ${color};
  --rer-accent-text: ${text};
  --rer-link: ${readable};
  --rer-focus: ${readable};
  --purse-blue: ${readable};
  --purse-blue-deep: color-mix(in srgb, ${readable} 80%, black);
  --purse-blue-line: color-mix(in srgb, ${readable} 25%, white);
  --purse-blue-wash: color-mix(in srgb, ${readable} 7%, white);
}`;
    return new Response(request.method === 'HEAD' ? null : css, { headers: { 'content-type': 'text/css; charset=utf-8', 'x-content-type-options': 'nosniff' } });
}
