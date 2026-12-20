import assert from 'node:assert/strict'
import { simplifyText } from '../../zzz-hp-backend/src/services/nanoka/nanokaBuffExtractor.js'
import { normalizeBuffEffect, resolveConvertValueDetail, resolveEffectBaseValue } from '../src/utils/buffEffect.ts'
import { createNanokaBuffDraft, nanokaDraftApplyRows } from '../src/utils/nanokaBuffDraft.ts'

// 只走编辑器内存草稿和正式计算函数，不调用网络或持久化接口。
function preview(text) {
  const { effects } = simplifyText({ text, origin: 'test' })
  const rows = effects.map((k) => ({
    ...k, key: k.id, itemSlot: 'core', itemSlotLabel: '核心被动', source: 'passive.core', containerIndex: 0,
    title: '核心被动', rawText: text, gain: k.layerC && normalizeBuffEffect(k.layerC), included: true, dirty: {},
  }))
  const draft = createNanokaBuffDraft('agent', rows)
  return nanokaDraftApplyRows('agent', draft, rows).map((row) => row.effect)
}

function amount(effect, from, base) {
  return resolveConvertValueDetail(effect, {}, null, {
    external: { [from]: base }, final: { [from]: 99999 },
  }).amount
}

const energy = preview('初始能量自动回复大于1.8点时，超过部分每拥有0.1点初始能量自动回复，异常掌控额外提升2.5点，造成的伤害提升2%，造成的伤害最多提升20%，异常掌控最多提升25点。')
assert.deepEqual(energy.map((e) => e.stat), ['anomalyControl', 'dmgBonus'])
for (const [base, expected] of [[120, [0, 0]], [180, [0, 0]], [190, [2.5, 2]], [215, [8.75, 7]], [280, [25, 20]], [400, [25, 20]]]) {
  assert.deepEqual(energy.map((e) => amount(e, 'energyRegen', base)), expected)
}

const [attack, defense] = preview('基于初始穿透率每1%，全队攻击力和防御力分别提升8点和6.5点，至多提升468点防御力和576点攻击力。')
assert.equal(attack.applyTarget, 'team')
assert.equal(defense.applyTarget, 'team')
for (const [base, a, d] of [[0, 0, 0], [20, 160, 130], [72, 576, 468], [100, 576, 468]]) {
  assert.equal(amount(attack, 'penRate', base), a)
  assert.equal(amount(defense, 'penRate', base), d)
}

const [critical] = preview('根据自身初始攻击力的0.03%提升自身的暴击伤害，最多提升105%。')
assert.deepEqual([0, 3000, 3500, 4000].map((v) => amount(critical, 'atk', v)), [0, 90, 105, 105])
const [fixed, proportional] = preview('全队攻击力提升，提升数值等同于自身20%初始攻击力+100点，最高不超过600点。')
assert.deepEqual([0, 2000, 2500, 4000].map((v) => fixed.value + amount(proportional, 'atk', v)), [100, 500, 600, 600])

const [stack, full] = preview('全队角色获得一层[微光]，最多叠加3层，持续10秒。每拥有一层[微光]，暴击率提升2.5%，满层时，装备者的攻击力提升60点。')
assert.deepEqual([0, 1, 2, 3, 8].map((n) => resolveEffectBaseValue(stack, n)), [0, 2.5, 5, 7.5, 7.5])
assert.equal(stack.applyTarget, 'team')
assert.equal(full.kind, 'fixed')
assert.equal(full.applyTarget, 'self')
assert.equal(resolveEffectBaseValue(full, 3), 60)
assert.equal(preview('每层[微光]使暴击率提升3%，最多提升10%。防御力提升20点。').length, 1)
console.log('复杂增益在采集、内存草稿、计算之间保持一致')
