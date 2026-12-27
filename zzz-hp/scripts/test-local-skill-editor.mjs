// 在 zzz-hp 运行 vite-node scripts/test-local-skill-editor.mjs
import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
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
    return skills.find(skill => skill.id === (entry.slots ?? entry.flowVariants.variants[0].slots)[0].flow[0].skillId)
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
  // 只替代求解器产出，实际调用页面应用与另存事务。
  pageImports['@/utils/theoryEquipment'] = { buildTheoryEquipment: () => ({
    gear: {fourPieceDriveDiscId:'test-disc'}, sources:{active:'imported',imported:{atk:1000}},description:'模拟结果',
  }) }
  store.loaded = true
  store.skillTargetCatalogReady = true
  const b = await seedCalculatorStorage(storage, { data: {
    store: { schemes: { B: { ...entry, id: 'B', name: '已存乙', customSkills: [edited] } } },
  } })
  const secondId = b.created[0].entry.id
  page = mountVueSetup(pageUrl, {
    plugins: [pinia], imports: pageImports,
    expose: ['onCatalogItemsDeleted', 'saveHistoryEntry', 'overwriteHistoryEntry', 'catalogSnapshot', 'refreshCatalogSnapshot',
      'restoreWorkingState', 'loadHistoryEntry', 'resetPageSchemeConfig', 'hits', 'captureWorkingDraft', 'extraGains',
      'captureSchemeEntry', 'persistWorkingDraftNow', 'panelCalcSectionRef', 'draftSaveWarning', 'activeHistoryId', 'hasUnsavedChanges', 'discardWorkspaceChanges',
      'retryPersistWorkingDraft','historySectionRef','activeSlot','notifyWorkspaceLeave','prepareTheory'],
  })
  const model = page.vm
  let panel = entry.panelState
  model.panelCalcSectionRef = {
    getExternalPanelSnapshot: () => panel.externalPanel ?? {}, beginRestore() {}, endRestore() {}, loadSnapshot(value) { panel = value },
  }
  await nextTick()
  await model.restoreWorkingState()
  assert.equal(model.draftSaveWarning, '')
  for (const [target, mult, note] of [[savedId, 300, '甲备注'], [secondId, 900, '乙备注'], [savedId, 300, '甲备注']]) {
    const result = await model.loadHistoryEntry(target)
    assert.ok(result.ok, result.message)
    check('同号切换按本方案计算并显示备注 ' + mult, [model.hits[0]?.skill.baseMult, store.findSkill(id).note], [mult, note])
  }
  model.extraGains = [{ effects: [{ skillTargets: [{ kind: 'skill', skillId: id }] }] }]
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

  const recovered = await model.loadHistoryEntry(savedId)
  check('N3 不完整草稿不阻止明确加载健康方案', recovered.ok, true)
  if (!recovered.ok) {
    await storage.saveWorkingDraftV4({draft: baseline, expectedDraftRevision:(await storage.readVersion()).draftRevision})
    await model.restoreWorkingState()
  }
  await model.refreshCatalogSnapshot()
  const editing = mult => store.upsertCustomSkillDoc({...edited, baseMult:mult})
  // 同页读回故障时，仍使用真实页面入口和独立 IDB 事务。
  {
    const read = storage.readRestoreSnapshot.bind(storage)
    const failRead = async () => {
      storage.readRestoreSnapshot = async () => { throw Error('读盘故障') }
      try { await model.restoreWorkingState() } finally { storage.readRestoreSnapshot = read }
    }
    await model.loadHistoryEntry(savedId)
    editing(532)
    await model.persistWorkingDraftNow()
    await failRead()
    let release, started
    const reading = new Promise(resolve => { started = resolve })
    storage.readRestoreSnapshot = async () => {
      const snapshot = await read()
      started()
      await new Promise(resolve => { release = resolve })
      return snapshot
    }
    let approve
    model.historySectionRef = { confirmAlways(_, accept) { approve = accept } }
    const request = model.retryPersistWorkingDraft()
    const retry = approve ? approve() : request
    await reading
    const raced = await model.loadHistoryEntry(secondId)
    release()
    await retry
    storage.readRestoreSnapshot = read
    check('N1 重读期间不能交错提交新的选择', raced.ok, false)
    check('N1 选择与页面一致', (await read()).currentSchemeId, model.activeHistoryId)
    await model.restoreWorkingState()
    await model.loadHistoryEntry(savedId)
    await failRead()
    editing(765)
    await nextTick()
    check('N2 暂存停用仍能检测编辑', model.hasUnsavedChanges, true)
    let confirmRead
    model.historySectionRef = { confirmAlways(_, accept) { confirmRead = accept } }
    await model.retryPersistWorkingDraft()
    check('N2 重读前保留新编辑', [typeof confirmRead, model.hits[0].skill.baseMult], ['function',765])
    if (confirmRead) await confirmRead()
    check('N2 确认重读后才重新载入',model.hits[0].skill.baseMult,300)
    await failRead()
    await model.refreshCatalogSnapshot()
    const beforeTheory = await read()
    try {
      const action = model.prepareTheory({index:0, agentId:'a', mode:'rebuild'})
      await action.saveAs('独立求解副本')
      action.apply()
      check('N3 求解另存生成新副本',(await storage.readCatalogSnapshot()).schemeList.some(x=>x.name==='独立求解副本'),true)
      check('N3 应用结果到当前配置',model.captureWorkingDraft().teamSlots[0].fourPieceDriveDiscId,'test-disc')
      check('N3 另存和应用均不覆盖草稿或选中项',{...await read(),storeRevision:beforeTheory.storeRevision},beforeTheory)
    } catch (e) { check('N3 草稿读取故障不拦截独立求解操作',e.message,'') }
    await model.loadHistoryEntry(savedId)
    model.activeSlot = 1
    await nextTick()
    await model.persistWorkingDraftNow()
    model.notifyWorkspaceLeave()
    check('N4 查看角色不误报待暂存',pageImports['@/utils/calculatorWorkspaceLock'].workspaceNotice.value.includes('暂存'),false)
    await model.loadHistoryEntry(savedId)
    const old = model.captureWorkingDraft().customSkills
    const saveDraft = storage.saveWorkingDraftV4
    storage.saveWorkingDraftV4 = async () => { throw Error('quota') }
    editing(701)
    await model.persistWorkingDraftNow()
    assert.ok(model.draftSaveWarning)
    storage.saveWorkingDraftV4 = saveDraft
    store.replaceWorkingSkills(old)
    await nextTick()
    await model.retryPersistWorkingDraft()
    check('N4 改回已存值后清除过期警告',[model.hasUnsavedChanges,model.draftSaveWarning],[false,''])
    editing(532)
    await model.persistWorkingDraftNow()
    const expected = await read()
    for (const [label, invoke] of [
      ['批量选择',()=>storage.commitSchemeIdentityBatchV4({currentSchemeId:secondId})],
      ['批量夹带草稿',()=>storage.commitSchemeIdentityBatchV4({draft:{draft:expected.draft},expected:{draftRevision:expected.draftRevision}})],
      ['选择',()=>storage.selectSchemeV4({schemeId:secondId})],
      ['清空',()=>storage.selectSchemeV4({schemeId:null})],
      ['覆盖',()=>storage.overwriteSchemeV4({schemeId: savedId,entry:expected.scheme,expectedSchemeRevision:expected.schemeRevision,makeCurrent:true})],
      ['新建',()=>storage.createSchemeV4({entry:{...expected.scheme,name:'不应写入'},makeCurrent:true})],
      ['夹带草稿',()=>storage.selectSchemeV4({schemeId:secondId,draft:expected.draft,expectedDraftRevision:expected.draftRevision})],
    ]) {
      const rejected = await invoke().then(()=>false,()=>true)
      check('L1 拒绝'+label+'绕过作废草稿',rejected,true)
      if (rejected) check('L1 '+label+'失败不改库',(await read()).storeRevision,expected.storeRevision)
    }
    await model.restoreWorkingState()
    await model.loadHistoryEntry(savedId)
  }
  const startSave = async mult => {
    editing(mult)
    const pending = model.persistWorkingDraftNow()
    await Promise.resolve()
    return {pending}
  }
  const firstWrite = await startSave(500)
  editing(900)
  const overwritten = await model.overwriteHistoryEntry(savedId)
  await firstWrite.pending
  check('N1 本页在途写入与覆盖不会发生版本冲突', overwritten.ok, true)
  await model.restoreWorkingState()
  check('N2 覆盖成功后重开不恢复较旧编辑', model.hits[0]?.skill.baseMult, 900)
  await model.loadHistoryEntry(savedId)
  const secondWrite = await startSave(600)
  const created = await model.saveHistoryEntry({name:'新副本',folder:'',expected:{},
    expectedFolderRevision:model.catalogSnapshot.folderRevisions['']})
  await secondWrite.pending
  check('N1 另存也等待本页在途写入', created.ok, true)

  await model.loadHistoryEntry(savedId)
  for (const failDraft of [true, false]) {
    await model.refreshCatalogSnapshot()
    await model.loadHistoryEntry(savedId)
    editing(500)
    await model.persistWorkingDraftNow()
    const current = await storage.readScheme(savedId)
    await storage.overwriteSchemeV4({schemeId:savedId,entry:current.entry,expectedSchemeRevision:current.revision})
    if (failDraft) storage.saveWorkingDraftV4 = async () => { throw Error('draft full') }
    editing(700)
    check('过期更新被拒绝', (await model.overwriteHistoryEntry(savedId)).ok, false)
    editing(800)
    await model.persistWorkingDraftNow()
    storage.saveWorkingDraftV4 = save
    await model.refreshCatalogSnapshot()
    check('刷新目录不能认领新正文', (await model.overwriteHistoryEntry(savedId)).ok, false)
    const saved = await model.saveHistoryEntry({name:'独立副本'+failDraft,folder:'',expected:{},
      expectedFolderRevision:model.catalogSnapshot.folderRevisions['']})
    assert.ok(saved.ok, saved.message)
    await model.restoreWorkingState()
    check('AE3/4 只保留重新明确保存的编辑', model.hits[0].skill.baseMult,800)
    check('AE4 重开后正常更新',(await model.overwriteHistoryEntry(model.activeHistoryId)).ok,true)
  }
  await model.loadHistoryEntry(savedId)
  editing(400)
  const foreign = model.captureWorkingDraft()
  foreign.customSkills[0].baseMult = 987
  await storage.saveWorkingDraftV4({draft:foreign, expectedDraftRevision:(await storage.readVersion()).draftRevision})
  await model.persistWorkingDraftNow()
  const get = IDBObjectStore.prototype.get
  const failBody = function(k) {
    if (this.name==='draft' && k==='body') throw Error('draft read failed')
    return get.call(this,k)
  }
  IDBObjectStore.prototype.get = failBody
  try { await model.restoreWorkingState() } finally { IDBObjectStore.prototype.get = get }
  check('AE2 未读版本不能授权覆盖', (await model.overwriteHistoryEntry(savedId)).ok, false)
  check('AE2 保留未读草稿',(await storage.readWorkingDraft()).draft?.customSkills[0].baseMult,987)
  await model.restoreWorkingState()
  await model.loadHistoryEntry(savedId)
  editing(300)
  assert.ok((await model.overwriteHistoryEntry(savedId)).ok)
  assert.equal((await readSavedSkill()).baseMult,300)
  model.extraGains=[{effects:[{effectTemplate:'bad-template'}]}]
  await model.persistWorkingDraftNow()
  const select=storage.selectSchemeV4
  storage.selectSchemeV4=async()=>{throw Error('selection failed')}
  try{
    assert.equal((await model.loadHistoryEntry(secondId)).ok,false)
    check('AE1 失败后禁止乙正文挂到甲',model.activeHistoryId===savedId && model.hits[0]?.skill.baseMult===900,false)
  }finally{storage.selectSchemeV4=select}
  model.extraGains=[]
  await model.loadHistoryEntry(savedId)
  editing(430)
  await model.persistWorkingDraftNow()
  editing(300)
  await model.persistWorkingDraftNow()
  check('AE9 改回原值解除标志',model.hasUnsavedChanges,false)
  await model.restoreWorkingState()
  check('AE9 重开不复活中间值',[model.hits[0]?.skill.baseMult,model.hasUnsavedChanges],[300,false])
  editing(420)
  await model.persistWorkingDraftNow()
  await nextTick()
  check('AE9 暂存不等于保存',model.hasUnsavedChanges,true)
  {
    assert.ok((await model.discardWorkspaceChanges()).ok)
    await model.restoreWorkingState()
    check('AE11 恢复原版且无残留', [model.hits[0]?.skill.baseMult, model.hasUnsavedChanges],[(await readSavedSkill()).baseMult,false])
  }

  await model.loadHistoryEntry(secondId)
  editing(700)
  await model.persistWorkingDraftNow()
  const {deleteCatalogItems}=await import('@/utils/damageCalcCatalog')
  const put=IDBObjectStore.prototype.put
  try {
    IDBObjectStore.prototype.put=function(...args) {
      if(this.name==='draft' && args[0].part==='body') throw Error('draft quota')
      return put.apply(this,args)
    }
    IDBObjectStore.prototype.get = failBody
    const removed = await deleteCatalogItems({storage,targets:[{kind:'scheme',id:savedId}]}).catch(()=>null)
    check('AE5 删除无关方案不读正文',Boolean(removed),true)
    const deleted=await deleteCatalogItems({storage,targets:[{kind:'scheme',id:secondId}]}).catch(()=>null)
    IDBObjectStore.prototype.get = get
    check('N5 删除不重写草稿正文', Boolean(deleted), true)
    if (deleted) model.onCatalogItemsDeleted(deleted.deletedSchemeIds, deleted.draftUnlink)
    const retained=await storage.readWorkingDraft()
    check('N5 仅解除关联', [retained.draft.loadedSchemeId,retained.draft.customSkills[0].baseMult],['',700])
    await storage.saveWorkingDraftV4({draft:retained.draft, expectedDraftRevision:retained.revision, writeMode:'slots-only'})
    storage.close()
    const reopened = await storage.readRestoreSnapshot()
    check('N5 只写流程后重开仍然解绑', [reopened.draft.loadedSchemeId, reopened.draft.loadedSchemeRevision], ['',undefined])
    await model.restoreWorkingState()
    check('AE14 解绑状态重开后仍可说明原因', reopened.detached, true)
  } finally {IDBObjectStore.prototype.put=put}
  model.extraGains=[{effects:[{effectTemplate:'bad-template'}]}]
  await model.persistWorkingDraftNow()
  const reset=await model.resetPageSchemeConfig().catch(()=>null)
  check('N4 无法捕获原编辑仍可清空',reset?.ok,true)
  model.extraGains=[]
  const applyPanel = model.panelCalcSectionRef.loadSnapshot
  model.panelCalcSectionRef.loadSnapshot = () => {throw Error('panel replay failed')}
  const broken = await model.resetPageSchemeConfig()
  check('AE10 已提交后回放失败',broken.ok,false)
  model.panelCalcSectionRef.loadSnapshot=applyPanel
  check('AE10 待读回不能再次提交',(await model.resetPageSchemeConfig()).ok,false)
  await model.restoreWorkingState()
  check('AE10 重读真正恢复空白',model.hits.length,0)
  check('N4 后续操作不被锁死',(await model.resetPageSchemeConfig()).ok,true)
} finally {
  page?.unmount()
  editor?.unmount()
  disposePinia(pinia)
  storage.close()
}
assert.equal(failures.length, 0, failures.join('、'))
