// Other flows restore the latest archive of their own source; the erasure flows clear this signal to prove the journal-less hold.
process.env.PURSE_RESTORE_JOURNAL='supplied'
import {documentProfileFixture} from './document-profile-fixture.mjs'
import {nativeHttpProxy,nativeWorkerClient} from './native-http-proxy.mjs'
import {unstable_splitSqlQuery} from 'wrangler'
import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {build} from 'esbuild'
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
export async function harness({ofac,mail,mailRequest,protectedKey,protectedPreviousKey,empty=false,worker='tests/purse-worker.ts',clock,bindings={}}={}){const messages=[];const dir=await mkdtemp(join(tmpdir(),'purse-test-')),bundle=await build({entryPoints:[worker],bundle:true,loader:{'.ttf':'dataurl'},write:false,format:'esm',platform:'neutral',mainFields:['module','main'],conditions:['workerd','worker','browser'],external:['node:*','cloudflare:*'],target:'es2023'});const proxy=await nativeHttpProxy(),origin=bindings.AUTH_ORIGIN??proxy.origin;let mf;try{const runtimeOptions={...convertV4MiniflareOptions({host:'127.0.0.1',port:0,modules:true,script:bundle.outputFiles[0].text,compatibilityDate:'2026-09-08',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'purse'},r2Buckets:{ORIGINALS:'purse-originals'},outboundService:async request=>{if(mailRequest){const response=await mailRequest(request);if(response)return response;}if(new URL(request.url).origin==='https://data.trade.gov'){return ofac?ofac():new Response(ofacCsv,{headers:{'last-modified':'Sun, 18 Oct 2026 12:00:00 GMT'}})}assert.equal(new URL(request.url).origin,'https://api.resend.com');const message=await request.json();messages.push(message);return mail?mail(message):Response.json({id:crypto.randomUUID()});},bindings:{...(clock?{PURSE_TEST_CLOCK:clock}:{}),...(protectedKey===undefined?{}:{PROTECTED_DATA_KEY:protectedKey}),...(protectedPreviousKey===undefined?{}:{PROTECTED_DATA_PREVIOUS_KEY:protectedPreviousKey}),AUTH_ORIGIN:origin,AUTH_LOCAL:'true',OWNER_EMAIL:'owner@example.test',SESSION_SECRET:'local-test-secret-not-production-0123456789',SETUP_TOKEN:'synthetic-local-test-bootstrap-token-0123456789',EMAIL_INTAKE_WEBHOOK_SECRET:'whsec_'+Buffer.alloc(32,7).toString('base64'),MAIL_PROVIDER:'resend',MAIL_API_KEY:'network-edge-test-key',MAIL_FROM:'Purse <purse@example.test>',...bindings}}),unsafeTriggerHandlers:true,resourcePersistencePath:dir};mf=new Miniflare(runtimeOptions);const client=nativeWorkerClient(mf);proxy.attach(client);const db=await mf.getD1Database('DB');await db.prepare("CREATE TABLE IF NOT EXISTS d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL UNIQUE,applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)").run();for(const file of (await readdir('migrations/core')).filter(f=>f.endsWith('.sql')).sort()){await db.batch(unstable_splitSqlQuery(await readFile('migrations/core/'+file,'utf8')).map(sql=>db.prepare(sql)));await db.prepare('INSERT INTO d1_migrations(name) VALUES(?)').bind(file).run();}
 const send=async(path,b,cookie='')=>{const r=await client.dispatchFetch(origin+path,{method:b===undefined?'GET':'POST',headers:{host:new URL(origin).host,origin,'content-type':'application/json',cookie},...(b===undefined?{}:{body:JSON.stringify(b)}),redirect:'manual'});let value;const content=await r.text();try{value=JSON.parse(content)}catch{value=content}return {status:r.status,value,cookie:r.headers.get('set-cookie')?.split(';')[0],headers:r.headers}};
 const claimOwner=displayName=>send('/auth/bootstrap',{token:'synthetic-local-test-bootstrap-token-0123456789',displayName});
 if(empty)return {db,claimOwner,mf:client,messages,originals:await mf.getR2Bucket('ORIGINALS'),dir,origin,send,async close(){await proxy.close();await mf.dispose();await rm(dir,{recursive:true,force:true})}};
 const bootstrap=await claimOwner('Owner');assert.equal(bootstrap.status,303,JSON.stringify(bootstrap.value));let owner=bootstrap.cookie;
 const command=async(op,b,cookie=owner,status=200)=>{const r=await send('/api/purse/command/'+op,b,cookie);assert.equal(r.status,status,`${op}: ${JSON.stringify(r.value)}`);if(op==='business'&&status===200){const current=await send('/api/purse/state',undefined,cookie);for(const location of b.locations)if(!current.value.data.poProfile.some(p=>p.location===location&&p.purchaseType==='*')){const profile=await send('/api/purse/command/po-profile',documentProfileFixture(b,location),cookie);assert.equal(profile.status,200,JSON.stringify(profile.value));}}return r.value};
 const state=async(cookie=owner)=>{const r=await send('/api/purse/state',undefined,cookie);assert.equal(r.status,200,JSON.stringify(r.value));return r.value};
 const confirmMail=async(email,cookie='')=>{const message=[...messages].reverse().find(m=>m.to.includes(email));assert.ok(message);const token=new URL(message.text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]).searchParams.get('token');const confirmed=await send('/auth/confirm',{token},cookie);assert.equal(confirmed.status,303,JSON.stringify(confirmed.value));return confirmed};
 const member=async(email,roles,nativeRole='member')=>{
  await command('member',{email,name:email,roles,active:true});
  if(nativeRole==='owner'){
   const stepUp=await send('/auth/step-up',{action:'owner:transfer'},owner);assert.equal(stepUp.status,202,JSON.stringify(stepUp.value));
   const confirmed=await confirmMail('owner@example.test',owner);assert.ok(!confirmed.cookie,'Step-up must preserve the requesting session');
  }
  const invite=nativeRole==='owner'?await send('/auth/invite',{email,displayName:email,role:'owner'},owner):await send('/api/purse/invite',{email},owner);assert.equal(invite.status,nativeRole==='owner'?202:200,JSON.stringify(invite.value));
  const confirmed=await confirmMail(email);assert.ok(confirmed.cookie,'Invitation confirmation must create a native session');return confirmed.cookie;
 };
 return {db,mf:client,async setClock(value){runtimeOptions.workers[0].config.env.PURSE_TEST_CLOCK={type:'text',value};await mf.setOptions(runtimeOptions);this.db=await mf.getD1Database('DB');this.originals=await mf.getR2Bucket('ORIGINALS');},async configureMail(values){for(const [key,value] of Object.entries(values))runtimeOptions.workers[0].config.env[key]={type:'text',value};await mf.setOptions(runtimeOptions);this.db=await mf.getD1Database('DB');this.originals=await mf.getR2Bucket('ORIGINALS');},originals:await mf.getR2Bucket('ORIGINALS'),dir,origin,get owner(){return owner;},set owner(value){owner=value;},send,command,state,member,messages,async close(){await proxy.close();await mf.dispose();await rm(dir,{recursive:true,force:true})}}}catch(error){await proxy.close();await mf?.dispose();await rm(dir,{recursive:true,force:true});throw error}}

// Shared synthetic CSL fixture, also used by the browser transport.
export const ofacCsv = await readFile(new URL('./fixtures/ofac.csv',import.meta.url),'utf8')

// Native paired installation for focused MCP proofs. Only disposable trust is
// supplied; the Worker keeps its real sessions, admission counter and limits.
export async function agentDoorHarness() {
 const {randomUUID,webcrypto}=await import('node:crypto')
 const {createProtocol}=await import('../src/modules/agent-door/conformance/protocol.mjs')
 const {signJws}=await import('../src/modules/agent-door/conformance/crypto.mjs')
 const h=await harness({worker:'tests/agent-door-worker.ts'})
 try {
  const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify'])
  const kid=randomUUID(),issuer='https://synthetic-purse-capacity.invalid',installationId=randomUUID(),business='synthetic-purse-capacity'
  const publicKey=await webcrypto.subtle.exportKey('jwk',pair.publicKey),publicKeys={[kid]:{...publicKey,kid,alg:'ES256',use:'sig'}}
  const email=['owner','example.test'].join('@'),sub=randomUUID(),iat=Math.floor(Date.now()/1000)
  await h.configureMail({RER_OWNER_CLAIM_ISSUER:issuer,RER_OWNER_CLAIM_INSTALLATION_ID:installationId,RER_OWNER_CLAIM_PUBLIC_KEYS:JSON.stringify(publicKeys),RER_BUSINESS_TRUST:JSON.stringify({v:1,issuer,audience:h.origin,subject:installationId,email,keys:publicKeys})})
  const settings=await signJws(pair.privateKey,kid,'rer-business-settings+jwt',{v:1,iss:issuer,aud:h.origin,sub:installationId,business,email,owner_id:sub,jti:randomUUID(),iat,exp:iat+300,rev:1,values:{},logo:null,team:[]})
  assert.equal((await h.send('/api/rer/business-settings',{settings})).status,200)
  const c=createProtocol({fetch:(url,init)=>fetch(url,init),origin:h.origin,surface:JSON.parse(await readFile('agent-surface.json','utf8')),signer:{issuer,installationId,kid,privateKey:pair.privateKey},person:{email,cookie:h.owner,sub},business,consent:randomUUID(),agentId:randomUUID(),seq:0,revision:0,points:[]})
  return {h,c}
 } catch(error) {await h.close();throw error}
}
