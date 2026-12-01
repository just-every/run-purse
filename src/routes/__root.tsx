import { HeadContent, Outlet, Scripts, createRootRoute } from '@tanstack/react-router'
import { fontLinks } from '../base/font-head'
import { introCss, introGuardScript } from '../base/hydration/intro-guard'
import { HydrationUnit } from '../base/hydration/unit'
import { ink } from '../base/theme-frame'
import branding from '../branding.json'

const accent = branding.primaryColor
const accentStyle = /^#[0-9a-f]{6}$/i.test(accent) && accent.toLowerCase() !== '#0067db'
  ? `:root{--purse-blue:${accent};--purse-blue-deep:color-mix(in srgb,${accent},black 20%);--purse-blue-wash:color-mix(in srgb,${accent},white 94%);--purse-blue-line:color-mix(in srgb,${accent},white 74%);--purse-blue-ink:${ink(accent)}}`
  : ''

export const Route = createRootRoute({
  head: () => ({ meta: [{ charSet: 'utf-8' }, { name: 'viewport', content: 'width=device-width, initial-scale=1' }, { title: branding.name }] }),
  notFoundComponent: () => <HydrationUnit><h1>Not found</h1></HydrationUnit>,
  component: () => <html lang="en"><head>
    {fontLinks.map(link => <link key={link.href} {...link} />)}
    <link rel="stylesheet" href="/rer-theme.css" />
    <link rel="stylesheet" href="/purse.css" />
    <link rel="icon" type="image/svg+xml" href="/brand/mark.svg" />
    <HeadContent />
    <script dangerouslySetInnerHTML={{ __html: introGuardScript }} />
    <style>{introCss + accentStyle}</style>

  </head><body><Outlet /><Scripts /></body></html>,
})
