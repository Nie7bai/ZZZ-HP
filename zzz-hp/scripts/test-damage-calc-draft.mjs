/**
 * 伤害计算页状态存储：工作草稿的三态落盘 + 恢复兜底（源码守卫）
 *
 * 背景（见 dev-docs/storage/damage-calc-state-storage.md）：
 * 「敌方与环境」（enemyInput）与「额外 Buff」（extraGains）**只存在于 panelState**，
 * 而草稿落盘曾会在「取不到子组件快照」时写 `null` → 恢复端静默跳过 → 两块被默认值永久覆盖，
 * 只有从方案库手动重载才能救回。
 *
 * 运行：npx vite-node scripts/test-damage-calc-draft.mjs
 */
import { readFileSync } from 'node:fs'
import { IDBFactory as DraftFixtureFactory, IDBObjectStore as DraftFixtureObjectStore } from 'fake-indexeddb'
import { createCalculatorStorage as createDraftFixture, StorageVersionConflictError } from '../src/utils/calculatorStorage.ts'

// localStorage 打桩（模块只在函数内读写，导入前装上最稳）
const memory = new Map()
globalThis.localStorage = {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => void memory.set(key, String(value)),
  removeItem: (key) => void memory.delete(key),
  clear: () => memory.clear(),
  key: (index) => [...memory.keys()][index] ?? null,
  get length() {
    return memory.size
  },
}

const { listAllDamageCalcHistory } = await import('../src/utils/damageCalcHistory.ts')

let fixtureCounter = 0
let fixture, fixturePeer
function resetDraftFixture() {
  fixture?.close()
  fixturePeer?.close()
  const factory = new DraftFixtureFactory()
  const databaseName = 'draft-v4-shape-' + (++fixtureCounter)
  fixture = createDraftFixture({ factory, databaseName })
  fixturePeer = createDraftFixture({ factory, databaseName })
}
async function saveDraft(draft) {
  const { revision } = await fixture.readWorkingDraft()
  return fixture.saveWorkingDraftV4({ draft, expectedDraftRevision: revision })
}
async function readDraft() { return (await fixturePeer.readWorkingDraft()).draft }

let passed = 0
let failed = 0
function check(name, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const draftBase = (over = {}) => ({
  savedAt: 1,
  loadedSchemeId: '',
  teamSlots: [{ agentId: 'a' }],
  activeSlot: 0,
  selectedBangbooId: 'none',
  bangbooRefine: 1,
  panelCalcMode: 'optimal',
  ...over,
})
const snapshot = (extraGains, enemyInput) => ({
  baseDamageSource: 'atk',
  externalPanel: {},
  extraMods: {},
  extraGains,
  enemyInput,
})

console.log('[0] 旧草稿不再携带转模指定值，保留开关、层数、额外效果和导入面板')
{
  resetDraftFixture()
  const legacy = { enabledIds: { e: false }, stacksByEffectId: { s: 3 }, convertInputs: { e: 999 } }
  const override = { disabledEffectIds: ['d'], stacksByEffectId: { s: 0 }, convertInputsByEffectId: { e: 0 } }
  const original = draftBase({
    slotPanels: { a: { active: 'imported', importedPanel: { atk: 1234 } } },
    convertSlotPanels: { a: { level: 17, atk: 890 } },
    multiSlotBuffSelection: { team: legacy, bySlot: { 0: legacy } },
    slots: [{ prepared: [{ id: 'p' }], flow: [{ id: 'f', count: 1, preparedId: 'p',
      buffOverrides: override, editorGroupId: 'g' }, { id: 'g', count: 1, preparedId: 'p',
      buffOverrides: override, editorGroupId: 'g' }] }],
    panelState: snapshot([{ id: 'g', applySlot: 0, sourceSlot: 1, effects: [{
      id: 'e', stat: 'atk', kind: 'convert', convert: { from: 'impact', panelSource: 'manual', defaultBase: 270, initialBase: 170, ratioPercent: 50 },
    }] }], { level: 30 }),
  })
  const before = JSON.stringify(original)
  await saveDraft(original)
  const restored = await readDraft()
  check('保留原件并移除旧转模字段', before === JSON.stringify(original)
    && !/convertInputs|convertSlotPanels|defaultBase|"manual"/.test(JSON.stringify(restored)))
  check('分组成员的启用状态、零层数均保留', restored.slots[0].flow.length === 2 && restored.slots[0].flow.every(r =>
    r.buffOverrides.stacksByEffectId.s === 0 && r.buffOverrides.disabledEffectIds[0] === 'd'))
  const multi = restored.multiSlotBuffSelection
  check('保留全局及槽位启停、层数和实际面板', [multi.team, multi.bySlot[0]].every(s =>
    s.enabledIds.e === false && s.stacksByEffectId.s === 3) && restored.slotPanels.a.importedPanel.atk === 1234)
  const conversion = restored.panelState.extraGains[0].effects[0].convert
  check('额外效果转为局内并保留门槛', conversion.panelSource === 'final' && conversion.initialBase === 170)
  await saveDraft(restored)
  check('再保存一次结果不变', JSON.stringify(await readDraft()) === JSON.stringify(restored))
  const retired = structuredClone(original)
  retired.slots[0].flow[0].memberOverrides = [{ memberKey: 'm', buffOverrides: override }]
  await saveDraft(retired)
  const isolated = (await readDraft()).flowVariants.variants[0]
  check('旧成员覆盖在转模清洗前隔离并保留原文', isolated.kind === 'isolated'
    && JSON.stringify(JSON.parse(isolated.rawJson).slots) === JSON.stringify(retired.slots))
}

console.log('[1] 落盘三态（v4 工作草稿）')

// 1) 无旧草稿 + 不带 panelState：照存，不崩
resetDraftFixture()
await saveDraft(draftBase())
check('无旧草稿 + 不带快照 → 不崩、panelState 为空', (await readDraft())?.panelState == null)

// 2) 有旧草稿（带快照）+ 新草稿不带 → 沿用旧快照（本次修的核心）
resetDraftFixture()
await saveDraft(draftBase({ panelState: snapshot([{ id: 'g1' }], { bossName: 'B' }) }))
await saveDraft(draftBase({ activeSlot: 2 })) // 模拟「卸载 / 页面隐藏瞬间取不到快照」的那次落盘
const kept = await readDraft()
check(
  '新草稿不带快照 → 沿用旧快照（敌方与环境保住）',
  kept?.panelState?.enemyInput?.bossName === 'B',
  `bossName=${kept?.panelState?.enemyInput?.bossName}`,
)
check('新草稿不带快照 → 额外 Buff 也保住', kept?.panelState?.extraGains?.[0]?.id === 'g1')
check('同一次落盘的其它字段照常更新', kept?.activeSlot === 2, `activeSlot=${kept?.activeSlot}`)

// 3) 新草稿**带**快照（哪怕内容是空数组）→ 正常覆盖（用户故意清空也算数）
resetDraftFixture()
await saveDraft(draftBase({ panelState: snapshot([{ id: 'g1' }], { bossName: 'B' }) }))
await saveDraft(draftBase({ panelState: snapshot([], { bossName: 'C' }) }))
const overwritten = await readDraft()
check(
  '新草稿带快照 → 覆盖（空数组也是有效值）',
  overwritten?.panelState?.extraGains?.length === 0 &&
    overwritten?.panelState?.enemyInput?.bossName === 'C',
)

console.log('[2] 源码守卫：不再写 null / 恢复有兜底 / 环境筛选不被清')

const page = readFileSync(
  new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url),
  'utf8',
)
check(
  '草稿捕获不再把 panelState 写成 null（取不到快照时不带该键）',
  /\.\.\.\(panelState\s*\n\s*\? \{\s*\n\s*panelState: \{/.test(page) &&
    page.includes('return cloneDraftAsPlainJson(raw)'),
)
check('草稿捕获不再无条件写 panelState: withTalent', !page.includes('panelState: withTalent,'))
check(
  '恢复时用同一事务快照回填缺字段草稿（不再读旧键）',
  page.includes('readRestoreSnapshot()') &&
    page.includes('fillDraftFromScheme(draft, snapshot.scheme)') &&
    page.includes('fallbackSlots: snapshot.scheme?.slots'),
)
check(
  '环境筛选：目录为空时不清 id（且有恢复守卫）',
  page.includes('watch(defenseFrontierOptions') &&
    page.includes('if (!options.length) return') &&
    /watch\(defenseFrontierOptions[\s\S]{0,120}if \(restoringWorkingState\) return/.test(page),
)
check(
  '环境筛选字段进草稿 watch 列表',
  /multiSlotBuffSelection,\s*\n\s*\/\/ 环境筛选[\s\S]{0,200}envBuffNodeId,/.test(page),
)
check(
  'Boss 同步不再忽略用户当前值（回落当前值而非默认 1.5）',
  readFileSync(new URL('../src/utils/enemyInputFromBoss.ts', import.meta.url), 'utf8').includes(
    'base.staggerMultiplier,',
  ),
)

console.log('[3] slots 回退：只在「压根没有 slots 字段」的老草稿上生效')

const { schemeSlotsHaveContent } = await import('../src/utils/resolvedHit.ts')
check('空 slots 视为无内容（所以只能靠「字段在不在」区分）', schemeSlotsHaveContent([]) === false)
check('有准备内容的 slots 视为有内容', schemeSlotsHaveContent([{ prepared: [{ id: 'p' }], flow: [] }]) === true)
check('只有流程内容也算有内容', schemeSlotsHaveContent([{ prepared: [], flow: [{ id: 'f' }] }]) === true)
check(
  '源码：显式写下的空 slots 不再回退方案库',
  page.includes('if (entry.slots != null) return entry.slots'),
)
const legacyLoadStart = page.indexOf('async function loadHistoryEntry(id: string)')
const stableLoadStart = page.indexOf('async function loadHistoryEntryV4(')
const overwriteStart = page.indexOf('async function overwriteHistoryEntry(')
const stableLoad = page.slice(stableLoadStart, legacyLoadStart)
check(
  '源码：唯一日常载入入口先登记方案 id 与来源版本，再应用对应正文',
  stableLoadStart >= 0 && legacyLoadStart > stableLoadStart && overwriteStart > legacyLoadStart
    && /activeHistoryId\.value = id[\s\S]*?setEditorBasis\(id, record\.revision\)[\s\S]*?await applyWorkingState\(\{ \.\.\.draftFromScheme\(record\.entry/.test(stableLoad),
)
check(
  '源码：v4 载入将同一个 id 和草稿交给同一选择事务',
  /draft\.loadedSchemeId = id[\s\S]*?storage\.selectSchemeV4\(\{\s*schemeId: id,[\s\S]*?draft,/.test(stableLoad),
)

console.log('[4] 过期拒绝、配额失败与重试，均走 v4 写入')
{
  resetDraftFixture()
  memory.clear()
  const first = await saveDraft(draftBase({ savedAt: 1000, activeSlot: 1 }))
  const latest = await fixturePeer.saveWorkingDraftV4({
    draft: draftBase({ savedAt: 2000, activeSlot: 2 }), expectedDraftRevision: first.draftRevision,
  })
  let stale
  try {
    await fixture.saveWorkingDraftV4({ draft: draftBase({ savedAt: 3000, activeSlot: 3 }),
      expectedDraftRevision: first.draftRevision })
  } catch (error) { stale = error }
  check('旧标签不覆盖另一页已提交的内容', stale instanceof StorageVersionConflictError &&
    (await readDraft()).activeSlot === 2)
  const beforeFailure = await fixture.readWorkingDraft()
  const oldPut = DraftFixtureObjectStore.prototype.put
  let failedWrite
  try {
    DraftFixtureObjectStore.prototype.put = function (value, ...args) {
      if (this.name === 'draft' && value.part === 'meta') throw new DOMException('合成配额失败', 'QuotaExceededError')
      return oldPut.call(this, value, ...args)
    }
    await fixture.saveWorkingDraftV4({ draft: draftBase({ savedAt: 3000, activeSlot: 3 }),
      expectedDraftRevision: latest.draftRevision })
  } catch (error) { failedWrite = error }
  finally { DraftFixtureObjectStore.prototype.put = oldPut }
  check('草稿写入失败时版本与内容同事务回滚', failedWrite &&
    JSON.stringify(await fixturePeer.readWorkingDraft()) === JSON.stringify(beforeFailure))
  await saveDraft(draftBase({ savedAt: 4000, activeSlot: 3 }))
  check('确认后可重试并保存本页编辑', (await readDraft()).activeSlot === 3)
  const revision = (await fixturePeer.readWorkingDraft()).revision
  await fixture.commitSchemeIdentityBatchV4({ draft: { draft: null }, expected: { draftRevision: revision } })
  check('清空后不留草稿正文', (await readDraft()) === null)
  await saveDraft(draftBase({ savedAt: 4500, activeSlot: 4 }))
  check('清空后可重新保存', (await readDraft()).activeSlot === 4)
  check('各次 v4 草稿写入均没有改旧 localStorage', memory.size === 0)
}

console.log('[5] 源码守卫：卸载前抓快照 / 失败提示 / 用量统计口径')

check(
  '源码：卸载前抓快照（beforeUnmount），onUnmounted 只做清理',
  page.includes('onBeforeUnmount(() => {') &&
    /onUnmounted\(\(\) => \{\s*\n\s*window\.removeEventListener\('pagehide'/.test(page),
)
check(
  '源码：草稿写失败/被抢先都有可见提示',
  page.includes('draftSaveWarning') && page.includes('draft-save-warning'),
)
const saveSchemeSource = /async function saveHistoryEntry\([\s\S]*?\n}\r?\n/.exec(page)?.[0] ?? ''
const overwriteSchemeSource = /async function overwriteHistoryEntry\([\s\S]*?\n}\r?\n/.exec(page)?.[0] ?? ''
check(
  '源码：方案保存/覆盖等事务成功才提示成功，失败保留编辑并报错',
  /await createCatalogSchemeV4\([\s\S]*?已保存[\s\S]*?} catch[\s\S]*?保存失败/.test(saveSchemeSource) &&
    /await overwriteCatalogSchemeV4\([\s\S]*?已用当前配置覆盖[\s\S]*?} catch[\s\S]*?applySchemeConflict\(/.test(overwriteSchemeSource),
)
const historyPage = readFileSync(
  new URL('../src/components/calculator/DamageCalcHistorySection.vue', import.meta.url),
  'utf8',
)
check(
  '源码：用量与额度采用浏览器站点估算',
  /await navigator\.storage\?\.estimate\?\.\(\)/.test(historyPage) &&
    historyPage.includes('estimate?.usage') && historyPage.includes('estimate?.quota'),
)
const searchSource = /function onSearchInput\([\s\S]*?\n}\r?\n/.exec(historyPage)?.[0] ?? ''
check(
  '源码：方案检索不会重新估算站点容量',
  searchSource.includes('searchQuery.value') && !searchSource.includes('refreshStorageEstimate'),
)

console.log('[6] 读盘不再回写（省 IO，且不会用陈旧视图覆盖别的标签页）')

const storeKey = 'zzz-hp-damage-calc-history'
const entryBase = (name, extra = {}) => ({
  id: `/${name}`,
  name,
  savedAt: 1,
  teamSlots: [],
  activeSlot: 0,
  selectedBangbooId: 'none',
  bangbooRefine: 1,
  panelCalcMode: 'optimal',
  panelState: { externalPanel: {}, extraMods: {}, extraGains: [], enemyInput: {} },
  folder: '',
  order: 0,
  ...extra,
})

// 6.1 读盘不产生写入
memory.clear()
memory.set(
  storeKey,
  JSON.stringify({ version: 4, dirs: {}, schemes: { '/A': entryBase('A') } }),
)
let writeCount = 0
const countingSetItem = globalThis.localStorage.setItem
globalThis.localStorage.setItem = (k, v) => {
  writeCount += 1
  return countingSetItem.call(globalThis.localStorage, k, v)
}
const listed = listAllDamageCalcHistory()
globalThis.localStorage.setItem = countingSetItem
check('listAllDamageCalcHistory() 读到方案', listed.length === 1 && listed[0]?.name === 'A')
check('读盘不写盘（原实现每次读都全量回写）', writeCount === 0, `writes=${writeCount}`)

// 6.2 旧数组结构（一次性迁移）仍然要写盘 —— 那是真正的形状变化
memory.clear()
memory.set(
  storeKey,
  JSON.stringify([
    {
      id: '/B',
      name: 'B',
      savedAt: 1,
      teamSlots: [],
      activeSlot: 0,
      selectedBangbooId: 'none',
      bangbooRefine: 1,
      panelCalcMode: 'optimal',
      panelState: {},
      folder: '',
      order: 0,
    },
  ]),
)
const migrated = listAllDamageCalcHistory()
check('旧数组结构仍能迁移读出来', migrated.length === 1, `len=${migrated.length}`)
check(
  '兼容读取旧数组不回写原键（迁移统一走 IndexedDB）',
  !!memory.get(storeKey) && memory.get(storeKey).trimStart().startsWith('['),
)

console.log('[6] 额外 Buff 草稿往返：结构完整、空数组不回退旧扁平值')

{
  const { createExtraBuffGain, normalizeExtraGains, serializeExtraGains } = await import(
    '../src/utils/extraBuffCalc.ts'
  )
  const { createEmptyBuffEffect } = await import('../src/utils/buffEffect.ts')

  const fixedCard = createExtraBuffGain({
    id: 'draft-fixed',
    name: '固定攻击',
    applySlot: 'team',
    effects: [createEmptyBuffEffect({ id: 'draft-fixed-eff', stat: 'atk', value: 120 })],
  })
  const stackedCard = createExtraBuffGain({
    id: 'draft-stacked',
    name: '叠层',
    applySlot: 1,
    effects: [
      createEmptyBuffEffect({
        id: 'draft-stacked-eff',
        kind: 'stacked',
        stat: 'dmgBonus',
        valuePerStack: 10,
        maxStacks: 5,
        defaultStacks: 1.33,
      }),
    ],
  })
  const convertCard = createExtraBuffGain({
    id: 'draft-convert',
    name: '转模',
    applySlot: 'team',
    sourceSlot: 1,
    effects: [
      createEmptyBuffEffect({
        id: 'draft-convert-eff',
        kind: 'convert',
        stat: 'dmgBonus',
        convert: {
          from: 'atk',
          panelSource: 'external',
          ratioPercent: 10,
          initialBase: 0,
          cap: null,
          defaultBase: null,
        },
        conditions: { damageTypes: ['normal', 'anomalyRelease'] },
      }),
    ],
  })

  resetDraftFixture()
  const saved = [fixedCard, stackedCard, convertCard]
  await saveDraft(draftBase({ panelState: snapshot(serializeExtraGains(saved), { bossName: 'D' }) }))
  const restoredRaw = (await readDraft())?.panelState?.extraGains ?? []
  const restored = normalizeExtraGains(restoredRaw)
  check('草稿往返保留 3 张卡片', restored.gains.length === 3, `实际 ${restored.gains.length}`)
  check('正常卡片不被丢弃', restored.discardedCount === 0, `实际 ${restored.discardedCount}`)
  // 结构比较用稳定序列化（键排序）：Spec §7.1 要求递归比较，不比字符串顺序
  const stable = (value) =>
    Array.isArray(value)
      ? `[${value.map(stable).join(',')}]`
      : value && typeof value === 'object'
        ? `{${Object.keys(value)
            .sort()
            .map((key) => `${key}:${stable(value[key])}`)
            .join(',')}}`
        : JSON.stringify(value ?? null)
  check(
    '结构与保存前一致（稳定序列化后相等）',
    stable(serializeExtraGains(restored.gains)) === stable(serializeExtraGains(saved)),
  )
  check(
    '多选伤害类型不丢',
    JSON.stringify(restored.gains[2]?.effects[0]?.conditions) ===
      JSON.stringify({ damageTypes: ['normal', 'anomalyRelease'] }),
  )
  check('叠层小数层数保留', restored.gains[1]?.effects[0]?.defaultStacks === 1.33)

  // 空数组 = 没有额外 Buff：不能回退到旧的扁平 extraMods
  resetDraftFixture()
  await saveDraft(
    draftBase({ panelState: { ...snapshot([], { bossName: 'E' }), extraMods: { atk: 999 } } }),
  )
  const emptyGains = (await readDraft())?.panelState?.extraGains
  check('extraGains=[] 原样保存为空（不回落 extraMods）', Array.isArray(emptyGains) && emptyGains.length === 0)
  check('读取归一化后仍为 0 条', normalizeExtraGains(emptyGains).gains.length === 0)

  // 旧格式 / 无效卡片：整卡丢弃并计数
  resetDraftFixture()
  await saveDraft(
    draftBase({
      panelState: snapshot(
        [
          serializeExtraGains([fixedCard])[0],
          { id: 'legacy-1', name: '旧条目', stat: 'atk', value: 5 },
          { id: '', name: '无 id', effects: [] },
        ],
        { bossName: 'F' },
      ),
    }),
  )
  const mixed = normalizeExtraGains((await readDraft())?.panelState?.extraGains ?? [])
  check('旧格式/无效卡片整卡丢弃并计数 2', mixed.gains.length === 1 && mixed.discardedCount === 2,
    JSON.stringify({ n: mixed.gains.length, d: mixed.discardedCount }))
}

console.log('\n[七类修复 R7] 真实 loadSnapshot 的加载/重放/关闭生命周期')
{
  const { bindVueFunctions } = await import('./_vueSetupHarness.mjs')
  const { ref } = await import('vue')
  const { normalizeExtraGains, serializeExtraGains, createExtraBuffGain } = await import('../src/utils/extraBuffCalc.ts')
  const { createEmptyBuffEffect } = await import('../src/utils/buffEffect.ts')
  const state = { extraGains: ref([]), extraGainsDiscardedCount: ref(0),
    externalPanel: {}, enemyInput: ref({}), baseDamageSource: ref('atk'),
    loadAffixFromCurrentSlot: () => {}, createDefaultExternalPanel: () => ({}),
    normalizeDamageEnemyInput: () => ({ level: 60 }), normalizeExtraGains, serializeExtraGains }
  const { loadSnapshot, dismissExtraGainsNotice } = bindVueFunctions(
    new URL('../src/components/calculator/PanelCalcSection.vue', import.meta.url),
    ['loadSnapshot', 'dismissExtraGainsNotice'], state)
  const invalid = { extraGains: [{ id: 'legacy', stat: 'atk', value: 50 }] }
  loadSnapshot(invalid)
  check('R7 无效加载提示 1', state.extraGainsDiscardedCount.value === 1)
  loadSnapshot({ extraGains: [] }, { isRestoreReplay: true })
  check('R7 同次规范化重放不抹首次提示', state.extraGainsDiscardedCount.value === 1)
  loadSnapshot({ extraGains: [], externalPanel: { atk: 2000 } })
  check('R7 明确加载合法空方案清除旧提示', state.extraGainsDiscardedCount.value === 0)
  check('R7 其他快照字段仍正常恢复', state.externalPanel.atk === 2000)
  const valid = createExtraBuffGain({ id: 'valid-load', name: '合法卡片', applySlot: 0, sourceSlot: 0, effects: [createEmptyBuffEffect({ id: 'valid-load-e', stat: 'atk', value: 20 })] })
  loadSnapshot({ extraGains: [valid, ...invalid.extraGains] })
  check('R7 混合快照保留合法卡片并提示 1', state.extraGains.value.length === 1 && state.extraGainsDiscardedCount.value === 1)
  loadSnapshot({ extraGains: [valid] })
  check('R7 明确加载内容相同的合法非空方案也清除提示', state.extraGains.value.length === 1 && state.extraGainsDiscardedCount.value === 0)
  loadSnapshot(invalid)
  dismissExtraGainsNotice()
  loadSnapshot(invalid, { isRestoreReplay: true })
  check('R7 关闭后同次重放不重新提示', state.extraGainsDiscardedCount.value === 0)
  loadSnapshot(invalid)
  check('R7 再次明确加载相同无效源重新提示', state.extraGainsDiscardedCount.value === 1)
}

{
  resetDraftFixture()
  const flow = ['火', '冰', null].map((elementOverride, i) =>
    ({ id: 'r' + i, count: 1, preparedId: 'p', editorGroupId: 'g', elementOverride }))
  const current = draftBase({ slots: [{ prepared: [{ id: 'p', skillId: 's' }], flow }], panelState: snapshot([], {}) })
  check('E7 event element draft save', (await saveDraft(current)).draftRevision > 0)
  const restored = (await readDraft()).slots[0].flow
  check('E7 draft preserves own group/member element', restored[0].elementOverride === '火' && restored[1].elementOverride === '冰')
  check('E7 draft treats explicit null as automatic', restored.length === 3 && !Object.hasOwn(restored[2], 'elementOverride'))
  const created = await fixture.createSchemeV4({ entry: { ...current, id: '', name: '事件元素', folder: '', order: 0 } })
  const scheme = await fixturePeer.readScheme(created.entry.id)
  check('E7 actual scheme save/read preserves own fields', scheme.entry.slots[0].flow[1].elementOverride === '冰')
  check('E7 scheme null remains automatic', scheme.entry.slots[0].flow.length === 3 && !Object.hasOwn(scheme.entry.slots[0].flow[2], 'elementOverride'))
}
fixture.close()
fixturePeer.close()

console.log('[8] 写入范围：单行流程改动走 slots-only，无变化不写盘')

{
  const { resolveDraftWriteMode } = await import('../src/utils/draftWriteMode.ts')
  const baseline = draftBase({
    savedAt: 100,
    slots: [{ prepared: [], flow: [{ id: 'a' }] }],
  })
  check(
    '只有 savedAt 变化（采集时间）→ 不写盘',
    resolveDraftWriteMode({ ...baseline, savedAt: 200 }, baseline) === null,
  )
  check(
    '单行流程改动 → slots-only',
    resolveDraftWriteMode(
      { ...baseline, savedAt: 300, slots: [{ prepared: [], flow: [{ id: 'b' }] }] },
      baseline,
    ) === 'slots-only',
  )
  check(
    '无变化重复触发 → null（同一轮合并）',
    resolveDraftWriteMode({ ...baseline, savedAt: 400 }, baseline) === null &&
      resolveDraftWriteMode({ ...baseline, savedAt: 500 }, baseline) === null,
  )
  check(
    '只改主体 → body-only',
    resolveDraftWriteMode({ ...baseline, savedAt: 600, activeSlot: 2 }, baseline) === 'body-only',
  )
  check(
    '主体与流程同时改 → full',
    resolveDraftWriteMode(
      { ...baseline, savedAt: 700, activeSlot: 2, slots: [{ prepared: [], flow: [{ id: 'c' }] }] },
      baseline,
    ) === 'full',
  )
  check('没有本地基准 → full', resolveDraftWriteMode(baseline, null) === 'full')
  check(
    '源码：等待 applyWorkingState 恢复完成后才取比较基准（不再与恢复同一拍）',
    /await restoreApplied\s*\n[\s\S]{0,600}await nextTick\(\)[\s\S]{0,800}lastPersistedDraft = captureWorkingDraft\(\)/.test(
      page,
    ) && (page.match(/restoreApplied = applyWorkingState\(/g) ?? []).length === 2,
  )
  check(
    '源码：恢复只从命名方案补流程与 panelState',
    page.includes('inheritMissingDraftFlows(draft, scheme)') &&
      page.includes('merged.panelState == null && scheme.panelState != null'),
  )
  check(
    '源码：读取失败不置 draftHydrated（暂停写入、保留编辑）',
    /if \(!snapshot\) \{[\s\S]{0,400}draftHydrated = false[\s\S]{0,800}return/.test(page),
  )
  check(
    '源码：冲突后普通 autosave 不刷新重试基准',
    page.includes('if (wasConfirmation || !draftSaveConflict.value) draftSaveConflict.value = error.conflicts'),
  )
}

console.log('[9] 原生写入边界：面板字段里的响应式代理先深拷贝成 plain JSON 再落盘')

{
  const { IDBFactory, IDBObjectStore } = await import('fake-indexeddb')
  const { reactive, isReactive } = await import('vue')
  const { createCalculatorStorage } = await import('../src/utils/calculatorStorage.ts')
  const { resetSchemeExcludedPanelFields } = await import('../src/types/calculatorPanel.ts')
  const { bindVueFunctions } = await import('./_vueSetupHarness.mjs')
  const { resolveDraftWriteMode } = await import('../src/utils/draftWriteMode.ts')

  const { flowArchiveForStorage, splitSharedPreparation } = await import('../src/utils/skillFlowVariants.ts')

  // 真实页面：面板快照里的敌人各元素抗性与额外 Buff 都是 Vue 响应式对象
  const panel = reactive({
    baseDamageSource: 'atk',
    externalPanel: { atk: 3000, critRate: 0.5 },
    extraGains: [
      {
        id: 'g1',
        name: '测试',
        applySlot: 0,
        sourceSlot: 0,
        effects: [{ id: 'e1', stat: 'atk', value: 10, conditions: { damageTypes: ['normal'] } }],
      },
    ],
    enemyInput: { level: 60, elementResistance: { 物理: 0.2, 火: 0.1 } },
  })
  // 与 PanelCalcSection.getSnapshot() 一致：浅拷贝，内层仍是响应式代理
  const getSnapshot = () => ({
    baseDamageSource: panel.baseDamageSource,
    externalPanel: { ...panel.externalPanel },
    extraGains: panel.extraGains,
    enemyInput: { ...panel.enemyInput },
  })
  const shared = splitSharedPreparation({
    activeId: 'initial',
    variants: ['initial', 'alternate'].map((id, index) => ({
      id, name: `流程 ${index + 1}`, kind: 'editable', slots: [{
        prepared: [{ id: 'prep', skillId: 'skill' }],
        flow: [{ id: `f${index + 1}`, preparedId: 'prep', ownerAgentId: 'a', count: index + 1,
          staggerPhase: 'normal', critMode: 'expected' }],
      }],
    })),
  })
  const flowArchive = { value: shared.archive }
  const flowPreparation = { value: shared.prepared }
  const { captureWorkingDraft } = bindVueFunctions(
    new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url),
    ['captureWorkingDraft', 'cloneDraftAsPlainJson', 'cloneTeamSlots', 'captureSchemeSlotPanels'],
    {
      panelCalcSectionRef: { value: { getSnapshot } },
      skillTalentLevelsByAgent: reactive({}),
      activeHistoryId: { value: '' },
      editorBasis: null,
      activeSlot: { value: 0 },
      selectedBangbooId: { value: 'none' },
      bangbooRefine: { value: 1 },
      panelCalcMode: { value: 'optimal' },
      flowArchive,
      flowPreparation,
      flowArchiveForStorage,
      staggerPhase: { value: 'stagger' },
      multiSlotBuffSelection: reactive({ team: [], bySlot: {} }),
      envBuffMode: { value: 'none' },
      envBuffVersion: { value: '' },
      envBuffPhaseId: { value: '' },
      envBuffFrontierId: { value: '' },
      envBuffNodeId: { value: '' },
      teamSlots: reactive([
        { agentId: 'a', rank: 0, wengineId: 'w', wengineRefine: 1, twoPieceDriveDiscId: 'none', fourPieceDriveDiscId: 'none' },
      ]),
      slotPanels: reactive({}),
      resetSchemeExcludedPanelFields,
    },
  )
  check('（复现前提）原生结构化克隆拒绝响应式面板快照', (() => {
    try {
      structuredClone({ panelState: getSnapshot() })
      return false
    } catch (error) {
      return error?.name === 'DataCloneError'
    }
  })())

  const firstDraft = captureWorkingDraft()
  check(
    'captureWorkingDraft 输出 plain JSON（面板内层不再是响应式代理）',
    !!firstDraft &&
      !isReactive(firstDraft) &&
      !isReactive(firstDraft.panelState?.enemyInput?.elementResistance) &&
      !isReactive(firstDraft.panelState?.extraGains?.[0]?.effects?.[0]?.conditions?.damageTypes),
  )
  let cloneError = null
  try {
    structuredClone(firstDraft)
  } catch (error) {
    cloneError = error
  }
  check('captureWorkingDraft 产物可被原生结构化克隆', cloneError === null, cloneError ? String(cloneError) : '')

  const options = { factory: new IDBFactory(), databaseName: 'zzz-hp-draft-reactive-' + Date.now() }
  const storage = createCalculatorStorage(options)
  const firstSave = await storage.saveWorkingDraftV4({ draft: firstDraft, writeMode: 'full', expectedDraftRevision: 0 })
  check('首次真实写入成功（不再 DataCloneError）', firstSave.draftRevision === 1, 'draftRevision=' + firstSave.draftRevision)
  const restoredSnapshot = await storage.readRestoreSnapshot()
  check('落盘后敌人各元素抗性完整', restoredSnapshot.draft?.panelState?.enemyInput?.elementResistance?.['火'] === 0.1)
  check(
    '落盘后额外 Buff 卡片结构完整',
    restoredSnapshot.draft?.panelState?.extraGains?.[0]?.effects?.[0]?.conditions?.damageTypes?.[0] === 'normal',
  )

  check('两套流程都能从读回的快照解析共用准备项', restoredSnapshot.draft?.flowVariants?.variants?.length === 2 &&
    restoredSnapshot.draft.flowVariants.variants.every(({ slots }) =>
      slots[0].prepared.some(row => row.skillId === 'skill' && row.id === slots[0].flow[0].preparedId)))

  // 单行流程改动：只改 slots → slots-only，实际只发「草稿 slots」与「草稿 meta」两条写请求
  flowArchive.value.variants[0].slots[0].flow[0].count = 3
  const secondDraft = captureWorkingDraft()
  check('单行流程改动解析为 slots-only', resolveDraftWriteMode(secondDraft, firstDraft) === 'slots-only')
  const putParts = []
  const originalPut = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function (value, key) {
    putParts.push(value?.part)
    return originalPut.call(this, value, key)
  }
  let secondSave
  try {
    secondSave = await storage.saveWorkingDraftV4({
      draft: secondDraft,
      writeMode: 'slots-only',
      expectedDraftRevision: firstSave.draftRevision,
    })
  } finally {
    IDBObjectStore.prototype.put = originalPut
  }
  check(
    '单行次数更改只写草稿 slots、草稿 meta 两条请求',
    putParts.length === 2 && putParts.includes('slots') && putParts.includes('meta'),
    'parts=' + putParts.join(','),
  )
  check('第二次写入只推进草稿版本', secondSave.draftRevision === 2)
  storage.close()
  const reopened = createCalculatorStorage(options)
  const afterSlotsOnly = await reopened.readRestoreSnapshot()
  reopened.close()
  const storedArchive = afterSlotsOnly.draft?.flowVariants
  check('slots-only 后仅更新 A 的次数，保留行 ID、B 的次数和选中项',
    storedArchive?.activeId === 'initial' &&
    storedArchive.variants[0]?.slots?.[0]?.flow?.[0]?.id === 'f1' &&
    storedArchive.variants[0]?.slots?.[0]?.flow?.[0]?.count === 3 &&
    storedArchive.variants[1]?.slots?.[0]?.flow?.[0]?.id === 'f2' &&
    storedArchive.variants[1]?.slots?.[0]?.flow?.[0]?.count === 2)
}

console.log(`\n结果：${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
