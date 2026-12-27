import assert from 'node:assert/strict'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createWorkspaceLease, damageRoute, installWorkspaceGuard } from '../src/utils/calculatorWorkspaceLock.ts'

let held = false
const locks = {
  async request(name, options, run) {
    assert.ok(name)
    assert.equal(options.ifAvailable,true)
    if (held) return run(null)
    held = true
    try { await run({name}) } finally { held=false }
  },
}
const a=createWorkspaceLease(locks), b=createWorkspaceLease(locks)
assert.deepEqual(await Promise.all([a.acquire(), a.acquire(), b.acquire()]),['owned','owned','busy'])
assert.equal(await a.acquire(),'owned')
await a.release()
assert.equal(await b.acquire(),'owned')
await b.release()
assert.equal(await createWorkspaceLease(null).acquire(),'unsupported')
assert.equal(await createWorkspaceLease({request(){throw Error('blocked')}}).acquire(),'unsupported')
console.log('PASS workspace ownership')


// 在真实路由器上验证守卫取消、站内原地提示、直达重定向与解锁交接。
const notices = []
function makeRouter(lease) {
  const router = createRouter({history:createMemoryHistory(), routes:[
    {name:'home',path:'/',component:{}},
    {name:'info',path:'/info',component:{}},
    {name:damageRoute,path:'/damage',component:{}},
  ]})
  installWorkspaceGuard(router, lease, message=>notices.push(message))
  return router
}
const first = makeRouter(a)
const second = makeRouter(b)
await first.push('/info')
const allow = first.beforeResolve(to => to.name !== damageRoute)
await first.push('/damage')
assert.equal(first.currentRoute.value.name,'info')
allow()
await second.push('/damage')
assert.equal(second.currentRoute.value.name,damageRoute)
await second.push('/info')
await first.push('/damage')
assert.equal(first.currentRoute.value.name,'info')
assert.match(notices.at(-1),/关闭/)
const direct = makeRouter(a)
await direct.push('/damage')
assert.equal(direct.currentRoute.value.name,'home')
await b.release()
await first.push('/damage')
assert.equal(first.currentRoute.value.name,damageRoute)
await first.push('/damage?layout=1e')
assert.equal(a.owned.value,true)
await a.release()
console.log('PASS AE6–8 router')
