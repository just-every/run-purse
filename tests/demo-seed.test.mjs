import test from 'node:test'
import assert from 'node:assert/strict'
import {harness} from './purse-harness.mjs'

test('the demo seeds its sample workspace on the first request without fetching the screening list', async t => {
 let fetched=0
 const h=await harness({worker:'tests/demo-worker.ts',ofac:()=>{fetched++;throw new Error('The demo seed must not fetch the live screening list')}})
 t.after(()=>h.close())
 await h.configureMail({RER_DEMO:'1'})
 const {data}=await h.state()
 assert.equal(fetched,0)
 assert.ok(data.supplier.length&&data.supplier.every(supplier=>supplier.screenings.length),'every seeded supplier keeps a screening result')
 assert.ok(data.order.length,'seeded orders were raised against those suppliers')
 const desks=data.request.find(request=>request.title.startsWith('Eight standing desks'))
 assert.equal(desks.totalMinor,329600)
 assert.equal(desks.status,'pending')
 assert.deepEqual(desks.approvalPreview.map(step=>[step.share.department,step.share.amountMinor,step.emails[0],step.mode]),[
  ['Marketing',164800,'carla.mendes@redbud-outdoor.example','all'],
  ['Engineering',164800,'sam.okafor@redbud-outdoor.example','all']
 ])
})
