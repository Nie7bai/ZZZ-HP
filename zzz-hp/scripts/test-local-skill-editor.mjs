// 在 zzz-hp 运行 vite-node scripts/test-local-skill-editor.mjs
import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { createPinia, disposePinia } from 'pinia'
import { nextTick } from 'vue'
import { mountVueSetup, loadVueSetupImports } from './_vueSetupHarness.mjs'
import { seedCalculatorStorage, withFixtureCatalog } from './_seedCalculatorStorage.mjs'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import { getDefaultCalculatorStorage } from '@/utils/calculatorStorage'
import { draftFromScheme } from '@/types/damageCalcHistory'
import { setSkillNoteOverride, resolveSkillNote } from '@/utils/skillNoteOverrides'
import { resolveDraftWriteMode } from '@/utils/draftWriteMode'

globalThis.indexedDB = new IDBFactory()
globalThis.window = new EventTarget()
globalThis.document = new EventTarget()
const storage = getDefaultCalculatorStorage()
const pinia = createPinia()
const store = useCalculatorBuffStore(pinia)
const url = new URL('../src/components/calculator/SkillFlowSection.vue', import.meta.url)
const imports = await loadVueSetupImports(url)
const teamSlots = [{ agentId: 'a' }, { agentId: '' }, { agentId: '' }]
const failures = []
function check(label, actual, expected) {
  try {
    assert.deepEqual(actual, expected)
    console.log('PASS', label)
  } catch (error) {
    failures.push(label)
    console.error('FAIL', label, error.message)
  }
}

let editor, page
try {
  editor = mountVueSetup(url, {
    plugins: [pinia], imports: { ...imports, '@/utils/skillLibrary': { ...imports['@/utils/skillLibrary'], createCustomSkillId: () => 'skill-forced' } },
    props: {
      teamSlots, agents: [{ id: 'a', name: '甲' }], flowEditable: true,
      slots: teamSlots.map(() => ({ prepared: [], flow: [] })),
      'onUpdate:slots': slots => { editor.props.slots = slots },
    },
    expose: ['flowSkillName', 'customDraft', 'customSaveHint', 'saveCustomSkill', 'openLibraryDetail',
      'detailDraft', 'saveDetailSkill', 'deleteCustomSkill', 'pendingConfirm', 'closeConfirm',
      'libraryWriteHint', 'displaySkillNote', 'saveDetailPage', 'openPreparedDetail'],
  })
  const { vm } = editor
  Object.assign(vm.customDraft, { name: '起手', damageType: 'normal', skillTypes: ['basic'],
    multiplierMode: 'fixed', baseMult: 300, note: '甲备注' })
  await vm.saveCustomSkill()
  await nextTick()
  assert.equal(store.customSkills.length, 1, vm.customSaveHint)
  const original = JSON.parse(JSON.stringify(store.customSkills[0]))
  const { id } = original
  assert.equal(id, 'skill-forced')
  assert.equal(editor.props.slots[0].prepared[0].skillId, id)
  Object.assign(vm.customDraft, { name: '新招式', multiplierMode: 'fixed', baseMult: 800 })
  await vm.saveCustomSkill()
  check('新建撞号不得覆盖旧招式', store.customSkills.map(s => s.baseMult), [300, 800])
  check('两次新建编号不同', new Set(store.customSkills.map(s => s.id)).size, 2)
  store.replaceWorkingSkills([original])
  editor.props.slots[0].prepared.splice(1)
  const reference = { skillId: id, skillSource: 'custom' }
  const row = { ...reference, id: 'row', ownerAgentId: 'a', count: 1, staggerPhase: 'normal' }
  editor.props.slots[0].prepared[0].alias = '仅准备列表'
  check('L1 准备别名不改变流程名称',vm.flowSkillName(row),original.name)
  delete editor.props.slots[0].prepared[0].alias
  const entry = { id: 'A', name: '已存甲', savedAt: 1, folder: '', order: 0, teamSlots,
    selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'optimal', activeSlot: 0,
    panelState: { externalPanel: {}, enemyInput: {} }, customSkills: [original],
    slots: [{ flow: [row] }, { flow: [] }, { flow: [] }] }
  withFixtureCatalog(storage)
  const saved = await seedCalculatorStorage(storage, { data: {
    store: { version: 4, dirs: {}, schemes: { A: entry } },
  } })
  const savedId = saved.created[0].entry.id
  async function readSavedSkill() {
    const { entry } = await storage.readScheme(savedId)
    const skills = entry.customSkills
    return skills.find(skill => skill.id === entry.slots[0].flow[0].skillId)
  }
  assert.equal((await readSavedSkill()).baseMult, 300)
  setSkillNoteOverride(id, '旧本机备注')
  check('自建招式不读取旧本机覆盖', vm.displaySkillNote(original), '甲备注')
  vm.openPreparedDetail(editor.props.slots[0].prepared[0].id)
  await nextTick()
  vm.detailDraft.note = '准备页备注'
  await vm.saveDetailPage()
  check('准备页备注写入当前定义', store.findSkill(id).note, '准备页备注')
  check('自建备注不写入本机覆盖', resolveSkillNote(id), '旧本机备注')
  vm.openLibraryDetail(id)
  await nextTick()
  Object.assign(vm.detailDraft, { name: '追击', baseMult: 900, note: '乙备注' })
  await vm.saveDetailSkill()
  await nextTick()
  const edited = store.findSkill(id)
  assert.deepEqual([edited.id, edited.name, edited.baseMult, edited.note], [id, '追击', 900, '乙备注'])
  check('工作区修改不改变已存甲的同号招式', (await readSavedSkill()).baseMult, 300)

  const baseline = draftFromScheme(entry, 1)
  const changed = draftFromScheme({ ...entry, customSkills: [edited] }, 1)
  check('草稿装载保留定义', baseline.customSkills?.[0]?.baseMult, 300)
  check('仅改定义应写草稿正文', resolveDraftWriteMode(changed, baseline), 'body-only')
  check('同时改定义和流程应完整写入', resolveDraftWriteMode({ ...changed, slots: [] }, baseline), 'full')

  const empty = { prepared: [], flow: [] }
  editor.props.slots = [empty]
  for (const [label, slot, gains, location] of [
    ['其他流程', { ...empty, flow: [row] }, [], /流程|出招/],
    ['增益', empty, [{ effects: [{ skillTargets: [{ kind: 'skill', skillId: id }] }] }], /增益/],
  ]) {
    editor.props.allFlowSlots = [slot]
    editor.props.extraGains = gains
    await nextTick()
    await vm.deleteCustomSkill(edited)
    check(label + '引用时禁止确认删除', !!vm.pendingConfirm, false)
    check(label + '引用时指出位置', location.test(vm.libraryWriteHint), true)
    vm.closeConfirm()
  }
  empty.prepared.push({id:'p',...reference})
  editor.props.allFlowSlots = [empty]
  editor.props.extraGains = []
  await nextTick()
  await vm.deleteCustomSkill(edited)
  assert.ok(vm.pendingConfirm, vm.libraryWriteHint)
  check('仅其他方案引用时不提示跨方案影响', vm.pendingConfirm.message.includes('已存甲'), false)
  await vm.pendingConfirm.onConfirm()
  assert.equal(store.findSkill(id), null)
  assert.deepEqual(editor.props.slots[0].prepared, [])
  check('删除自建定义不清除本机覆盖', resolveSkillNote(id), '旧本机备注')
  check('删除当前定义后已存甲仍可解析', (await readSavedSkill())?.baseMult, 300)

  const pageUrl = new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url)
  const pageImports = await loadVueSetupImports(pageUrl)
  for (const [api, method] of [['crisisAssault', 'fetchCrisisAssaultPhases'], ['defense', 'fetchDefenseSeasons'], ['deduction', 'fetchDeductionPhases']]) {
    const key = '@/api/' + api
    pageImports[key] = { ...pageImports[key], [method]: async () => [] }
  }
  store.loaded = true
  store.skillTargetCatalogReady = true
  const b = await seedCalculatorStorage(storage, { data: {
    store: { schemes: { B: { ...entry, id: 'B', name: '已存乙', customSkills: [edited] } } },
  } })
  const secondId = b.created[0].entry.id
  page = mountVueSetup(pageUrl, {
    plugins: [pinia], imports: pageImports,
    expose: ['restoreWorkingState', 'loadHistoryEntry', 'resetPageSchemeConfig', 'hits', 'captureWorkingDraft',
      'captureSchemeEntry', 'persistWorkingDraftNow', 'panelCalcSectionRef', 'draftSaveWarning', 'activeHistoryId'],
  })
  const model = page.vm
  let panel = entry.panelState
  model.panelCalcSectionRef = {
    getSnapshot: () => panel, beginRestore() {}, endRestore() {}, loadSnapshot(value) { panel = value },
  }
  await nextTick()
  await model.restoreWorkingState()
  assert.equal(model.draftSaveWarning, '')
  for (const [target, mult, note] of [[savedId, 300, '甲备注'], [secondId, 900, '乙备注'], [savedId, 300, '甲备注']]) {
    const result = await model.loadHistoryEntry(target)
    assert.ok(result.ok, result.message)
    check('同号切换按本方案计算并显示备注 ' + mult, [model.hits[0]?.skill.baseMult, store.findSkill(id).note], [mult, note])
  }
  panel = { ...panel, extraGains: [{ effects: [{ skillTargets: [{ kind: 'skill', skillId: id }] }] }] }
  const captured = model.captureSchemeEntry({ id: '', name: '副本', folder: '', order: 0 })
  for (const snapshot of [captured, model.captureWorkingDraft()]) {
    check('采集草稿和命名方案时补入增益来源', snapshot.panelState.extraGains[0].effects[0].skillTargets[0].skillSource, 'custom')
  }
  store.upsertCustomSkillDoc(edited)
  check('热缓存立即更新本次出招', model.hits[0]?.skill.baseMult, 900)
  check('另存采集与后续编辑隔离', captured.customSkills[0].baseMult, 300)
  await model.persistWorkingDraftNow()
  const persisted = await storage.readWorkingDraft()
  check('编辑定义写入工作草稿', persisted.draft.customSkills[0].baseMult, 900)
  check('草稿编辑不影响已保存方案', (await readSavedSkill()).baseMult, 300)
  await model.restoreWorkingState()
  check('重读工作草稿恢复定义', model.hits[0]?.skill.baseMult, 900)
  const save = storage.saveWorkingDraftV4
  try {
    storage.saveWorkingDraftV4 = async () => { throw new DOMException('测试草稿已满','QuotaExceededError') }
    store.upsertCustomSkillDoc(original)
    await model.persistWorkingDraftNow()
    assert.match(model.draftSaveWarning, /保存失败/)
    const switched = await model.loadHistoryEntry(secondId)
    assert.ok(switched.ok, switched.message)
    const reopened = await storage.readRestoreSnapshot()
    assert.equal(reopened.currentSchemeId, secondId)
    assert.equal(reopened.draft, null)
    await model.restoreWorkingState()
    check('草稿故障后重新读取已选择的乙', [model.activeHistoryId, model.hits[0]?.skill.baseMult], [secondId,900])
    store.upsertCustomSkillDoc(original)
    await model.persistWorkingDraftNow()
    assert.match(model.draftSaveWarning, /保存失败/)
  } finally {storage.saveWorkingDraftV4 = save}
  const cleared = await model.resetPageSchemeConfig()
  assert.ok(cleared.ok, cleared.message)
  check('清空工作区不带入上一份定义', store.customSkills, [])
  await Promise.all([model.loadHistoryEntry(savedId), model.loadHistoryEntry(secondId)])
  check('快速切换只应用最后一份', [model.activeHistoryId, model.hits[0]?.skill.baseMult], [secondId, 900])
  const peer = await storage.readWorkingDraft()
  await storage.saveWorkingDraftV4({ expectedDraftRevision: peer.revision, draft: model.captureWorkingDraft() })
  store.upsertCustomSkillDoc(original)
  const conflict = await model.loadHistoryEntry(savedId)
  check('另一页抢写后停止切换并保留编辑', [conflict.ok, model.activeHistoryId, model.hits[0]?.skill.baseMult], [false, secondId, 300])
  const live = await storage.readWorkingDraft()
  const incomplete = { ...live.draft, customSkills: [original], loadedSchemeId: secondId }
  delete incomplete.slots
  delete incomplete.flowVariants
  await storage.saveWorkingDraftV4({ expectedDraftRevision: live.revision, draft: incomplete })
  await model.restoreWorkingState()
  check('N3 缺失流程时拒绝将已存乙的出招绑定到草稿同号招式', model.draftSaveWarning.includes('草稿') && model.draftSaveWarning.includes('流程'), true)
  check('恢复失败保留当前编辑', [model.activeHistoryId, model.hits[0]?.skill.baseMult], [secondId, 300])
  const rejected = await storage.readWorkingDraft()
  check('拒绝后未回填原件', [rejected.draft.slots, rejected.draft.flowVariants], [undefined, undefined])
  await storage.saveWorkingDraftV4({expectedDraftRevision: rejected.revision, draft: {...incomplete, slots: []}})
  await model.restoreWorkingState()
  check('显式清空流程可恢复且不借用命名方案', [model.draftSaveWarning,model.hits.length], ['',0])
  const clearedDraft = await storage.readWorkingDraft()
  const different = { ...clearedDraft.draft, loadedSchemeId:savedId, customSkills:JSON.parse(JSON.stringify([edited])) }
  delete different.panelState
  await storage.saveWorkingDraftV4({expectedDraftRevision:clearedDraft.revision, draft:different})
  await model.restoreWorkingState()
  check('N3 换方案后不能借上一份草稿的面板', model.draftSaveWarning.includes('缺少面板'), true)
} finally {
  page?.unmount()
  editor?.unmount()
  disposePinia(pinia)
  storage.close()
}
assert.equal(failures.length, 0, failures.join('、'))
