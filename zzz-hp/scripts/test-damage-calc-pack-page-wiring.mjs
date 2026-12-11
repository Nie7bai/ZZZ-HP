/**
 * P4C2-B 页面接线回归：确认方案库三个入口都等待 IndexedDB 方案包 API，
 * 事务协调、冲突重试与失败保留都留在父页面。
 * 运行：npx vite-node scripts/test-damage-calc-pack-page-wiring.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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
check('恢复目标丢失不会应用空白', /if \(!record\) throw new Error\('已提交的目标方案无法读取'\)/.test(page))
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

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)