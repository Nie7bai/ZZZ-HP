import { collectAllBuffEffects, createEmptyMultiSlotBuffSelection, setBuffEffectEnabled } from '../src/utils/panelBuffCalc.ts'
import assert from 'node:assert/strict'
import { resolveFlow } from '../src/utils/resolvedHit.ts'
import { readFileSync } from 'node:fs'
import { createEmptyBuffEffect, effectMatchesContext, normalizeBuffEffect, setEffectSkillTargets } from '../src/utils/buffEffect.ts'
import { normalizeEffectList } from '../../zzz-hp-backend/src/services/calculatorBuffService.js'

let failed = 0
const check = (name, actual, expected) => {
  const ok = actual === expected
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  期望 ${expected} 实际 ${actual}`}`)
}

const skillEffect = (targets) => ({
  id: 'eff-test',
  scope: 'skill',
  kind: 'fixed',
  stat: 'skillDmgBonus',
  value: 60,
  skillTargets: targets,
})

console.log('=== 7. 新目标：指定招式 ID / 类型条件 / 并集 ===')
const ctxA = {
  damageKind: 'direct',
  skillId: 'skill-a',
  skillSource: 'preset',
  skillTypes: ['basic'],
}
const ctxB = { ...ctxA, skillId: 'skill-b' }
const coordBasicCtx = {
  damageKind: 'direct',
}
const genericCtx = {
  damageKind: 'direct',
  generic: true,
}
const byIdA = normalizeBuffEffect(skillEffect([{ kind: 'skill', skillId: 'skill-a' }]))
check('事件缺少招式来源时不能冒充官方', effectMatchesContext(byIdA, {...ctxA, skillSource:undefined}), false)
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

const unsupported = skillEffect([{ category: 'basic', subcategoryId: null }])
const blocked = normalizeBuffEffect(unsupported)
check('旧条件读回不扩大到所有招式', effectMatchesContext(blocked, ctxA), false)
check('旧条件读回不进入全局面板', effectMatchesContext(blocked, genericCtx), false)
check('待补状态保留', blocked?.skillTargetsPendingReview, true)
setEffectSkillTargets(blocked, [{ kind: 'skill', skillId: 'skill-a' }])
check('设置有效目标后只生效于指定 ID', effectMatchesContext(blocked, ctxA) && !effectMatchesContext(blocked, ctxB), true)
check('后端只输出新版目标', JSON.stringify(normalizeEffectList([skillEffect(unknownIdTargets)])[0]?.skillTargets), JSON.stringify(unknownIdTargets))

const release = JSON.parse(readFileSync(new URL('../../zzz-hp-backend/scripts/data/zzz-hp-calculator-buffs.json', import.meta.url), 'utf8'))
const bySkill = (id) => ({ damageKind: 'direct', skillId: id, skillSource: 'preset', skillTypes: release.skills.find((skill) => skill.id === id)?.skillTypes ?? [] })
const burnice = 'sk-burnice-anomalyRelease-mv0mcu8o'
const kafka = 'sk-avatar_female_size03_kafka_en-disorder-mwxaoeri'
const releaseEffect = (agentId, rank, id) => {
  const pack = release.agents.find((agent) => agent.id === agentId).mindscapeBuffs[rank]
  const effect = pack.effectBlocks.flatMap((block) => block.effects).find((e) => e.id === id)
  assert.ok(effect, agentId + ' ' + id)
  return effect
}
const burniceEffect = releaseEffect('burnice', 4, 'eff-ms4nqytx-u4uma5')
// 固定历史迁移后的目标，旧配置明确指定的无标签 ID 仍要命中。
const convertedType = {
  ...burniceEffect,
  skillTargets: [
    { kind: 'skillType', skillType: 'special' },
    { kind: 'skill', skillId: burnice },
    { kind: 'skillType', skillType: 'assist' },
  ],
}
check('迁移的旧配置经具体 ID 保持柏妮思异放命中', effectMatchesContext(normalizeBuffEffect(convertedType), bySkill(burnice)), true)
check('新建纯类型条件只看招式已保存类型', effectMatchesContext(byParentSpecial, bySkill(burnice)), false)
assert.deepEqual(burniceEffect.skillTargets, [
  { kind: 'skillType', skillType: 'specialEnhanced' },
  { kind: 'skillType', skillType: 'assist' },
])
const matchesId = (effect, id) => {
  assert.ok(release.skills.some((skill) => skill.id === id), id)
  return effectMatchesContext(normalizeBuffEffect(effect), bySkill(id))
}
check('现行柏妮思 4 影排除独立异放', matchesId(burniceEffect, burnice), false)
check('现行柏妮思 4 影排除普通特殊技', matchesId(burniceEffect, 'sk-burnice-nk-1171008-main'), false)
check('现行柏妮思 4 影命中强化特殊技', matchesId(burniceEffect, 'sk-burnice-nk-1171012-持续喷射'), true)
check('现行柏妮思 4 影命中支援攻击', matchesId(burniceEffect, 'sk-burnice-nk-1171022-main'), true)

const kafkaEffect = releaseEffect('avatar_female_size03_kafka_en', 6, 'talent-6#1')
const recitative = [
  'sk-avatar_female_size03_kafka_en-nk-1651008-main',
  'sk-avatar_female_size03_kafka_en-nk-1651008-末轮',
  'sk-avatar_female_size03_kafka_en-nk-1651008-额外附加',
  kafka,
  kafka + '-additional',
]
assert.deepEqual(kafkaEffect.skillTargets, recitative.map((skillId) => ({ kind: 'skill', skillId })))
for (const id of recitative) check('卡芙卡 6 影命中宣叙及对应掣电 ' + id, matchesId(kafkaEffect, id), true)
check('卡芙卡 6 影排除咏叹', matchesId(kafkaEffect, 'sk-avatar_female_size03_kafka_en-nk-1651009-main'), false)
check('卡芙卡 6 影排除普通掣电', matchesId(kafkaEffect, 'sk-avatar_female_size03_kafka_en-disorder-mwx8u61p'), false)
check('导出不带旧锚点字段', release.skills.some((skill) => Object.hasOwn(skill, 'buffAnchorId')), false)

console.log('=== 12. 待补效果与实际面板、事件求值 ===')
const { eventFixture, eventRuntimeInput } = await import('./_eventElementHarness.mjs')
const { createBuffCalculationRuntime, evaluateSkillFlowHit } = await import('../src/utils/skillFlowCalculation.ts')
const pendingRuntimeEffect = normalizeBuffEffect({
  id: 'unresolved-runtime-target', stat: 'dmgBonus', kind: 'fixed', value: 20,
  applyTarget: 'team', enabledDefault: true, skillTargets: [], skillTargetsPendingReview: true,
})
for (const mode of ['ordinary', 'extra-slot', 'extra-team']) {
  const fixture = eventFixture({ mode, damageType: 'normal', effects: [pendingRuntimeEffect] })
  const runtime = createBuffCalculationRuntime(eventRuntimeInput(fixture))
  check(`${mode} 待补状态不会增加面板增伤`, runtime.getGlobalPanelStages(0).finalBreakdown.finalPanel.dmgBonus, 0)
  check(`${mode} 待补状态不会增加事件增伤`, runtime.getHitDetail(fixture.hits[0])?.evaluation.finalPanel.dmgBonus, 0)
}

console.log('')
console.log('=== 同名招式、技能组和行级禁用走真实事件入口 ===')
const source = { id:'a', name:'同名招式', agentId:'owner', source:'custom', damageType:'normal',
  skillTypes:['basic'], multiplierMode:'event', baseMult:0 }
const row = (id,preparedId, buffOverrides) => ({id,skillId: preparedId === 'pa' ? 'a' : 'b', skillSource: 'custom', ownerAgentId:'owner',count:1,staggerPhase:'stagger',critMode:'expected',buffOverrides})
function hits(fixture, skills, prepared, flow) {
  const byId=new Map(skills.map(skill=>[skill.id,skill]))
  const result = resolveFlow({
    teamSlots:fixture.teamSlots, slots:[{prepared,flow}],
    findSkill:id=>byId.get(id),
  })
  assert.deepEqual(result.missingSkillIds,[])
  return result.hits
}
function runtime(fixture, resolved) {
  return createBuffCalculationRuntime(eventRuntimeInput(fixture,{contextInput:{ hits:resolved }}))
}
for (const replacement of [null, source]) {
  const missing = resolveFlow({ teamSlots:[{agentId:'owner'}], slots:[{flow:[{...row('lost','pa'),skillSource:'preset'}]}],
    findSkill:()=>replacement })
  assert.equal(missing.hits.length,0)
  assert.match(missing.referenceProblem, replacement ? /来源冲突/ : /缺少可用招式/)
}
function checkTarget(mode, origin, target, expected) {
  const effect=createEmptyBuffEffect({id:'test-by-id',kind:'fixed',stat:'dmgBonus',value:30,applyTarget:'team',enabledDefault:true,
    skillTargets:[target]})
  const environment = mode === 'environment'
  const f = eventFixture({ mode: environment ? 'ordinary' : mode, damageType: 'normal', effects: environment ? [] : [effect] })
  if (environment) {
    f.context.panelContext.environmentBuffs = [{ kind: 'crisis', id: 'test-env', sourceKey: 'crisis-buff-test-env',
      name: '环境增益夹具', effectBlocks: [{ id: 'environment-block', name: '环境增益夹具', effects: [effect] }],
    }]
  }
  const item = collectAllBuffEffects(f.context.panelContext).find((entry) => entry.effect.id.endsWith(effect.id))
  assert.ok(item)
  if (environment) {
    const selection = createEmptyMultiSlotBuffSelection()
    setBuffEffectEnabled(selection, 0, item.effect.id, item.effect.applyTarget, true)
    f.context.slotBuffSelections = selection
    f.context.panelContext.slotBuffSelections = selection
  }
  const a={...source,source:origin},b={...a,id:'b'}
  const prepared=[{id:'pa',skillSource: 'custom', skillId:a.id},{id:'pb',skillSource: 'custom', skillId:b.id}]
  const flow=[row('a1','pa'),row('b1','pb'),row('a2','pa',{disabledEffectIds:[item.effect.id]}),
    {...row('g1','pa'),editorGroupId:'g'}, {...row('g2','pb'),editorGroupId:'g'}]
  const resolved=hits(f,[a,b],prepared.map(p=>({...p,skillSource:origin})),flow.map(x=>({...x,skillSource:origin})))
  assert.equal(resolved.length,5)
  const r=runtime(f,resolved)
  const detail=resolved.map(hit=>r.getHitDetail(hit)?.evaluation.finalPanel.dmgBonus)
  const trial=resolved.map(hit=>evaluateSkillFlowHit(f.context,null,hit,true)?.finalPanel.dmgBonus)
  for(const hit of resolved) {
    assert.ok(r.getHitNumbers(hit)?.perHit > 0)
    assert.equal(r.getHitNumbers(hit)?.perHit,r.getHitDetail(hit)?.evaluation.perHit)
  }
  assert.equal(r.getGlobalPanelStages(0).finalBreakdown.finalPanel.dmgBonus,0)
  check([mode,origin,target.skillSource ?? target.kind].join('/'), JSON.stringify([detail,trial]), JSON.stringify([expected,expected]))
}
const onlyA = [30,0,0,30,0]
const neither = [0,0,0,0,0]
for (const mode of ['ordinary','extra-slot','extra-team','environment']) {
  const extra = mode.startsWith('extra')
  const official = {kind:'skill',skillId:source.id}
  if (extra) official.skillSource = 'preset'
  const custom = {kind:'skill',skillId:source.id,skillSource:'custom'}
  checkTarget(mode,'preset',official,onlyA)
  checkTarget(mode,'custom',official,neither)
  checkTarget(mode,'preset',custom,neither)
  checkTarget(mode,'custom',custom,extra ? onlyA : neither)
  for (const origin of ['preset','custom']) {
    checkTarget(mode,origin,{kind:'skillType',skillType:'basic'},[30,30,0,30,30])
  }
}

console.log('=== 15. 招式倍率真实事件与热缓存 ===')
{
  const { makePanel } = await import('./_effectPipelineHarness.mjs')
  const { buildEventValueTips } = await import('../src/utils/eventDamageSourceTips.ts')
  const directFixture = baseMult => eventFixture({
    damageType: 'normal',
    effects: [],
    skillDefinition: { multiplierMode: 'fixed', baseMult, intrinsicMultipliers: { settlementDmgMult: 0 } },
    panels: {
      owner: makePanel({ atk: 1000, directDmgMult: 500, settlementDmgMult: 300, directDmgMultFactor: 100 }),
      power: makePanel({ atk: 2000 }),
    },
  })
  const firstFixture = directFixture(100)
  const runtime = createBuffCalculationRuntime(eventRuntimeInput(firstFixture))
  const hit = firstFixture.hits[0]
  const first = runtime.getHitNumbers(hit)
  const firstDetail = runtime.getHitDetail(hit)
  check('真实入口直伤区 1', first?.result.directDmgMultZone, 1)
  check('显式决算 0 保持生效', first?.result.settlementDmgMultZone, 0)
  check('真实入口数字与详情一致', first?.perHit, firstDetail?.evaluation.perHit)
  const secondFixture = directFixture(200)
  const updatedHit = secondFixture.hits[0]
  check('重新解析后仍是同一个流程事件', updatedHit.id, hit.id)
  const second = runtime.getHitNumbers(updatedHit)
  const secondDetail = runtime.getHitDetail(updatedHit)
  check('热缓存后修改同一招式直伤区立即为 2', second?.result.directDmgMultZone, 2)
  check('热缓存后详情同步使用新倍率', second?.perHit, secondDetail?.evaluation.perHit)
  check('热缓存后试算使用新倍率', second?.perHit, evaluateSkillFlowHit(secondFixture.context, null, updatedHit, true)?.perHit)
  const directTipsTotal = buildEventValueTips(secondDetail).directDmgMultZone.find(group => group.label === '合计')?.items?.[0] ?? ''
  check('详情提示使用实际基础 200%', directTipsTotal.includes('200%'), true)

  const releaseFixture = eventFixture({
    damageType: 'anomalyRelease',
    effects: [],
    skillDefinition: { multiplierMode: 'event', baseMult: 0 },
    panels: {
      owner: makePanel({ atk: 1000, anomalyReleaseMult: 50 }),
      power: makePanel({ atk: 2000, anomalyReleaseMult: 50 }),
    },
  })
  const releaseRuntime = createBuffCalculationRuntime(eventRuntimeInput(releaseFixture))
  check(
    '事件模式异放读取真实面板倍率',
    releaseRuntime.getHitNumbers(releaseFixture.hits[0])?.result.anomalyReleaseMultZone,
    0.5,
  )
}

console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
