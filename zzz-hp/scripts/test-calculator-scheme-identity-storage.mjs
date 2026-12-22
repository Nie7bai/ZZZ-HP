/**
 * 单元二专项：本机方案稳定身份与 v3 → v4 身份升级核心
 *
 * 覆盖：
 * 1. 本机随机 ID、确定性旧路径映射、纯转换计划（正常 / 损坏 / 歧义 / 缺失 / 空值）；
 * 2. fake-indexeddb 合成 v3 库上的原子升级（正文、列表、草稿来源、默认项、隔离证据）；
 * 3. 注入失败后旧库原样保留，解除故障后可重试；
 * 4. 按主键只新增的碰撞保护（不转成覆盖）。
 *
 * 只读合成夹具，不触碰真实数据库与个人存档。
 * 运行：npx vite-node scripts/test-calculator-scheme-identity-storage.mjs
 */
import { IDBFactory } from 'fake-indexeddb'

const {
  CALCULATOR_SCHEME_IDENTITY_VERSION,
  META_SCHEME_IDENTITY,
  SchemeIdentityUpgradeError,
  addSchemeRecordIfAbsent,
  applyCalculatorSchemeIdentityUpgrade,
  buildCalculatorSchemeIdentityPlan,
  buildLegacySchemeIdentityMap,
  createLocalSchemeIdentityId,
  deterministicSchemeIdentityId,
  insertNewSchemeWithIdentity,
  isLocalSchemeIdentityId,
  legacySchemePathFromKey,
  legacySchemePathKey,
  validateCalculatorSchemeIdentityPlan,
} = await import('../src/utils/calculatorSchemeIdentityMigration.ts')
const { schemeKey } = await import('../src/utils/damageCalcHistory.ts')

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const teamSlot = (agentId) => ({
  agentId,
  rank: 0,
  wengineId: `w-${agentId}`,
  wengineRefine: 1,
  twoPieceDriveDiscId: '',
  fourPieceDriveDiscId: '',
})

function entry({ name, folder = '', body, savedAt = 1000, order = 0, origin, sharedPresetId }) {
  return {
    id: schemeKey(folder, name),
    name,
    savedAt,
    teamSlots: [teamSlot('a')],
    activeSlot: 0,
    selectedBangbooId: 'none',
    bangbooRefine: 1,
    panelCalcMode: 'optimal',
    panelState: { externalPanel: {}, enemyInput: { bossName: body } },
    slots: [{ prepared: [], flow: [{ id: 'f1' }] }],
    folder,
    order,
    ...(origin ? { origin } : {}),
    ...(sharedPresetId ? { sharedPresetId } : {}),
  }
}

{
  const old = entry({ name: '旧空位', body: 'legacy-null-slot' })
  old.teamSlots = [null, teamSlot('a')]
  const plan = buildCalculatorSchemeIdentityPlan({ schemeRecords: [{ id: old.id, revision: 1, entry: old }] })
  const converted = plan.convertedSchemes[0]?.record.entry
  check('v3 升级保留历史空角色位，后续角色不向前挪', converted?.teamSlots[0]?.agentId === '' &&
    converted.teamSlots[1]?.agentId === 'a' && plan.quarantinedRecords.length === 0 && old.teamSlots[0] === null)
}

const STORE_SCHEMA = {
  schemes: 'id',
  schemeList: 'id',
  schemeQuarantine: 'id',
  schemeQuarantineList: 'id',
  directories: 'path',
  draft: 'part',
  meta: 'key',
  customSkills: 'id',
  customGroups: 'id',
}

let dbSeq = 0
function openV3Database(factory) {
  const name = `zzz-hp-scheme-identity-storage-${++dbSeq}`
  return new Promise((resolve, reject) => {
    const request = factory.open(name, 3)
    request.onupgradeneeded = () => {
      const db = request.result
      for (const [storeName, keyPath] of Object.entries(STORE_SCHEMA)) {
        db.createObjectStore(storeName, { keyPath })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('aborted'))
  })
}

async function seedStores(db, seeds) {
  const tx = db.transaction(Object.keys(seeds), 'readwrite')
  for (const [storeName, records] of Object.entries(seeds)) {
    for (const record of records) tx.objectStore(storeName).put(record)
  }
  await transactionDone(tx)
}

function readAll(db, storeName) {
  const tx = db.transaction([storeName], 'readonly')
  return new Promise((resolve, reject) => {
    const request = tx.objectStore(storeName).getAll()
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
const DEEP_FOLDER = '/队/深'
const idA = schemeKey(DEEP_FOLDER, '方案A')
const idC = schemeKey('', '方案C')
const idJia = schemeKey('', '甲')
const idYi = schemeKey('', '乙')
const idSamePath = schemeKey('', '同名')
const idAlias = 'legacy:alias'
const idDamaged = schemeKey('', '坏方案')

const healthyRecords = [
  { id: idA, revision: 3, entry: entry({ name: '方案A', folder: DEEP_FOLDER, body: 'A-original', savedAt: 1000, order: 2, origin: 'preset', sharedPresetId: 'schv1-abc' }) },
  { id: idC, revision: 5, entry: entry({ name: '方案C', folder: '', body: 'C-original', savedAt: 2000, order: 0 }) },
  { id: idJia, revision: 1, entry: entry({ name: '甲', folder: '', body: 'same-content', savedAt: 1500, order: 1 }) },
  { id: idYi, revision: 1, entry: entry({ name: '乙', folder: '', body: 'same-content', savedAt: 1500, order: 2 }) },
  { id: idSamePath, revision: 4, entry: entry({ name: '同名', folder: '', body: 'same-path-one', savedAt: 1600, order: 3 }) },
  {
    id: idAlias,
    revision: 2,
    entry: entry({ name: '同名', folder: '', body: 'same-path-two', savedAt: 1700, order: 4 }),
  },
]

const damagedRecord = {
  id: idDamaged,
  revision: 1,
  entry: { id: idDamaged, name: '坏方案', savedAt: 3000, folder: '' },
}

const draftBodyRecord = {
  part: 'body',
  body: { loadedSchemeId: idA, teamSlots: [teamSlot('a')], activeSlot: 1 },
}
const draftSlotsRecord = {
  part: 'slots',
  present: true,
  slots: [{ prepared: [{ id: 'p-1', skillId: 'skill-1' }], flow: [{ id: 'f-flow' }] }],
}
const draftMetaRecord = { part: 'meta', savedAt: 555, revision: 7 }

const existingQuarantineRecord = {
  id: 'oldq1',
  sourceKey: 'legacy-import',
  source: 'storage',
  name: '旧隔离',
  reason: 'invalid-record',
  raw: { id: 'legacy-import' },
  dependencies: { referencedSkillIds: [], referencedGroupIds: [], customSkills: [], skillGroups: [] },
}

function buildSeeds() {
  return {
    schemes: [...healthyRecords, damagedRecord],
    schemeList: [
      { id: idA, name: '方案A', folder: DEEP_FOLDER, order: 2, savedAt: 1000, teamSlots: [teamSlot('a')], stats: { charN: 1, skillN: 0 }, revision: 3 },
      { id: idC, name: '方案C', folder: '', order: 0, savedAt: 2000, teamSlots: [teamSlot('a')], stats: { charN: 1, skillN: 0 }, revision: 5 },
      { id: idDamaged, name: '坏方案', folder: '', order: 0, savedAt: 3000, teamSlots: [], stats: { charN: 0, skillN: 0 }, revision: 1 },
    ],
    schemeQuarantine: [existingQuarantineRecord],
    schemeQuarantineList: [existingQuarantineRecord],
    directories: [
      { path: '', createdAt: 0, order: 0, revision: 2 },
      { path: DEEP_FOLDER, createdAt: 900, order: 0, revision: 2 },
    ],
    draft: [draftBodyRecord, draftSlotsRecord, draftMetaRecord],
    meta: [
      { key: 'storeRevision', value: 9 },
      { key: 'customCatalogRevision', value: 2 },
      { key: 'currentSchemeId', value: idC },
      { key: 'migration', completed: true, completedAt: 1 },
    ],
    customSkills: [],
    customGroups: [],
  }
}
console.log('[1] 本机随机 ID 与确定性旧路径映射')
{
  const ids = Array.from({ length: 200 }, () => createLocalSchemeIdentityId())
  check('随机 ID 全部符合 UUID v4 形状', ids.every(isLocalSchemeIdentityId), `sample=${ids[0]}`)
  check('随机 ID 200 个互不重复', new Set(ids).size === ids.length)
  check('随机 ID 不由目录名生成', !ids.some((id) => id.includes('方案') || id.includes('s:') || id.includes('/')))

  const same = deterministicSchemeIdentityId(idA)
  check('同一旧键重复映射得到同一 ID', same === deterministicSchemeIdentityId(idA))
  check('不同旧键映射到不同 ID', same !== deterministicSchemeIdentityId(idC))
  check('映射结果是合规本机 ID', isLocalSchemeIdentityId(same))
  check('映射结果不再是旧路径键', !same.includes('s:') && same !== idA)

  const forward = buildLegacySchemeIdentityMap([idA, idC, idJia])
  const backward = buildLegacySchemeIdentityMap([idJia, idC, idA])
  check('映射与输入顺序无关', JSON.stringify(forward) === JSON.stringify(backward))
  check('映射覆盖全部输入', Object.keys(forward).length === 3 && forward[idA] && forward[idC] && forward[idJia])
  check('映射值互不重复', new Set(Object.values(forward)).size === 3)
  check('路径键口径与 schemeKey 一致', legacySchemePathKey(DEEP_FOLDER, '方案A') === idA
    && legacySchemePathFromKey(idA) === `${DEEP_FOLDER}/方案A`)
}

console.log('\n[2] 纯转换计划：正常、损坏、重复位置、歧义、缺失与空值')
{
  const plan = buildCalculatorSchemeIdentityPlan({
    schemeRecords: buildSeeds().schemes,
    draftBody: draftBodyRecord,
    currentSchemeId: idC,
  })
  check('健康方案全部转换、损坏件不进入转换', plan.convertedSchemes.length === healthyRecords.length,
    `converted=${plan.convertedSchemes.length}`)
  check('计划自检通过', (() => { try { validateCalculatorSchemeIdentityPlan(plan); return true } catch { return false } })())

  const convertedA = plan.convertedSchemes.find((item) => item.legacyId === idA)
  check('改名容器与正文搬运用同一新 ID', convertedA?.record.id === convertedA?.record.entry.id
    && isLocalSchemeIdentityId(convertedA?.record.id))
  check('正文内容逐字段保留（标记 / 目录 / 排序 / 时间 / 来源）',
    convertedA?.record.entry.panelState.enemyInput.bossName === 'A-original'
    && convertedA.record.entry.folder === DEEP_FOLDER
    && convertedA.record.entry.order === 2
    && convertedA.record.entry.savedAt === 1000
    && convertedA.record.entry.origin === 'preset'
    && convertedA.record.entry.sharedPresetId === 'schv1-abc'
    && convertedA.record.revision === 3)
  check('列表投影随新 ID 重建且字段一致',
    convertedA?.listEntry.id === convertedA?.record.id
    && convertedA.listEntry.name === '方案A'
    && convertedA.listEntry.folder === DEEP_FOLDER
    && convertedA.listEntry.order === 2
    && convertedA.listEntry.savedAt === 1000)
  check('两份同内容方案仍是两份且 ID 不同',
    plan.convertedSchemes.some((item) => item.legacyId === idJia)
    && plan.convertedSchemes.some((item) => item.legacyId === idYi)
    && plan.identityByLegacyId[idJia] !== plan.identityByLegacyId[idYi])

  check('损坏记录原样隔离', plan.quarantinedRecords.length === 1
    && plan.quarantinedRecords[0].sourceKey === idDamaged
    && plan.quarantinedRecords[0].source === 'storage'
    && plan.quarantinedRecords[0].reason === 'invalid-record'
    && plan.quarantinedRecords[0].raw.entry.name === '坏方案')

  check('同一位置两份健康正文都保留并报冲突', plan.pathConflicts.length === 1
    && plan.pathConflicts[0].legacyIds.length === 2
    && plan.pathConflicts[0].legacyPathKey === idSamePath
    && plan.convertedSchemes.filter((item) => item.record.entry.name === '同名').length === 2)
  check('记录主键与正文 id 不一致的旧条目只留证据、不丢数据',
    plan.idMismatchLegacyIds.includes(idAlias)
    && plan.convertedSchemes.some((item) => item.legacyId === idAlias))

  check('草稿来源按同一映射改写', plan.draftSourceChange?.status === 'remapped'
    && plan.draftSourceChange.to === plan.identityByLegacyId[idA]
    && plan.draftBody?.body.loadedSchemeId === plan.identityByLegacyId[idA])
  check('草稿其他字段原样保留', plan.draftBody?.body.activeSlot === 1
    && Array.isArray(plan.draftBody?.body.teamSlots))
  check('默认打开项按同一映射改写', plan.currentSchemeIdChange?.status === 'remapped'
    && plan.currentSchemeIdChange.to === plan.identityByLegacyId[idC])
}

function planFor(draftLoadedSchemeId, currentSchemeId = null) {
  return buildCalculatorSchemeIdentityPlan({
    schemeRecords: buildSeeds().schemes,
    draftBody: draftLoadedSchemeId === undefined ? null
      : { part: 'body', body: { loadedSchemeId: draftLoadedSchemeId, activeSlot: 0 } },
    currentSchemeId,
  })
}

{
  const ambiguous = planFor('同名')
  check('歧义旧来源不猜：解除关联并留证据', ambiguous.draftSourceChange?.status === 'unlinked-ambiguous'
    && ambiguous.draftSourceChange.to === null
    && ambiguous.draftBody?.body.loadedSchemeId === '')
  const missing = planFor('s:/已被删除')
  check('缺失旧来源解除关联并留证据', missing.draftSourceChange?.status === 'unlinked-missing'
    && missing.draftBody?.body.loadedSchemeId === '')
  const empty = planFor('')
  check('显式空来源保持空', empty.draftSourceChange === null && empty.draftBody === null)
  const absent = planFor(undefined, 's:/已被删除')
  check('草稿没有来源字段时不写草稿主体', absent.draftBody === null && absent.draftSourceChange === null)
  check('缺失的默认项写为 null', absent.currentSchemeIdChange?.status === 'unlinked-missing'
    && absent.currentSchemeIdChange.to === null)
  const unselected = planFor(undefined, null)
  check('未选择默认项不产生变更', unselected.currentSchemeIdChange === null)
}
console.log('\n[3] fake-indexeddb 合成 v3 库上的原子身份升级')
{
  const factory = new IDBFactory()
  const db = await openV3Database(factory)
  await seedStores(db, buildSeeds())
  const result = await applyCalculatorSchemeIdentityUpgrade(db, { now: () => 424242 })

  check('升级返回已完成', result.migrated === true && result.alreadyUpgraded === false
    && result.schemeCount === healthyRecords.length && result.upgradedAt === 424242)
  const schemes = await readAll(db, 'schemes')
  check('方案主键全部换成本机随机 ID', schemes.length === healthyRecords.length
    && schemes.every((record) => isLocalSchemeIdentityId(record.id)))
  check('记录里不再残留旧路径键', schemes.every((record) => !record.id.includes('s:'))
    && schemes.every((record) => record.entry.id === record.id))

  const markerOf = (name) => schemes.find((record) => record.entry.name === name)?.entry.panelState?.enemyInput?.bossName
  check('正文身份替换而内容不变', markerOf('方案A') === 'A-original' && markerOf('方案C') === 'C-original'
    && markerOf('甲') === 'same-content' && markerOf('乙') === 'same-content')
  const convertedA = schemes.find((record) => record.entry.name === '方案A')
  check('正文容器字段与依赖原样保留', convertedA.entry.folder === DEEP_FOLDER
    && convertedA.entry.order === 2 && convertedA.entry.savedAt === 1000
    && convertedA.entry.origin === 'preset' && convertedA.entry.sharedPresetId === 'schv1-abc'
    && convertedA.revision === 3)
  check('两份同内容方案都保留、ID 互不相同',
    schemes.filter((record) => record.entry.panelState.enemyInput.bossName === 'same-content').length === 2)

  const listRecords = await readAll(db, 'schemeList')
  check('列表投影按新主键重建且条数与正文一致', listRecords.length === schemes.length
    && listRecords.every((item) => schemes.some((record) => record.id === item.id))
    && listRecords.every((item) => isLocalSchemeIdentityId(item.id)))
  const listA = listRecords.find((item) => item.name === '方案A')
  check('列表投影字段跟随正文', listA.folder === DEEP_FOLDER && listA.order === 2 && listA.savedAt === 1000)

  const quarantined = await readAll(db, 'schemeQuarantine')
  const damagedQuarantined = quarantined.find((item) => item.sourceKey === idDamaged)
  check('损坏方案进入隔离且保留原件', Boolean(damagedQuarantined)
    && damagedQuarantined.raw.entry.name === '坏方案'
    && !schemes.some((record) => record.entry.name === '坏方案'))
  check('既有隔离记录原样保留', quarantined.some((item) => item.id === 'oldq1' && item.raw.id === 'legacy-import'))
  const quarantineList = await readAll(db, 'schemeQuarantineList')
  check('隔离摘要与隔离原件成对写入', quarantineList.some((item) => item.id === damagedQuarantined?.id)
    && quarantineList.some((item) => item.id === 'oldq1'))

  const draftRecords = await readAll(db, 'draft')
  const body = draftRecords.find((item) => item.part === 'body')
  const slots = draftRecords.find((item) => item.part === 'slots')
  const metaDraft = draftRecords.find((item) => item.part === 'meta')
  check('草稿来源换成新身份', isLocalSchemeIdentityId(body?.body.loadedSchemeId))
  check('草稿其他字段与分片原样保留', body.body.activeSlot === 1
    && JSON.stringify(slots.slots) === JSON.stringify(draftSlotsRecord.slots)
    && slots.present === true
    && metaDraft.savedAt === 555 && metaDraft.revision === 7)

  const meta = await readAll(db, 'meta')
  const identityMeta = meta.find((item) => item.key === META_SCHEME_IDENTITY)
  check('升级结果登记在 meta 且不改数据库操作版本', identityMeta?.version === CALCULATOR_SCHEME_IDENTITY_VERSION
    && identityMeta.legacySchemeCount === healthyRecords.length
    && meta.find((item) => item.key === 'storeRevision')?.value === 9
    && meta.find((item) => item.key === 'migration')?.completed === true)
  const current = meta.find((item) => item.key === 'currentSchemeId')
  check('默认打开项指向新身份', current.value === schemes.find((record) => record.entry.name === '方案C')?.id)

  const second = await applyCalculatorSchemeIdentityUpgrade(db)
  const schemesAfter = await readAll(db, 'schemes')
  check('已完成库重复升级只读、不再转换', second.alreadyUpgraded === true && second.migrated === false
    && JSON.stringify(schemesAfter.map((record) => record.id)) === JSON.stringify(schemes.map((record) => record.id)))
  db.close()
}

console.log('\n[4] 注入失败时旧库完整保留，解除故障后可重试')
{
  const factory = new IDBFactory()
  const db = await openV3Database(factory)
  await seedStores(db, buildSeeds())
  let caught = null
  try {
    await applyCalculatorSchemeIdentityUpgrade(db, {
      beforeCommit: () => { throw new Error('注入的提交前故障') },
    })
  } catch (error) {
    caught = error
  }
  check('失败以 SchemeIdentityUpgradeError 报出', caught instanceof SchemeIdentityUpgradeError,
    caught?.message ?? '未抛错')

  const schemes = await readAll(db, 'schemes')
  const draftRecords = await readAll(db, 'draft')
  const meta = await readAll(db, 'meta')
  const quarantine = await readAll(db, 'schemeQuarantine')
  check('原方案键与正文完整保留', schemes.length === healthyRecords.length + 1
    && schemes.some((record) => record.id === idA)
    && schemes.some((record) => record.id === idDamaged))
  check('草稿来源未被改写', draftRecords.find((item) => item.part === 'body')?.body.loadedSchemeId === idA
    && draftRecords.find((item) => item.part === 'meta')?.revision === 7)
  check('默认项与隔离记录未变', meta.find((item) => item.key === 'currentSchemeId')?.value === idC
    && meta.every((item) => item.key !== META_SCHEME_IDENTITY)
    && quarantine.length === 1)

  const retry = await applyCalculatorSchemeIdentityUpgrade(db)
  check('故障解除后重试只完成一次转换', retry.migrated === true
    && (await readAll(db, 'schemes')).every((record) => isLocalSchemeIdentityId(record.id)))
  db.close()
}
console.log('\n[5] 按主键只新增：冲突返回 exists 或重新分配 ID，绝不覆盖')
{
  const factory = new IDBFactory()
  const db = await openV3Database(factory)
  const original = { id: 's:/既有', revision: 1, entry: entry({ name: '既有', body: 'original' }) }
  await seedStores(db, { schemes: [original] })

  const tx = db.transaction(['schemes'], 'readwrite')
  const done = transactionDone(tx)
  const store = tx.objectStore('schemes')
  const collide = await addSchemeRecordIfAbsent(store, {
    id: 's:/既有',
    revision: 9,
    entry: entry({ name: '既有', body: 'overwrite-attempt' }),
  })
  await done
  check('同主键 add 返回 exists', collide === 'exists')
  const afterCollide = (await readAll(db, 'schemes')).find((record) => record.id === 's:/既有')
  check('既有记录未被覆盖', afterCollide.entry.panelState.enemyInput.bossName === 'original'
    && afterCollide.revision === 1)

  const existingId = '11111111-1111-4111-8111-111111111111'
  const freshId = '22222222-2222-4222-8222-222222222222'
  await seedStores(db, { schemes: [{ id: existingId, revision: 1, entry: entry({ name: '占位', body: 'occupied' }) }] })
  const sequence = [existingId, existingId, freshId]
  const tx2 = db.transaction(['schemes'], 'readwrite')
  const done2 = transactionDone(tx2)
  const created = await insertNewSchemeWithIdentity(
    tx2.objectStore('schemes'),
    entry({ name: '新建', body: 'new-body' }),
    { generateId: () => sequence.shift() },
  )
  await done2
  check('冲突后重新分配 ID 再新增', created.id === freshId && created.entry.id === freshId,
    `id=${created.id}`)
  const stored = (await readAll(db, 'schemes')).find((record) => record.id === existingId)
  check('冲突重试不覆盖占位记录', stored.entry.panelState.enemyInput.bossName === 'occupied')

  const tx3 = db.transaction(['schemes'], 'readwrite')
  const done3 = transactionDone(tx3)
  let exhausted = null
  try {
    await insertNewSchemeWithIdentity(
      tx3.objectStore('schemes'),
      entry({ name: '永不成功', body: 'never' }),
      { generateId: () => existingId, maxAttempts: 2 },
    )
  } catch (error) {
    exhausted = error
  }
  await done3
  check('连续冲突达到上限后报错且不写入', exhausted instanceof SchemeIdentityUpgradeError
    && !(await readAll(db, 'schemes')).some((record) => record.entry.name === '永不成功'))
  db.close()
}

for (const [from, to, explicit] of [['ellen', 'yixuan'], ['yixuan', 'ellen'], ['ellen', 'yixuan', true]]) {
  const factory = new IDBFactory()
  const old = await openV3Database(factory)
  const databaseName = old.name
  const id = 's:/A'
  const slot = { prepared: [{ id: 'p', skillId: 'p1', skillSource: 'custom' }],
    flow: [{ id: 'r', ownerAgentId: from, preparedId: 'p', count: 1 }] }
  await seedStores(old, {
    schemes: [{ id, revision: 1, entry: { ...entry({ name: 'A' }), id, teamSlots: [teamSlot(from)], slots: [slot] } }],
    customSkills: [{ id: 'p1', agentId: '', damageType: 'direct', name: '公共', source: 'custom' }],
    directories: [{ path: '', createdAt: 0, order: 0, revision: 1 }],
    draft: [{ part: 'body', body: { loadedSchemeId: id, teamSlots: [teamSlot(to)] } }, draftMetaRecord,
      ...(explicit ? [{ part: 'slots', present: true, slots: [] }] : [])],
    meta: [{ key: 'currentSchemeId', value: id }, { key: 'migration', completed: true, completedAt: 1 }],
  })
  old.close()
  const { createCalculatorStorage } = await import('../src/utils/calculatorStorage.ts')
  for (const phase of ['升级', '重开']) {
    const storage = createCalculatorStorage({ factory, databaseName })
    const { scheme, draft } = await storage.readRestoreSnapshot()
    check(phase + '草稿使用自身持有者 ' + from + '→' + to + (explicit ? '显式清空' : '继承'),
      scheme && (scheme.flowVariants?.variants[0]?.kind === 'isolated') === (from === 'yixuan') &&
      (explicit ? draft.slots?.length === 0 : to === 'yixuan'
        ? draft.flowVariants?.variants[0]?.reason?.includes('跨持有者公式冲突')
        : draft.slots?.[0]?.flow[0]?.count === 1))
    storage.close()
  }
}

{
  const factory = new IDBFactory()
  const old = await openV3Database(factory)
  const databaseName = old.name
  const id = 's:/A'
  const slot = { prepared: [{ id: 'p', skillGroupId: ' g ' }],
    flow: [{ id: 'r', preparedId: 'p', count: 1 }] }
  await seedStores(old, {
    schemes: [{ id, revision: 1, entry: { ...entry({ name: 'A' }), id, teamSlots: [teamSlot('yixuan')], slots: [slot] } }],
    customSkills: [{ id: 'pub', agentId: '', damageType: 'direct', name: '公共', source: 'custom' },
      { id: ' unknown ', agentId: 'missing-agent', damageType: 'direct', name: '缺少所属角色', source: 'custom' }],
    customGroups: [{ id: 'g', name: '旧组', members: [{ skillId: ' pub ', order: 0, count: 1 }] }],
    directories: [{ path: '', createdAt: 0, order: 0, revision: 1 }],
    meta: [{ key: 'currentSchemeId', value: id }, { key: 'migration', completed: true, completedAt: 1 }],
  })
  old.close()
  const { createCalculatorStorage } = await import('../src/utils/calculatorStorage.ts')
  for (const phase of ['升级', '重开']) {
    const storage = createCalculatorStorage({ factory, databaseName })
    const state = await storage.readRestoreSnapshot()
    const isolated = state.scheme?.flowVariants?.variants[0]
    check(phase + '时损坏定义按原主键隔离，不影响其他记录',
      (await storage.readQuarantineRecord('t40: unknown '))?.raw?.id === ' unknown ')
    check(phase + '时组和成员两处空格不能绕过旧组隔离',
      isolated?.kind === 'isolated' && isolated.reason.includes('自行重建')
      && JSON.parse(isolated.rawJson).slots[0].prepared[0].skillGroupId === ' g '
      && (await storage.readFullSnapshot()).customGroups[0].members[0].skillId === 'pub')
    storage.close()
  }
}

for (const reference of ['s:/A', '/A', 's:s:/A']) {
  const factory = new IDBFactory()
  const old = await openV3Database(factory)
  const databaseName = old.name
  const bad = 's:/A'
  const good = 's:s:/A'
  await seedStores(old, {
    schemes: [
      { id: bad, revision: 1, entry: { id: bad, name: 'A', savedAt: 2 } },
      { id: good, revision: 2, entry: { ...entry({ name: 'A' }), id: good } },
    ],
    directories: [{ path: '', createdAt: 0, order: 0, revision: 1 }],
    draft: [{ part: 'body', body: { loadedSchemeId: reference, teamSlots: [teamSlot('b')] } }, draftMetaRecord],
    meta: [{ key: 'currentSchemeId', value: reference }, { key: 'migration', completed: true, completedAt: 1 }],
  })
  old.close()
  const { createCalculatorStorage } = await import('../src/utils/calculatorStorage.ts')
  for (const phase of ['升级', '重开']) {
    const storage = createCalculatorStorage({ factory, databaseName })
    const snapshot = await storage.readRestoreSnapshot()
    const full = await storage.readFullSnapshot()
    const expected = reference === good ? Object.keys(full.store.schemes)[0] : null
    check(phase + '损坏主键及路径别名不能错绑，健康精确主键可用 ' + reference,
      snapshot.currentSchemeId === expected && snapshot.draft?.loadedSchemeId === (expected ?? '')
      && (snapshot.scheme?.id ?? null) === expected && snapshot.draft.teamSlots[0].agentId === 'b'
      && Object.keys(full.store.schemes).length === 1)
    storage.close()
  }
}

console.log(`\n结果：${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
