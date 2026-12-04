import { firstRunResponse } from './base/setup'
import { fontHead } from './base/font-head'
import { fontDocumentResponse } from './base/font-response'
import { themeFrame } from './base/theme-frame'
import { createOperatorAuth, createAuthHandler, createSignInHandler, devNotFound, securityHeaders, type AuthConfig } from './modules/operator-auth/index.mjs'
import { createOwnerMailProofHandler } from '@runeditrun/rer/modules/operator-auth'
import { operatorMail } from './mail.server.mjs'
import { createIdpOwnerClaimHandler, createOwnerClaimHandler } from './modules/owner-claim/index.mjs'
import { createDependencies } from './modules/dependencies/index.mjs'
import branding, { themePath } from './branding'
import { scimIdentityAdmission } from './purse/identity-scim'
import { identityProviderConfiguration, type IdentityBindings } from './purse/identity-config'
import { identitySettingsPath, identitySettingsResponse } from './purse/identity-settings'
import { samlProviders } from './purse/saml-config'
import { samlResponse } from './purse/saml'
import { samlControls } from './purse/saml-control'
import { companyContent, companySetupComplete } from './purse/first-run'

// The edition's declared theme (public/rer-theme.css), as Base frames link it.
const theme = { href: themePath, productName: branding.name, accentColor: branding.primaryColor }

export interface Bindings extends IdentityBindings {
 ASSETS?: { fetch(request: Request): Promise<Response> }
 RER_DEPLOY_SOURCE?: string
 RER_DEPLOY_FINGERPRINT?: string
 RER_DEPLOY_VERSION?: string
 RER_VERSION?: { id: string }
 ORIGINALS: R2Bucket
 DB: D1Database
 RER_BUSINESS_TRUST?: string
 AUTH_ORIGIN: string
 AUTH_LOCAL?: string
 RER_DEV_ORIGIN?: string
 /** Local runtimes only: the checkout's key gate and dev identity switch. Deploy refuses both. */
 RER_DEV_KEY?: string
 RER_DEV_IDENTITY?: string
 RER_INSTALLATION_ID?: string
 RER_MANAGEMENT_ORIGIN?: string
 OWNER_EMAIL: string
 /** Installation-local encryption key, provisioned by rer setup; never portable. */
 PROTECTED_DATA_KEY?: string
 /** Retain during owner rotation until all ciphertext has been checked. */
 PROTECTED_DATA_PREVIOUS_KEY?: string
 SESSION_SECRET: string
 INSTALLATION_KEY?: string
 INSTALLATION_KEY_PREVIOUS?: string
 IDENTITY_PROVIDER?: string
 SETUP_TOKEN?: string
 MAIL_PROVIDER?: 'none' | 'development' | 'resend' | 'sendgrid' | 'cloudflare' | 'rer'
 MAIL_RELAY_URL?: string
 MAIL_FROM?: string
 NOTIFICATION_WEBHOOK_SECRET?: string
 EMAIL_INTAKE_WEBHOOK_SECRET?: string
 MAIL_API_KEY?: string
 MAIL_ACCOUNT_ID?: string
 /** Base's signed owner claim (a hosted demo's front sets these). */
 RER_OWNER_CLAIM_ISSUER?: string
 RER_OWNER_CLAIM_INSTALLATION_ID?: string
 RER_OWNER_CLAIM_PUBLIC_KEYS?: string
 /** Demo mode switch (`rer demo`, a hosted demo); `rer deploy` refuses it. */
 RER_DEMO?: string
}

export const runtimeBindings = (env: Bindings): Bindings => env.RER_DEV_ORIGIN && env.AUTH_LOCAL === 'true' ? { ...env, AUTH_ORIGIN: env.RER_DEV_ORIGIN } : env
export function authConfig(env: Bindings): AuthConfig {
 const identity = identityProviderConfiguration(env)
 return {
  ...identity, origin: env.AUTH_ORIGIN, local: env.AUTH_LOCAL === 'true', OWNER_EMAIL: env.OWNER_EMAIL,
  SESSION_SECRET: env.SESSION_SECRET, SETUP_TOKEN: env.SETUP_TOKEN, MAIL_FROM: env.MAIL_FROM,
  INSTALLATION_KEY: env.INSTALLATION_KEY, INSTALLATION_KEY_PREVIOUS: env.INSTALLATION_KEY_PREVIOUS,
  // Existing installations can keep a statically configured provider named auth.
  dependencies: Boolean(env.INSTALLATION_KEY) && !identity.providers?.some(provider => provider.id === 'auth'),
  branding: { productName: branding.name, accentColor: branding.primaryColor, signInPath: '/signin', theme: theme.href },
 }
}
const clientIp = (request: Request) => request.headers.get('CF-Connecting-IP') ?? ''
const authMailSender = (env: Bindings) => env.MAIL_PROVIDER === 'none' ? undefined : operatorMail(env)
const ownerMail = createOwnerMailProofHandler((env: Bindings) => ({
 db: env.DB, config: authConfig(env), mailSender: authMailSender(env), mailProofDeployment: env,
}))

export function operatorAuth(env: Bindings) {
 const auth = scimIdentityAdmission(createOperatorAuth({ db: env.DB, config: authConfig(env), mailSender: authMailSender(env), clientIp }), env.DB)
 return samlProviders(env).length ? samlControls(auth,env.DB,env.AUTH_ORIGIN) : auth
}

const privateHeaders = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow' }
const escape = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
async function html(body: string) {
 const frame = await themeFrame(theme)
 return new Response(`<!doctype html><html lang="en"${frame.htmlClass}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(branding.name)}</title>${fontHead}${frame.head}</head><body><main>${frame.brand}${body}</main></body></html>`, { headers: { ...privateHeaders, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; ${frame.policy}` } })
}

export async function authResponse(request: Request, original: Bindings): Promise<Response | null> {
 const env = runtimeBindings(original), url = new URL(request.url)
 if (url.pathname.startsWith('/__dev/')) return devNotFound()
 if (url.pathname.startsWith('/.well-known/rer-') || url.pathname.startsWith('/auth/dependencies/')) {
  const config = authConfig(env)
  if (config.dependencies) {
   const claim = createIdpOwnerClaimHandler({ db: env.DB, authConfig: config, clientIp: () => clientIp(request) })
   const linked = await createDependencies({
    db: env.DB, INSTALLATION_KEY: env.INSTALLATION_KEY, INSTALLATION_KEY_PREVIOUS: env.INSTALLATION_KEY_PREVIOUS,
    origin: config.origin, local: config.local, name: branding.name, provider: env.IDENTITY_PROVIDER,
    auth: operatorAuth(env),
    claimOwner: token => claim(new Request(config.origin + '/auth/owner-claim', {
     method: 'POST', headers: { Host: url.host, Origin: config.origin, 'Content-Type': 'application/json' },
     body: JSON.stringify({ token }),
    })),
   }).handle(request)
   if (linked) return linked
  }
 }
 if (url.pathname === identitySettingsPath) return identitySettingsResponse(request, env, operatorAuth(env), html)
 if (url.pathname.startsWith('/auth/saml/')) return samlResponse(request, env, operatorAuth, html)
 // Base pin replacement has no edition transaction fence yet. Keep these
 // existing direct transports closed as well as omitting their page controls.
 if (['/auth/providers/relink', '/auth/providers/unlink'].includes(url.pathname) && (identityProviderConfiguration(env).providers?.length || samlProviders(env).length)) {
  const session = await operatorAuth(env).getSession(request)
  return Response.json({ error: session ? 'provider_management_unavailable' : 'unauthenticated' }, { status: session ? 403 : 401, headers: securityHeaders() })
 }
 // The shared server-rendered sign-in page: plain forms that work before any script.
 if (url.pathname === '/signin') {
  const page = await createSignInHandler(operatorAuth(env), {
   defaultReturnTo: '/setup',
  })(request)
  if (page) {
   const providers = samlProviders(env)
   const enabled = providers.length && (await env.DB.prepare('SELECT idp_sign_in FROM oa_auth_settings WHERE singleton=1').first<{idp_sign_in:number}>())?.idp_sign_in
   if (enabled && request.method === 'GET' && page.headers.get('content-type')?.includes('text/html')) {
    const controls = providers.map(provider => `<form method="post" action="/auth/saml/${provider.id}/start"><input type="hidden" name="returnTo" value="/app"><button>Continue with ${escape(provider.label)}</button></form>`).join('')
    const body = (await page.text()).replace('</main>', controls + '</main>')
    const headers = new Headers(page.headers)
    const origins = [...new Set(providers.map(provider => new URL(provider.ssoUrl).origin))].join(' ')
    headers.set('content-security-policy',(headers.get('content-security-policy') ?? "default-src 'none'; form-action 'self'").replace(/form-action[^;]*/, rule => rule + ' ' + origins))
    return fontDocumentResponse(new Response(body, {status:page.status,headers}))
   }
   return fontDocumentResponse(page)
  }
 }
 // Base's signed owner claim, served only where its public keys are configured.
 if (url.pathname === '/auth/owner-claim' && env.RER_OWNER_CLAIM_PUBLIC_KEYS) {
  const claim = createOwnerClaimHandler({ db: env.DB, authConfig: authConfig(env), clientIp, issuer: env.RER_OWNER_CLAIM_ISSUER ?? '', installationId: env.RER_OWNER_CLAIM_INSTALLATION_ID ?? '', appOrigin: env.AUTH_ORIGIN, expectedEmail: env.OWNER_EMAIL.toLowerCase(), publicKeys: JSON.parse(env.RER_OWNER_CLAIM_PUBLIC_KEYS) })
  return fontDocumentResponse((await claim(request))!)
 }
 if (url.pathname === '/auth/owner-claim') {
  const config = authConfig(env)
  if (config.dependencies) return createIdpOwnerClaimHandler({ db: env.DB, authConfig: config, clientIp })(request)
 }
 if (url.pathname.startsWith('/auth/')) {
  const proof = await ownerMail(request, env)
  if (proof) return proof
  return fontDocumentResponse(await createAuthHandler(operatorAuth(env))(request))
 }
 if (url.pathname === '/setup' || url.pathname === '/app' || url.pathname.startsWith('/app/')) {
  const defaultsApplied = companyContent && env.RER_DEMO !== '1' ? companySetupComplete : undefined
  const setup = await firstRunResponse(request, env, operatorAuth(env), { theme, defaultsApplied })
  if (setup) return setup
 }

 return null
}
