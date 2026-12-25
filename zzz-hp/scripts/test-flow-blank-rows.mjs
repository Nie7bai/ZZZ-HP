// 编排空白行只属于界面。检查移动、草稿和方案包，不调用伤害结算。
import assert from 'node:assert/strict'
import { ref } from 'vue'
import { IDBFactory } from 'fake-indexeddb'
import { useFlowSequence } from '../src/composables/useFlowSequence.ts'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { exportDamageCalcHistoryFromStorage, importDamageCalcHistoryIntoStorage } from '../src/utils/damageCalcHistory.ts'
import { resolveDraftWriteMode } from '../src/utils/draftWriteMode.ts'
import { normalizeFlowVariantArchive, splitSharedPreparation, flowArchiveForStorage } from '../src/utils/skillFlowVariants.ts'

const flow = ['a', 'b'].map(id => ({
  id, preparedId: 'p', count: 1, ownerAgentId: 'agent', staggerPhase: 'normal', critMode: 'expected',
}))
const active = ref(0)
const notes = ref([])
const editor = useFlowSequence(() => flow, active, notes, () => true)
const order = () => editor.sequence.value.map(row => row.entry?.id ?? row.blank.note)
editor.addBlank()
editor.addBlank()
const [first, second] = notes.value
editor.editBlank(first.id, '开场')
editor.moveRow(first.id, 0)
editor.moveRow(second.id, 2)
assert.deepEqual(order(), ['开场', 'a', '', 'b'])
assert.deepEqual(editor.ordinals.value, [0, 1, 0, 2])
assert.deepEqual(flow.map(entry => entry.id), ['a', 'b'])
editor.moveRow('b', 1)
assert.deepEqual(order(), ['开场', 'b', 'a', ''])
editor.removeEntry('b')
assert.deepEqual(order(), ['开场', 'a', ''])
active.value = 1
assert.deepEqual(order(), ['a'])
editor.addBlank()
active.value = 0
assert.deepEqual(order(), ['开场', 'a', ''])

const base = {
  savedAt: 1, teamSlots: [{ agentId: 'agent', rank: 0, wengineId: '', wengineRefine: 1 }], activeSlot: 0,
  selectedBangbooId: 'none', bangbooRefine: 1, panelCalcMode: 'panel', panelState: {},
}
const plain = { id: 'flow-1', kind: 'editable', name: '旧流程', slots: [
  { prepared: [{ id: 'p', skillId: 'skill',skillSource:'custom' }], flow }, { prepared: [], flow: [] }, { prepared: [], flow: [] },
] }
const blankRows = JSON.parse(JSON.stringify(notes.value))
const annotated = { ...plain, id: 'flow-2', name: '有备注', blankRows }
const archive = { activeId: 'flow-2', variants: [plain, annotated] }
const restored = splitSharedPreparation(normalizeFlowVariantArchive(archive))
assert.deepEqual(flowArchiveForStorage(restored.archive, restored.prepared), archive)
const invalid = { ...annotated, blankRows: [{ ...blankRows[0], id: 'a' }] }
const mixed = normalizeFlowVariantArchive({ ...archive, variants: [plain, invalid] })
assert.equal(mixed.activeId, null)
assert.equal(mixed.variants[1].kind, 'isolated')
assert.deepEqual(JSON.parse(mixed.variants[1].rawJson), invalid)

const factory = new IDBFactory()
const open = databaseName => createCalculatorStorage({ databaseName, factory })
const storage = open('blank-draft')
const draft = { ...base, flowVariants: archive }
await storage.saveWorkingDraftV4({ draft, expectedDraftRevision: (await storage.readWorkingDraft()).revision })
const updated = structuredClone(draft)
updated.flowVariants.variants[1].blankRows[0].note = '第 2 轮 <备注>'
assert.equal(resolveDraftWriteMode(updated, draft), 'slots-only')
await storage.saveWorkingDraftV4({ draft: updated, writeMode: 'slots-only',
  expectedDraftRevision: (await storage.readWorkingDraft()).revision })
assert.deepEqual((await open('blank-draft').readWorkingDraft()).draft.flowVariants, updated.flowVariants)

await storage.commitSchemeIdentityBatchV4({customSkills:{put:[{id:'skill', name:'普攻',source:'custom',damageType:'normal',multiplierMode:'fixed',baseMult:100}]}})
await storage.createSchemeV4({ entry: { ...base, id: 's:/空白行', name: '空白行', order: 0, folder: '', flowVariants: archive } })
const pack = await exportDamageCalcHistoryFromStorage({ storage })
for (const mode of ['merge', 'replace']) {
  const dest = open('blank-' + mode)
  assert.equal((await importDamageCalcHistoryIntoStorage(pack, { storage: dest, mode })).added, 1)
  const [saved] = Object.values((await open('blank-' + mode).readFullSnapshot()).store.schemes)
  // 合并导入会给没有定义的可选技能组字段补 undefined，比较文件实际保存的内容。
  assert.deepEqual(JSON.parse(JSON.stringify(saved.flowVariants)), archive)
}
console.log('空白行通过：顺序与槽位、旧版与异常数据隔离、草稿、方案包合并及覆盖往返')
