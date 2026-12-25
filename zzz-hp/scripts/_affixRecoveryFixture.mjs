// 小池回归与离线 Beam 对照共用真实事件。固定四、六号位后还有 28 档可分配。
import { eventFixture } from './_eventElementHarness.mjs'
import { mindscapeWithEffects, testAgent } from './_effectPipelineHarness.mjs'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { createEmptyBuffStatModifiers } from '../src/utils/calculatorUi.ts'
import { createGameAffixLibraryEntries, fifthBonusId, FIFTH_BONUS_ID } from '../src/utils/gameAffixRules.ts'
import { theoryContext, withTheoryMains } from '../src/utils/theoryLoadout.ts'

export const crit = 'substat:critRate'
export const pen = 'substat:pen'
export const rate = 'main:slot5:penRate'
export const flame = fifthBonusId('火')
export const physical = fifthBonusId('物理')
const mains = { 'main:slot4:critDmg': 1, 'main:slot6:externalAtkPercent': 1 }
const effect = (stat, value, id = stat) =>
  createEmptyBuffEffect({ id, stat, value, enabledDefault: true, applyTarget: 'team' })

export function recoveryCase(defense, { base = 750, extraCrit = 20, reduction = 50 } = {}) {
  const owner = testAgent('owner')
  Object.assign(owner.basePanel, { atk: 1500, critRate: 55, critDmg: 114 })
  const effects = [effect('critRate', extraCrit)]
  // 仅第二次出手应用减防。纯暴击样例没有穿透词条和减防。
  if (defense) effects.push(effect('dmgBonus', base))
  if (defense && reduction) effects.push(effect('reduceDefense', reduction, 'fixed'))
  const { context: ctx } = eventFixture({
    agents: [owner, testAgent('power')], damageType: 'normal', effects,
    skillDefinition: { multiplierMode: 'fixed', baseMult: 1600 },
  })
  ctx.panelContext.driveDiscs = ctx.driveDiscs = ['A', 'D'].map(id => ({
    id, name: id, twoPieceMods: createEmptyBuffStatModifiers(), twoPieceEffects: [],
    fourPieceBuffs: mindscapeWithEffects([])[0],
  }))
  ctx.enemyInput = { ...ctx.enemyInput, defense: defense ?? 953 }
  ctx.hits = ctx.hits.map((hit, i) => ({ ...hit,
    elementOverride: defense && i ? '物理' : '火', count: defense ? 101 - i : 1 }))
  const ids = [...Object.keys(mains), FIFTH_BONUS_ID, crit, ...(defense ? [rate, pen] : [])]
  const entries = createGameAffixLibraryEntries().filter(e => ids.includes(e.id))
  const loadout = { ctx, entries, fourId: 'A', twoId: 'D', maxTotalRolls: 30, extraCost: 1 }
  function fixed(fifth) {
    const base = theoryContext(ctx, { fourPieceDriveDiscId: 'A', twoPieceDriveDiscId: 'D' })
    return { ctx: withTheoryMains(base, { ...mains, [fifth]: 1 }),
      entries: entries.filter(e => e.group === '副词条'), maxTotalRolls: 28 }
  }
  return { loadout, fixed }
}
