import { convertV6Entry } from '@shared/schemeV6Conversion.js'
import { seedCalculatorStorage } from './_seedCalculatorStorage.mjs'
/**
 * 方案包 IndexedDB 数据入口回归（P4C1 / P4C2-A）
 *
 * 覆盖：覆盖/合并导入的整库提交、旧包保留自建组、冲突与显式版本重试、
 * 事务中途异常回滚、合并重复与引用重映射、导出同口径、共用方案标记与选择。
 *
 * 运行：npx vite-node scripts/test-scheme-pack-storage.mjs
 */
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { packConflictExpected } from '../src/utils/schemePackRetry.ts'
import { isDeepStrictEqual } from 'node:util'
import { reactive } from 'vue'
import {
  flowVariantRecoveryFile, normalizeFlowVariantArchive, normalizeSingleFlow, splitSharedPreparation,
} from '../src/utils/skillFlowVariants.ts'

const {
  createCalculatorStorage,
  StorageVersionConflictError,
} = await import('../src/utils/calculatorStorage.ts')
const {
  importDamageCalcHistoryIntoStorage,
  exportDamageCalcHistoryFromStorage,
  exportQuarantinedScheme,
  useSharedSchemeIntoStorage,
} = await import('../src/utils/damageCalcHistory.ts')

let passed = 0
let failed = 0
function check(name, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${name}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

let dbSeq = 0
function byPath(snapshot, key) {
  return Object.values(snapshot.store.schemes).find(row => 's:' + row.folder + '/' + row.name === key)
}
function paths(snapshot) {
  return Object.values(snapshot.store.schemes).map(row => 's:' + row.folder + '/' + row.name).sort()
}

function makeStorage() {
  return createCalculatorStorage({
    factory: new IDBFactory(),
    databaseName: `zzz-hp-pack-test-${++dbSeq}`,
  })
}

const teamSlot = (agentId) => ({
  agentId,
  rank: 0,
  wengineId: '',
  wengineRefine: 1,
  twoPieceDriveDiscId: '',
  fourPieceDriveDiscId: '',
})

function skill(id, extra = {}) {
  return {
    id,
    name: extra.name ?? '重击',
    agentId: extra.agentId ?? 'alice',
    source: 'custom',
    damageType: 'normal',
    skillTypes: ['basic'],
    baseMult: extra.baseMult ?? 100,
    multiplierMode: 'fixed',
    note: '',
  }
}

function group(id, extra = {}) {
  return {
    id,
    agentId: 'alice',
    name: extra.name ?? '连段',
    note: '',
    source: 'custom',
    members: [
      {
        skillId: extra.memberSkillId ?? 'skill-a',
        order: 0,
        count: 1,
        includeInFlow: true,
      },
    ],
  }
}

function scheme(name, extra = {}) {
  const folder = extra.folder ?? ''
  return {
    id: extra.id ?? (folder ? `${folder}/${name}` : `/${name}`),
    name,
    savedAt: extra.savedAt ?? 1,
    teamSlots: [teamSlot('alice')],
    activeSlot: 0,
    selectedBangbooId: 'none',
    bangbooRefine: 1,
    panelCalcMode: 'panel',
    panelState: extra.panelState ?? {},
    ...(extra.slotPanels ? { slotPanels: extra.slotPanels } : {}),
    folder,
    order: extra.order ?? 0,
    preparation: extra.preparation ?? [],
    slots: extra.slots ?? [{ flow: [] }],
    ...(extra.origin ? { origin: extra.origin } : {}),
    ...(extra.sharedPresetId ? { sharedPresetId: extra.sharedPresetId } : {}),
  }
}

const draft = (over = {}) => ({
  savedAt: 2000,
  loadedSchemeId: '/旧',
  teamSlots: [teamSlot('alice')],
  activeSlot: 0,
  selectedBangbooId: 'none',
  bangbooRefine: 1,
  panelCalcMode: 'panel',
  slots: [{ flow: [{ id: 'draft-flow', count: 1, skillId: 'draft', skillSource: 'custom' }] }],
  ...over,
})

function pack(extra = {}) {
  const body = {
    type: 'zzz-hp-schemes',
    version: 7,
    exportedAt: 1,
    dirs: extra.dirs ?? {},
    schemes: extra.schemes ?? {},
    currentId: extra.currentId ?? null,
    customSkills: extra.customSkills ?? [],
  }
  if (!extra.omitGroups) body.skillGroups = extra.skillGroups ?? []
  return JSON.stringify(body)
}

async function seed(storage, over = {}) {
  for (const [key, entry] of Object.entries(over.schemes ?? {})) {
    if (key.startsWith("s:") && entry && typeof entry === "object") entry.id = key
  }
  await seedCalculatorStorage(storage, {
    data: {
      store: {
        version: 4,
        dirs: over.dirs ?? {},
        schemes: over.schemes ?? {},
      },
      draft: over.draft ?? null,
      loadedSchemeId: over.loadedSchemeId ?? null,
      customSkills: over.customSkills ?? [],
      customGroups: over.customGroups ?? [],
    },
  })
}

console.log('[1] 覆盖导入：整库替换、清空草稿与当前方案')
{
  const storage = makeStorage()
  await seed(storage, {
    dirs: { '/旧目录': { createdAt: 1, order: 1 } },
    schemes: {
      's:/旧': scheme('旧', { folder: '' }),
      's:/旧目录/旧子': scheme('旧子', { folder: '/旧目录' }),
    },
    draft: draft(),
    loadedSchemeId: 's:/旧',
    customSkills: [skill('old-skill')],
    customGroups: [group('old-group')],
  })
  const newPack = pack({
    dirs: { '/新': { createdAt: 2, order: 2 } },
    schemes: {
      's:/新/包方案': scheme('包方案', {
        folder: '/新',
        slotPanels: { alice: { active: 'imported',
          importedPanel: { atk: 2200, impact: null, energyRegen: 0, anomalyControl: null },
          affixDerivedPanel: { atk: 2300, impact: 141.6, energyRegen: null, anomalyControl: 0 },
        } },
        preparation: [[{ id: 'p1', skillId: 'in-skill', skillSource: 'custom' }]],
      }),
    },
    currentId: 's:/新/包方案',
    customSkills: [skill('in-skill')],
    skillGroups: [group('in-group')],
  })
  const result = await importDamageCalcHistoryIntoStorage(newPack, { mode: 'replace', storage })
  check('覆盖导入无错误', result.errors.length === 0, JSON.stringify(result.errors))
  check('added/skipped 与包内容一致', result.added === 1 && result.skipped === 0)
  const snapshot = await storage.readFullSnapshot()
  check('旧方案全部删除', paths(snapshot).join(',') === 's:/新/包方案')
  check('目录只保留包内目录', Object.keys(snapshot.directories).join(',') === '/新')
  check('自建招式被替换', snapshot.customSkills.map((item) => item.id).join(',') === 'in-skill')
  check('自建组被替换', snapshot.customGroups.map((item) => item.id).join(',') === 'in-group')
  check('草稿已清空', snapshot.draft === null)
  check('当前方案切到包内方案', snapshot.currentSchemeId === byPath(snapshot, 's:/新/包方案').id)
  check('报告 loadedId 同步', result.loadedId === snapshot.currentSchemeId)
  const restored = makeStorage()
  const exported = await exportDamageCalcHistoryFromStorage({ storage })
  const merged = await importDamageCalcHistoryIntoStorage(exported, { mode: 'merge', storage: restored })
  const panels = byPath(await restored.readFullSnapshot(), 's:/新/包方案')?.slotPanels?.alice
  check('覆盖导入、导出、合并后保留未知、0 和小数', !merged.errors.length &&
    panels?.importedPanel?.impact === null && panels.importedPanel.energyRegen === 0 &&
    panels.importedPanel.anomalyControl === null && panels.affixDerivedPanel?.impact === 141.6 &&
    panels.affixDerivedPanel.energyRegen === null && panels.affixDerivedPanel.anomalyControl === 0)
}

console.log('[2] 旧包缺少 skillGroups：覆盖不碰本机自建组')
{
  const storage = makeStorage()
  await seed(storage, {
    customSkills: [skill('keep-skill')],
    customGroups: [group('keep-group')],
  })
  const oldPack = JSON.stringify({
    type: 'zzz-hp-schemes',
    version: 7,
    exportedAt: 1,
    dirs: {},
    schemes: { 's:/旧包方案': scheme('旧包方案') },
  })
  const result = await importDamageCalcHistoryIntoStorage(oldPack, { mode: 'replace', storage })
  check('旧包覆盖无错误', result.errors.length === 0, JSON.stringify(result.errors))
  const snapshot = await storage.readFullSnapshot()
  check('旧包没有自建招式，本机招式被清空', snapshot.customSkills.length === 0, String(snapshot.customSkills.length))
  check('本机自建组保留', snapshot.customGroups.map((item) => item.id).join(',') === 'keep-group')
  check('方案已写入', Boolean(byPath(snapshot, 's:/旧包方案')))
}

console.log('[2b] 覆盖空包：当前方案写 null，报告 loadedId 为空串')
{
  const storage = makeStorage()
  await seed(storage, {
    schemes: { 's:/旧': scheme('旧') },
    draft: draft(),
    loadedSchemeId: 's:/旧',
    customSkills: [skill('old-skill')],
  })
  const result = await importDamageCalcHistoryIntoStorage(pack({ schemes: {}, currentId: null }), {
    mode: 'replace',
    storage,
  })
  check('空包覆盖无错误', result.errors.length === 0, JSON.stringify(result.errors))
  check('空包报告 loadedId 为空串', result.loadedId === '', JSON.stringify(result.loadedId))
  const snapshot = await storage.readFullSnapshot()
  check('空包方案库为空', Object.keys(snapshot.store.schemes).length === 0)
  check('空包当前方案为 null', snapshot.currentSchemeId === null, String(snapshot.currentSchemeId))
  check('空包清空草稿', snapshot.draft === null)
  check('覆盖返回本次提交的草稿版本', result.committedDraftRevision === snapshot.draftRevision)
}

console.log('[2c] 非空损坏包或缺少方案列表不得清空 IndexedDB')
{
  const files = [
    ['全部损坏的方案条目', pack({ schemes: { 's:/坏条目': null } })],
    ['全部损坏的旧格式条目', JSON.stringify([null])],
    ['缺少方案列表', JSON.stringify({ type: 'zzz-hp-schemes', version: 7, customSkills: [], skillGroups: [] })],
    ['方案列表不是对象', JSON.stringify({ type: 'zzz-hp-schemes', version: 7, schemes: 5, customSkills: [], skillGroups: [] })],
  ]
  for (const [name, file] of files) {
    const storage = makeStorage()
    await seed(storage, {
      schemes: { 's:/原方案': scheme('原方案') },
      loadedSchemeId: 's:/原方案',
      draft: draft({ loadedSchemeId: 's:/原方案' }),
      customSkills: [skill('original-skill')],
      customGroups: [group('original-group', { memberSkillId: 'original-skill' })],
    })
    const before = await storage.readFullSnapshot()
    const result = await importDamageCalcHistoryIntoStorage(file, { mode: 'replace', storage })
    const after = await storage.readFullSnapshot()
    const isolated = name === '全部损坏的方案条目' ? 1 : 0
    check(name + '明确报告正常区域未写入', result.errors.length > 0)
    check(name + '只隔离可识别的坏记录', (result.quarantinedCount ?? 0) === isolated
      && (await storage.readCatalogSnapshot()).quarantinedSchemes.length === isolated)
    check(name + '保留方案、当前项、草稿和依赖',
      JSON.stringify({ ...after, storeRevision: before.storeRevision }) === JSON.stringify(before)
      && after.storeRevision === before.storeRevision + isolated)
  }
}

console.log('[2c-2] 显式错误类型和未知未来版本不得改写方案库')
for (const mode of ['replace', 'merge']) {
  const storage = makeStorage()
  await seed(storage, {
    schemes: { 's:/原方案': scheme('原方案') },
    loadedSchemeId: 's:/原方案',
    draft: draft({ loadedSchemeId: 's:/原方案' }),
    customSkills: [skill('original-skill')],
    customGroups: [group('original-group', { memberSkillId: 'original-skill' })],
  })
  const before = await storage.readFullSnapshot()
  const formats = [
    ['明确不是方案包', JSON.stringify({ ...JSON.parse(pack({ schemes: { 's:/外来': scheme('外来') } })), type: 'other-backup' })],
    ['未来版本的空包', JSON.stringify({ ...JSON.parse(pack({ schemes: {} })), version: 999 })],
  ]
  for (const [title, json] of formats) {
    const result = await importDamageCalcHistoryIntoStorage(json, { mode, storage })
    check(`${mode} ${title} 不读作兼容格式，也不写库`,
      result.errors.length > 0 && JSON.stringify(await storage.readFullSnapshot()) === JSON.stringify(before)
      && (await storage.readCatalogSnapshot()).quarantinedSchemes.length === 0)
  }
  const valid = JSON.parse(pack({ schemes: { 's:/兼容': { ...scheme('兼容'), teamSlots: [teamSlot('legacy-compatible')] } } }))
  delete valid.type
  delete valid.version
  const unmarkedLegacy = await importDamageCalcHistoryIntoStorage(JSON.stringify(valid), { mode, storage })
  check(`${mode} 无类型或版本字段的旧格式明确拒绝`, unmarkedLegacy.errors.length > 0)
  storage.close()
}

console.log('[2d] A/B/C 混合导入：原始坏记录和正常区一起原子提交')
for (const mode of ['replace', 'merge']) {
  const storage = makeStorage()
  await seed(storage, {
    schemes: { 's:/旧': scheme('旧') },
    loadedSchemeId: 's:/旧',
    draft: draft({ loadedSchemeId: 's:/旧' }),
  })
  const broken = { ...scheme('B'), slots: [null, { flow: [{ skillId: 'forensic-skill', skillSource: 'custom' }] }] }
  const file = pack({
    schemes: {
      's:/A': { ...scheme('A'), teamSlots: [teamSlot('alpha')] },
      's:/B': broken,
      's:/C': { ...scheme('C'), teamSlots: [teamSlot('charlie')] },
    },
    currentId: 's:/B',
    customSkills: [skill('forensic-skill')],
    skillGroups: [group('forensic-group', { memberSkillId: 'forensic-skill' })],
  })
  const before = await storage.readFullSnapshot()
  const original = IDBObjectStore.prototype.add
  const originalPut = IDBObjectStore.prototype.put
  const queued = []
  let threw = false
  try {
    IDBObjectStore.prototype.put = function (...args) {
      queued.push([this.name, args[0]])
      return originalPut.apply(this, args)
    }
    IDBObjectStore.prototype.add = function (...args) {
      queued.push([this.name, args[0]])
      if (this.name === 'schemeQuarantineList') throw new Error('simulated quarantine write failure')
      return original.apply(this, args)
    }
    await importDamageCalcHistoryIntoStorage(file, { mode, storage })
  } catch (err) {
    threw = err.message === 'simulated quarantine write failure'
  } finally {
    IDBObjectStore.prototype.put = originalPut
    IDBObjectStore.prototype.add = original
  }
  const afterAbort = await storage.readFullSnapshot()
  check(mode + '：正常方案已排队后隔离失败，整次回滚', threw
    && queued.some(([name, value]) => name === 'schemes' && value.entry?.name === 'C')
    && JSON.stringify(afterAbort) === JSON.stringify(before)
    && (await storage.readCatalogSnapshot()).quarantinedSchemes.length === 0)
  const result = await importDamageCalcHistoryIntoStorage(file, { mode, storage })
  const snapshot = await storage.readFullSnapshot()
  const isolated = (await storage.readCatalogSnapshot()).quarantinedSchemes[0]
  check(mode + '：A/C 保留正常功能，B 只有隔离摘要',
    result.added === 2 && !result.errors.length && result.quarantinedCount === 1
    && !!byPath(snapshot, 's:/A') && !!byPath(snapshot, 's:/C')
    && !byPath(snapshot, 's:/B') && snapshot.store.schemes[snapshot.currentSchemeId]?.name !== 'B'
    && isolated?.sourceKey === 's:/B'
    && Boolean(byPath(snapshot, 's:/旧')) === (mode === 'merge')
    && Boolean(snapshot.draft) === (mode === 'merge'))
  const exportText = isolated ? await exportQuarantinedScheme(isolated.id, storage) : null
  const recovery = exportText ? JSON.parse(exportText) : null
  check(mode + '：追溯导出原样保留 B 与已知依赖', recovery?.type === 'zzz-hp-scheme-recovery'
    && JSON.stringify(recovery.entries[0].raw) === JSON.stringify(broken)
    && recovery.entries[0].dependencies.customSkills[0]?.id === 'forensic-skill'
    && recovery.entries[0].dependencies.skillGroups.length === 0)
  check(mode + '：追溯文件不能直接导入且普通导出不含 B',
    !!exportText && (await importDamageCalcHistoryIntoStorage(exportText, { mode, storage })).errors.length > 0
    && !Object.hasOwn(JSON.parse(await exportDamageCalcHistoryFromStorage({ storage })).schemes, 's:/B'))
  await importDamageCalcHistoryIntoStorage(pack(), { mode: 'replace', storage })
  check(mode + '：后续覆盖导入不清除原隔离记录', !!isolated && !!await storage.readQuarantineRecord(isolated.id))
}

console.log('[2e] 条目内的退役条件仅隔离对应方案，共享依赖仍按包级校验')
{
  const storage = makeStorage()
  const bad = { ...scheme('B'), panelState: { extraGains: [{ effects: [{ kind: 'fixed', stat: 'atk', skillCategory: 'old' }] }] } }
  const result = await importDamageCalcHistoryIntoStorage(pack({
    schemes: { 's:/A': scheme('A'), 's:/B': bad, 's:/C': scheme('C') },
  }), { storage })
  check('单条旧条件不阻断其他方案', result.errors.length === 0 && result.added === 2
    && (await storage.readCatalogSnapshot()).quarantinedSchemes[0]?.reason === 'retired-skill-data')
  const before = await storage.readFullSnapshot()
  const badDependency = await importDamageCalcHistoryIntoStorage(pack({
    schemes: { 's:/其他': scheme('其他') },
    customSkills: [{ ...skill('bad'), extra: { kind: 'fixed', stat: 'atk', skillCategory: 'old' } }],
  }), { storage })
  check('共享依赖包含退役条件时不提交', badDependency.errors.length > 0
    && JSON.stringify(await storage.readFullSnapshot()) === JSON.stringify(before))
}

console.log('[3] 合并导入：保留草稿/未选数据，换号重映射且重复合并不复制')
{
  const storage = makeStorage()
  await seed(storage, {
    schemes: { 's:/本机': scheme('本机') },
    draft: draft({ loadedSchemeId: 's:/本机' }),
    loadedSchemeId: 's:/本机',
    customSkills: [skill('dup', { baseMult: 100 })],
    customGroups: [group('g-dup', { name: '本机组', memberSkillId: 'dup' })],
  })
  const incoming = pack({
    schemes: {
      's:/外来': scheme('外来', {
        preparation: [[{ id: 'p-skill', skillId: 'dup', skillSource: 'custom' }]],
        slots: [
          {
            flow: [],
          },
        ],
      }),
    },
    customSkills: [skill('dup', { baseMult: 200 })],
    skillGroups: [group('g-dup', { name: '外来组', memberSkillId: 'dup' })],
  })
  const first = await importDamageCalcHistoryIntoStorage(incoming, { mode: 'merge', storage })
  check('首次合并无错误', first.errors.length === 0, JSON.stringify(first.errors))
  check('首次合并新增 1 条方案', first.added === 1, String(first.added))
  check('招式与组各换号一次', first.remappedSkills === 1 && first.remappedGroups === 1, `${first.remappedSkills}/${first.remappedGroups}`)
  const afterFirst = await storage.readFullSnapshot()
  const remappedSkillId = afterFirst.customSkills.find((item) => item.id !== 'dup')?.id
  const remappedGroupId = afterFirst.customGroups.find((item) => item.id !== 'g-dup')?.id
  check('同 ID 不同内容招式换号', Boolean(remappedSkillId), JSON.stringify(afterFirst.customSkills.map((i) => i.id)))
  check('同 ID 不同内容组换号', Boolean(remappedGroupId))
  const mergedEntry = byPath(afterFirst, 's:/外来')
  check(
    '普通准备行和库中组成员跟随换号',
    mergedEntry?.preparation?.[0]?.[0]?.skillId === remappedSkillId &&
      afterFirst.customGroups.find(item => item.id === remappedGroupId).members[0].skillId === remappedSkillId,
    JSON.stringify(mergedEntry?.preparation?.[0]),
  )
  check('本机草稿保留', afterFirst.draft?.slots?.[0]?.flow?.[0]?.id === 'draft-flow')
  check('本机原方案保留', Boolean(byPath(afterFirst, 's:/本机')))
  check('本机原招式保留', afterFirst.customSkills.some((item) => item.id === 'dup'))
  check('本机组仍引用本机招式', afterFirst.customGroups.find((item) => item.id === 'g-dup')?.members?.[0]?.skillId === 'dup')

  const second = await importDamageCalcHistoryIntoStorage(incoming, { mode: 'merge', storage })
  check('再次合并不新增方案', second.added === 0, String(second.added))
  check('再次合并记为已存在', second.skipped === 1, String(second.skipped))
  const afterSecond = await storage.readFullSnapshot()
  check('招式数量不增长', afterSecond.customSkills.length === 2, String(afterSecond.customSkills.length))
  check('组数量不增长', afterSecond.customGroups.length === 2, String(afterSecond.customGroups.length))
  check('方案数量不增长', Object.keys(afterSecond.store.schemes).length === 2)
}

console.log('[4] 整库写冲突：按显式版本拒绝并保留原状，按现场版本重试成功')
{
  const storage = makeStorage()
  await seed(storage, { schemes: { 's:/本机': scheme('本机') }, draft: draft() })
  const snapshot = await storage.readFullSnapshot()
  await storage.commitSchemeIdentityBatchV4({ expected: { storeRevision: (await storage.readVersion()).storeRevision }, directories: { put: [{ path: '/外部', order: 0 }] } })
  let conflict = null
  try {
    await importDamageCalcHistoryIntoStorage(
      pack({ schemes: { 's:/加入': scheme('加入', { panelState: { enemyLevel: 64 } }) }, customSkills: [] }),
      { mode: 'merge', storage, expected: { storeRevision: snapshot.storeRevision } },
    )
  } catch (error) {
    conflict = error
  }
  check(
    '陈旧整库版本触发冲突',
    conflict instanceof StorageVersionConflictError && conflict.conflicts[0].scope === 'store',
    conflict?.message,
  )
  const afterConflict = await storage.readFullSnapshot()
  check('冲突后未写入外来方案', !byPath(afterConflict, 's:/加入'))
  const retry = await importDamageCalcHistoryIntoStorage(
    pack({ schemes: { 's:/加入': scheme('加入', { panelState: { enemyLevel: 64 } }) }, customSkills: [] }),
    { mode: 'merge', storage },
  )
  check('按现场版本重试成功', retry.errors.length === 0 && retry.added === 1)
  check('重试后方案写入', Boolean(byPath(await storage.readFullSnapshot(), 's:/加入')))
}


console.log('[4B] 覆盖重试跨目录和草稿版本：不认可未出现在提示中的修改')
for (const firstScope of ['store', 'draft']) {
  const secondScope = firstScope === 'store' ? 'draft' : 'store'
  const storage = makeStorage()
  await seed(storage, { schemes: { 's:/旧': scheme('旧') }, draft: draft() })
  const before = await storage.readFullSnapshot()
  let expected = { storeRevision: before.storeRevision, draftRevision: before.draftRevision }
  let lastDraftChange = before.draftRevision
  const candidate = pack({ schemes: { 's:/新': scheme('新') } })
  let index = 0
  for (const scope of [firstScope, secondScope, firstScope]) {
    index += 1
    if (scope === 'store') {
      await storage.commitSchemeIdentityBatchV4({ expected: { storeRevision: (await storage.readVersion()).storeRevision }, directories: { put: [{ path: '/B-' + index, order: 0 }] } })
    } else {
      lastDraftChange = (await storage.saveWorkingDraftV4({ expectedDraftRevision: (await storage.readWorkingDraft()).revision, draft: draft({ savedAt: 4000 + index }) })).draftRevision
    }
    const frozen = await storage.readFullSnapshot()
    let conflict = null
    try {
      await importDamageCalcHistoryIntoStorage(candidate, { mode: 'replace', storage, expected })
    } catch (error) { conflict = error }
    check(firstScope + ' 先改：第 ' + index + ' 次只提示未确认的 ' + scope,
      conflict instanceof StorageVersionConflictError && conflict.conflicts.length === 1 && conflict.conflicts[0].scope === scope)
    const after = await storage.readFullSnapshot()
    check(firstScope + ' 先改：冲突后库和草稿未被覆盖', JSON.stringify(after) === JSON.stringify(frozen) && after.draftRevision === lastDraftChange)
    if (!(conflict instanceof StorageVersionConflictError)) break
    expected = packConflictExpected(expected, conflict)
    if (index === 3) {
      const final = await importDamageCalcHistoryIntoStorage(candidate, { mode: 'replace', storage, expected })
      const latest = await storage.readFullSnapshot()
      check(firstScope + ' 先改：三次确认后可完成合法覆盖', !final.errors.length && latest.draft === null && !!byPath(latest, 's:/新'))
    }
  }
}

console.log('[5] 覆盖导入核对草稿版本')
{
  const storage = makeStorage()
  await seed(storage, { schemes: { 's:/旧': scheme('旧') }, draft: draft() })
  const snapshot = await storage.readFullSnapshot()
  const saved = await storage.saveWorkingDraftV4({ expectedDraftRevision: (await storage.readWorkingDraft()).revision, draft: draft({ savedAt: 3000 }) })
  let conflict = null
  try {
    await importDamageCalcHistoryIntoStorage(
      pack({ schemes: { 's:/新': scheme('新') }, customSkills: [] }),
      { mode: 'replace', storage, expected: { draftRevision: snapshot.draftRevision } },
    )
  } catch (error) {
    conflict = error
  }
  check(
    '陈旧草稿版本触发覆盖冲突',
    conflict instanceof StorageVersionConflictError &&
      conflict.conflicts.some((item) => item.scope === 'draft'),
    conflict?.message,
  )
  const afterConflict = await storage.readFullSnapshot()
  check('冲突后方案库仍是旧数据', paths(afterConflict).join(',') === 's:/旧')
  check('冲突后草稿仍是新版本', afterConflict.draftRevision === saved.draftRevision)
  const retry = await importDamageCalcHistoryIntoStorage(
    pack({ schemes: { 's:/新': scheme('新') }, customSkills: [] }),
    { mode: 'replace', storage, expected: { draftRevision: saved.draftRevision } },
  )
  check('按现场草稿版本重试成功', retry.errors.length === 0)
  const afterRetry = await storage.readFullSnapshot()
  check('重试后覆盖成功并清空草稿', paths(afterRetry).join(',') === 's:/新' && afterRetry.draft === null)
}

console.log('[6] 事务中途异常：整次回滚，重试后一次成功')
{
  const storage = makeStorage()
  await seed(storage, { schemes: { 's:/旧': scheme('旧') }, draft: draft(), customSkills: [skill('old')] })
  const before = JSON.stringify(await storage.readFullSnapshot())
  const replacement = pack({
    schemes: { 's:/新': scheme('新') },
    customSkills: [skill('new')],
  })
  const originalPut = IDBObjectStore.prototype.put
  let calls = 0
  let failed409 = null
  IDBObjectStore.prototype.put = function patchedPut(...args) {
    calls += 1
    if (calls === 3) throw new Error('注入写入故障')
    return originalPut.apply(this, args)
  }
  try {
    await importDamageCalcHistoryIntoStorage(replacement, { mode: 'replace', storage })
  } catch (error) {
    failed409 = error
  } finally {
    IDBObjectStore.prototype.put = originalPut
  }
  check('中途异常传播给调用方', failed409 != null, String(failed409))
  const afterFailure = JSON.stringify(await storage.readFullSnapshot())
  check('失败后 IndexedDB 与失败前完全一致', afterFailure === before)
  const retry = await importDamageCalcHistoryIntoStorage(replacement, { mode: 'replace', storage })
  check('解除故障后重试成功', retry.errors.length === 0)
  const afterRetry = await storage.readFullSnapshot()
  check('重试后只剩新包内容', paths(afterRetry).join(',') === 's:/新' && afterRetry.customSkills.length === 1)
  check('重试后草稿清空', afterRetry.draft === null)
}

console.log('[7] 导出：选择范围含目录与依赖，导回同口径（整字段比较）')
{
  const source = makeStorage()
  // 夹具先经 IndexedDB 导入（与页面同一归一化路径）落库，
  // 之后导回比较的是现行保存机制归一化后的完整业务字段，而不是手写的理想结构。
  const fixture = pack({
    dirs: { '/甲': { createdAt: 1, order: 1 }, '/乙': { createdAt: 2, order: 2 } },
    schemes: {
      's:/甲/甲方案': scheme('甲方案', {
        folder: '/甲',
        savedAt: 10,
        order: 1,
        panelState: {
          externalPanel: { atk: 3000, critRate: 0.5, critDamage: 1.2 },
          extraGains: [{ id: 'gain-1', name: '测试增益', effects: [{ id: 'eff-1', stat: 'atkFlat', value: 120 }] }],
          enemyInput: { level: 60, defense: 900, resistance: 0.1 },
        },
        preparation: [[{ id: 'pa', skillId: 'custom-a', skillSource: 'custom' }]],
        slots: [
          {
            flow: [
              {
                id: 'ev-1',
                ownerAgentId: 'alice',
                skillId: 'custom-a', skillSource: 'custom',
                count: 2,
                staggerPhase: 'normal',
                critMode: 'expected',
                elementOverride: '物理',
              },
            ],
          },
        ],
      }),
      's:/乙/乙方案': scheme('乙方案', { folder: '/乙', savedAt: 20, order: 2 }),
    },
    currentId: 's:/乙/乙方案',
    customSkills: [
      {
        id: 'custom-a',
        name: '自建招式',
        agentId: 'alice',
        source: 'custom',
        damageType: 'normal',
        skillTypes: ['basic', 'dodge'],
        baseMult: 123.4,
        multiplierMode: 'fixed',
        note: '夹具备注',
      },
    ],
    skillGroups: [
      {
        id: 'group-a',
        agentId: 'alice',
        name: '自建组',
        note: '组备注',
        source: 'custom',
        members: [{ skillId: 'custom-a', order: 0, count: 2, includeInFlow: true }],
      },
    ],
  })
  const seeded = await importDamageCalcHistoryIntoStorage(fixture, { mode: 'replace', storage: source })
  check('夹具按现行导入归一化落库', seeded.errors.length === 0, JSON.stringify(seeded.errors))

  const full = JSON.parse(await exportDamageCalcHistoryFromStorage({ storage: source }))
  check('导出类型与版本', full.type === 'zzz-hp-schemes' && full.version === 7)
  check('导出含全部方案', Object.keys(full.schemes).sort().join(',') === 's:/乙/乙方案,s:/甲/甲方案')
  check('导出含自建招式与组', full.customSkills.length === 1 && full.skillGroups.length === 1)
  check('导出当前方案', full.currentId === 's:/乙/乙方案')
  const subset = JSON.parse(
    await exportDamageCalcHistoryFromStorage({ storage: source, schemeIds: [byPath(await source.readFullSnapshot(), 's:/甲/甲方案').id] }),
  )
  check('只导出所选方案', Object.keys(subset.schemes).join(',') === 's:/甲/甲方案')
  check('目录按所选方案裁剪', Object.keys(subset.dirs).join(',') === '/甲')
  check('未选中的当前方案不写入 currentId', subset.currentId === null)

  const fresh = makeStorage()
  const roundtrip = await importDamageCalcHistoryIntoStorage(JSON.stringify(full), {
    mode: 'replace',
    storage: fresh,
  })
  check('导出的包可整包导回', roundtrip.errors.length === 0, JSON.stringify(roundtrip.errors))
  const restored = await fresh.readFullSnapshot()
  const baseline = await source.readFullSnapshot()
  const clone = (value) => JSON.parse(JSON.stringify(value ?? null))
  const sameJson = (a, b) => JSON.stringify(clone(a)) === JSON.stringify(clone(b))
  check(
    '导回后方案集合一致',
    sameJson(paths(restored), paths(baseline)),
  )
  const schemeDiffs = paths(baseline).filter(key => {
    const old = byPath(baseline, key)
    const fresh = byPath(restored, key)
    return !fresh || old.id === fresh.id || !sameJson({ ...old, id: fresh.id }, fresh)
  })
  check('导回后方案正文逐字段相等', schemeDiffs.length === 0, schemeDiffs.join(','))
  check('导回后目录元数据相等', sameJson(restored.store.dirs, baseline.store.dirs))
  check('导回后当前方案相等', restored.currentSchemeId === byPath(restored, 's:/乙/乙方案').id && restored.currentSchemeId !== baseline.currentSchemeId)
  check('导回后自建招式逐字段相等', sameJson(restored.customSkills, baseline.customSkills))
  check('导回后自建组逐字段相等', sameJson(restored.customGroups, baseline.customGroups))

  const restoredEntry = byPath(restored, 's:/甲/甲方案')
  const preparedRows = restoredEntry?.preparation?.[0] ?? []
  const restoredFlow = restoredEntry?.slots?.[0]?.flow ?? []
  const restoredSkillIds = new Set(restored.customSkills.map((item) => item.id))
  const restoredGroupIds = new Set(restored.customGroups.map((item) => item.id))
  check(
    '导回后准备行引用本机自建招式与组',
    preparedRows.some((row) => row.skillId && restoredSkillIds.has(row.skillId)) &&
      restoredGroupIds.has('group-a'),
    JSON.stringify(preparedRows),
  )
  check(
    '导回后流程行仍指向本方案准备行',
    restoredFlow.length > 0 &&
      restoredFlow.every((row) => preparedRows.some((preparedRow) => preparedRow.skillId === row.skillId)),
    JSON.stringify(restoredFlow),
  )
}

for (const agentId of ['yixuan', 'ellen']) {
  const storage = makeStorage()
  const preset = { version: 7,
    id: 'old-preset', name: '旧版共用',
    payload: { ...scheme('旧版共用'), teamSlots: [teamSlot(agentId)], slots: [{
      flow: [{ id: 'r', ownerAgentId: agentId, skillId: 'old-public', skillSource: 'custom', count: 1 }],
    }] },
    dependencies: { customSkills: [{ ...skill('old-public', { agentId: '' }), damageType: 'direct' }] },
  }
  const result = await useSharedSchemeIntoStorage(reactive(preset), { storage })
  const snapshot = await storage.readFullSnapshot()
  check('旧直伤定义不能混入共用方案 ' + agentId,
    result.errors.some(message => message.includes('伤害类型')) && snapshot.customSkills.length === 0)
  storage.close()
}

{
  const storage = makeStorage()
  const payload = scheme('无内部编号')
  delete payload.id
  const preset = { version: 7, id: 'server-only', name: payload.name, folder: '/公开', payload }
  const first = await useSharedSchemeIntoStorage(preset, { storage })
  const next = await useSharedSchemeIntoStorage(preset, { storage })
  const snap = await storage.readFullSnapshot()
  check('外层有 ID 的共用方案可直接使用，重复使用复用本地副本',
    first.added === 1 && next.reusedExisting && first.loadedId === next.loadedId && first.loadedId !== preset.id &&
    snap.store.schemes[first.loadedId]?.sharedPresetId === preset.id && !Object.hasOwn(payload, 'id'))
  const broken = await useSharedSchemeIntoStorage({ ...preset, payload: { ...payload, panelState: null } }, { storage })
  check('补内部编号不绕过实际正文校验', broken.added === 0 && broken.errors.length > 0)
  storage.close()
}

console.log('[8] 共用方案：标记与选中随正文同次提交，重复使用不复制')
{
  const storage = makeStorage()
  await seed(storage, { schemes: { 's:/本机': scheme('本机') } })
  const preset = { version: 7,
    id: 'preset-1',
    name: '共享方案',
    folder: '/共享',
    payload: scheme('共享方案', {
      folder: '/共享',
      preparation: [[{ id: 'pp', skillId: 'dep-skill', skillSource: 'custom' }]],
      slots: [
        {
          flow: [],
        },
      ],
    }),
    dependencies: {
      customSkills: [skill('dep-skill')],
      skillGroups: [group('dep-group', { memberSkillId: 'dep-skill' })],
    },
  }
  const first = await useSharedSchemeIntoStorage(reactive(preset), { storage })
  check('共用方案无错误', first.errors.length === 0, JSON.stringify(first.errors))
  check('返回选择结果', Boolean(first.loadedId) && first.reusedExisting === false, JSON.stringify({ loadedId: first.loadedId }))
  check('返回选中方案 loadedId', Boolean(first.loadedId), JSON.stringify({ loadedId: first.loadedId }))
  const afterFirst = await storage.readFullSnapshot()
  const chosen = afterFirst.store.schemes[first.loadedId]
  check('新增记录带两个标记', chosen?.origin === 'preset' && chosen?.sharedPresetId === 'preset-1')
  check('选中项与正文同次提交', afterFirst.currentSchemeId === first.loadedId)
  check('共用复制返回本次提交的草稿版本', first.committedDraftRevision === afterFirst.draftRevision)
  check('依赖同次提交', afterFirst.customSkills.some((item) => item.id === 'dep-skill') && afterFirst.customGroups.some((item) => item.id === 'dep-group'))

  const second = await useSharedSchemeIntoStorage(preset, { storage })
  check('重复使用无错误', second.errors.length === 0, JSON.stringify(second.errors))
  check('重复使用复用本机方案', second.reusedExisting === true && second.loadedId === first.loadedId)
  const afterSecond = await storage.readFullSnapshot()
  check('方案未重复复制', Object.keys(afterSecond.store.schemes).length === 2, String(Object.keys(afterSecond.store.schemes).length))
  check('招式与组未重复', afterSecond.customSkills.length === 1 && afterSecond.customGroups.length === 1)
  const differentlyNamedPreset = {
    ...preset,
    id: 'preset-same-content-different-name',
    name: '不同名称的同内容预设',
    payload: { ...chosen, id: 's:/不同名称的同内容预设', name: '不同名称的同内容预设' },
  }
  const beforeNoTarget = await storage.readFullSnapshot()
  const noTarget = await useSharedSchemeIntoStorage(reactive(differentlyNamedPreset), { storage })
  check('找不到可加载副本时不报成功', noTarget.errors.length > 0 && noTarget.loadedId === '')
  check('找不到副本时不把旧选中项标成新预设', JSON.stringify(await storage.readFullSnapshot()) === JSON.stringify(beforeNoTarget))
}

console.log('[9] 同名预设：由重映射后的实际匹配决定选中项')
{
  const storage = makeStorage()
  const legacyId = 's:/本机同名'
  const slots = (count, skillId = 'same-skill') => [{
    flow: [{ id: 'shared-flow', skillId, skillSource: 'custom', count }],
  }]
  await seed(storage, {
    schemes: { [legacyId]: scheme('本机同名', { slots: slots(7) }) },
    loadedSchemeId: legacyId,
    draft: draft({ loadedSchemeId: legacyId }),
    customSkills: [skill('same-skill', { baseMult: 100 })],
    customGroups: [group('same-group', { name: '本机组', memberSkillId: 'same-skill' })],
  })
  const localId = byPath(await storage.readFullSnapshot(), legacyId).id
  const preset = { version: 7,
    id: 'preset-same-name',
    name: '本机同名',
    folder: '',
    payload: scheme('本机同名', { slots: slots(1) }),
    dependencies: {
      customSkills: [skill('same-skill', { baseMult: 200 })],
      skillGroups: [group('same-group', { name: '预设组', memberSkillId: 'same-skill' })],
    },
  }
  const first = await useSharedSchemeIntoStorage(preset, { storage })
  const afterFirst = await storage.readFullSnapshot()
  const copy = afterFirst.store.schemes[first.loadedId]
  const remappedSkill = afterFirst.customSkills.find(item => item.id !== 'same-skill')
  const remappedGroup = afterFirst.customGroups.find(item => item.id !== 'same-group')
  check('同名首次复制且依赖各换号一次', first.errors.length === 0 && first.loadedId !== localId &&
    first.remappedSkills === 1 && first.remappedGroups === 1 &&
    copy?.slots?.[0]?.flow?.[0]?.skillId === remappedSkill?.id &&
    remappedGroup?.members[0].skillId === remappedSkill?.id)
  const second = await useSharedSchemeIntoStorage(preset, { storage })
  const afterSecond = await storage.readFullSnapshot()
  check('同名第二次仍选中正确副本且不重复复制', second.errors.length === 0 && second.reusedExisting &&
    second.loadedId === first.loadedId && afterSecond.currentSchemeId === first.loadedId &&
    Object.keys(afterSecond.store.schemes).length === 2)
  check('本机原件和预设副本的次数仍分别为 7 和 1',
    afterSecond.store.schemes[localId]?.slots?.[0]?.flow?.[0]?.count === 7 &&
    afterSecond.store.schemes[first.loadedId]?.slots?.[0]?.flow?.[0]?.count === 1)
  check('重复使用一次事务恢复副本草稿内容',
    afterSecond.draft.loadedSchemeId === first.loadedId && afterSecond.draftRevision === afterFirst.draftRevision + 1 &&
    JSON.stringify({ ...afterSecond.draft, savedAt: 0 }) === JSON.stringify({ ...afterFirst.draft, savedAt: 0 }))
  if (copy && remappedSkill && remappedGroup) {
    await storage.overwriteSchemeV4({
      schemeId: copy.id, expectedSchemeRevision: (await storage.readScheme(copy.id)).revision,
      entry: { ...copy, slots: slots(9, remappedSkill.id, remappedGroup.id) },
    })
    const reloaded = await useSharedSchemeIntoStorage(preset, { storage })
    const afterEdit = await storage.readFullSnapshot()
    check('副本已改时不凭预设标记误复用', reloaded.errors.length === 0 && !reloaded.reusedExisting &&
      reloaded.loadedId !== first.loadedId && reloaded.loadedId !== localId &&
      afterEdit.currentSchemeId === reloaded.loadedId &&
      afterEdit.store.schemes[first.loadedId]?.slots?.[0]?.flow?.[0]?.count === 9 &&
      afterEdit.store.schemes[reloaded.loadedId]?.slots?.[0]?.flow?.[0]?.count === 1)
  }
}

console.log('')
{
  for (const extraMods of [{ dmgBonus: 12 }, { baseMult: { toString: null } }]) {
    const slots = [{ prepared: [{ id: 'prep', skillId: 'fixture-custom', skillSource: 'custom', extraMods }],
      flow: [{ id: 'f', preparedId: 'prep', count: 2 }] }]
    const isolated = convertV6Entry({ slots }).flowVariants.variants[0]
    check('旧版非零或损坏 extraMods 隔离并保留原文', isolated.kind === 'isolated' &&
      isDeepStrictEqual(JSON.parse(isolated.rawJson).slots, slots))
  }
  const prepared = [{ id: 'prep', skillId: 'fixture-custom', skillSource: 'custom' }]
  const flow = [{ id: 'f', skillId: 'fixture-custom', skillSource: 'custom', count: 2 }]
  const a = { id: 'A', name: '健康 A', kind: 'editable', slots: [{ flow }] }
  const b = { id: 'B', name: '损坏 B', kind: 'editable', slots: [{
    flow: [{ ...flow[0], count: { toString: null } }],
  }] }
  const c = { ...a, id: 'C', name: '健康 C' }
  for (const mode of ['merge','replace']) {
    const storage=makeStorage()
    const modern={ ...scheme('多流程'),flowVariants:{activeId:'A',variants:[a,b,c]} }
    delete modern.slots
    const file=pack({schemes:{[modern.id]:modern},customSkills:[skill(prepared[0].skillId)]})
    const report=await importDamageCalcHistoryIntoStorage(file,{mode,storage})
    check(mode+'：保留正常套、仅隔离坏套',report.added===1 && report.isolatedFlowWarnings?.length===1,JSON.stringify(report))
    const reopened=await storage.readFullSnapshot()
    const archived=Object.values(reopened.store.schemes)[0]?.flowVariants?.variants[1]
    check(mode+'：可取坏套原文',archived?.kind==='isolated' && isDeepStrictEqual(JSON.parse(archived.rawJson),b))
    storage.close()
  }
}

for (const pending of [false, true]) {
  const storage = makeStorage()
  await seed(storage, { customSkills: [skill('A', { baseMult: 777 }), skill('B')] })
  const effect = { id: 'fx', kind: 'fixed', stat: 'atkFlat', value: 120,
    skillTargets: ['A', 'B'].map(skillId => ({ kind: 'skill', skillId })),
    ...(pending ? { skillTargetsPendingReview: true } : {}) }
  const entry = scheme('混合', {
    preparation: [[{ id: 'p', skillId: 'A', skillSource: 'custom' }]],
    slots: [{ flow: [{ id: 'r', skillId: 'A', skillSource: 'custom', count: 1 }] }],
    panelState: { extraGains: [{ id: 'gain', name: '混合', applySlot: 'team', sourceSlot: 0, effects: [effect] }] },
  })
  const file = pack({ schemes: { 's:/混合': entry }, customSkills: [skill('A', { baseMult: 300 })] })
  const report = await importDamageCalcHistoryIntoStorage(file, { mode: 'merge', storage })
  check('混合包可用', !report.errors.length, JSON.stringify(report))
  storage.close()
  const snapshot = await storage.readFullSnapshot()
  const stored = byPath(snapshot, 's:/混合')
  const id = snapshot.customSkills.find(s => s.baseMult === 300)?.id
  const targets = s => s.panelState.extraGains[0].effects[0]
  check('准备与流程同时换号', id && id !== 'A' && stored?.slots[0].flow[0].skillId === id &&
    stored.preparation[0][0].skillId === id, JSON.stringify(stored))
  const expected = pending ? 'A' : id
  const matches = (e, first) => e.skillTargetsPendingReview && e.skillTargets[0].skillId === first && e.skillTargets[1].skillId === 'B'
  check('混合目标仅换已确认项 pending=' + pending, matches(targets(stored), expected), JSON.stringify(targets(stored)))
  const again = await exportDamageCalcHistoryFromStorage({ storage })
  if (!pending) {
    const conflict = makeStorage()
    await seed(conflict, { customSkills: [skill('A', { baseMult: 777 })] })
    const mixed = JSON.parse(file)
    const original = mixed.schemes['s:/混合']
    targets(original).skillTargets[1].skillId = id
    for (const count of [1, 0]) {
      const added = await importDamageCalcHistoryIntoStorage(JSON.stringify(mixed), { storage: conflict, mode: 'merge' })
      const saved = byPath(await conflict.readFullSnapshot(), 's:/混合')
      const [first, second] = targets(saved).skillTargets
      check('新号不能占用未绑定的目标号', added.added === count && first.skillId !== id && second.skillId === id)
    }
    targets(original).skillTargetsPendingReview = 'true'
    const before = await conflict.readFullSnapshot()
    const invalid = await importDamageCalcHistoryIntoStorage(JSON.stringify(mixed), { storage: conflict, mode: 'merge' })
    check('非布尔待补不能在导入后意外生效', invalid.errors.length && isDeepStrictEqual(before, await conflict.readFullSnapshot()))
    conflict.close()
    const shared = makeStorage()
    await seed(shared, { customSkills: [skill('A', { baseMult: 777 }), skill('B')] })
    const use = await useSharedSchemeIntoStorage({ version: 7, id: 'shared-mixed', name: entry.name,
      folder: '', payload: entry, dependencies: { customSkills: JSON.parse(file).customSkills, skillGroups: [] } }, { storage: shared })
    const used = await shared.readFullSnapshot()
    check('共用方案与文件合并一致', use.loadedId && isDeepStrictEqual(targets(used.store.schemes[use.loadedId]), targets(stored)))
    shared.close()
    const tampered = structuredClone(stored)
    targets(tampered).pendingCustomSkillRefs[0].skillId = 'outside'
    const bad = await importDamageCalcHistoryIntoStorage(pack({ schemes: { bad: tampered }, customSkills: snapshot.customSkills }),
      { storage, mode: 'replace' })
    check('越界的待补记录不会替换本机方案', bad.errors.length && isDeepStrictEqual(snapshot, await storage.readFullSnapshot()))
    const stale = structuredClone(stored)
    const oldClient = await importDamageCalcHistoryIntoStorage(pack({ schemes: { stale },
      customSkills: [skill(id, { baseMult: 999 })] }), { storage, mode: 'merge' })
    const after = Object.values((await storage.readFullSnapshot()).store.schemes).find(e => e.id !== stored.id)
    check('旧端只换了定义，残留目标不能跟着冒用者换号', !oldClient.errors.length && after &&
      matches(targets(after), id) && !targets(after).pendingCustomSkillRefs)
  }
  const destination = makeStorage()
  await seed(destination, { customSkills: [skill(id, { baseMult: 999 }), skill('A', { baseMult: 999 })] })
  for (let i = 0; i < 2; i++) {
    const retry = await importDamageCalcHistoryIntoStorage(again, { mode: 'merge', storage: destination })
    check('再导入可重复', retry.added === 1 - i, JSON.stringify(retry))
    const result = await destination.readFullSnapshot()
    const next = result.customSkills.find(s => s.baseMult === 300)?.id
    check('重开再碰撞，禁止冒用同号目标', next && next !== id && matches(targets(byPath(result, 's:/混合')), pending ? 'A' : next))
  }
  destination.close()
  storage.close()
}

console.log(`结果：${passed} 通过 / ${failed} 失败`)
if (failed > 0) process.exitCode = 1
