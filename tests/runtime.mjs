import {queuedEntrypoint} from '@runeditrun/rer/queued-entry';
const queued=await queuedEntrypoint(import.meta.url,'verify:runtime');if(queued!==null)process.exit(queued);
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readBranding } from '../scripts/installer/branding.mjs'

import { companyFirstContent, nativeFirstContent } from './first-content-flow.mjs'

const setupToken = randomBytes(32).toString('hex')
const socket = createServer()
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve))
const port = socket.address().port
await new Promise(resolve => socket.close(resolve))
const origin = `http://127.0.0.1:${port}`
const directory = await mkdtemp(join(tmpdir(), 'purse-runtime-'))
await writeFile(join(directory, 'local.env'), [
  `AUTH_ORIGIN=${origin}`,
  'AUTH_LOCAL=true',
  'OWNER_EMAIL=morgan@cedarquay.example',
  `SETUP_TOKEN=${setupToken}`,
  `SESSION_SECRET=${randomBytes(32).toString('hex')}`,
  '',
].join('\n'), { mode: 0o600 })
execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', directory, '--config', 'dist/server/wrangler.json'], { stdio: 'ignore', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } })
const worker = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--inspector-port', '0', '--local', '--persist-to', directory, '--ip', '127.0.0.1', '--config', 'dist/server/wrangler.json', '--port', String(port), '--env-file', join(directory, 'local.env')], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_INCLUDE_PROCESS_ENV: 'false' } })
let output = ''
worker.stdout.on('data', chunk => { output += chunk })
worker.stderr.on('data', chunk => { output += chunk })
try {
  let ready = false
  for (let attempt = 0; attempt < 120; attempt++) {
    if (worker.exitCode !== null) throw new Error(output)
    try { ready = (await fetch(`${origin}/health`)).ok } catch {}
    if (ready) break
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  assert.ok(ready, output)
  const health = await (await fetch(`${origin}/health`)).json()
  assert.equal(health.status, 'ok')
  assert.equal(health.ok, true)
  assert.ok(health.deployment)
  const document = await fetch(origin)
  assert.equal(document.status, 200)
  assert.equal(document.headers.get('x-rer-document'), 'lobby')
  assert.deepEqual(await (await fetch(origin + '/setup/state')).json(), { state: 'unclaimed' })
  const branding = await readBranding(fileURLToPath(new URL('..', import.meta.url)))
  const html = await document.text()
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
  const name = branding.name.replace(/[&<>"']/g, character => entities[character])
  assert.ok(html.includes(`data-rer-name>${name}</span>`))
  const themePath = html.match(/<link rel="stylesheet" href="(\/(?:rer|purse)-theme\.css)">/)?.[1]
  assert.ok(themePath, 'The installed lobby links its brand stylesheet')
  const theme = await fetch(origin + themePath)
  assert.equal(theme.status, 200)
  assert.match(await theme.text(), new RegExp(`--rer-accent:\\s*${branding.primaryColor}\\s*;`, 'i'))
  const signIn = await fetch(origin + '/signin')
  assert.equal(signIn.status, 200)
  const signInHtml = await signIn.text()
  assert.ok(signInHtml.includes(`data-rer-name>${name}</span>`))
  assert.ok(signInHtml.includes(`rel="stylesheet" href="${themePath}"`))
  for (const path of ['/missing', '/health/extra', '/api', '/api/missing']) {
    assert.equal((await fetch(`${origin}${path}`)).status, 404, path)
  }
  await nativeFirstContent(origin, setupToken)
  console.log('HTTP-001 passed against emitted local Worker: deployment health, branded lobby and sign-in, HTTP and document 404s')
} finally {
  worker.kill('SIGTERM')
  await new Promise(resolve => worker.exitCode !== null ? resolve() : worker.once('exit', resolve))
  await rm(directory, { recursive: true, force: true })
  // wrangler dev keeps its scratch (.wrangler/tmp) beside the config it runs, which here is the emitted Worker; the artifact producer refuses that folder in dist/server, so leave the build output as rer build wrote it.
  await rm('dist/server/.wrangler', { recursive: true, force: true })
}

await companyFirstContent()
