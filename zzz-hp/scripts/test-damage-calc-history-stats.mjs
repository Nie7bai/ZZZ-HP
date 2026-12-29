import { createEmptyExternalPanel } from '../src/types/calculatorPanel.ts'
/**
 * 运行时验证：方案库角色数与事件数统计
 *
 * 运行：npm run test:history-stats
 */

import { IDBFactory } from 'fake-indexeddb'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { importDamageCalcHistoryIntoStorage, schemeStats } from '../src/utils/damageCalcHistory.ts'

const storage = createCalculatorStorage({ factory: new IDBFactory(), databaseName: 'history-stats-old-pack' })
const importPack = (file) => importDamageCalcHistoryIntoStorage(file, { storage, mode: 'replace' })
const listSchemes = async () => Object.values((await storage.readFullSnapshot()).store.schemes)

let failed = 0
const check = (name, actual, expected) => {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  const ok = a === e
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      期望 ${e}\n      实际 ${a}`}`)
}

check(
  'v3 方案按所有槽位的流程条目计数',
  schemeStats({
    teamSlots: [{ agentId: 'alice' }, { agentId: '' }, { agentId: 'carol' }],
    slots: [
      { flow: [{ id: 'a', count: 1, skillId: 'test', skillSource: 'preset' }, { id: 'b', count: 1, skillId: 'test', skillSource: 'preset' }] },
      { flow: [] },
      { flow: [{ id: 'c', count: 1, skillId: 'test', skillSource: 'preset' }] },
    ],
  }),
  { charN: 2, skillN: 3 },
)

check(
  '编号无法追溯的旧流程不混入可用出招统计',
  schemeStats({ teamSlots: [{ agentId: 'alice' }], slots: [{ flow: [{ id: 'a' }, {}] }] }),
  { charN: 1, skillN: 0 },
)

check(
  'v3 槽位存在时不再读取废弃事件字段',
  schemeStats({
    teamSlots: [],
    slots: [],
    directEvents: [{}, {}],
    anomalyEvents: [{}],
  }),
  { charN: 0, skillN: 0 },
)

check(
  '旧方案没有槽位数据时兼容废弃事件字段',
  schemeStats({
    teamSlots: [{ agentId: 'alice' }],
    directEvents: [{}, {}],
    anomalyEvents: [{}],
  }),
  { charN: 1, skillN: 3 },
)

const importAndReadStats = async (entry) => {
  const importResult = await importPack(
    JSON.stringify({
      type: 'zzz-hp-schemes',
      version: 9,
      exportedAt: Date.now(),
      dirs: {},
      schemes: { [entry.id]: entry },
      currentId: entry.id,
    }),
  )
  const importedEntries = await listSchemes()
  return {
    added: importResult.added,
    skipped: importResult.skipped,
    errors: importResult.errors,
    listed: importedEntries.length,
    stats: importedEntries[0] ? schemeStats(importedEntries[0]) : null,
  }
}

const partialEntryBase = {
  activeSlot: 0,
  selectedBangbooId: 'none',
  bangbooRefine: 1,
  panelCalcMode: 'panel',
  customSkills: [],
  panelState: {},
}
const acceptedPartialStats = {
  added: 1,
  skipped: 0,
  errors: [],
  listed: 1,
  stats: { charN: 1, skillN: 0 },
}

check(
  '导入缺少 flow 的槽位后仍能统计摘要',
  await importAndReadStats({
    ...partialEntryBase,
    id: 's:/partial',
    name: 'partial',
    savedAt: 1,
    teamSlots: [{ agentId: 'alice' }],
    slots: [{}],
  }),
  acceptedPartialStats,
)

check(
  '导入含空角色槽的方案后仍能统计摘要',
  await importAndReadStats({
    ...partialEntryBase,
    id: 's:/partial-team',
    name: 'partial-team',
    savedAt: 2,
    teamSlots: [{agentId:''}, { agentId: 'alice' }],
    slots: [],
  }),
  acceptedPartialStats,
)

/**
 * 冲击力（2026-09-12 新增的转模来源属性）必须能随方案存盘、读回还在。
 *
 * 回归意图：它是新增字段，若清洗环节按字段白名单过滤就会**静默丢掉** ——
 * 用户填了冲击力、青衣转模却还是 0，而且看不出哪儿错了。
 */
const readBackPanel = async (entry) => {
  await importPack(
    JSON.stringify({
      type: 'zzz-hp-schemes',
      version: 9,
      exportedAt: Date.now(),
      dirs: {},
      schemes: { [entry.id]: entry },
      currentId: entry.id,
    }),
  )
  const listed = await listSchemes()
  // 导入会重写 id（`s:/impact` → `s:/impact-panel`），按名字找回来
  return listed.find((item) => item.name === entry.name) ?? null
}

check(
  '面板的冲击力随方案存盘后读回仍在',
  (await readBackPanel({
    ...partialEntryBase,
    id: 's:/impact',
    name: 'impact-panel',
    savedAt: 3,
    teamSlots: [{ agentId: 'alice', panelSources: {
      active:'imported', importedPanel: { ...createEmptyExternalPanel(), hp:12000, atk:3000, impact:170},
    } }],
    slots: [],
  }))?.teamSlots[0]?.panelSources?.importedPanel?.impact,
  170,
)

console.log('')
console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
