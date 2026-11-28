/**
 * 词条预设效果模板：从 target 编出的 spec 必须与适配器同构。
 * 运行：npx vite-node scripts/test-affix-effect-template.mjs
 */
import { adaptAffixLibraryEntry, effectInstanceToBuffEffect } from '../src/utils/effectAdapters.ts'
/** 读时兼容：单值字符串与数组都算（scope 数组改造期间的容错比较，不比数值） */
function sameScopes(value, expected) {
  const list = Array.isArray(value) ? value : value == null || value === '' ? [] : [value]
  return list.length === expected.length && list.every((item, index) => item === expected[index])
}

import {
  buildAffixEffectTemplate,
  mergeAffixEntryFromTemplate,
  parseAffixEffectTemplate,
} from '../src/utils/affixEffectTemplate.ts'
import {
  extraGainFromLibraryEntry,
  parseAffixPresetEntries,
  resolveAffixEntrySkillTargets,
  resolveAffixScopeForSave,
  setAffixSkillTargetMigrationIndex,
} from '../src/utils/affixLibrary.ts'
import { buildSkillTargetMigrationIndex } from '../src/utils/skillTargetMigration.ts'
import { effectMatchesContext } from '../src/utils/buffEffect.ts'
import { buildAffixEffectTemplate as buildBackendAffixEffectTemplate } from '../../zzz-hp-backend/src/utils/affixEffectTemplate.js'
import { affixEntry } from './_effectPipelineHarness.mjs'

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

console.log('\n[1] 十格形态的 panel: 仍是计数桶')
{
  const entry = affixEntry('substat:critRate', 'panel:critRate', 2.4)
  const template = buildAffixEffectTemplate(entry)
  const allocated = adaptAffixLibraryEntry(entry, 3)
  check('模板 allocation=count', template?.allocation === 'count')
  check('适配器仍是 count', allocated?.type === 'count')
  check('等效档数按每档折算', allocated?.type === 'count' && allocated.equivalentRolls === 3)
}

console.log('\n[2] panel: / gain: 模板与适配器同构')
{
  const panel = affixEntry('panel:penRate', 'panel:penRate', 24)
  const fromTarget = adaptAffixLibraryEntry(panel, 1)
  const stored = { ...panel, effectTemplate: buildAffixEffectTemplate(panel) ?? undefined }
  const fromStored = adaptAffixLibraryEntry(stored, 1)
  check('panel 模板是 effect', stored.effectTemplate?.allocation === 'effect')
  check('panel 阶段 external', stored.effectTemplate?.allocation === 'effect' && stored.effectTemplate.spec.stage === 'external')
  check('有无模板适配结果同构', JSON.stringify(fromTarget) === JSON.stringify(fromStored))
  check('panel 走 affix-panel', fromTarget?.type === 'effect' && fromTarget.instance.sourceFamily === 'affix-panel')

  const gain = {
    ...affixEntry('gain-basic', 'gain:dmgBonus', 15),
    scope: 'skill',
    skillCategory: 'basic',
  }
  const gainTemplate = buildAffixEffectTemplate(gain)
  const gainAlloc = adaptAffixLibraryEntry({ ...gain, effectTemplate: gainTemplate ?? undefined }, 1)
  check('gain 阶段 combatPreConvert', gainTemplate?.allocation === 'effect' && gainTemplate.spec.stage === 'combatPreConvert')
  check(
    '招式条件进 spec',
    gainTemplate?.allocation === 'effect' &&
      gainTemplate.spec.conditions.skillTargets?.[0]?.category === 'basic',
  )
  check('gain 走 affix-gain', gainAlloc?.type === 'effect' && gainAlloc.instance.sourceFamily === 'affix-gain')
}

console.log('\n[3] 读新优先：effectJson 条件能抬到条目上')
{
  const raw = [
    {
      id: 'gain-basic',
      label: '普攻增伤',
      target: 'gain:dmgBonus',
      perRoll: 15,
      cap: 1,
      group: '',
      rollCost: 1,
      enabledByDefault: true,
      effectJson: buildAffixEffectTemplate({
        id: 'gain-basic',
        label: '普攻增伤',
        target: 'gain:dmgBonus',
        perRoll: 15,
        cap: 1,
        group: '',
        rollCost: 1,
        enabledByDefault: true,
        scope: 'skill',
        skillCategory: 'basic',
      }),
    },
  ]
  const { entries, skipped } = parseAffixPresetEntries(raw)
  check('没有跳过', skipped === 0)
  check('抄上 scope=skill', sameScopes(entries[0]?.scope, ['skill']))
  check('抄上招式大类', entries[0]?.skillCategory === 'basic')
}

console.log('\n[4] 坏模板回退 target')
{
  const entry = affixEntry('panel:penRate', 'panel:penRate', 24)
  const parsed = parseAffixEffectTemplate({ version: 1, allocation: 'nope' })
  const allocated = adaptAffixLibraryEntry({ ...entry, effectTemplate: parsed ?? undefined }, 1)
  check('坏模板 parse 失败', parsed === null)
  check('仍能从 target 编出 panel 效果', allocated?.type === 'effect')
}

console.log('\n[scope 数组：表单保存不得静默压扁多值]')
{
  const original = ['attributeAnomaly', 'anomalyRelease']
  const kept = resolveAffixScopeForSave(original, 'attributeAnomaly', false)
  check(
    '未改动 scope → 原样保留多值数组',
    Array.isArray(kept) && kept.length === 2 && kept[0] === 'attributeAnomaly' && kept[1] === 'anomalyRelease',
  )
  const changed = resolveAffixScopeForSave(original, 'radiance', true)
  check('显式改动 scope → 写成该单元素数组', JSON.stringify(changed) === JSON.stringify(['radiance']))
  const normalized = resolveAffixScopeForSave(['attributeAnomaly', 'general'], 'attributeAnomaly', false)
  check('未改动时也按规则归一化（含 general → 只留 general）', JSON.stringify(normalized) === JSON.stringify(['general']))
}

const targetA = { kind: 'skill', skillId: 'A' }
const targetB = { kind: 'skill', skillId: 'B' }
const targetType = { kind: 'skillType', skillType: 'specialEnhanced' }
const conditionsTemplate = (conditions) => ({
  version: 1,
  allocation: 'effect',
  legacyTarget: 'gain:dmgBonus',
  spec: {
    version: 1,
    stat: 'dmgBonus',
    operation: 'add',
    stage: 'combatPreConvert',
    beneficiary: 'self',
    conditions,
  },
})
const gainEntry = (id) => affixEntry(id, 'gain:dmgBonus', 20)

console.log('\n[5] §2.4 读取优先级：顶层 > 模板，顶层空回退模板非空')
{
  const topNew = resolveAffixEntrySkillTargets({
    skillTargets: [targetType, targetA, targetB],
    effectTemplate: conditionsTemplate({ skillTargets: [targetB] }),
  })
  check(
    '顶层新目标完整压过模板',
    JSON.stringify(topNew.skillTargets) === JSON.stringify([targetType, targetA, targetB]),
  )
  const emptyTop = resolveAffixEntrySkillTargets({
    skillTargets: [],
    effectTemplate: conditionsTemplate({ skillTargets: [targetA] }),
  })
  check('顶层空数组回退模板非空', JSON.stringify(emptyTop.skillTargets) === JSON.stringify([targetA]))
  const pending = resolveAffixEntrySkillTargets({
    skillTargets: [targetA],
    skillTargetsPendingReview: true,
    effectTemplate: conditionsTemplate({ skillTargets: [targetB] }),
  })
  check(
    '顶层待补优先于模板与残留目标',
    pending.skillTargetsPendingReview === true &&
      JSON.stringify(pending.skillTargets) === JSON.stringify([targetA]),
  )
  const templateOnly = resolveAffixEntrySkillTargets({
    effectTemplate: conditionsTemplate({ skillTargets: [targetA, targetB] }),
  })
  check(
    '无顶层时读模板完整数组',
    JSON.stringify(templateOnly.skillTargets) === JSON.stringify([targetA, targetB]),
  )
  const templateBeatsLegacyTop = resolveAffixEntrySkillTargets({
    skillTargets: [{ category: 'special', subcategoryId: null }],
    effectTemplate: conditionsTemplate({ skillTargets: [targetA] }),
  })
  check(
    '模板新格式优先于顶层旧数组',
    JSON.stringify(templateBeatsLegacyTop.skillTargets) === JSON.stringify([targetA]),
  )
  const legacyTop = resolveAffixEntrySkillTargets({
    skillTargets: [{ category: 'special', subcategoryId: null }],
    effectTemplate: conditionsTemplate({ skillTargets: [{ category: 'basic', subcategoryId: null }] }),
  })
  check(
    '两处皆旧时取顶层旧数组',
    JSON.stringify(legacyTop.skillTargets) === JSON.stringify([{ category: 'special', subcategoryId: null }]),
  )
  const alias = resolveAffixEntrySkillTargets({ skillCategory: 'basic' })
  check(
    '目录暂缺保留旧单项限制且不误标待补',
    alias.catalogAvailable === false &&
      alias.skillTargetsPendingReview === false &&
      JSON.stringify(alias.skillTargets) === JSON.stringify([{ category: 'basic', subcategoryId: null }]),
  )
}

console.log('\n[6] §3.1 目录就绪后转换旧来源')
{
  const index = buildSkillTargetMigrationIndex({ skills: [], skillSubcategories: [] })
  setAffixSkillTargetMigrationIndex(index)
  try {
    const converted = resolveAffixEntrySkillTargets({ skillCategory: 'special' })
    check(
      '旧整类经 P2 转成类型目标',
      converted.catalogAvailable === true &&
        JSON.stringify(converted.skillTargets) === JSON.stringify([{ kind: 'skillType', skillType: 'special' }]),
    )
    const missing = resolveAffixEntrySkillTargets({
      skillTargets: [{ category: 'follow_up', subcategoryId: 'missing-sub' }],
    })
    check(
      '无对应旧目标置待补',
      missing.skillTargetsPendingReview === true && missing.skillTargets.length === 0,
    )
    const saved = buildAffixEffectTemplate({ ...gainEntry('gain-special'), skillCategory: 'special' })
    check(
      '模板保存写入转换后的完整目标',
      JSON.stringify(saved?.spec?.conditions?.skillTargets) ===
        JSON.stringify([{ kind: 'skillType', skillType: 'special' }]),
    )
  } finally {
    setAffixSkillTargetMigrationIndex(null)
  }
}

console.log('\n[7] 有效新目标优先，损坏目标不扩到全部')
{
  const template = conditionsTemplate({ skillTargets: [], skillTargetsPendingReview: true })
  const top = { ...gainEntry('canonical-a'), skillTargets: [targetA], effectTemplate: template }
  const select = (entry) => {
    const gain = extraGainFromLibraryEntry(entry, 1).effects[0]
    const result = adaptAffixLibraryEntry(entry, 1)
    return [gain, effectInstanceToBuffEffect(result.instance)]
  }
  for (const effect of select(top)) {
    check('旧模板待补不能遮盖有效顶层目标', !effect.skillTargetsPendingReview &&
      JSON.stringify(effect.skillTargets) === JSON.stringify([targetA]))
  }
  const invalid = { ...top, skillTargets: [{ kind: 'skillType', skillType: 'invalid-type' }],
    effectTemplate: conditionsTemplate({ skillTargets: [targetB] }) }
  for (const effect of select(invalid)) {
    check('不支持的类型回退模板有效目标', JSON.stringify(effect.skillTargets) === JSON.stringify([targetB]))
  }
  const cleared = buildAffixEffectTemplate({ ...gainEntry('cleared'), skillTargets: [], scope: ['skill', 'anomalyRelease'] })
  check('取消限制保留异放作用域', JSON.stringify(cleared.spec.conditions.scope) === JSON.stringify(['anomalyRelease']))
  check('明确不限招式保存空目标', JSON.stringify(cleared.spec.conditions.skillTargets) === '[]')
}

if (failed) {
  console.log(`\n结果：${passed} passed, ${failed} failed`)
  process.exit(1)
}
console.log(`\n结果：${passed} passed, 0 failed`)
