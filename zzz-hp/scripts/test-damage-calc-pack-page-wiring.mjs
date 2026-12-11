/**
 * P4C2-B 页面接线回归：确认方案库三个入口都等待 IndexedDB 方案包 API，
 * 事务协调、冲突重试与失败保留都留在父页面。
 * 运行：npx vite-node scripts/test-damage-calc-pack-page-wiring.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bindVueFunctions } from './_vueSetupHarness.mjs'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const read = (rel) => fs.readFileSync(path.join(SCRIPT_DIR, '..', rel), 'utf8')
const section = read('src/components/calculator/DamageCalcHistorySection.vue')
const page = read('src/components/calculator/DamageCalcPage.vue')
const sectionScript = section.slice(0, section.indexOf('</script>'))

let failed = 0
let passed = 0
function check(name, ok, detail = '') {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

check('导出全部等待 IDB API', /await exportDamageCalcHistoryFromStorage\(/.test(section))
check(
  '导出所选等待 IDB API',
  /await exportDamageCalcHistoryFromStorage\([\s\S]{0,200}schemeIds: ids/.test(section),
)
check('合并/覆盖走父页面 async prop', /await props\.importSchemePack\(\{ json, mode \}\)/.test(section))
check('共用方案走父页面 async prop', /await props\.useSharedSchemePreset\(preset\)/.test(section))
check('冲突再次提交走父页面', /await props\.retrySchemePack\(\)/.test(section))
check(
  'section 不再同步写旧键',
  !/\b(importDamageCalcHistory|exportDamageCalcHistory|listAllDamageCalcHistory|saveDamageCalcHistory)\(/.test(
    sectionScript,
  ),
)
check('导入有忙状态防重复', /if \(packBusy\.value\) return/.test(section) && /packBusy\.value = true/.test(section))

check('页面走 IndexedDB 覆盖/合并入口', /importDamageCalcHistoryIntoStorage\(/.test(page))
check('页面走共用方案 IndexedDB 入口', /useSharedSchemeIntoStorage\(/.test(page))
check('提交前暂停并等待保存队列', /pauseDraftWrites\(\)[\s\S]{0,120}await waitForDraftWrites\(\)/.test(page))
check(
  '携带页面所见版本',
  /pageSeenPackExpected\(\)/.test(page) && /expected\.draftRevision = savedDraftRevision/.test(page),
)
check(
  '冲突按提示版本重试',
  /packConflictExpected\(expected, error\)/.test(page) && /describePackConflict\(error, action\)/.test(page),
)
const recovery = page.slice(
  page.indexOf('async function restoreCommittedSchemePack('),
  page.indexOf('async function executeSchemePackAction('),
)
check('成功提交和恢复共用唯一读回入口', /return restoreCommittedSchemePack\(\)/.test(page))
check('恢复用严格目录读取而不是吞错', /catalogSnapshot\.value = await readCatalogSnapshot\(\)/.test(page))
check('恢复目标丢失不会应用空白', /throw new Error\('已提交的目标方案无法读取或已变化'\)/.test(page))
check('已提交后恢复失败不再提交且暂停旧草稿', /committedSchemePack\.value\) return/.test(page)
  && !/importDamageCalcHistoryIntoStorage\(|useSharedSchemeIntoStorage\(/.test(recovery)
  && /schemePackConflict\.value = \{ message, readOnly: true \}/.test(recovery))
check('再次提交与重试读取分开', /if \(committedSchemePack\.value\) return restoreCommittedSchemePack\(true\)/.test(page)
  && /packConflict\.readOnly \? '重试读取' : '再次提交'/.test(section))
check('常规成功只采用事务返回版本；恢复读取新草稿时采用同一快照版本', /live\?\.draftRevision \?\? report\.committedDraftRevision/.test(recovery)
  && /await getDefaultCalculatorStorage\(\)\.readRestoreSnapshot\(\)/.test(recovery))
check('提交前失败释放挂起', /} catch \(error\) \{\s+resumeDraftWrites\(\)/.test(page))
check(
  '共用方案不重复提交选中项',
  !/setCatalogCurrentSchemeId\(\{ currentSchemeId: shared\.loadedId/.test(page),
)
check(
  '接线 props 覆盖三个入口与冲突',
  ['import-scheme-pack', 'use-shared-scheme-preset', 'retry-scheme-pack', 'pack-conflict'].every(
    (name) => page.includes(`:${name}="`),
  ),
)
check('页面不再读旧键方案', !/findDamageCalcHistory|setLoadedSchemeId/.test(page))

async function playCommittedRecovery({ kind, retry, draftRevision, currentSchemeId, storeRevision = 3, count = 13, hasDraft = true, targetRevision = storeRevision, previousSchemeId = 's:/旧方案' }) {
  const calls = []
  const committedSchemePack = { value: { restoreTarget: true,
    outcome: { ok: true, kind, report: { committedDraftRevision: 4, committedStoreRevision: 3, committedTargetSchemeRevision: 3, loadedId: 's:/预设' } },
  } }
  const activeHistoryId = { value: previousSchemeId }
  const comparisonSession = { value: 0 }
  const { restoreCommittedSchemePack } = bindVueFunctions(
    new URL('../src/components/calculator/DamageCalcPage.vue', import.meta.url),
    ['restoreCommittedSchemePack'],
    {
      committedSchemePack, committedSchemePackBusy: { value: false }, activeHistoryId, comparisonSession,
      historyMessage: { value: '' }, schemePackConflict: { value: null },
      savedDraftRevision: 0, savedDraftStoreRevision: null, lastPersistedDraft: null, lastSavedPanelState: null,
      draftSaveConflict: { value: null }, draftSaveWarning: { value: '' },
      refreshPackCatalogAndCustom: async () => {},
      getDefaultCalculatorStorage: () => ({ readRestoreSnapshot: async () => ({
        currentSchemeId, storeRevision, draftRevision,
        draft: hasDraft ? { loadedSchemeId: 's:/另一页的方案', count } : null,
      }) }),
      readCatalogScheme: async () => ({ revision: targetRevision }),
      fillDraftFromScheme: (draft) => draft,
      applyWorkingState: async (data) => calls.push(['draft', data.count]),
      applyPackTargetScheme: async (id) => calls.push(['target', id]),
      captureWorkingDraft: () => ({ loadedSchemeId: activeHistoryId.value }),
      clearSchemePackState: () => {},
      resumeDraftWrites: () => {},
      persistWorkingDraftNow: async (...args) => {
        await Promise.resolve()
        calls.push(['persist', ...args])
      },
      describeStorageFailure: (error) => String(error),
    },
  )
  const result = await restoreCommittedSchemePack(retry)
  return { result, calls, comparisonSession: comparisonSession.value }
}
const restoredPreset = await playCommittedRecovery({ kind: 'shared', retry: true, draftRevision: 4, currentSchemeId: 's:/预设' })
check('已提交的预设重读成功后，等草稿按提交版本保存再返回',
  restoredPreset.result.ok &&
    JSON.stringify(restoredPreset.calls) === JSON.stringify([['target', 's:/预设'], ['persist', true, 4]]),
  JSON.stringify(restoredPreset.calls))
const restoredOtherTab = await playCommittedRecovery({ kind: 'shared', retry: true, draftRevision: 5, currentSchemeId: 's:/预设' })
check('已有其他页新草稿，恢复同一快照的内容，不用新版号重存预设',
  restoredOtherTab.result.ok && JSON.stringify(restoredOtherTab.calls) === JSON.stringify([['draft', 13]])
    && restoredOtherTab.result.message.includes('较新草稿'))
check('恢复另一份实际打开的草稿时清除原方案对比',
  restoredOtherTab.result.ok && restoredOtherTab.comparisonSession === 1)
const restoredSame = await playCommittedRecovery({
  kind: 'shared', retry: true, draftRevision: 5, currentSchemeId: 's:/预设', previousSchemeId: 's:/另一页的方案',
})
check('恢复同一方案正文时保留对比配置，留待有效输入检查',
  restoredSame.result.ok && restoredSame.comparisonSession === 0)
const changed = await playCommittedRecovery({
  kind: 'shared', retry: true, draftRevision: 4, currentSchemeId: 's:/改名后', storeRevision: 4, count: 9,
})
check('预设目标变了而草稿版本没变，明确说明恢复已有草稿',
  changed.result.ok && JSON.stringify(changed.calls) === JSON.stringify([['draft', 9]]) &&
    changed.result.message.includes('恢复了已有草稿') && !changed.result.message.includes('较新草稿'))
const reusedPath = await playCommittedRecovery({
  kind: 'shared', retry: true, draftRevision: 4, currentSchemeId: 's:/预设', storeRevision: 5, count: 9,
})
check('重读时同 ID 不能替更早的预设目标证明身份',
  reusedPath.result.ok && JSON.stringify(reusedPath.calls) === JSON.stringify([['draft', 9]]))
const unrelatedDirectoryChange = await playCommittedRecovery({
  kind: 'shared', retry: true, draftRevision: 4, currentSchemeId: 's:/预设', storeRevision: 5, targetRevision: 3,
})
check('目录变化但仍能确认原预设，按提交草稿版本补存',
  unrelatedDirectoryChange.result.ok &&
    JSON.stringify(unrelatedDirectoryChange.calls) === JSON.stringify([['target', 's:/预设'], ['persist', true, 4]]))
const changedWithNewDraft = await playCommittedRecovery({
  kind: 'shared', retry: true, draftRevision: 5, currentSchemeId: null, storeRevision: 4,
})
check('目标与草稿同时变化，描述两个事实且不重复补存',
  changedWithNewDraft.result.ok && JSON.stringify(changedWithNewDraft.calls) === JSON.stringify([['draft', 13]]) &&
    changedWithNewDraft.result.message.includes('目标已变化') && changedWithNewDraft.result.message.includes('较新草稿') &&
    !changedWithNewDraft.result.message.includes('已保存在方案库'))
const noDraft = await playCommittedRecovery({
  kind: 'shared', retry: true, draftRevision: 4, currentSchemeId: null, storeRevision: 4, hasDraft: false,
})
check('预设消失且没有草稿，提示没有可恢复的草稿，不重建预设',
  noDraft.result.ok && JSON.stringify(noDraft.calls) === JSON.stringify([['target', '']]) &&
    noDraft.result.message.includes('没有可恢复的草稿'))
const restoredFile = await playCommittedRecovery({ kind: 'import', retry: true, draftRevision: 4, currentSchemeId: 's:/预设' })
check('普通文件重读不产生第二次写入',
  restoredFile.result.ok && JSON.stringify(restoredFile.calls) === JSON.stringify([['target', 's:/预设']]))

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)