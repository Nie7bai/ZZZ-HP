import { seedCalculatorStorage } from './_seedCalculatorStorage.mjs'
/**
 * 命名方案与目录的 IndexedDB 数据操作回归（P4B）
 *
 * 覆盖：轻量目录快照与按 ID 读取的读取范围、列表/目录排序与命名语义、
 * 复制/移动/改名/排序/目录树、当前选中项同事务联动、一笔操作整体回滚、
 * 陈旧版本拒绝与明确重试，以及数据层完全不读写旧 localStorage。
 *
 * 运行：node node_modules/vite-node/vite-node scripts/test-damage-calc-catalog.mjs
 */
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'

const legacyAccess = { reads: 0, writes: 0 }
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    get length() {
      legacyAccess.reads += 1
      return 0
    },
    key: () => {
      legacyAccess.reads += 1
      return null
    },
    getItem: () => {
      legacyAccess.reads += 1
      return null
    },
    setItem: () => {
      legacyAccess.writes += 1
    },
    removeItem: () => {
      legacyAccess.writes += 1
    },
  },
})
globalThis.indexedDB = new IDBFactory()

const {
  createCalculatorStorage,
  StorageVersionConflictError,
} = await import('../src/utils/calculatorStorage.ts')
const {
  readCatalogSnapshot,
  readCatalogScheme,
  listCatalogSchemes,
  listCatalogFolders,
  catalogExpectedFromSnapshot,
  nextCatalogCreationName,
  createCatalogFolder,
  createCatalogSchemeV4, overwriteCatalogSchemeV4,
  copyCatalogScheme,
  moveCatalogScheme,
  renameCatalogScheme,
  reorderCatalogScheme,
  reorderCatalogFolder,
  deleteCatalogItems,
  renameCatalogFolder,
  moveCatalogFolder,
  deleteCatalogFolder,
  pasteCatalogItems,
} = await import('../src/utils/damageCalcCatalog.ts')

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

function teamSlot(agentId) {
  return {
    agentId,
    rank: 0,
    wengineId: `w-${agentId}`,
    wengineRefine: 1,
    twoPieceDriveDiscId: '',
    fourPieceDriveDiscId: '',
  }
}
function scheme(id, folder, order, over = {}) {
  const name = id.slice(id.lastIndexOf('/') + 1)
  return {
    id,
    name,
    savedAt: 1000 + order,
    teamSlots: [teamSlot('a'), teamSlot('b')],
    activeSlot: 0,
    selectedBangbooId: 'none',
    bangbooRefine: 1,
    panelCalcMode: 'optimal',
    customSkills: [
      { id: 'skill-a', source: 'custom', name: '招式', damageType: 'normal', agentId: 'a', skillTypes: ['basic'], baseMult: 100, multiplierMode: 'fixed' },
      { id: 'only-gain', source: 'custom', name: '增益目标', damageType: 'normal', agentId: 'a', skillTypes: ['basic'], baseMult: 100, multiplierMode: 'fixed' },
    ],
    panelState: { externalPanel: {}, enemyInput: {}, extraGains: [
      { id: 'gain', effects: [{ id: 'effect', skillTargets: [{ kind: 'skill', skillId: 'only-gain', skillSource: 'custom' }] }] },
    ] },
    slots: [{ flow: [{ id: 'f1', skillId: 'skill-a', skillSource: 'custom', count: 1 }] }],
    folder,
    order,
    ...over,
  }
}

const seedStore = {
  version: 4,
  dirs: {
    '/组A': { createdAt: 10, order: 0 },
    '/组B': { createdAt: 20, order: 1 },
    '/组A/子': { createdAt: 30, order: 0 },
  },
  schemes: {
    's:/根方案': scheme('s:/根方案', '', 0),
    's:/组A/方案一': scheme('s:/组A/方案一', '/组A', 0),
    's:/组A/方案二': scheme('s:/组A/方案二', '/组A', 1),
    's:/组A/子/方案三': scheme('s:/组A/子/方案三', '/组A/子', 0),
  },
}

let dbSeq = 0
async function makeMigratedStorage() {
  const factory = new IDBFactory()
  const databaseName = `zzz-hp-catalog-test-${++dbSeq}`
  const storage = createCalculatorStorage({ factory, databaseName })
  await seedCalculatorStorage(storage, {
    data: { store: seedStore, loadedSchemeId: 's:/组A/方案一' },
  })
  const ids = Object.fromEntries((await storage.readSchemeList()).map(row => [row.name, row.id]))
  return { factory, databaseName, storage, ids }
}

async function observeSchemeReads(run) {
  let count = 0
  const originalGet = IDBObjectStore.prototype.get
  const originalGetAll = IDBObjectStore.prototype.getAll
  IDBObjectStore.prototype.get = function get(key) {
    if (this.name === 'schemes') count += 1
    return originalGet.call(this, key)
  }
  IDBObjectStore.prototype.getAll = function getAll(query) {
    if (this.name === 'schemes') count += 1
    return originalGetAll.call(this, query)
  }
  try {
    return { result: await run(), count }
  } finally {
    IDBObjectStore.prototype.get = originalGet
    IDBObjectStore.prototype.getAll = originalGetAll
  }
}

const snapshotJson = async (storage) => JSON.stringify(await storage.readFullSnapshot())

console.log('[1] 轻量目录快照与按 ID 读取范围')
{
  const { storage, ids } = await makeMigratedStorage()
  const { result: snapshot, count } = await observeSchemeReads(() => readCatalogSnapshot(storage))
  check('目录快照不读取任何方案正文', count === 0)
  check('快照包含全部方案投影', snapshot.schemeList.length === 4)
  check(
    '快照当前方案与版本',
    snapshot.currentSchemeId === ids.方案一 && snapshot.storeRevision > 0,
  )
  check('快照包含目录元数据', snapshot.directories['/组A']?.order === 0)
  const root = snapshot.schemeList.find((item) => item.id === ids.根方案)
  check('列表投影带队伍与统计字段', root?.teamSlots?.length === 2 && root?.stats.charN === 2 && root.stats.skillN === 1)
  check('列表投影不含正文', !('panelState' in root) && !('slots' in root))

  const { result: body, count: bodyReads } = await observeSchemeReads(() =>
    readCatalogScheme(ids.方案一, storage),
  )
  check('按 ID 读取正文只读一条记录', bodyReads === 1)
  check('按 ID 读到的正文完整', !!body?.entry.panelState && Array.isArray(body.entry.slots))

  const entries = await Promise.all(snapshot.schemeList.map(async row => (await readCatalogScheme(row.id, storage)).entry))
  check('仅由增益引用的定义随四份方案各自保存', entries.length === 4 && entries.every(entry => {
    const target = entry.panelState.extraGains[0].effects[0].skillTargets[0]
    return target.skillSource === 'custom' && target.skillId === 'only-gain' && entry.customSkills.some(skill => skill.id === target.skillId)
  }))
  check('四份方案的出招行各自引用本份招式', entries.length === 4 && entries.every(entry => {
    const row = entry.slots[0].flow[0]
    return row.id === 'f1' && row.skillId === 'skill-a' && entry.customSkills.some(skill => skill.id === row.skillId)
  }))
}

console.log('[2] 列表与目录排序语义')
{
  const { storage } = await makeMigratedStorage()
  const before = await readCatalogSnapshot(storage)
  check(
    '同目录方案按 order 升序',
    listCatalogSchemes(before, '/组A').map((item) => item.name).join(',') === '方案一,方案二',
  )
  check(
    '子目录按 order 升序',
    listCatalogFolders(before, '').join(',') === '/组A,/组B',
  )
  const reordered = await reorderCatalogFolder({ storage, path: '/组B', direction: -1 })
  check('目录前后移动成功', reordered.changed)
  const after = await readCatalogSnapshot(storage)
  check('目录顺序已交换', listCatalogFolders(after, '').join(',') === '/组B,/组A')
  const noop = await reorderCatalogFolder({ storage, path: '/组B', direction: -1 })
  check('越界移动不产生提交', !noop.changed && noop.storeRevision === after.storeRevision)
}

console.log('[3] 保存、覆盖、复制与当前项联动')
{
  const { storage, ids } = await makeMigratedStorage()
  const saved = await createCatalogSchemeV4({
    storage, entry: scheme('s:/新方案', '', -1), makeCurrent: true, expectedDraftRevision:(await storage.readVersion()).draftRevision,
  })
  const id = saved.entry.id
  const afterSave = await readCatalogSnapshot(storage)
  check('保存并设为当前方案', id !== 's:/新方案' && afterSave.currentSchemeId === id)
  check('同目录按指定顺序显示', listCatalogSchemes(afterSave, '')[0].id === id)
  const overwritten = await overwriteCatalogSchemeV4({
    storage, schemeId: id, entry: { ...saved.entry, selectedBangbooId: 'boo-x' },
    expectedSchemeRevision: saved.schemeRevision,
  })
  check('同 ID 明确覆盖推进正文版本', overwritten.schemeRevision === saved.schemeRevision + 1)
  const body = await readCatalogScheme(id, storage)
  check('覆盖后正文为最新内容', body?.entry.selectedBangbooId === 'boo-x')

  const copied = await copyCatalogScheme({ storage, path: ids.方案一 })
  check('复制成功', copied.changed)
  const copiedAgain = await copyCatalogScheme({ storage, path: ids.方案一 })
  check('再次复制自动去重命名', copiedAgain.changed)
  const afterCopy = await readCatalogSnapshot(storage)
  const names = listCatalogSchemes(afterCopy, '/组A').map((item) => item.name)
  check('复制命名保持现有规则', names.slice(0, 3).join(',') === '方案一-复制2,方案一-复制,方案一')
  const copyBody = await readCatalogScheme(afterCopy.schemeList.find(row => row.name === '方案一-复制').id, storage)
  check('复制保留正文', !!copyBody?.entry.panelState)
}

console.log('[4] 移动与当前选中项同事务联动')
{
  const { storage, ids } = await makeMigratedStorage()
  const moved = await moveCatalogScheme({
    storage,
    path: ids.方案一,
    targetFolder: '/组B',
  })
  check('移动后保留当前方案', moved.changed && moved.currentSchemeId === ids.方案一)
  const snapshot = await readCatalogSnapshot(storage)
  check('当前选中项与移动同一次提交', snapshot.currentSchemeId === ids.方案一)
  check('原目录不留副本', !listCatalogSchemes(snapshot, '/组A').some(row => row.id === ids.方案一))
  const body = await readCatalogScheme(ids.方案一, storage)
  check('移动保留正文', !!body?.entry.panelState)

  const deleted = await deleteCatalogFolder({ storage, path: '/组B' })
  check('删除包含当前方案的目录', deleted.changed && deleted.currentSchemeId === null)
  check('删除后当前选中项清空', (await readCatalogSnapshot(storage)).currentSchemeId === null)
}

console.log('[5] 目录改名与排序')
{
  const { storage, ids } = await makeMigratedStorage()
  await storage.selectSchemeV4({ schemeId: ids.方案三, expectedSchemeRevision: 1, expectedDraftRevision:(await storage.readVersion()).draftRevision })
  const renamed = await renameCatalogFolder({ storage, path: '/组A/子', name: '子改' })
  check('目录改名并联动当前方案 ID', renamed.changed && renamed.currentSchemeId === ids.方案三)
  const snapshot = await readCatalogSnapshot(storage)
  check('目录树已改名', !!snapshot.directories['/组A/子改'] && !snapshot.directories['/组A/子'])
  const body = await readCatalogScheme(ids.方案三, storage)
  check('改名保留子树方案正文', !!body?.entry.panelState)

  const added = await createCatalogSchemeV4({ storage, entry: scheme('s:/A', '', -1) })
  await createCatalogSchemeV4({ storage, entry: scheme('s:/B', '', -2) })
  const before = await readCatalogSnapshot(storage)
  check('指定靠前顺序的方案先显示', listCatalogSchemes(before, '').slice(0, 2).map((i) => i.name).join(',') === 'B,A')
  const reordered = await reorderCatalogScheme({ storage, path: added.entry.id, direction: 1 })
  check('方案排序交换成功', reordered.changed)
  const after = await readCatalogSnapshot(storage)
  check('方案排序结果', listCatalogSchemes(after, '').slice(0, 3).map((i) => i.name).join(',') === 'B,根方案,A')
}

console.log('[6] 一笔操作失败整体回滚')
{
  const { storage, ids } = await makeMigratedStorage()
  const before = await snapshotJson(storage)
  const originalPut = IDBObjectStore.prototype.put
  let injected = false
  IDBObjectStore.prototype.put = function put(value, key) {
    if (!injected && this.name === 'meta' && value?.key === 'currentSchemeId') {
      injected = true
      throw new Error('injected failure')
    }
    return originalPut.call(this, value, key)
  }
  let error = null
  try {
    await deleteCatalogItems({ storage, targets: [{ kind: 'scheme', id: ids.方案一 }] })
  } catch (caught) {
    error = caught
  } finally {
    IDBObjectStore.prototype.put = originalPut
  }
  check('注入失败被传播', !!error && injected)
  check('失败后整库与当前项原样', (await snapshotJson(storage)) === before)
  check('被删方案仍可读取', (await readCatalogScheme(ids.方案一, storage)) !== null)
}

console.log('[7] 陈旧版本拒绝与明确重试')
{
  const { factory, databaseName, storage, ids } = await makeMigratedStorage()
  const second = createCalculatorStorage({ factory, databaseName })
  const staleSnapshot = await readCatalogSnapshot(storage)
  const schemeId = ids.方案一
  const row = (await storage.readScheme(schemeId)).entry
  const overwrite = (tab, selectedBangbooId, expectedSchemeRevision) => overwriteCatalogSchemeV4({
    storage: tab, schemeId, expectedSchemeRevision, entry: { ...row, selectedBangbooId },
  })
  const seen = staleSnapshot.schemeRevisions[schemeId]
  await overwrite(second, 'other-tab', seen)
  let conflict
  try { await overwrite(storage, 'this-tab', seen) } catch (error) { conflict = error }
  check('陈旧覆盖被版本冲突拒绝', conflict instanceof StorageVersionConflictError)
  const schemeConflict = conflict?.conflicts.find((item) => item.scope === 'scheme')
  check('冲突带现场实际版本', !!schemeConflict && schemeConflict.actual > schemeConflict.expected)

  const retried = await overwrite(storage, 'this-tab', schemeConflict.actual)
  check('用现场版本明确重试成功', retried.schemeRevision === schemeConflict.actual + 1)
  const body = await readCatalogScheme(schemeId, storage)
  check('重试后写入本页编辑', body?.entry.selectedBangbooId === 'this-tab')
}

console.log('[8] 目标目录变化阻止陈旧操作')
{
  const { factory, databaseName, storage, ids } = await makeMigratedStorage()
  const otherTab = createCalculatorStorage({ factory, databaseName })
  const staleSnapshot = await readCatalogSnapshot(storage)
  // 调用方只给原选中方案的版本：命令准备后发生的目标目录竞争须在事务内拒绝
  const staleExpected = catalogExpectedFromSnapshot(staleSnapshot, {
    schemeIds: [ids.方案一],
  })
  const originalCommit = storage.commitSchemeIdentityBatchV4.bind(storage)
  let injected = false
  storage.commitSchemeIdentityBatchV4 = async (input) => {
    if (!injected) {
      injected = true
      await createCatalogSchemeV4({
        storage: otherTab,
        entry: scheme('s:/组B/新方案', '/组B', 0),
      })
    }
    return originalCommit(input)
  }
  let conflict = null
  try {
    await moveCatalogScheme({
      storage,
      path: ids.方案一,
      targetFolder: '/组B',
      expected: staleExpected,
    })
  } catch (caught) {
    conflict = caught
  } finally {
    storage.commitSchemeIdentityBatchV4 = originalCommit
  }
  check('另一标签写入后陈旧移动被拒绝', injected && conflict instanceof StorageVersionConflictError)
  const storeConflict = conflict?.conflicts?.find((item) => item.scope === 'folder')
  check('目标目录版本冲突被发现', !!storeConflict && storeConflict.actual > storeConflict.expected)
  const after = await readCatalogSnapshot(storage)
  check('陈旧操作未移动来源方案', after.schemeList.some((item) => item.id === ids.方案一))
  check('目标目录保留另一标签的新方案', after.schemeList.some((item) => item.name === '新方案' && item.folder === '/组B'))
  check('当前选中项未被陈旧操作更改', after.currentSchemeId === staleSnapshot.currentSchemeId)
  const staleBody = await readCatalogScheme(ids.方案一, storage)
  check('来源方案正文完好', !!staleBody?.entry.panelState && Array.isArray(staleBody.entry.slots))
}

console.log('[10] 整理粘贴在同一变更集一次提交')
{
  const { storage, ids } = await makeMigratedStorage()
  let commits = 0
  const originalCommit = storage.commitSchemeIdentityBatchV4.bind(storage)
  storage.commitSchemeIdentityBatchV4 = async (input) => {
    commits += 1
    return originalCommit(input)
  }
  const result = await pasteCatalogItems({
    storage,
    op: 'copy',
    targets: [ids.方案一, ids.方案二].map(id => ({ kind: 'scheme', id })),
    targetFolder: '/组B',
  })
  storage.commitSchemeIdentityBatchV4 = originalCommit
  check('批量粘贴只提交一次', commits === 1 && result.changed)
  const after = await readCatalogSnapshot(storage)
  const inTarget = after.schemeList.filter((item) => item.folder === '/组B')
  check('复制的方案都进入目标目录', inTarget.length === 2)
  check('源方案仍留在原目录', after.schemeList.some((item) => item.id === ids.方案一))
  const copiedBody = inTarget[0] ? await readCatalogScheme(inTarget[0].id, storage) : null
  check('粘贴保留方案正文', !!copiedBody?.entry.panelState && Array.isArray(copiedBody.entry.slots))
}

console.log('[11] 粘贴的剪切、顺序与循环目录保护')
{
  const { storage } = await makeMigratedStorage()
  const targets = [{ kind: 'folder', path: '/组A' }]
  const before = await snapshotJson(storage)
  let blocked
  try { await pasteCatalogItems({ storage, op: 'cut', targets, targetFolder: '/组A/子' }) }
  catch (error) { blocked = error }
  check('剪切到子目录会拒绝整批', blocked?.reason === 'invalid-location' && await snapshotJson(storage) === before)
  const moved = await pasteCatalogItems({ storage, op: 'cut', targets, targetFolder: '/组B' })
  const after = await readCatalogSnapshot(storage)
  check('目录树整体移动', moved.changed && !!after.directories['/组B/组A/子'] && !after.directories['/组A'])
  const movedScheme = after.schemeList.find((item) => item.name === '方案一')
  check('子树方案随目录移动保留正文', !!movedScheme && !!(await readCatalogScheme(movedScheme.id, storage)))
}

console.log('[12] 新建核对 revision=0 与同 ID 设当前项的显式预期')
{
  const { storage, ids } = await makeMigratedStorage()
  let createConflict = null
  try {
    await createCatalogSchemeV4({
      storage,
      entry: scheme('s:/组A/方案一', '/组A', 0, { selectedBangbooId: 'stale-new-tab' }),
      makeCurrent: true, expectedDraftRevision:(await storage.readVersion()).draftRevision,
    })
  } catch (caught) {
    createConflict = caught
  }
  check(
    '新建遇到同位置不可转为覆盖', createConflict?.reason === 'location-conflict',
  )
  const body = await readCatalogScheme(ids.方案一, storage)
  check('同名方案未被陈旧新建覆盖', body?.entry.selectedBangbooId !== 'stale-new-tab')

  const identity = createCalculatorStorage({
    factory: new IDBFactory(), databaseName: 'catalog-current-v4',
  })
  const created = await identity.createSchemeV4({ entry: scheme('', '', 0, { name: '当前' }), makeCurrent: true, expectedDraftRevision:0 })
  const id = created.entry.id
  const oldDraft = await identity.readWorkingDraft()
  let sameIdConflict = null
  try {
    await identity.selectSchemeV4({ schemeId: id, expectedSchemeRevision: created.schemeRevision + 1, expectedDraftRevision:oldDraft.revision })
  } catch (caught) { sameIdConflict = caught }
  check('v4 同 ID 选择也不跳过正文版本校验', sameIdConflict instanceof StorageVersionConflictError)
  await identity.selectSchemeV4({
    schemeId: id,
    expectedSchemeRevision: created.schemeRevision,
    expectedDraftRevision: oldDraft.revision,
  })
  const restored = await identity.readRestoreSnapshot()
  check('v4 同 ID 正常载入将草稿作废并选中',
    restored.currentSchemeId === id && restored.draft === null &&
    restored.schemeRevision === created.schemeRevision && restored.draftRevision === oldDraft.revision + 1)
  identity.close()
}

console.log('[9] 方案库默认命名按当前目录和类型避让')
{
  const { storage } = await makeMigratedStorage()
  const folder = '/组A'
  const read = () => readCatalogSnapshot(storage)
  check('首次默认文件夹名称', nextCatalogCreationName(await read(), folder, 'dir') === '新建文件夹')
  check('首次默认方案名称', nextCatalogCreationName(await read(), folder, 'scheme') === '新建方案')
  await createCatalogFolder({ storage, path: folder + '/新建文件夹' })
  await createCatalogFolder({ storage, path: folder + '/新建文件夹(2)' })
  await createCatalogFolder({ storage, path: folder + '/新建方案' })
  const { entry: { id } } = await createCatalogSchemeV4({ storage, entry: scheme('s:' + folder + '/新建方案', folder, 2) })
  const snapshot = await read()
  check('同目录两个同名目录时继续编号', nextCatalogCreationName(snapshot, folder, 'dir') === '新建文件夹(3)')
  check('同目录同名方案时追加编号', nextCatalogCreationName(snapshot, folder, 'scheme') === '新建方案(2)')
  check('不同目录不占用名称', nextCatalogCreationName(snapshot, '/组B', 'dir') === '新建文件夹' && nextCatalogCreationName(snapshot, '/组B', 'scheme') === '新建方案')
  await renameCatalogScheme({ storage, path: id, name: '手动命名' })
  check('方案改名后默认名可复用且不受同名目录影响', nextCatalogCreationName(await read(), folder, 'scheme') === '新建方案')
}

console.log('[10] 方案卡片角色与装备摘要只使用目录投影')
{
  const { summarizeSchemeTeam } = await import('../src/utils/schemeTeamSummary.ts')
  const catalog = {
    agents: new Map([['a', { name: '维琳娜', avatar_image: '/agents/a.webp' }], ['b', { name: '蕾米埃尔' }]]),
    wengines: new Map([['w-a', { name: '测试音擎', avatar_image: '/engines/a.webp' }]]),
    driveDiscs: new Map([['four', { name: '四件套装' }], ['two', { name: '两件套装' }]]),
  }
  const selected = { ...teamSlot('a'), fourPieceDriveDiscId: 'four', twoPieceDriveDiscId: 'two' }
  const [equipped, sameSet, missing] = summarizeSchemeTeam([
    selected,
    { ...selected, rank: 6, wengineRefine: 5, twoPieceDriveDiscId: 'four' },
    { ...teamSlot('b'), rank: 1, wengineId: 'none', fourPieceDriveDiscId: 'four', twoPieceDriveDiscId: 'missing' },
  ], catalog)
  check('卡片依次显示影画、精炼、角色简称', equipped.badge === '01维' && equipped.refine === 1 && sameSet.badge === '65维' && sameSet.refine === 5)
  check('详情保留完整名称、现有图片和有效的 4+2', equipped.agent.name === '维琳娜' && equipped.agent.avatar_image === '/agents/a.webp' && equipped.engine?.avatar_image === '/engines/a.webp' && equipped.sets?.four.name === '四件套装' && equipped.sets?.two.name === '两件套装')
  check('同一套的两项不显示为 4+2', sameSet.sets === null)
  check('没有音擎不显示数字，找不到一套驱动盘时不显示 4+2', missing.badge === '1蕾' && missing.refine === null && !missing.equipped && missing.sets === null)
  check('空槽不造角色，非法精炼数字不显示', summarizeSchemeTeam([teamSlot(''), teamSlot('none')], catalog).length === 0 && summarizeSchemeTeam([{ ...selected, wengineRefine: 9 }], catalog)[0].badge === '0维')
}


console.log('[R4] v4 目录操作保留 UUID；只在真实删除时原子解绑草稿')
{
  const factory = new IDBFactory()
  const databaseName = 'catalog-v4-relocation-draft'
  const storage = createCalculatorStorage({ factory, databaseName })
  const otherTab = createCalculatorStorage({ factory, databaseName })
  for (const path of ['/组A', '/组A/子', '/组B']) await createCatalogFolder({ storage, path })
  const first = await storage.createSchemeV4({ entry: scheme('s:/组A/方案一', '/组A', 0), makeCurrent: true, expectedDraftRevision:(await storage.readVersion()).draftRevision })
  const source = await storage.createSchemeV4({ entry: scheme('s:/组A/子/方案三', '/组A/子', 0) })
  const id = source.entry.id
  const { id: _id, folder: _folder, name: _name, order: _order, ...body } = source.entry
  const draft = { ...body, loadedSchemeId: id, loadedSchemeRevision: source.schemeRevision, savedAt: 12345,
    flowVariants: { activeId: 'second', variants: [
      { id: 'first', name: 'A', kind: 'editable', slots: [{ flow: [{ id: 'old-draft-row', skillId: 'fixture-skill', skillSource: 'preset', count: 7 }] }] },
      { id: 'second', name: 'B', kind: 'editable', slots: [{ flow: [{ id: 'new-draft-row', skillId: 'fixture-skill', skillSource: 'preset', count: 84 }] }] },
    ] },
  }
  delete draft.slots
  const written = await otherTab.saveWorkingDraftV4({ draft, expectedDraftRevision: first.draftRevision })
  const originalDraft = (await otherTab.readWorkingDraft()).draft
  for (const { label, folder, name, run } of [
    { label: '方案改名', folder: '/组A/子', name: '改名', run: () => renameCatalogScheme({ storage, path: id, name: '改名' }) },
    { label: '重命名父目录', folder: '/新组/子', name: '改名', run: () => renameCatalogFolder({ storage, path: '/组A', name: '新组' }) },
    { label: '移动父目录', folder: '/组B/新组/子', name: '改名', run: () => moveCatalogFolder({ storage, path: '/新组', targetFolder: '/组B' }) },
    { label: '单份方案移动', folder: '/组B', name: '改名', run: () => moveCatalogScheme({ storage, path: id, targetFolder: '/组B' }) },
    { label: '整理剪切', folder: '', name: '改名', run: () => pasteCatalogItems({ storage, op: 'cut', targets: [{ kind: 'scheme', id }], targetFolder: '' }) },
  ]) {
    const result = await run()
    const restored = await otherTab.readRestoreSnapshot()
    check(label + '：身份和正文版本不变，位置更新',
      result.changed && restored.currentSchemeId === first.entry.id && restored.referencedSchemeId === id &&
      restored.schemeRevision === source.schemeRevision && restored.scheme?.folder === folder && restored.scheme?.name === name)
    check(label + '：完全未写草稿或推进草稿版本',
      !result.draftUnlink && restored.draftRevision === written.draftRevision &&
      JSON.stringify(restored.draft) === JSON.stringify(originalDraft))
  }
  const beforeRollback = await snapshotJson(storage)
  const originalPut = IDBObjectStore.prototype.put
  let injected = false
  IDBObjectStore.prototype.put = function (value, ...args) {
    if (this.name === 'draft' && value.part === 'meta' && value.detached) {
      injected = true
      throw new Error('注入草稿解绑写失败')
    }
    return originalPut.call(this, value, ...args)
  }
  let rejected = false
  try { await deleteCatalogItems({ storage, targets: [{kind:'scheme',id}] }) }
  catch { rejected = true }
  finally { IDBObjectStore.prototype.put = originalPut }
  check('删除时草稿解绑失败，方案、草稿、目录与所有版本一起回滚',
    injected && rejected && await snapshotJson(storage) === beforeRollback)
  const deleted = await deleteCatalogItems({ storage, targets: [{kind:'scheme',id}] })
  storage.close()
  otherTab.close()
  const reopened = createCalculatorStorage({ factory, databaseName })
  const removed = await reopened.readRestoreSnapshot()
  check('删除来源后重开时仅解绑草稿，不影响原来的当前方案', deleted.draftUnlink?.schemeId === id &&
    removed.currentSchemeId === first.entry.id && removed.draft.loadedSchemeId === '' &&
    removed.draft.loadedSchemeRevision === undefined && removed.draftRevision === written.draftRevision + 1 &&
    JSON.stringify(removed.draft.flowVariants) === JSON.stringify(originalDraft.flowVariants))
  let staleWrite
  try { await reopened.saveWorkingDraftV4({ draft, expectedDraftRevision: written.draftRevision }) }
  catch (error) { staleWrite = error }
  check('真实删除已推进草稿版本，旧草稿不能回写关联', staleWrite instanceof StorageVersionConflictError)
  reopened.close()
}

console.log('[11] 数据层不触碰旧 localStorage')
check('旧存储无读写', legacyAccess.reads === 0 && legacyAccess.writes === 0)

console.log(`\n结果：${passed} 通过，${failed} 失败`)
if (failed > 0) process.exitCode = 1
