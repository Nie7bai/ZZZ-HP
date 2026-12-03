import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createPinia, setActivePinia } from 'pinia'
import { useCalculatorBuffStore } from '../src/stores/calculatorBuffs.ts'

const snapshot = JSON.parse(readFileSync(new URL('../../zzz-hp-backend/scripts/data/zzz-hp-calculator-buffs.json', import.meta.url), 'utf8'))
const panels = ['agents', 'wengines', 'bangboos', 'driveDiscs']
const data = Object.fromEntries(panels.map((name) => [name, snapshot[name].slice(0, 4)]))
data.agents.push(snapshot.agents[46])
for (const retired of ['skillSubcategories', 'followUpSkillRules']) {
  if (Object.hasOwn(snapshot, retired)) data[retired] = snapshot[retired]
}
const fetchBefore = globalThis.fetch
const storage = new Map()
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
} })
const responses = {
  '/api/calculator-buffs': data,
  '/api/calculator-buffs/skills': snapshot.skills,
  '/api/calculator-buffs/skill-groups': snapshot.skillGroups,
  '/api/calculator-buffs/damage-event-modes': snapshot.damageEventModes,
}
let nextError = false
globalThis.fetch = async (url) => {
  const body = responses[String(url)]
  assert.ok(body, 'unexpected request: ' + url)
  if (nextError && url === '/api/calculator-buffs') {
    return new Response(JSON.stringify({ code: 503, message: '主数据请求失败' }), { status: 503 })
  }
  return new Response(JSON.stringify({ code: 200, data: body }), { status: 200 })
}

try {
  setActivePinia(createPinia())
  const store = useCalculatorBuffStore()
  let nestedWrites = 0
  const unsubscribe = store.$subscribe((mutation) => {
    if (['skillTargets', 'skillTargetsPendingReview', 'skillCategory', 'skillSubcategoryId']
      .includes(mutation.events?.key)) nestedWrites++
  }, { flush: 'sync' })
  const start = performance.now()
  await store.ensureLoaded()
  const elapsed = performance.now() - start
  unsubscribe()
  console.log(JSON.stringify({ loaded: store.loaded, nestedWrites, elapsedMs: Math.round(elapsed) }))
  assert.equal(store.loaded, true)
  assert.equal(nestedWrites, 0, '发布到 store 的增益不应在加载期被逐条改写')
  assert.equal(Object.hasOwn(store, 'skillSubcategories'), false)
  assert.equal(Object.hasOwn(store, 'followUpSkillRules'), false)
  const skill = store.findSkill('sk-yanagi-disorder-mv0l7pqa')
  assert.equal(skill?.multiplierMode, 'event')
  assert.equal(skill?.multiplierCorrectionPercent, 15)
  assert.equal(skill?.isPolarDisorder, true)
  nextError = true
  setActivePinia(createPinia())
  const failedStore = useCalculatorBuffStore()
  await assert.rejects(failedStore.ensureLoaded(), /主数据请求失败/)
  assert.equal(failedStore.loading, false)
  assert.equal(failedStore.loaded, false)
  assert.equal(failedStore.error, '主数据请求失败')
} finally {
  globalThis.fetch = fetchBefore
}
