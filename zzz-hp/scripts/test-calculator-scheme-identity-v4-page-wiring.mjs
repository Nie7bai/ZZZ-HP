import fs from 'node:fs'
import { IDBFactory } from 'fake-indexeddb'

const { createCalculatorStorage, StorageVersionConflictError, CalculatorV4WriteRejectedError } =
  await import('../src/utils/calculatorStorage.ts')
const { schemeKey } = await import('../src/utils/damageCalcHistory.ts')
const {
  createCatalogSchemeV4, overwriteCatalogSchemeV4, selectCatalogSchemeV4,
  saveCatalogDraftV4, renameCatalogScheme, relocateCatalogSchemeV4, readCatalogSnapshot,
} = await import('../src/utils/damageCalcCatalog.ts')

let passed = 0, failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`) }
  else { failed += 1; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`) }
}
const STORE_SCHEMA = {
  schemes: 'id', schemeList: 'id', schemeQuarantine: 'id', schemeQuarantineList: 'id',
  directories: 'path', draft: 'part', meta: 'key', customSkills: 'id', customGroups: 'id',
}
function entry(name, folder = '', body = 'body') {
  return { id: schemeKey(folder, name), name, savedAt: 1000,
    teamSlots: [{ agentId: 'a', rank: 0, wengineId: 'w-a', wengineRefine: 1,
      twoPieceDriveDiscId: '', fourPieceDriveDiscId: '' }],
    activeSlot: 0, selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'optimal',
    panelState: { externalPanel: {}, enemyInput: { bossName: body } },
    slots: [{ prepared: [], flow: [{ id: 'f1' }] }], folder, order: 0 }
}
function draft(loadedSchemeId, marker) {
  return { savedAt: 1, loadedSchemeId, teamSlots: [], activeSlot: 0, selectedBangbooId: 'none',
    bangbooRefine: 1, panelCalcMode: 'optimal',
    panelState: { externalPanel: {}, enemyInput: { bossName: marker } },
    slots: [{ prepared: [], flow: [{ id: marker }] }] }
}
function openV3(factory, name) {
  return new Promise((resolve, reject) => {
    const r = factory.open(name, 3)
    r.onupgradeneeded = () => {
      for (const [s, k] of Object.entries(STORE_SCHEMA)) r.result.createObjectStore(s, { keyPath: k })
      r.transaction.objectStore('directories').put({ path: '', createdAt: 0, order: 0, revision: 1 })
      r.transaction.objectStore('directories').put({ path: '/d', createdAt: 0, order: 0, revision: 1 })
    }
    r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error)
  })
}
async function rejection(promise) { try { await promise; return null } catch (e) { return e } }
const factory = new IDBFactory()
const name = 'zzz-hp-v4-page-' + Date.now()
const base = await openV3(factory, name); base.close()
const a = createCalculatorStorage({ factory, databaseName: name })
const b = createCalculatorStorage({ factory, databaseName: name })
await a.readVersion(); await b.readVersion()
check('v4 入口标记', typeof a.overwriteSchemeV4 === 'function' && !('saveScheme' in a))

const created = await createCatalogSchemeV4({ storage: a, entry: entry('A'), makeCurrent: true,
  draft: draft('', 'new-body'), expectedDraftRevision: 0 })
const idA = created.entry.id
const restore1 = await a.readRestoreSnapshot()
check('新建返回事务实际 UUID 而非 schemeKey', idA !== schemeKey('', 'A') && idA.length === 36, idA)
check('新建同事务更新当前项', restore1.currentSchemeId === idA)
check('新建同事务写入完整草稿并绑定新 ID', restore1.draft?.loadedSchemeId === idA
  && restore1.draft?.panelState?.enemyInput?.bossName === 'new-body' && restore1.draftRevision === created.draftRevision)
const dup = await rejection(createCatalogSchemeV4({ storage: b, entry: entry('A') }))
check('同名新建拒绝且不转覆盖', dup instanceof CalculatorV4WriteRejectedError
  && dup.reason === 'location-conflict' && (await a.readCatalogSnapshot()).schemeList.length === 1)

await createCatalogSchemeV4({ storage: a, entry: entry('B'), makeCurrent: false })
const renamedBeforeMove = await renameCatalogScheme({ storage: a, path: idA, name: 'A2' })
check('根目录改名成功且推进根目录版本', renamedBeforeMove.changed
  && renamedBeforeMove.storeRevision > 0, JSON.stringify(renamedBeforeMove))
const snapForMove = await readCatalogSnapshot(a)
const moved = await relocateCatalogSchemeV4({ storage: a, schemeId: idA,
  from: { folder: '', name: 'A2' }, to: { folder: '/d', name: 'Moved' },
  expected: { basis: snapForMove, schemeRevision: created.schemeRevision, sourceFolderRevision: snapForMove.folderRevisions[''],
    targetFolderRevision: snapForMove.folderRevisions['/d'] } })
check('跨目录移动保留 UUID 与正文版本', moved.entry.id === idA && moved.schemeRevision === created.schemeRevision)
const staleRoot = await rejection(relocateCatalogSchemeV4({ storage: a, schemeId: idA,
  from: { folder: '/d', name: 'Moved' }, to: { folder: '', name: 'X' },
  expected: { basis: await a.readCatalogSnapshot(), schemeRevision: created.schemeRevision, sourceFolderRevision: 0, targetFolderRevision: 0 } }))
check('根目录版本受保护，过期来源版本被拒绝', staleRoot instanceof StorageVersionConflictError)

const draftForOverwrite = draft(idA, 'overwrite-body')
const overwritten = await overwriteCatalogSchemeV4({ storage: b, schemeId: idA,
  entry: { ...entry('Moved', '/d', 'overwrite-body'), id: idA }, expectedSchemeRevision: created.schemeRevision,
  makeCurrent: true, draft: draftForOverwrite, expectedDraftRevision: created.draftRevision })
const restore2 = await b.readRestoreSnapshot()
check('覆盖按冻结 ID 保持另一页移动后的位置', overwritten.entry.folder === '/d'
  && overwritten.entry.name === 'Moved' && overwritten.entry.id === idA)
check('覆盖同事务更新当前项与草稿', restore2.currentSchemeId === idA
  && restore2.draft?.panelState?.enemyInput?.bossName === 'overwrite-body'
  && restore2.draft?.loadedSchemeId === idA && restore2.draftRevision === overwritten.draftRevision)
const oldBasis = created.schemeRevision
const refreshedRevision = (await a.readCatalogSnapshot()).schemeRevisions[idA]
const scopedConflict = await rejection(overwriteCatalogSchemeV4({
  storage: a, schemeId: idA, entry: entry('Moved', '/d', 'from-old-editor'),
  expectedEditingSourceRevision: oldBasis,
  expectedSchemeRevision: refreshedRevision,
  draft: { ...draft(idA, 'from-old-editor'), loadedSchemeRevision: oldBasis },
  expectedDraftRevision: restore2.draftRevision,
  makeCurrent: true,
}))
check('仅刷新目录不授权以旧编辑依据覆盖新版正文', scopedConflict instanceof StorageVersionConflictError
  && scopedConflict.conflicts[0].expected === oldBasis
  && scopedConflict.conflicts[0].actual === refreshedRevision)
a.close()
const reopenedEditor = await a.readRestoreSnapshot()
check('拒绝后重开，保留对方正文和事务内草稿的真实来源版本',
  reopenedEditor.draftRevision === restore2.draftRevision
  && reopenedEditor.scheme.panelState.enemyInput.bossName === 'overwrite-body'
  && reopenedEditor.draft.loadedSchemeRevision === overwritten.schemeRevision)
const staleOverwrite = await rejection(overwriteCatalogSchemeV4({ storage: a, schemeId: idA,
  entry: entry('Moved', '/d', 'stale'), expectedSchemeRevision: created.schemeRevision }))
check('正文版本过期覆盖被拒绝且不写', staleOverwrite instanceof StorageVersionConflictError
  && (await b.readCatalogSnapshot()).schemeRevisions[idA] === overwritten.schemeRevision)
const missing = await rejection(overwriteCatalogSchemeV4({ storage: a, schemeId: '99999999-9999-4999-8999-999999999999',
  entry: entry('X'), expectedSchemeRevision: 1 }))
check('目标已删除可见且不重定向', missing instanceof CalculatorV4WriteRejectedError && missing.reason === 'scheme-missing')

const beforeSelect = await a.readRestoreSnapshot()
const staleSelect = await rejection(selectCatalogSchemeV4({ storage: a, schemeId: null,
  draft: draft('', 'should-not-write'), expectedDraftRevision: beforeSelect.draftRevision - 1 }))
check('当前项切换草稿版本过期时整体回滚', staleSelect instanceof StorageVersionConflictError
  && (await a.readRestoreSnapshot()).currentSchemeId === beforeSelect.currentSchemeId)
const selected = await selectCatalogSchemeV4({ storage: a, schemeId: null,
  draft: draft('', 'cleared'), expectedDraftRevision: beforeSelect.draftRevision })
const restore3 = await a.readRestoreSnapshot()
check('显式清空当前项与草稿同一事务', selected.currentSchemeId === null
  && restore3.currentSchemeId === null && restore3.draft?.loadedSchemeId === ''
  && restore3.draft?.panelState?.enemyInput?.bossName === 'cleared')

await createCatalogSchemeV4({ storage: b, entry: entry('Other') })
const unrelated = await saveCatalogDraftV4({ storage: a, draft: draft(idA, 'only-draft-rev'),
  expectedDraftRevision: restore3.draftRevision })
check('无关新建推进整库版本不阻断草稿（只用 draftRevision 与精确 UUID）',
  unrelated.draftRevision > restore3.draftRevision && unrelated.sourceStatus === 'kept'
  && unrelated.loadedSchemeId === idA)


const pageSource = fs.readFileSync(new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url), 'utf8')
const sectionSource = fs.readFileSync(new URL('../src/components/calculator/DamageCalcHistorySection.vue', import.meta.url), 'utf8')
check('页面新建走 v4 事务并采用返回 UUID 作为当前 ID',
  /createCatalogSchemeV4\(\{[\s\S]*?makeCurrent: true[\s\S]*?\)/.test(pageSource)
  && /activeHistoryId\.value = result\.entry\.id/.test(pageSource))
check('页面显式覆盖走冻结 ID/正文版本',
  /overwriteCatalogSchemeV4\(\{[\s\S]*?expectedSchemeRevision: revision/.test(pageSource)
  && /expectedSchemeRevision \?\? catalogSnapshot\.value\?\.schemeRevisions\[id\]/.test(pageSource)
  && /expectedEditingSourceRevision: editorBasis.revision/.test(pageSource))
check('覆盖卡片点击时冻结展示版本并传给父页面',
  /function overwriteEntry\(entry: SchemeListEntry\)[\s\S]*?const expectedSchemeRevision = props\.catalogSnapshot\?\.schemeRevisions\[id\] \?\? 0[\s\S]*?props\.overwriteScheme\(id, expectedSchemeRevision, expected\)/.test(sectionSource))
check('页面加载与清空走 v4 同事务选择',
  /selectSchemeV4\(\{[\s\S]*?schemeId: id[\s\S]*?expectedSchemeRevision: record\.revision/.test(pageSource)
  && /selectCatalogSchemeV4\(\{[\s\S]*?schemeId: null/.test(pageSource))
check('自动草稿走 v4 只核对 draftRevision',
  /saveWorkingDraftV4\(\{[\s\S]*?expectedDraftRevision/.test(pageSource))
check('改名/移动走 commitSchemeIdentityBatchV4',
  /storage\.commitSchemeIdentityBatchV4\(/.test(fs.readFileSync(new URL('../src/utils/damageCalcCatalog.ts', import.meta.url), 'utf8')))

console.log(`\n结果：${passed} 通过，${failed} 失败`)
if (failed) process.exit(1)
