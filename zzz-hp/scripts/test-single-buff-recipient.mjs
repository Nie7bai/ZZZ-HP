import assert from 'node:assert/strict'
import { extractAgentBuffItems } from '../../zzz-hp-backend/src/services/nanoka/nanokaBuffExtractor.js'
import { normalizeBuffEffect, packFromEffects } from '../src/utils/buffEffect.ts'
import {
  collectAllBuffEffects, collectPanelBuffMods, createEmptyMultiSlotBuffSelection, buildDefaultBuffSelection,
  resolveBuffSelectionForSlot, mergeDefaultBuffSelectionIntoMulti, setBuffEffectEnabled,
} from '../src/utils/panelBuffCalc.ts'
import { buildFlowBuffTableColumns } from '../src/utils/flowBuffTable.ts'
import { chooseRecipient, pruneRecipients, recipientSlot } from '../src/utils/singleBuffRecipient.ts'
import { makePanelCtx, mindscapeWithEffects, testAgent, testSlot } from './_effectPipelineHarness.mjs'

const single = (id, stat, value, singleGroup) => normalizeBuffEffect({
  id, stat, value, kind: 'fixed', applyTarget: 'single', singleGroup,
})
const bonus = single('a', 'dmgBonus', 20, '激励')
const linked = single('b', 'critRate', 12, '激励')
const other = single('c', 'critDmg', 10, '振奋')
const pack = packFromEffects([bonus])
assert.equal(pack.teamMods.dmgBonus, 0)
assert.equal(pack.selfMods.dmgBonus, 0)
const ranks = mindscapeWithEffects([bonus, other])
ranks[1] = mindscapeWithEffects([linked])[0]
const agents = [testAgent('leader', { mindscapeBuffs: ranks }), testAgent('left'), testAgent('right')]
const team = agents.map(a => testSlot(a.id, 1))
const multi = createEmptyMultiSlotBuffSelection()
const ctx = makePanelCtx({ teamSlots: team, agents, slotBuffSelections: multi })
const list = collectAllBuffEffects(ctx)
const items = list.filter(i => i.effect.applyTarget === 'single')
assert.equal(items.length, 3)
assert.ok(items.every(item => item.group === '单角色增益'))
const get = stat => items.find(i => i.effect.stat === stat).effect
for (const mainSlotIndex of [0, 1, 2]) {
  const entries = collectAllBuffEffects({ ...ctx, mainSlotIndex })
  assert.equal(entries.filter(i => i.effect.applyTarget === 'single').length, 3)
  mergeDefaultBuffSelectionIntoMulti(multi, mainSlotIndex, entries, buildDefaultBuffSelection(entries))
}
function panels(selection = multi, teamSlots = team) {
  return [0, 1, 2].map(mainSlotIndex => {
    const buffSelection = resolveBuffSelectionForSlot(selection, mainSlotIndex, items)
    const mods = collectPanelBuffMods({ ...ctx, mainSlotIndex, teamSlots, buffSelection, slotBuffSelections: selection })
    return [mods.dmgBonus, mods.critRate, mods.critDmg]
  })
}
const columns = () => buildFlowBuffTableColumns({ items, slotLabels: agents.map(a => a.name),
  recipientSelection: multi.team, teamSlots: team })
const zero = [0, 0, 0]
const none = [zero, zero, zero]
assert.deepEqual(panels(), none, '旧方案、未选受益人均不生效')
assert.ok(columns().every(c => c.beneficiarySlots.length === 0))
const choose = (effect, slot) => chooseRecipient(multi.team, effect, team, 0, slot)
choose(get('dmgBonus'), 1)
assert.deepEqual(panels(), [zero, [20, 12, 0], zero], '同状态跨影画只给一人')
assert.deepEqual(columns().find(c => c.key === get('critRate').id).beneficiarySlots, [1])
assert.equal(recipientSlot(get('critRate'), multi.team, team, 0), 1)
const saved = JSON.parse(JSON.stringify(multi))
choose(get('critDmg'), 0)
choose(get('critRate'), 2)
assert.deepEqual(panels(), [[0, 0, 10], zero, [20, 12, 0]], '状态隔离、改选清除旧人、允许指定施放者')
assert.deepEqual(panels(saved), [zero, [20, 12, 0], zero], '恢复方案不串用后来选择')
setBuffEffectEnabled(multi, 1, get('critRate').id, 'single', false)
assert.deepEqual(panels(), [[0, 0, 10], zero, [20, 0, 0]], '选人共用，开关独立')
choose(get('critDmg'), null)
choose(get('dmgBonus'), null)
assert.deepEqual(panels(), none, '清除后不回退自身')
choose(get('dmgBonus'), 99)
assert.deepEqual(panels(), none)
const changed = [team[0], team[2], team[1]]
assert.deepEqual(panels(saved, changed), none, '换人不会把收益交给顶替者')
pruneRecipients(saved.team, changed)
assert.deepEqual(panels(saved), none, '换回也不复活旧选择')
const [x, y] = ['x', 'y'].map(id => single('agent-0-0::block::' + id, 'critDmg', 5))
choose(x, 0)
assert.equal(recipientSlot(y, multi.team, team, 0), 0, '未命名状态按效果块关联')
assert.equal(recipientSlot(y, multi.team, [team[1], team[0], team[2]], 0), null)
assert.equal(recipientSlot({ ...y, id: 'agent-0-0::other::y' }, multi.team, team, 0), null)
// 原文 → 采集 → 前端归一化 → 角色实际收益。基础档与附加档共用人选，开关分开。
const raw = '甲发动[挥舞]时，自身攻击力提升，提升数值等同于甲20%初始攻击力，最高不超过500点，持续22秒，发动[挥舞]并消耗[水珠]时，该增益效果翻倍，最高不超过1000点。队伍中其他角色通过[快速支援]入场时，该增益效果将传递给对应的角色，并刷新其持续时间。'
const { items: parsed } = extractAgentBuffItems({ detail: { name: '甲', passive: { level: [{ level: 1, desc: [raw] }] } },
  nanokaId: '100', agent: { id: 'leader', name: '甲', profession: '强攻' } })
const gains = parsed[0].effects.map(k => normalizeBuffEffect(k.layerC))
assert.deepEqual(gains.map(e => [e.applyTarget, e.enabledDefault]), [['single', true], ['single', false]])
const config = createEmptyMultiSlotBuffSelection()
const sample = makePanelCtx({ teamSlots: team, agents: [testAgent('leader', { mindscapeBuffs: mindscapeWithEffects(gains) }), ...agents.slice(1)],
  slotBuffSelections: config })
const group = collectAllBuffEffects(sample)
mergeDefaultBuffSelectionIntoMulti(config, 0, group, buildDefaultBuffSelection(group))
const atk = value => [0, 1, 2].map(mainSlotIndex => collectPanelBuffMods({
  ...sample, mainSlotIndex, buffSelection: resolveBuffSelectionForSlot(config, mainSlotIndex, group),
  panelSourceValuesBySlot: new Map([[0, { external: { atk: value } }], [1, { external: { atk: 100 } }]]),
}).atk)
assert.deepEqual(atk(2000), [0, 0, 0])
chooseRecipient(config.team, group[0].effect, team, 0, 1)
assert.deepEqual(atk(2000), [0, 400, 0])
assert.deepEqual(atk(3000), [0, 500, 0])
setBuffEffectEnabled(config, 1, group[1].effect.id, 'single', true)
assert.deepEqual(atk(2000), [0, 800, 0])
assert.deepEqual(atk(3000), [0, 1000, 0])
chooseRecipient(config.team, group[1].effect, team, 0, 0)
assert.deepEqual(atk(3000), [1000, 0, 0])
// 自身已有一份的增益，选择和读回都不能把第二份给本人。普通持有者仍可选本人。
const paired = normalizeBuffEffect({ ...group[0].effect, singleTeammateOnly: true })
assert.equal(paired.singleTeammateOnly, true)
assert.equal(recipientSlot(paired, config.team, team, 0), null, '旧方案中选了本人也不生效')
chooseRecipient(config.team, paired, team, 0, 0)
assert.equal(recipientSlot(paired, config.team, team, 0), null)
chooseRecipient(config.team, paired, team, null, 1)
assert.equal(recipientSlot(paired, config.team, team, null), null)
chooseRecipient(config.team, paired, team, 0, 2)
assert.equal(recipientSlot(paired, config.team, team, 0), 2)
assert.equal(recipientSlot(paired, config.team, [team[0], team[1], team[0]], 0), null)
const duoSource = '甲和入场角色的攻击力提升，提升效果等同于甲初始攻击力的20%，最高不超过500点。'
const duoRaw = extractAgentBuffItems({ detail: { name: '甲', passive: { level: [{ level: 1, desc: [duoSource] }] } },
  nanokaId: '101', agent: { id: 'leader', name: '甲', profession: '强攻' } })
const duoEffects = duoRaw.items[0].effects.map(k => normalizeBuffEffect({ ...k.layerC, enabledDefault: true }))
const choice = createEmptyMultiSlotBuffSelection()
const pairCtx = makePanelCtx({ teamSlots: team, agents: [testAgent('leader', { mindscapeBuffs: mindscapeWithEffects(duoEffects) }), ...agents.slice(1)],
  slotBuffSelections: choice })
const pairItems = collectAllBuffEffects(pairCtx)
const partner = pairItems.find(i => i.effect.applyTarget === 'single').effect
assert.ok(partner.singleTeammateOnly)
mergeDefaultBuffSelectionIntoMulti(choice, 0, pairItems, buildDefaultBuffSelection(pairItems))
const pairPanel = () => [0, 1, 2].map(mainSlotIndex => collectPanelBuffMods({
  ...pairCtx, mainSlotIndex, buffSelection: resolveBuffSelectionForSlot(choice, mainSlotIndex, pairItems),
  panelSourceValuesBySlot: new Map([[0, { external: { atk: 2000 } }], [1, { external: { atk: 100 } }]]),
}).atk)
assert.deepEqual(pairPanel(), [400, 0, 0])
chooseRecipient(choice.team, partner, team, 0, 0)
assert.deepEqual(pairPanel(), [400, 0, 0])
chooseRecipient(choice.team, partner, team, 0, 1)
assert.deepEqual(pairPanel(), [400, 400, 0])
chooseRecipient(choice.team, partner, team, 0, 2)
assert.deepEqual(pairPanel(), [400, 0, 400])
console.log('单角色增益选择、分组、结算、流程列和恢复通过')
