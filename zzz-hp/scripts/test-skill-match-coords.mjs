/**
 * 运行时验证：招式类型多坐标匹配
 *
 * 1. 硬编码的 3 个旧公共招式小类 id 必须真实存在
 * 2. 未提供 coords 时行为与旧逻辑完全一致（向后兼容）
 * 3. 限定公共「强化特殊技」的 Buff 能命中带该类型的角色招式（旧逻辑命不中）
 *
 * 运行：node --import tsx scripts/test-skill-match-coords.mjs
 */
import { readFileSync } from 'node:fs'
import { effectMatchesContext, normalizeBuffEffect, setEffectSkillTargets } from '../src/utils/buffEffect.ts'
import { buildSkillContextFromHit, resolveSkillPreviews } from '../src/utils/resolvedHit.ts'
import { parseCustomSkillList } from '../src/utils/skillLibrary.ts'
import {
  buildSkillMatchCoords,
  LEGACY_PUBLIC_SUBCATEGORY_ID,
  skillTypeLabelsForDisplay,
} from '../src/utils/skillTypes.ts'
import {
  buildSkillTargetMigrationIndex,
  migrateLegacySkillTargets,
  resolveEffectSkillTargetMigration,
  resolveLegacySkillTarget,
} from '../src/utils/skillTargetMigration.ts'

const DATA = '../../zzz-hp-backend/scripts/data/zzz-hp-calculator-buffs.json'
const json = JSON.parse(readFileSync(new URL(DATA, import.meta.url), 'utf8'))
const subs = json.skillSubcategories ?? []

let failed = 0
const check = (name, actual, expected) => {
  const ok = actual === expected
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  期望 ${expected} 实际 ${actual}`}`)
}

console.log('=== 1. 公共小类 id 存在性 ===')
for (const [type, id] of Object.entries(LEGACY_PUBLIC_SUBCATEGORY_ID)) {
  const sub = subs.find((item) => String(item.id) === id)
  check(`${type} -> ${id}（${sub?.name ?? '未找到'}）`, Boolean(sub) && !sub.agentId, true)
}

const skillEffect = (targets) => ({
  id: 'eff-test',
  scope: 'skill',
  kind: 'fixed',
  stat: 'skillDmgBonus',
  value: 60,
  skillTargets: targets,
})

console.log('')
console.log('=== 2. 向后兼容：不传 coords 时同旧逻辑 ===')
const legacyCtx = { damageKind: 'direct', categoryId: 'special', subcategoryId: 'yixuan-sub-1' }
check(
  '限定 special 整类命中',
  effectMatchesContext(skillEffect([{ category: 'special', subcategoryId: null }]), legacyCtx),
  true,
)
check(
  '限定同一小类命中',
  effectMatchesContext(
    skillEffect([{ category: 'special', subcategoryId: 'yixuan-sub-1' }]),
    legacyCtx,
  ),
  true,
)
check(
  '限定别的小类不命中',
  effectMatchesContext(
    skillEffect([{ category: 'special', subcategoryId: 'yixuan-sub-2' }]),
    legacyCtx,
  ),
  false,
)
check(
  '限定别的大类不命中',
  effectMatchesContext(skillEffect([{ category: 'basic', subcategoryId: null }]), legacyCtx),
  false,
)

console.log('')
console.log('=== 3. 新架构：强化特殊技类型命中公共锚点 Buff ===')
const coords = buildSkillMatchCoords({
  skillTypes: ['specialEnhanced'],
  buffAnchorId: 'yixuan-sub-1',
  buffAnchorCategory: 'special',
})
console.log('  凝云术坐标:', JSON.stringify(coords))
const newCtx = { ...legacyCtx, coords }

check(
  '限定公共「强化特殊技」命中（旧逻辑命不中）',
  effectMatchesContext(
    skillEffect([
      { category: 'special', subcategoryId: LEGACY_PUBLIC_SUBCATEGORY_ID.specialEnhanced },
    ]),
    newCtx,
  ),
  true,
)
check(
  '限定 special 整类仍命中（蕴含 specialEnhanced ⊃ special）',
  effectMatchesContext(skillEffect([{ category: 'special', subcategoryId: null }]), newCtx),
  true,
)
check(
  '限定自身锚点仍命中',
  effectMatchesContext(
    skillEffect([{ category: 'special', subcategoryId: 'yixuan-sub-1' }]),
    newCtx,
  ),
  true,
)
check(
  '限定别人的锚点不命中',
  effectMatchesContext(
    skillEffect([{ category: 'special', subcategoryId: 'yixuan-sub-2' }]),
    newCtx,
  ),
  false,
)
check(
  '限定 basic 不命中',
  effectMatchesContext(skillEffect([{ category: 'basic', subcategoryId: null }]), newCtx),
  false,
)

console.log('')
console.log('=== 4. 冲刺攻击蕴含闪避 ===')
const dashCtx = {
  damageKind: 'direct',
  categoryId: 'dodge',
  subcategoryId: null,
  coords: buildSkillMatchCoords({ skillTypes: ['dash'] }),
}
check(
  '限定公共「冲刺攻击」命中',
  effectMatchesContext(
    skillEffect([{ category: 'dodge', subcategoryId: LEGACY_PUBLIC_SUBCATEGORY_ID.dash }]),
    dashCtx,
  ),
  true,
)
check(
  '限定 dodge 整类命中',
  effectMatchesContext(skillEffect([{ category: 'dodge', subcategoryId: null }]), dashCtx),
  true,
)
check(
  '限定公共「闪避反击」不命中',
  effectMatchesContext(
    skillEffect([{ category: 'dodge', subcategoryId: LEGACY_PUBLIC_SUBCATEGORY_ID.dodgeCounter }]),
    dashCtx,
  ),
  false,
)

console.log('')
console.log('=== 5. 异常类招式（类型与锚点均留空）不吃招式限定 Buff ===')
const anomalyCtx = {
  damageKind: 'anomaly',
  anomalySubKind: 'disorder',
  categoryId: 'basic',
  subcategoryId: null,
  coords: buildSkillMatchCoords({ skillTypes: [], buffAnchorId: null }),
}
check(
  '限定 basic 整类不再误命中（旧逻辑会命中）',
  effectMatchesContext(
    { ...skillEffect([{ category: 'basic', subcategoryId: null }]), appliesToAnomaly: true },
    anomalyCtx,
  ),
  false,
)

console.log('')
console.log('=== 6. 毁伤可与其他招式类型并存 ===')
const sharpenSkill = { id: 'normal', name: '普通段', agentId: 'sunbringer', damageType: 'sharpen', skillTypes: ['specialEnhanced'] }
const skills = parseCustomSkillList([
  sharpenSkill,
  { ...sharpenSkill, id: 'tagged', name: '毁伤段', skillTypes: ['destruction', 'specialEnhanced'] },
])
const [normalHit, taggedHit] = resolveSkillPreviews({
  slots: [{ prepared: skills.map((skill) => ({ id: skill.id, skillId: skill.id })), flow: [] }],
  teamSlots: [{ agentId: 'sunbringer' }],
  findSkill: (id) => skills.find((skill) => skill.id === id) ?? null,
  resolveAgentProfession: () => '锋御',
})
const normalContext = buildSkillContextFromHit(normalHit, '火')
const taggedContext = buildSkillContextFromHit(taggedHit, '火')
const destructionBuff = normalizeBuffEffect({
  ...skillEffect([{ category: 'destruction', subcategoryId: null }]),
  stat: 'custom:emberMarkRatio',
  value: 40,
})
check('锐化自建招式读回后保留两个标签', skillTypeLabelsForDisplay(taggedHit.skill.skillTypes).join('、'), '强化特殊技、毁伤')
check('毁伤段沿用锐化分支', taggedContext.directSubKind, 'sharpen')
check('毁伤没有占用原有招式大类', taggedContext.categoryId, 'special')
check('毁伤限定命中毁伤段', effectMatchesContext(destructionBuff, taggedContext), true)
check('毁伤限定不命中同类普通段', effectMatchesContext(destructionBuff, normalContext), false)
check(
  '毁伤段仍命中强化特殊技限定',
  effectMatchesContext(skillEffect([
    { category: 'special', subcategoryId: LEGACY_PUBLIC_SUBCATEGORY_ID.specialEnhanced },
  ]), taggedContext),
  true,
)

console.log('')
console.log('')
console.log('=== 7. 新目标：指定招式 ID / 类型条件 / 并集 ===')
const ctxA = {
  damageKind: 'direct',
  categoryId: 'basic',
  subcategoryId: null,
  coords: [],
  skillId: 'skill-a',
  skillTypes: ['basic'],
}
const ctxB = { ...ctxA, skillId: 'skill-b' }
const coordBasicCtx = {
  damageKind: 'direct',
  categoryId: 'basic',
  subcategoryId: null,
  coords: [{ category: 'basic', subcategoryId: null }],
}
const genericCtx = {
  damageKind: 'direct',
  categoryId: 'basic',
  subcategoryId: null,
  coords: [],
  generic: true,
}
const byIdA = normalizeBuffEffect(skillEffect([{ kind: 'skill', skillId: 'skill-a' }]))
check('指定招式 A 命中 A', effectMatchesContext(byIdA, ctxA), true)
check('指定招式 A 不命中同型同名 B', effectMatchesContext(byIdA, ctxB), false)
check('指定招式 A 在缺少 skillId 时不命中', effectMatchesContext(byIdA, coordBasicCtx), false)
check('指定招式 A 在通用面板不命中', effectMatchesContext(byIdA, genericCtx), false)

const byTypeBasic = normalizeBuffEffect(skillEffect([{ kind: 'skillType', skillType: 'basic' }]))
check('类型 basic 命中 A', effectMatchesContext(byTypeBasic, ctxA), true)
check('类型 basic 命中 B', effectMatchesContext(byTypeBasic, ctxB), true)
check('类型 basic 在缺少 skillTypes 时不命中', effectMatchesContext(byTypeBasic, coordBasicCtx), false)
check('类型 basic 在通用面板不命中', effectMatchesContext(byTypeBasic, genericCtx), false)

const specialCtx = {
  ...ctxA,
  categoryId: 'special',
  skillId: 'skill-c',
  skillTypes: ['specialEnhanced'],
}
const byParentSpecial = normalizeBuffEffect(skillEffect([{ kind: 'skillType', skillType: 'special' }]))
check('父类型 special 命中 specialEnhanced', effectMatchesContext(byParentSpecial, specialCtx), true)
const byChildSpecialBasic = normalizeBuffEffect(skillEffect([{ kind: 'skillType', skillType: 'specialBasic' }]))
check('子类型 specialBasic 不命中 specialEnhanced', effectMatchesContext(byChildSpecialBasic, specialCtx), false)
const byChildSpecialEnhanced = normalizeBuffEffect(skillEffect([{ kind: 'skillType', skillType: 'specialEnhanced' }]))
check('子类型 specialEnhanced 命中 specialEnhanced', effectMatchesContext(byChildSpecialEnhanced, specialCtx), true)

const unionEffect = normalizeBuffEffect(
  skillEffect([
    { kind: 'skill', skillId: 'skill-a' },
    { kind: 'skillType', skillType: 'specialEnhanced' },
  ]),
)
check('并集：A 按 ID 命中', effectMatchesContext(unionEffect, ctxA), true)
check('并集：特殊技按类型命中', effectMatchesContext(unionEffect, specialCtx), true)
check('并集：B 不命中', effectMatchesContext(unionEffect, ctxB), false)

console.log('')
console.log('=== 8. 待补标记优先 ===')
const pendingEffect = normalizeBuffEffect({
  ...skillEffect([]),
  skillTargetsPendingReview: true,
})
check('待补标记读回', pendingEffect?.skillTargetsPendingReview, true)
check('待补空目标读回为 []', JSON.stringify(pendingEffect?.skillTargets), '[]')
check('待补效果在事件上不命中', effectMatchesContext(pendingEffect, ctxA), false)
check('待补效果在通用面板不命中', effectMatchesContext(pendingEffect, genericCtx), false)
const pendingWithResidual = normalizeBuffEffect({
  ...skillEffect([{ kind: 'skill', skillId: 'skill-a' }]),
  skillTargetsPendingReview: true,
})
check('待补优先于残留新目标（事件）', effectMatchesContext(pendingWithResidual, ctxA), false)
check('待补优先于残留新目标（通用）', effectMatchesContext(pendingWithResidual, genericCtx), false)
check('待补同时保留残留目标供复核', JSON.stringify(pendingWithResidual?.skillTargets), JSON.stringify([{ kind: 'skill', skillId: 'skill-a' }]))

console.log('')
console.log('=== 9. 读回优先级与旧目标兼容 ===')
const unknownIdTargets = [
  { kind: 'skillType', skillType: 'specialEnhanced' },
  { kind: 'skill', skillId: 'sk-not-in-library' },
]
const newRoundTrip = normalizeBuffEffect(skillEffect(unknownIdTargets))
check('合法新目标逐项往返', JSON.stringify(newRoundTrip?.skillTargets), JSON.stringify(unknownIdTargets))
const pendingRoundTrip = normalizeBuffEffect({
  ...skillEffect(unknownIdTargets),
  skillTargetsPendingReview: true,
})
check(
  '新目标与待补同时往返',
  `${JSON.stringify(pendingRoundTrip?.skillTargets)}|${pendingRoundTrip?.skillTargetsPendingReview}`,
  `${JSON.stringify(unknownIdTargets)}|true`,
)
const newOverLegacyAlias = normalizeBuffEffect({
  ...skillEffect([{ kind: 'skill', skillId: 'skill-a' }]),
  skillCategory: 'special',
  skillSubcategoryId: 'legacy-b',
})
check(
  '新目标读回清除旧单项别名',
  newOverLegacyAlias?.skillCategory === undefined && (newOverLegacyAlias?.skillSubcategoryId ?? null) === null,
  true,
)
check('新目标优先于残留旧别名命中 A', effectMatchesContext(newOverLegacyAlias, ctxA), true)
check(
  '新目标优先于残留旧别名不命中旧锚点',
  effectMatchesContext(newOverLegacyAlias, {
    ...specialCtx,
    coords: [{ category: 'special', subcategoryId: 'legacy-b' }],
  }),
  false,
)
const legacyReadBack = normalizeBuffEffect(skillEffect([{ category: 'basic', subcategoryId: null }]))
check('旧目标仍按 coords 命中', effectMatchesContext(legacyReadBack, coordBasicCtx), true)
check('旧目标不会因新增字段变成全局', effectMatchesContext(legacyReadBack, genericCtx), false)

console.log('')
console.log('=== 10. 后端 normalizeEffectList 往返新目标 ===')
const { normalizeEffectList } = await import('../../zzz-hp-backend/src/services/calculatorBuffService.js')
const backendNew = normalizeEffectList([
  {
    ...skillEffect(unknownIdTargets),
    skillCategory: 'special',
    skillSubcategoryId: 'legacy-b',
  },
])
check('后端保留新目标', JSON.stringify(backendNew[0]?.skillTargets), JSON.stringify(unknownIdTargets))
check(
  '后端清除旧别名',
  backendNew[0]?.skillCategory === undefined && (backendNew[0]?.skillSubcategoryId ?? null) === null,
  true,
)
const backendPending = normalizeEffectList([{ ...skillEffect([]), skillTargetsPendingReview: true }])
check('后端保留待补标记', backendPending[0]?.skillTargetsPendingReview, true)
check('后端待补空目标往返为 []', JSON.stringify(backendPending[0]?.skillTargets), '[]')
const backendLegacy = normalizeEffectList([skillEffect([{ category: 'basic', subcategoryId: null }])])
check(
  '后端保留旧目标形状',
  JSON.stringify(backendLegacy[0]?.skillTargets),
  JSON.stringify([{ category: 'basic', subcategoryId: null }]),
)
const unlimitedEffect = normalizeBuffEffect({ ...skillEffect([]), skillTargetsPendingReview: true })
setEffectSkillTargets(unlimitedEffect, [])
const unlimitedPayload = JSON.parse(JSON.stringify(unlimitedEffect))
const unlimitedFrontend = normalizeBuffEffect(unlimitedPayload)
const unlimitedBackend = normalizeEffectList([unlimitedPayload])[0]
check('显式不限招式往返保留空数组', JSON.stringify([
  unlimitedPayload.skillTargets,
  unlimitedFrontend?.skillTargets,
  unlimitedBackend?.skillTargets,
]), '[[],[],[]]')
check('显式不限招式解除待补', Boolean(unlimitedBackend?.skillTargetsPendingReview), false)
const emptyLegacy = { ...skillEffect([]), skillCategory: 'basic', skillSubcategoryId: 'legacy-a' }
check('旧空数组仍可回读原单项', JSON.stringify(normalizeBuffEffect(emptyLegacy)?.skillTargets),
  JSON.stringify([{ category: 'basic', subcategoryId: 'legacy-a' }]))

console.log('')
console.log('=== 11. 旧目标迁移夹具：整类 / 公共映射 / 具体旧目标 ===')
const migrationSkills = [
  { id: 'sk-burnice-anomalyRelease-mv0mcu8o', name: '异放', agentId: 'burnice', damageType: 'anomalyRelease', skillTypes: [], buffAnchorId: 'burnice-special-ms4ncv27', source: 'preset', baseMult: 0 },
  { id: 'sk-fixture-special-enhanced', name: '强化特殊技夹具', agentId: 'fixture', damageType: 'direct', skillTypes: ['specialEnhanced'], buffAnchorId: null, source: 'custom', baseMult: 100 },
  { id: 'sk-fixture-dash', name: '冲刺夹具', agentId: 'fixture', damageType: 'direct', skillTypes: ['dash'], buffAnchorId: null, source: 'custom', baseMult: 100 },
  { id: 'sk-fixture-dodge-counter', name: '闪避反击夹具', agentId: 'fixture', damageType: 'direct', skillTypes: ['dodgeCounter'], buffAnchorId: null, source: 'custom', baseMult: 100 },
  { id: 'sk-fixture-follow-up', name: '追加攻击夹具', agentId: 'fixture', damageType: 'direct', skillTypes: ['followUp'], buffAnchorId: null, source: 'custom', baseMult: 100 },
  { id: 'sk-anton-nk-1111006-一段', name: '热血上工操（爆发状态）·一段', agentId: 'anton', damageType: 'direct', skillTypes: ['basic'], buffAnchorId: 'anton-basic-ms4ezw1q', source: 'preset', baseMult: 100 },
  { id: 'sk-anton-nk-1111007-二段', name: '热血上工操（爆发状态）·二段', agentId: 'anton', damageType: 'direct', skillTypes: ['basic'], buffAnchorId: 'anton-basic-ms4ezw1q', source: 'preset', baseMult: 100 },
  { id: 'sk-anton-nk-1111008-三段', name: '热血上工操（爆发状态）·三段', agentId: 'anton', damageType: 'direct', skillTypes: ['basic'], buffAnchorId: 'anton-basic-ms4ezw1q', source: 'preset', baseMult: 100 },
  { id: 'sk-anton-decoy-同名不同ID', name: '热血上工操（爆发状态）·一段', agentId: 'anton', damageType: 'direct', skillTypes: ['basic'], buffAnchorId: 'anton-basic-ms4etyvs', source: 'preset', baseMult: 100 },
  { id: 'sk-avatar_female_size03_kafka_en-disorder-mwxaoeri', name: '强化特殊技：暮夜猎曲·宣叙·掣电', agentId: 'avatar_female_size03_kafka_en', damageType: 'disorder', skillTypes: [], buffAnchorId: 'avatar_female_size03_kafka_en-special-mwxaibc6', source: 'preset', baseMult: 0 },
]
const migrationSubcategories = [
  { id: 'burnice-special-ms4ncv27', agentId: 'burnice', categoryId: 'special' },
  { id: 'anton-basic-ms4ezw1q', agentId: 'anton', categoryId: 'basic' },
  { id: 'anton-basic-ms4etyvs', agentId: 'anton', categoryId: 'basic' },
  { id: 'avatar_female_size03_kafka_en-special-mwxaibc6', agentId: 'avatar_female_size03_kafka_en', categoryId: 'special' },
  { id: LEGACY_PUBLIC_SUBCATEGORY_ID.dash, agentId: '', categoryId: 'dodge' },
  { id: LEGACY_PUBLIC_SUBCATEGORY_ID.dodgeCounter, agentId: '', categoryId: 'dodge' },
  { id: LEGACY_PUBLIC_SUBCATEGORY_ID.specialEnhanced, agentId: '', categoryId: 'special' },
]
const migrationIndex = buildSkillTargetMigrationIndex({
  skills: migrationSkills,
  skillSubcategories: migrationSubcategories,
})
const migrationContext = (id) => migrationIndex.contexts.find((entry) => entry.skillId === id)?.context
const sameIdSet = (left, right) => JSON.stringify([...left].sort()) === JSON.stringify([...right].sort())

const burniceMigration = resolveLegacySkillTarget(migrationIndex, { category: 'special', subcategoryId: null })
check('R2 整类 special 输出类型', JSON.stringify(burniceMigration?.newTargets[0]), JSON.stringify({ kind: 'skillType', skillType: 'special' }))
check('R2 旧锚点异放补为具体招式', burniceMigration?.newTargets.some((target) => target.kind === 'skill' && target.skillId === 'sk-burnice-anomalyRelease-mv0mcu8o'), true)
check('R2 旧命中全部保留', sameIdSet(burniceMigration?.newMatchedSkillIds ?? [], burniceMigration?.legacyMatchedSkillIds ?? []), true)
check('R2 迁移无新增命中', (burniceMigration?.newMatchedSkillIds.length ?? -1) === (burniceMigration?.legacyMatchedSkillIds.length ?? -2), true)
const burniceMigratedEffect = normalizeBuffEffect({ ...skillEffect([]), skillTargets: burniceMigration.newTargets })
check('R2 异放继续命中接回结果', effectMatchesContext(burniceMigratedEffect, migrationContext('sk-burnice-anomalyRelease-mv0mcu8o')), true)
const pureSpecialType = normalizeBuffEffect(skillEffect([{ kind: 'skillType', skillType: 'special' }]))
check('R2 纯 special 类型命中 specialEnhanced', effectMatchesContext(pureSpecialType, migrationContext('sk-fixture-special-enhanced')), true)
check('R2 纯 special 类型不命中无类型异放', effectMatchesContext(pureSpecialType, migrationContext('sk-burnice-anomalyRelease-mv0mcu8o')), false)
console.log('')
console.log('=== 12. R3 一对多具体旧目标与三对公共映射 ===')
const antonMigration = resolveLegacySkillTarget(migrationIndex, { category: 'basic', subcategoryId: 'anton-basic-ms4ezw1q' })
check('R3 具体旧目标分类', antonMigration?.source, 'specific-legacy-target')
check('R3 一对多迁成真实三段 ID', JSON.stringify(antonMigration?.newTargets), JSON.stringify([
  { kind: 'skill', skillId: 'sk-anton-nk-1111006-一段' },
  { kind: 'skill', skillId: 'sk-anton-nk-1111007-二段' },
  { kind: 'skill', skillId: 'sk-anton-nk-1111008-三段' },
]))
check('R3 同名不同 ID 不自动加入', antonMigration?.newTargets.some((target) => target.kind === 'skill' && target.skillId === 'sk-anton-decoy-同名不同ID'), false)
const antonMigratedEffect = normalizeBuffEffect({ ...skillEffect([]), skillTargets: antonMigration.newTargets })
check('R3 三段继续命中', ['sk-anton-nk-1111006-一段', 'sk-anton-nk-1111007-二段', 'sk-anton-nk-1111008-三段'].every((id) => effectMatchesContext(antonMigratedEffect, migrationContext(id))), true)
check('R3 同名不同 ID 不命中', effectMatchesContext(antonMigratedEffect, migrationContext('sk-anton-decoy-同名不同ID')), false)
for (const [category, subcategoryId, skillType, skillId] of [
  ['dodge', LEGACY_PUBLIC_SUBCATEGORY_ID.dash, 'dash', 'sk-fixture-dash'],
  ['dodge', LEGACY_PUBLIC_SUBCATEGORY_ID.dodgeCounter, 'dodgeCounter', 'sk-fixture-dodge-counter'],
  ['special', LEGACY_PUBLIC_SUBCATEGORY_ID.specialEnhanced, 'specialEnhanced', 'sk-fixture-special-enhanced'],
]) {
  const result = resolveLegacySkillTarget(migrationIndex, { category, subcategoryId })
  check(`R3 公共映射 ${skillType} 只输出类型`, JSON.stringify(result?.newTargets), JSON.stringify([{ kind: 'skillType', skillType }]))
  check(`R3 公共映射 ${skillType} 保留旧命中`, sameIdSet(result?.newMatchedSkillIds ?? [], result?.legacyMatchedSkillIds ?? []), true)
  check(`R3 公共映射 ${skillType} 命中夹具`, effectMatchesContext(normalizeBuffEffect({ ...skillEffect([]), skillTargets: result.newTargets }), migrationContext(skillId)), true)
}
console.log('')
console.log('=== 13. R4 无法映射与混合目标 ===')
const robinLegacyTarget = { category: 'follow_up', subcategoryId: '1661-follow_up-mwwzkz8u' }
const robinMigration = migrateLegacySkillTargets(migrationIndex, [robinLegacyTarget])
check('R4 无对应招式目标置待补', robinMigration.skillTargetsPendingReview, true)
check('R4 待补目标为空', JSON.stringify(robinMigration.skillTargets), '[]')
check('R4 缺失目标入清单', JSON.stringify(robinMigration.missingTargets), JSON.stringify([robinLegacyTarget]))
const robinMigratedEffect = normalizeBuffEffect({ ...skillEffect([]), skillTargets: robinMigration.skillTargets, skillTargetsPendingReview: robinMigration.skillTargetsPendingReview })
check('R4 待补效果在事件上不命中', effectMatchesContext(robinMigratedEffect, migrationContext('sk-fixture-special-enhanced')), false)
const followUpWhole = resolveLegacySkillTarget(migrationIndex, { category: 'follow_up', subcategoryId: null })
check('R4 整类追加转换为 followUp 类型', JSON.stringify(followUpWhole?.newTargets), JSON.stringify([{ kind: 'skillType', skillType: 'followUp' }]))
const followUpWholeEffect = normalizeBuffEffect({ ...skillEffect([]), skillTargets: followUpWhole.newTargets })
check('R4 followUp 类型命中追加招式', effectMatchesContext(followUpWholeEffect, migrationContext('sk-fixture-follow-up')), true)
check('R4 followUp 类型不命中普通招式', effectMatchesContext(followUpWholeEffect, migrationContext('sk-fixture-special-enhanced')), false)
const kafkaResolvedTarget = { category: 'special', subcategoryId: 'avatar_female_size03_kafka_en-special-mwxaibc6' }
const kafkaMissingTarget = { category: 'special', subcategoryId: 'avatar_female_size03_kafka_en-special-mwxau9a6' }
const kafkaMigration = migrateLegacySkillTargets(migrationIndex, [kafkaResolvedTarget, kafkaMissingTarget])
check('R4 混合目标部分成功只留指定招式', JSON.stringify(kafkaMigration.skillTargets), JSON.stringify([{ kind: 'skill', skillId: 'sk-avatar_female_size03_kafka_en-disorder-mwxaoeri' }]))
check('R4 混合目标不置待补', kafkaMigration.skillTargetsPendingReview, false)
check('R4 混合目标缺失入清单', JSON.stringify(kafkaMigration.missingTargets), JSON.stringify([kafkaMissingTarget]))
const kafkaMigratedEffect = normalizeBuffEffect({ ...skillEffect([]), skillTargets: kafkaMigration.skillTargets })
check('R4 部分成功仍命中原招式', effectMatchesContext(kafkaMigratedEffect, migrationContext('sk-avatar_female_size03_kafka_en-disorder-mwxaoeri')), true)
check('R4 部分成功不因缺失目标扩张', effectMatchesContext(kafkaMigratedEffect, migrationContext('sk-fixture-special-enhanced')), false)

console.log('')
console.log('=== 14. 效果级迁移来源与往返 ===')
const partialMigration = resolveEffectSkillTargetMigration(migrationIndex, { skillTargets: [kafkaResolvedTarget, kafkaMissingTarget] })
check('效果级混合目标来源', partialMigration.source, 'legacy-targets')
check('效果级混合目标不置待补', partialMigration.skillTargetsPendingReview, false)
check('效果级混合目标只留成功项', JSON.stringify(partialMigration.skillTargets), JSON.stringify([{ kind: 'skill', skillId: 'sk-avatar_female_size03_kafka_en-disorder-mwxaoeri' }]))
const allMissingMigration = resolveEffectSkillTargetMigration(migrationIndex, { skillTargets: [robinLegacyTarget] })
check('效果级全部缺失置待补', allMissingMigration.skillTargetsPendingReview, true)
check('效果级全部缺失目标为空', JSON.stringify(allMissingMigration.skillTargets), '[]')
check('效果级全部缺失保留缺失信息', partialMigration.missingTargets.length === 1, true)
const explicitNew = resolveEffectSkillTargetMigration(migrationIndex, { skillTargets: [{ kind: 'skill', skillId: 'sk-fixture-dash' }] })
check('显式新目标原样保留', explicitNew.source, 'new-targets')
check('显式新目标内容不变', JSON.stringify(explicitNew.skillTargets), JSON.stringify([{ kind: 'skill', skillId: 'sk-fixture-dash' }]))
check('显式新目标不置待补', explicitNew.skillTargetsPendingReview, false)
const alreadyPending = resolveEffectSkillTargetMigration(migrationIndex, { skillTargets: [{ kind: 'skill', skillId: 'sk-fixture-dash' }], skillTargetsPendingReview: true })
check('已待补保持待补', alreadyPending.source, 'pending-review')
check('已待补保留残留目标', JSON.stringify(alreadyPending.skillTargets), JSON.stringify([{ kind: 'skill', skillId: 'sk-fixture-dash' }]))
const unlimitedMigration = resolveEffectSkillTargetMigration(migrationIndex, { skillTargets: [] })
check('无任何目标为不限招式', unlimitedMigration.source, 'unlimited')
check('不限招式目标为空', JSON.stringify(unlimitedMigration.skillTargets), '[]')
const emptyArrayWithAlias = resolveEffectSkillTargetMigration(migrationIndex, { skillTargets: [], skillCategory: 'basic', skillSubcategoryId: 'anton-basic-ms4ezw1q' })
check('旧空数组仍按旧单项别名转换', emptyArrayWithAlias.source, 'legacy-targets')
check('旧空数组转换得到三段 ID', emptyArrayWithAlias.skillTargets.length, 3)
const migratedRoundTrip = normalizeBuffEffect({
  ...skillEffect([]),
  skillTargets: kafkaMigration.skillTargets,
  skillTargetsPendingReview: kafkaMigration.skillTargetsPendingReview,
})
check('迁移结果正常读回新目标', JSON.stringify(migratedRoundTrip?.skillTargets), JSON.stringify(kafkaMigration.skillTargets))
check('迁移结果读回不置待补', Boolean(migratedRoundTrip?.skillTargetsPendingReview), false)
const pendingRoundTripAgain = normalizeBuffEffect({
  ...skillEffect([]),
  skillTargets: allMissingMigration.skillTargets,
  skillTargetsPendingReview: allMissingMigration.skillTargetsPendingReview,
})
check('待补迁移结果往返保留待补', pendingRoundTripAgain?.skillTargetsPendingReview, true)
console.log('')
console.log('=== 12. 待补效果与实际面板、事件求值 ===')
const { eventFixture, eventRuntimeInput } = await import('./_eventElementHarness.mjs')
const { createBuffCalculationRuntime, evaluateSkillFlowHit } = await import('../src/utils/skillFlowCalculation.ts')
const pendingRuntimeEffect = normalizeBuffEffect({
  id: 'unresolved-runtime-target', stat: 'dmgBonus', kind: 'fixed', value: 20,
  applyTarget: 'team', enabledDefault: true, skillTargets: [], skillTargetsPendingReview: true,
})
for (const mode of ['ordinary', 'extra-slot', 'extra-team']) {
  const fixture = eventFixture({ mode, damageType: 'direct', effects: [pendingRuntimeEffect] })
  const runtime = createBuffCalculationRuntime(eventRuntimeInput(fixture))
  check(`${mode} 待补状态不会增加面板增伤`, runtime.getGlobalPanelStages(0).finalBreakdown.finalPanel.dmgBonus, 0)
  check(`${mode} 待补状态不会增加事件增伤`, runtime.getHitDetail(fixture.hits[0])?.evaluation.finalPanel.dmgBonus, 0)
}

console.log('')
console.log('=== 15. 固有倍率真实事件与热缓存 ===')
{
  const { makePanel } = await import('./_effectPipelineHarness.mjs')
  const { buildEventValueTips } = await import('../src/utils/eventDamageSourceTips.ts')
  const intrinsicBase = {
    directDmgMult: 100,
    settlementDmgMult: 0,
    anomalyReleaseMult: 0,
    disorderMult: 0,
    directDmgMultFactor: 100,
    anomalyReleaseMultFactor: 100,
    disorderMultFactor: 100,
  }
  const directFixture = eventFixture({
    damageType: 'direct',
    effects: [],
    panels: {
      owner: makePanel({ atk: 1000, directDmgMult: 500, settlementDmgMult: 300, directDmgMultFactor: 100 }),
      power: makePanel({ atk: 2000 }),
    },
  })
  directFixture.skill.intrinsicMultipliers = { ...intrinsicBase }
  const runtime = createBuffCalculationRuntime(eventRuntimeInput(directFixture))
  const hit = directFixture.hits[0]
  const first = runtime.getHitNumbers(hit)
  const firstDetail = runtime.getHitDetail(hit)
  check('固有真实入口直伤区 1', first?.result.directDmgMultZone, 1)
  check('固有真实入口决算区 0', first?.result.settlementDmgMultZone, 0)
  check('固有真实入口数字与详情一致', first?.perHit, firstDetail?.evaluation.perHit)
  directFixture.skill.intrinsicMultipliers = { ...intrinsicBase, directDmgMult: 200 }
  const second = runtime.getHitNumbers(hit)
  const secondDetail = runtime.getHitDetail(hit)
  check('热缓存后修改同一招式直伤区立即为 2', second?.result.directDmgMultZone, 2)
  check('热缓存后详情同步使用新倍率', second?.perHit, secondDetail?.evaluation.perHit)
  check('热缓存后试算使用新倍率', second?.perHit, evaluateSkillFlowHit(directFixture.context, null, hit, true)?.perHit)
  const directTipsTotal = buildEventValueTips(secondDetail).directDmgMultZone.find(group => group.label === '合计')?.items?.[0] ?? ''
  check('固有覆盖时提示使用实际基础 200%', directTipsTotal.includes('200%'), true)

  const releaseFixture = eventFixture({
    damageType: 'anomalyRelease',
    effects: [],
    panels: {
      owner: makePanel({ atk: 1000, anomalyReleaseMult: 50 }),
      power: makePanel({ atk: 2000, anomalyReleaseMult: 50 }),
    },
  })
  releaseFixture.skill.intrinsicMultipliers = { ...intrinsicBase }
  const releaseRuntime = createBuffCalculationRuntime(eventRuntimeInput(releaseFixture))
  check(
    '固有异放 0 回落真实面板倍率',
    releaseRuntime.getHitNumbers(releaseFixture.hits[0])?.result.anomalyReleaseMultZone,
    0.5,
  )
}

console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
