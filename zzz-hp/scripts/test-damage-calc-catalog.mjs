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
  findSchemeSkillReferences,
  listCatalogSchemes,
  listCatalogFolders,
  catalogExpectedFromSnapshot,
  nextCatalogCreationName,
  createCatalogFolder,
  saveCatalogScheme,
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
    panelState: { externalPanel: {}, enemyInput: {} },
    slots: [{ prepared: [{ id: 'p1', skillId: 'skill-a', skillSource: 'custom' }], flow: [{ id: 'f1' }] }],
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
  await storage.initializeMigration({
    data: { store: seedStore, loadedSchemeId: 's:/组A/方案一' },
  })
  return { factory, databaseName, storage }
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
  const { storage } = await makeMigratedStorage()
  const { result: snapshot, count } = await observeSchemeReads(() => readCatalogSnapshot(storage))
  check('目录快照不读取任何方案正文', count === 0)
  check('快照包含全部方案投影', snapshot.schemeList.length === 4)
  check(
    '快照当前方案与版本',
    snapshot.currentSchemeId === 's:/组A/方案一' && snapshot.storeRevision > 0,
  )
  check('快照包含目录元数据', snapshot.directories['/组A']?.order === 0)
  const root = snapshot.schemeList.find((item) => item.id === 's:/根方案')
  check('列表投影带队伍与统计字段', root?.teamSlots?.length === 2 && root?.stats.charN === 2 && root.stats.skillN === 1)
  check('列表投影不含正文', !('panelState' in root) && !('slots' in root))

  const { result: body, count: bodyReads } = await observeSchemeReads(() =>
    readCatalogScheme('s:/组A/方案一', storage),
  )
  check('按 ID 读取正文只读一条记录', bodyReads === 1)
  check('按 ID 读到的正文完整', !!body?.entry.panelState && Array.isArray(body.entry.slots))

  const references = await findSchemeSkillReferences('skill-a', storage)
  check('引用查询按 prepared[].skillId 命中四份方案', references.length === 4)
  check(
    '引用查询返回方案与准备条目',
    references.some((item) => item.schemeId === 's:/组A/方案一' && item.preparedIds.includes('p1')),
  )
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
  const { storage } = await makeMigratedStorage()
  const saved = await saveCatalogScheme({
    storage,
    entry: scheme('s:/新方案', '', 9),
    makeCurrent: true,
  })
  check('保存并设为当前方案', saved.changed && saved.currentSchemeId === 's:/新方案')
  const afterSave = await readCatalogSnapshot(storage)
  check('新方案排到同目录最前', listCatalogSchemes(afterSave, '')[0].id === 's:/新方案')
  check('当前方案与保存同一次提交', afterSave.currentSchemeId === 's:/新方案')

  const overwritten = await saveCatalogScheme({
    storage,
    entry: scheme('s:/新方案', '', 0, { selectedBangbooId: 'boo-x' }),
  })
  check('同 ID 再次保存即覆盖', overwritten.changed)
  const body = await readCatalogScheme('s:/新方案', storage)
  check('覆盖后正文为最新内容', body?.entry.selectedBangbooId === 'boo-x')

  const copied = await copyCatalogScheme({ storage, path: 's:/组A/方案一' })
  check('复制成功', copied.changed)
  const copiedAgain = await copyCatalogScheme({ storage, path: 's:/组A/方案一' })
  check('再次复制自动去重命名', copiedAgain.changed)
  const afterCopy = await readCatalogSnapshot(storage)
  const names = listCatalogSchemes(afterCopy, '/组A').map((item) => item.name)
  check('复制命名保持现有规则', names.slice(0, 3).join(',') === '方案一-复制2,方案一-复制,方案一')
  const copyBody = await readCatalogScheme('s:/组A/方案一-复制', storage)
  check('复制保留正文', !!copyBody?.entry.panelState)
}

console.log('[4] 移动与当前选中项同事务联动')
{
  const { storage } = await makeMigratedStorage()
  await storage.commitChanges({ changes: { currentSchemeId: 's:/组A/方案一' } })
  const moved = await moveCatalogScheme({
    storage,
    path: 's:/组A/方案一',
    targetFolder: '/组B',
  })
  check('移动成功并返回新当前方案', moved.changed && moved.currentSchemeId === 's:/组B/方案一')
  const snapshot = await readCatalogSnapshot(storage)
  check('当前选中项与移动同一次提交', snapshot.currentSchemeId === 's:/组B/方案一')
  check('旧 ID 已不存在', (await readCatalogScheme('s:/组A/方案一', storage)) === null)
  const body = await readCatalogScheme('s:/组B/方案一', storage)
  check('移动保留正文', !!body?.entry.panelState)

  const deleted = await deleteCatalogFolder({ storage, path: '/组B' })
  check('删除包含当前方案的目录', deleted.changed && deleted.currentSchemeId === null)
  check('删除后当前选中项清空', (await readCatalogSnapshot(storage)).currentSchemeId === null)
}

console.log('[5] 目录改名与排序')
{
  const { storage } = await makeMigratedStorage()
  await storage.commitChanges({ changes: { currentSchemeId: 's:/组A/子/方案三' } })
  const renamed = await renameCatalogFolder({ storage, path: '/组A/子', name: '子改' })
  check('目录改名并联动当前方案 ID', renamed.changed && renamed.currentSchemeId === 's:/组A/子改/方案三')
  const snapshot = await readCatalogSnapshot(storage)
  check('目录树已改名', !!snapshot.directories['/组A/子改'] && !snapshot.directories['/组A/子'])
  const body = await readCatalogScheme('s:/组A/子改/方案三', storage)
  check('改名保留子树方案正文', !!body?.entry.panelState)

  await saveCatalogScheme({ storage, entry: scheme('s:/A', '', 0) })
  await saveCatalogScheme({ storage, entry: scheme('s:/B', '', 0) })
  const before = await readCatalogSnapshot(storage)
  check('新保存方案按同目录最前排序', listCatalogSchemes(before, '').slice(0, 2).map((i) => i.name).join(',') === 'B,A')
  const reordered = await reorderCatalogScheme({ storage, path: 's:/A', direction: 1 })
  check('方案排序交换成功', reordered.changed)
  const after = await readCatalogSnapshot(storage)
  check('方案排序结果', listCatalogSchemes(after, '').slice(0, 3).map((i) => i.name).join(',') === 'B,根方案,A')
}

console.log('[6] 一笔操作失败整体回滚')
{
  const { storage } = await makeMigratedStorage()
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
    await deleteCatalogItems({ storage, paths: ['s:/组A/方案一'] })
  } catch (caught) {
    error = caught
  } finally {
    IDBObjectStore.prototype.put = originalPut
  }
  check('注入失败被传播', !!error && injected)
  check('失败后整库与当前项原样', (await snapshotJson(storage)) === before)
  check('被删方案仍可读取', (await readCatalogScheme('s:/组A/方案一', storage)) !== null)
}

console.log('[7] 陈旧版本拒绝与明确重试')
{
  const { factory, databaseName, storage } = await makeMigratedStorage()
  const second = createCalculatorStorage({ factory, databaseName })
  const staleSnapshot = await readCatalogSnapshot(storage)
  const schemeId = 's:/组A/方案一'
  await saveCatalogScheme({
    storage: second,
    entry: scheme(schemeId, '/组A', 0, { selectedBangbooId: 'other-tab' }),
  })
  let conflict = null
  try {
    await saveCatalogScheme({
      storage,
      entry: scheme(schemeId, '/组A', 0, { selectedBangbooId: 'this-tab' }),
      expected: catalogExpectedFromSnapshot(staleSnapshot, {
        schemeIds: [schemeId],
        folderPaths: ['/组A'],
      }),
    })
  } catch (caught) {
    conflict = caught
  }
  check('陈旧覆盖被版本冲突拒绝', conflict instanceof StorageVersionConflictError)
  const schemeConflict = conflict?.conflicts.find((item) => item.scope === 'scheme')
  check('冲突带现场实际版本', !!schemeConflict && schemeConflict.actual > schemeConflict.expected)

  const retryExpected = {
    schemeRevisions: conflict.conflicts
      .filter((item) => item.scope === 'scheme')
      .map((item) => ({ id: item.key, revision: item.actual })),
    folderRevisions: conflict.conflicts
      .filter((item) => item.scope === 'folder')
      .map((item) => ({ path: item.key, revision: item.actual })),
  }
  const retried = await saveCatalogScheme({
    storage,
    entry: scheme(schemeId, '/组A', 0, { selectedBangbooId: 'this-tab' }),
    expected: retryExpected,
  })
  check('用现场版本明确重试成功', retried.changed)
  const body = await readCatalogScheme(schemeId, storage)
  check('重试后写入本页编辑', body?.entry.selectedBangbooId === 'this-tab')
}

console.log('[8] 目标目录变化阻止陈旧操作')
{
  const { factory, databaseName, storage } = await makeMigratedStorage()
  const otherTab = createCalculatorStorage({ factory, databaseName })
  const staleSnapshot = await readCatalogSnapshot(storage)
  // 调用方只给原选中方案的版本：目标目录 / 目标方案的竞争必须由整库版本兜住
  const staleExpected = catalogExpectedFromSnapshot(staleSnapshot, {
    schemeIds: ['s:/组A/方案一'],
  })
  const originalCommit = storage.commitChanges.bind(storage)
  let injected = false
  storage.commitChanges = async (input) => {
    if (!injected) {
      injected = true
      await saveCatalogScheme({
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
      path: 's:/组A/方案一',
      targetFolder: '/组B',
      expected: staleExpected,
    })
  } catch (caught) {
    conflict = caught
  } finally {
    storage.commitChanges = originalCommit
  }
  check('另一标签写入后陈旧移动被拒绝', injected && conflict instanceof StorageVersionConflictError)
  const storeConflict = conflict?.conflicts?.find((item) => item.scope === 'store')
  check('整库版本冲突被发现', !!storeConflict && storeConflict.actual > storeConflict.expected)
  const after = await readCatalogSnapshot(storage)
  check('陈旧操作未移动来源方案', after.schemeList.some((item) => item.id === 's:/组A/方案一'))
  check('目标目录保留另一标签的新方案', after.schemeList.some((item) => item.id === 's:/组B/新方案'))
  check('当前选中项未被陈旧操作更改', after.currentSchemeId === staleSnapshot.currentSchemeId)
  const staleBody = await readCatalogScheme('s:/组A/方案一', storage)
  check('来源方案正文完好', !!staleBody?.entry.panelState && Array.isArray(staleBody.entry.slots))
}

console.log('[10] 整理粘贴在同一变更集一次提交')
{
  const { storage } = await makeMigratedStorage()
  let commits = 0
  const originalCommit = storage.commitChanges.bind(storage)
  storage.commitChanges = async (input) => {
    commits += 1
    return originalCommit(input)
  }
  const result = await pasteCatalogItems({
    storage,
    op: 'copy',
    paths: ['s:/组A/方案一', 's:/组A/方案二'],
    targetFolder: '/组B',
  })
  storage.commitChanges = originalCommit
  check('批量粘贴只提交一次', commits === 1 && result.changed)
  const after = await readCatalogSnapshot(storage)
  const inTarget = after.schemeList.filter((item) => item.folder === '/组B')
  check('复制的方案都进入目标目录', inTarget.length === 2)
  check('源方案仍留在原目录', after.schemeList.some((item) => item.id === 's:/组A/方案一'))
  const copiedBody = inTarget[0] ? await readCatalogScheme(inTarget[0].id, storage) : null
  check('粘贴保留方案正文', !!copiedBody?.entry.panelState && Array.isArray(copiedBody.entry.slots))
}

console.log('[11] 粘贴的剪切、顺序与循环目录保护')
{
  const { storage } = await makeMigratedStorage()
  const blocked = await pasteCatalogItems({
    storage,
    op: 'cut',
    paths: ['/组A'],
    targetFolder: '/组A/子',
  })
  check('剪切目录到自身子目录被循环保护', blocked.changed === false)
  const moved = await pasteCatalogItems({ storage, op: 'cut', paths: ['/组A'], targetFolder: '' })
  check('剪切目录到根目录成功', moved.changed)
  const after = await readCatalogSnapshot(storage)
  check('目录树整体移动', !!after.directories['/组A-移动2'] && !after.directories['/组A'])
  const movedScheme = after.schemeList.find((item) => item.name === '方案一')
  check('子树方案随目录移动保留正文', !!movedScheme && !!(await readCatalogScheme(movedScheme.id, storage)))
}

console.log('[12] 新建核对 revision=0 与同 ID 设当前项的显式预期')
{
  const { storage } = await makeMigratedStorage()
  let createConflict = null
  try {
    await saveCatalogScheme({
      storage,
      entry: scheme('s:/组A/方案一', '/组A', 0, { selectedBangbooId: 'stale-new-tab' }),
      makeCurrent: true,
      expected: { schemeRevisions: [{ id: 's:/组A/方案一', revision: 0 }] },
    })
  } catch (caught) {
    createConflict = caught
  }
  check(
    '未刷新标签用新建核对规范路径 revision=0',
    createConflict instanceof StorageVersionConflictError &&
      createConflict.conflicts.some((item) => item.scope === 'scheme'),
  )
  const body = await readCatalogScheme('s:/组A/方案一', storage)
  check('同名方案未被陈旧新建覆盖', body?.entry.selectedBangbooId !== 'stale-new-tab')

  const identity = createCalculatorStorage({
    factory: new IDBFactory(), databaseName: 'catalog-current-v4', schemaVersion: 4,
  })
  const created = await identity.createSchemeV4({ entry: scheme('', '', 0, { name: '当前' }), makeCurrent: true })
  const id = created.entry.id
  const oldDraft = await identity.readWorkingDraft()
  let sameIdConflict = null
  try {
    await identity.selectSchemeV4({ schemeId: id, expectedSchemeRevision: created.schemeRevision + 1 })
  } catch (caught) { sameIdConflict = caught }
  check('v4 同 ID 选择也不跳过正文版本校验', sameIdConflict instanceof StorageVersionConflictError)
  const { folder: _folder, id: _id, name: _name, order: _order, ...selectionDraft } = created.entry
  await identity.selectSchemeV4({
    schemeId: id,
    expectedSchemeRevision: created.schemeRevision,
    draft: { ...selectionDraft, loadedSchemeId: id },
    expectedDraftRevision: oldDraft.revision,
  })
  const restored = await identity.readRestoreSnapshot()
  check('v4 同 ID 正常载入将草稿与当前项一并写入',
    restored.currentSchemeId === id && restored.draft.loadedSchemeId === id &&
    restored.draft.loadedSchemeRevision === created.schemeRevision && restored.draftRevision === oldDraft.revision + 1)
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
  const id = 's:' + folder + '/新建方案'
  await saveCatalogScheme({ storage, entry: scheme(id, folder, 2) })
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
  const storage = createCalculatorStorage({ factory, databaseName, schemaVersion: 4 })
  const otherTab = createCalculatorStorage({ factory, databaseName, schemaVersion: 4 })
  for (const path of ['/组A', '/组A/子', '/组B']) await createCatalogFolder({ storage, path })
  const first = await storage.createSchemeV4({ entry: scheme('s:/组A/方案一', '/组A', 0), makeCurrent: true })
  const source = await storage.createSchemeV4({ entry: scheme('s:/组A/子/方案三', '/组A/子', 0) })
  const id = source.entry.id
  const { id: _id, folder: _folder, name: _name, order: _order, ...body } = source.entry
  const draft = { ...body, loadedSchemeId: id, loadedSchemeRevision: source.schemeRevision, savedAt: 12345,
    flowVariants: { activeId: 'second', variants: [
      { id: 'first', name: 'A', kind: 'editable', slots: [{ prepared: [], flow: [{ id: 'old-draft-row', preparedId: 'p', count: 7 }] }] },
      { id: 'second', name: 'B', kind: 'editable', slots: [{ prepared: [], flow: [{ id: 'new-draft-row', preparedId: 'p', count: 84 }] }] },
    ] },
  }
  delete draft.slots
  const written = await otherTab.saveWorkingDraftV4({ draft, expectedDraftRevision: 0 })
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
    if (this.name === 'draft' && value.part === 'body') {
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
  const reopened = createCalculatorStorage({ factory, databaseName, schemaVersion: 4 })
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
