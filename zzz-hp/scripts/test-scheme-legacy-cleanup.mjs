import assert from 'node:assert/strict'
import { fixtureSlot, withFixtureCatalog } from './_seedCalculatorStorage.mjs'
import { IDBFactory } from 'fake-indexeddb'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { requestResult } from '../src/utils/calculatorDirectory.ts'
import { createCatalogSchemeV4 } from '../src/utils/damageCalcCatalog.ts'
import * as archive from '../src/utils/calculatorStorageMigration.ts'

const keys = Object.values(archive.CALCULATOR_LEGACY_STORAGE_KEYS)
const legacy = 'zzz-hp-calculator-storage'
const factory = new IDBFactory()
const storage = withFixtureCatalog(createCalculatorStorage({ factory }))
const previous = globalThis.indexedDB
globalThis.indexedDB = factory
let view
try {
  {
    let dismissed = 0
    view = await mountCalculatorComponent('LegacyArchiveNotice', {
      notice: '已自动升级 v6 方案库：处理 10 份方案。',
      source: '',
      dismissible: true,
      onDismiss: () => { dismissed++ },
    })
    const close = view.one('[aria-label="关闭提示"]')
    assert.ok(close, '无问题提示应可关闭')
    close.click()
    await view.settle()
    assert.equal(dismissed, 1)
    view.unmount()
    view = undefined
    view = await mountCalculatorComponent('LegacyArchiveNotice', {
      notice: '旧档不兼容',
      source: '',
      dismissible: false,
    })
    assert.equal(view.one('[aria-label="关闭提示"]'), null, '问题提示不应出现关闭按钮')
    view.unmount()
    view = undefined
    console.log('PASS 提示关闭按钮按可关闭状态显示')
  }
  const db = await requestResult(factory.open(legacy, 7))
  for (const key of keys) localStorage.setItem(key, '[]')
  localStorage.setItem('zzz-hp-calculator-theme', 'light')
  const options = { storage, factory, readPresetSkills: async () => [] }
  const { notice, legacySource } = await archive.checkCalculatorStorage(options)
  assert.match(notice, /不兼容/)
  const draft = {
    savedAt: 180, teamSlots: [{ agentId: 'a', rank: 0, wengineId: 'w-a', wengineRefine: 1,
      twoPieceDriveDiscId: '', fourPieceDriveDiscId: '' }],
    activeSlot: 0, selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'optimal',
    panelState: { externalPanel: {}, enemyInput: {} }, slots: [fixtureSlot('f1')],
  }
  await storage.saveWorkingDraftV4({ draft, expectedDraftRevision: 0 })
  await createCatalogSchemeV4({ storage, entry: { ...draft, name: '新版方案', folder: '', order: 0, id: '' } })
  await storage.commitSchemeIdentityBatchV4({ customSkills: { put: [
    { id: 'keep', name: '新版招式', damageType: 'normal', multiplierMode: 'fixed', baseMult: 100 },
  ] } })
  const before = await storage.readFullSnapshot()
  assert.equal(Object.keys(before.store.schemes).length, 1)
  const original = await archive.exportOriginalArchive(options)
  assert.equal((await archive.checkCalculatorStorage(options)).notice, notice)
  let cleared = 0
  view = await mountCalculatorComponent('LegacyArchiveNotice', { notice, source: legacySource, onCleared: () => cleared++ })
  for (const key of [legacy, ...keys]) assert.ok(view.one('details').textContent.includes(key))
  async function click(label) {
    const button = view.all('button').find(el => el.textContent.trim() === label)
    assert.ok(button, label)
    button.click()
    await view.settle()
  }
  await click('清理旧档')
  assert.match(view.text(), /无法撤销/)
  await click('取消')
  assert.equal(cleared, 0)
  assert.equal(await archive.exportOriginalArchive(options), original)
  await click('清理旧档')
  await click('我已保存原件，确认删除')
  for (let i = 0; i < 30 && !view.text().includes('占用'); i++) await view.settle()
  assert.match(view.text(), /占用/)
  assert.equal(cleared, 0)
  assert.ok(keys.every(k => localStorage.getItem(k) === '[]'))
  db.close()
  for (let i = 0; i < 30 && !cleared; i++) await view.settle()
  assert.equal(cleared, 1)
  assert.ok(keys.every(k => localStorage.getItem(k) === null))
  assert.equal(localStorage.getItem('zzz-hp-calculator-theme'), 'light')
  assert.equal((await archive.checkCalculatorStorage(options)).notice, '')
  storage.close()
  assert.deepEqual(await storage.readFullSnapshot(), before)
  assert.ok(!(await factory.databases()).some(row => row.name === legacy))
  console.log('PASS 取回原件、取消、阻塞等待、确认清理、重开与新库隔离')

  const data = new Map(keys.map(key => [key, '[]']))
  const partial = {
    factory, getLegacyItem: key => data.get(key) ?? null,
    removeLegacyItem: key => { if (key !== keys[2]) data.delete(key) },
  }
  await assert.rejects(archive.clearConfirmedLegacyArchive(partial), /残留/)
  assert.match((await archive.checkCalculatorStorage({ ...options, ...partial })).notice, /不兼容/)
  await archive.clearConfirmedLegacyArchive({ ...partial, removeLegacyItem: key => data.delete(key) })
  assert.equal(data.size, 0)
  assert.ok(!(await factory.databases()).some(row => row.name === legacy))
  console.log('PASS 部分清理保留告警，重试不创建旧库')

  const lock = await requestResult(factory.open(legacy, 3))
  localStorage.setItem(keys[0], '确认时的旧值')
  const pending = archive.clearConfirmedLegacyArchive({
    factory,
    onBlocked() {
      localStorage.setItem(keys[0], '另一页新写入')
      lock.close()
    },
  })
  await assert.rejects(pending, /残留/)
  assert.equal(localStorage.getItem(keys[0]), '另一页新写入')
  assert.match((await archive.checkCalculatorStorage(options)).notice, /不兼容/)
  console.log('PASS 旧版再次写入后重新告警，等待期间的新值不删除')

  view.unmount()
  const retry = await archive.checkCalculatorStorage(options)
  view = await mountCalculatorComponent('LegacyArchiveNotice', {
    notice: retry.notice, source: retry.legacySource, onCleared: () => cleared++,
  })
  const proto = Object.getPrototypeOf(localStorage)
  const remove = proto.removeItem
  try {
    proto.removeItem = () => { throw new Error('写入受限') }
    await click('清理旧档')
    await click('我已保存原件，确认删除')
    for (let i = 0; i < 30 && !view.one('[role="alert"]'); i++) await view.settle()
    assert.match(view.text(), /写入受限/)
    assert.equal(cleared, 1)
  } finally {
    proto.removeItem = remove
  }
  await click('清理旧档')
  await click('我已保存原件，确认删除')
  for (let i = 0; i < 30 && cleared < 2; i++) await view.settle()
  assert.equal(cleared, 2)
  assert.equal((await archive.checkCalculatorStorage(options)).notice, '')
  console.log('PASS 浏览器拒绝删除时保留提示，重试仍要求用户明确确认')
} finally {
  view?.unmount()
  storage.close()
  if (previous) globalThis.indexedDB = previous
  else delete globalThis.indexedDB
  await disposeStatsDomHarness()
}
