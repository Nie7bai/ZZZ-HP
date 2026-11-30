/**
 * 五大类技能等级 → 有效倍率 + nanoka 重导入只动倍率
 * 运行：npx vite-node scripts/test-skill-talent-levels.mjs
 */
import assert from 'node:assert/strict'
import {
  computeNanokaBaseMultPercent,
  createDefaultSkillTalentLevels,
  fillSkillTalentLevels,
  resolveEffectiveBaseMult,
  resolveSkillTalentLevelKey,
  skillTalentLevelBoundsForRank,
} from '../src/utils/skillTalentLevels.ts'
import {
  computeBaseMultPercent,
  planAgentImport,
} from '../../zzz-hp-backend/scripts/import-nanoka-skills.mjs'

let failed = 0
function check(name, actual, expected) {
  try {
    assert.deepEqual(actual, expected)
    console.log(`PASS  ${name}`)
  } catch (err) {
    failed += 1
    console.log(`FAIL  ${name}`)
    console.log(`  期望 ${JSON.stringify(expected)}`)
    console.log(`  实际 ${JSON.stringify(actual)}`)
    console.log(`  ${err instanceof Error ? err.message : err}`)
  }
}

console.log('=== 1. 类型 → 大类键 ===')
check('basic', resolveSkillTalentLevelKey(['basic']), 'basic')
check('dash→dodge', resolveSkillTalentLevelKey(['dash']), 'dodge')
check('dodgeCounter→dodge', resolveSkillTalentLevelKey(['dodgeCounter']), 'dodge')
check('specialEnhanced→special', resolveSkillTalentLevelKey(['specialEnhanced']), 'special')
check('chain→chainUltimate', resolveSkillTalentLevelKey(['chain']), 'chainUltimate')
check('ultimate→chainUltimate', resolveSkillTalentLevelKey(['ultimate']), 'chainUltimate')
check('followUp only → null', resolveSkillTalentLevelKey(['followUp']), null)
check('followUp+special → special', resolveSkillTalentLevelKey(['followUp', 'special']), 'special')

console.log('=== 1b. 影画 → 技能等级上下限 ===')
check('0影', skillTalentLevelBoundsForRank(0), { min: 1, max: 12 })
check('2影', skillTalentLevelBoundsForRank(2), { min: 1, max: 12 })
check('3影', skillTalentLevelBoundsForRank(3), { min: 3, max: 14 })
check('4影', skillTalentLevelBoundsForRank(4), { min: 3, max: 14 })
check('5影', skillTalentLevelBoundsForRank(5), { min: 5, max: 16 })
check('6影', skillTalentLevelBoundsForRank(6), { min: 5, max: 16 })
check('0影钳 16→12', fillSkillTalentLevels({ basic: 16 }, 0).basic, 12)
check('5影钳 1→5', fillSkillTalentLevels({ basic: 1 }, 5).basic, 5)
check('3影保留 12', fillSkillTalentLevels({ basic: 12 }, 3).basic, 12)

check('0影默认上限', createDefaultSkillTalentLevels(0).basic, 12)
check('3影默认上限', createDefaultSkillTalentLevels(3).basic, 14)
check('5影默认上限', createDefaultSkillTalentLevels(5).basic, 16)
check('缺省填空→档位上限', fillSkillTalentLevels(null, 4).special, 14)

console.log('\n=== 2. nanoka L 公式（与导入脚本一致） ===')
const pct = 3120
const growth = 210
check('L1', computeNanokaBaseMultPercent(pct, growth, 1), 31.2)
check('L12', computeNanokaBaseMultPercent(pct, growth, 12), computeBaseMultPercent(pct, growth, 12))
check('L7', computeNanokaBaseMultPercent(pct, growth, 7), computeBaseMultPercent(pct, growth, 7))

console.log('\n=== 3. resolveEffectiveBaseMult ===')
const nanokaSkill = {
  baseMult: computeNanokaBaseMultPercent(pct, growth, 12),
  damageType: 'direct',
  skillTypes: ['special'],
  multSource: 'nanoka',
  multiplierMode: 'growth',
  multiplierTalentLevelKey: 'special',
  damagePercentage: pct,
  damagePercentageGrowth: growth,
}
const levels = { ...createDefaultSkillTalentLevels(), special: 7 }
check(
  'nanoka special L7',
  resolveEffectiveBaseMult(nanokaSkill, levels).baseMult,
  computeNanokaBaseMultPercent(pct, growth, 7),
)
check('nanoka 缺省 L12', resolveEffectiveBaseMult(nanokaSkill, null).baseMult, nanokaSkill.baseMult)
check(
  '固定倍率用定义值',
  resolveEffectiveBaseMult(
    { ...nanokaSkill, multSource: null, multiplierMode: 'fixed', baseMult: 88 },
    levels,
  ).baseMult,
  88,
)
check('自建成长也按本次等级计算',
  resolveEffectiveBaseMult({ ...nanokaSkill, multSource: null }, levels).baseMult,
  computeNanokaBaseMultPercent(pct, growth, 7),
)
check(
  '异常不缩放',
  resolveEffectiveBaseMult(
    { ...nanokaSkill, damageType: 'attributeAnomaly', baseMult: 50 },
    levels,
  ).baseMult,
  50,
)
check(
  '异放按等级缩放（CAL：225+20*(L-1)）',
  resolveEffectiveBaseMult(
    {
      ...nanokaSkill,
      damageType: 'anomalyRelease',
      skillTypes: [],
      radianceTalentKey: 'basic',
      multiplierTalentLevelKey: 'basic',
      damagePercentage: 22500,
      damagePercentageGrowth: 2000,
      baseMult: 445,
    },
    { ...levels, basic: 14 },
    3,
  ).baseMult,
  485,
)
check(
  '仅 followUp 不缩放',
  resolveEffectiveBaseMult(
    { ...nanokaSkill, skillTypes: ['followUp'], multiplierMode: 'fixed', baseMult: 40 },
    levels,
  ).baseMult,
  40,
)
check(
  'chain+ultimate 共用 chainUltimate',
  resolveEffectiveBaseMult(
    { ...nanokaSkill, skillTypes: ['ultimate'], multiplierTalentLevelKey: 'chainUltimate' },
    { ...levels, chainUltimate: 5 },
  ).baseMult,
  computeNanokaBaseMultPercent(pct, growth, 5),
)

console.log('\n=== 4. nanoka overwrite 只更新倍率相关 ===')
const existing = {
  id: 'sk-a',
  agentId: 'agent-a',
  name: '普攻伤害倍率',
  damageType: 'direct',
  skillTypes: ['basic'],
  element: '火',
  note: '手改备注',
  baseMult: 10,
  multiplierCorrectionPercent: 100,
  isPolarDisorder: false,
  multiplierMode: 'growth',
  multiplierTalentLevelKey: 'basic',
  damagePercentage: 1000,
  damagePercentageGrowth: 0,
  settlementMult: 0,
  multSource: null,
  creationSource: 'nanoka',
}
const importInput = {
  agent: { id: 'agent-a', element: '冰' },
  level: 11,
  detail: { skill: { special: { description: [{
    name: '普攻伤害倍率',
    param: [{ name: '伤害倍率', param: { n1: { main: 3000, growth: 100 } } }],
  }] } } },
  existingSkills: [existing],
}
assert.throws(() => planAgentImport({
  ...importInput,
  existingSkills: [{ ...existing, buffAnchorId: 'anchor-manual' }],
}), { code: 'LEGACY_SKILL_CONDITION' })
const { report, planned } = planAgentImport(importInput)
check('overwrite 条数', report.overwrite.length, 1)
const doc = planned[0]?.doc
check('保留 skillTypes', doc?.skillTypes, ['basic'])
check('保留 element', doc?.element, '火')
check('保留 note', doc?.note, '手改备注')
check('保留创建来源和旧倍率来源标记', [doc?.creationSource, doc?.multSource], ['nanoka', null])
check('覆写成长时延用旧招式的技能等级类别', [doc?.multiplierMode, doc?.multiplierTalentLevelKey], ['growth', 'basic'])
check('写入 damagePercentage', doc?.damagePercentage, 3000)
check('写入 growth', doc?.damagePercentageGrowth, 100)
check('写入 baseMult', doc?.baseMult, 40)
const protectedPlan = planAgentImport({
  ...importInput,
  existingSkills: [{ ...existing, creationSource: 'manual', multSource: 'nanoka' }],
})
check('已有旧倍率标记的自建招式仍受保护', protectedPlan.planned.length, 0)
check('受保护命中原招式 ID', protectedPlan.report.existingManual.map(item => item.id), ['sk-a'])

if (failed) {
  console.error(`\n${failed} 项失败`)
  process.exitCode = 1
} else {
  console.log('\n全部通过')
}
