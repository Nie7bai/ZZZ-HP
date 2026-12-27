/**
 * P3 共享招式目录与真实事件回归。
 * 运行：npx vite-node scripts/test-skill-clone-growth.mjs
 * 覆盖：目录/候选复用、持续跟随与快照/缺源关系、publicAnomaly 合并、
 * 显式/旧格式倍率设置，以及源写入后同一 store 重新求值的热缓存刷新。
 */
import assert from 'node:assert/strict'
import { createPinia } from 'pinia'
import { useCalculatorBuffStore } from '../src/stores/calculatorBuffs.ts'
import { resolveFlow } from '../src/utils/resolvedHit.ts'
import { createBuffCalculationRuntime, evaluateSkillFlowHit } from '../src/utils/skillFlowCalculation.ts'
import { clearHitEvalCache, hitEvalCacheDebugStats } from '../src/utils/hitEvalCache.ts'
import {
  buildSkillBaseMultNote,
  computeNanokaBaseMultPercent,
  resolveEffectiveBaseMult,
} from '../src/utils/skillTalentLevels.ts'
import { PUBLIC_ANOMALY_SKILLS, mergePublicAnomalyPresets } from '../src/utils/publicAnomalySkills.ts'
import { buildOptimalEvalContext } from '../src/utils/optimalAffixAlloc.ts'
import { collectAllBuffEffects, invalidateBuffCatalogCache } from '../src/utils/panelBuffCalc.ts'
import { parseCustomSkillList } from '../src/utils/skillLibrary.ts'
import { buildDamageCalcHistoryPack } from '../src/utils/damageCalcHistory.ts'
import { SCHEME_STORE_VERSION } from '../src/types/damageCalcHistory.ts'
import { createDefaultAffixDriveDiscMainStats } from '../src/types/calculatorPanel.ts'
import {
  dummyBangboo, extraCard, fixedEffect, makePanel, mindscapeWithEffects, testAgent, testSlot,
} from './_effectPipelineHarness.mjs'

let failed = 0
function check(name, fn) {
  try {
    fn()
    console.log('PASS ' + name)
  } catch (error) {
    failed += 1
    console.error('FAIL ' + name + '\n' + (error instanceof Error ? error.stack : error))
  }
}

const owner = 'p3-owner'
const enemyInput = { level: 60, defense: 953, resistanceType: 'normal', vulnerableMultiplier: 1, staggerMultiplier: 2, specialMultiplier: 1 }
function makeStore() {
  return useCalculatorBuffStore(createPinia())
}
function sourceSkill(overrides = {}) {
  return {
    id: 'p3-a', name: '源 A', agentId: owner, source: 'preset', damageType: 'normal',
    skillTypes: ['basic'], baseMult: 250, cloneRelationMode: 'none', creationSource: 'manual',
    multiplierMode: 'fixed', multiplierCorrectionPercent: 100, definitionRevision: 'a1',
    intrinsicMultipliers: { settlementDmgMult: 0 },
    ...overrides,
  }
}
function followSkill(a, overrides = {}) {
  return {
    ...a, id: 'p3-b', name: '跟随 B', creationSource: 'clone', cloneRelationMode: 'follow',
    clonedFromSkillId: a.id, definitionRevision: 'b1', ...overrides,
  }
}
function snapshotSkill(a, overrides = {}) {
  return {
    ...a, id: 'p3-c', name: '快照 C', creationSource: 'clone', cloneRelationMode: 'snapshot',
    clonedFromSkillId: a.id, cloneSourceRevision: 'a1', definitionRevision: 'c1', ...overrides,
  }
}

check('K2 普通增益和额外 Buff 对同一实际事件有同样的 ID、类型、行级筛选与数值', () => {
  const store = makeStore()
  const a = sourceSkill({ baseMult: 310 })
  const b = followSkill(a)
  store.presetSkills = [a, b]
  const teamSlots = [testSlot(owner)]
  const prepared = [a, b].map(skill => ({
    id: 'prepare-' + skill.id, skillId: skill.id, skillSource: 'preset',
  }))
  const flow = prepared.map(entry => ({
    id: 'flow-' + entry.id, skillId: entry.skillId, skillSource: entry.skillSource, count: 1, staggerPhase: 'normal',
  }))
  const events = rows => resolveFlow({
    teamSlots, slots: [{ prepared, flow: rows }], findSkill: store.findSkill,
  }).hits
  const hits = events(flow)
  const allNumbers = []
  for (const mode of ['ordinary', 'extra']) {
    function setup(skillTargets) {
      const bonus = { stat: 'directDmgMultFactor', value: -30, skillTargets }
      const ordinary = fixedEffect('clone-only', bonus.stat, bonus.value, { skillTargets })
      const agent = testAgent(owner, mode === 'ordinary'
        ? { mindscapeBuffs: mindscapeWithEffects([ordinary]) } : {})
      const sourceExtraGains = mode === 'extra' ? [extraCard('clone-only', bonus)] : []
      const contextInput = {
        isMb: false, teamSlots, agents: [agent], wengines: [], bangboo: dummyBangboo(), bangbooRefine: 1,
        driveDiscs: [], mainSlotIndex: 0, driveDiscMainStats: createDefaultAffixDriveDiscMainStats(),
        enemyInput, baseDamageSource: 'atk', activeSlotPanels: { [owner]: makePanel() }, hits,
        extraGains: sourceExtraGains,
      }
      invalidateBuffCatalogCache()
      const runtime = createBuffCalculationRuntime({
        contextInput, sourceExtraGains: [], externalPanelPolicy: 'configured', mainExternal: null,
      })
      const item = collectAllBuffEffects(buildOptimalEvalContext(contextInput).panelContext)
        .find(entry => entry.effect.id.includes('clone-only'))
      assert.ok(item, mode)
      return { runtime, effectId: item.effect.id }
    }
    function factors({ runtime }, input = hits) {
      return input.map(hit => {
        const numbers = runtime.getHitNumbers(hit)
        const detail = runtime.getHitDetail(hit).evaluation
        assert.equal(numbers.perHit, detail.perHit, mode)
        assert.equal(numbers.result.directDmgMultZone, detail.result.directDmgMultZone, mode)
        return detail.result.skillMultiplierSources.direct.panelFactor
      })
    }
    const forClone = setup([{ kind: 'skill', skillId: b.id }])
    assert.deepEqual(factors(forClone), [1, 0.7], mode)
    assert.deepEqual(hits.map(hit =>
      forClone.runtime.getHitBuffPreview(0, hit).effectAmounts[forClone.effectId]), [0, -30], mode)
    const overridden = events([flow[0], { ...flow[1], buffOverrides: { disabledEffectIds: [forClone.effectId] } }])
    assert.deepEqual(factors(forClone, overridden), [1, 1], mode)
    assert.equal(forClone.runtime.getHitNumbers(hits[0]).perHit,
      forClone.runtime.getHitNumbers(overridden[0]).perHit)
    allNumbers.push(hits.map(hit => forClone.runtime.getHitNumbers(hit).perHit))
    assert.deepEqual(factors(setup([{ kind: 'skill', skillId: a.id }])), [0.7, 1], mode)
    assert.deepEqual(factors(setup([{ kind: 'skillType', skillType: 'basic' }])), [0.7, 0.7], mode)
  }
  assert.deepEqual(allNumbers[0], allNumbers[1])
})

check('K5 自建招式成长类别随个人方案往返，同 ID 异定义在各自方案中独立解析', () => {
  const skill = { ...sourceSkill(), id: 'local-shared', source: 'custom', multiplierMode: 'growth',
    multiplierTalentLevelKey: 'basic', damagePercentage: 20000, damagePercentageGrowth: 1000 }
  const local = parseCustomSkillList([skill])
  const incoming = parseCustomSkillList([{ ...skill, multiplierTalentLevelKey: 'special' }])
  const scheme = (name, customSkills) => ({ id: name, name, folder: '', savedAt: 1, order: 0,
    customSkills, teamSlots: [{ agentId: owner }], panelState: {},
    preparation: [[{ id: 'prepare', skillId: skill.id, skillSource: 'custom' }]],
    slots: [{ flow: [{ id: 'r', skillId: skill.id, skillSource: 'custom', count: 1 }] }] })
  const store = { version: SCHEME_STORE_VERSION, dirs: {},
    schemes: { local: scheme('local', local), incoming: scheme('incoming', incoming) } }
  const pack = JSON.parse(JSON.stringify(buildDamageCalcHistoryPack({ store, currentSchemeId: 'incoming' })))
  assert.equal(Object.keys(pack.schemes).length, 2)
  for (const entry of Object.values(pack.schemes)) {
    assert.equal(entry.preparation[0][0].skillId, skill.id)
    assert.equal(entry.slots[0].flow[0].skillId, skill.id)
    const [definition] = entry.customSkills
    assert.equal(definition.id, skill.id)
    const isLocal = entry.name === 'local'
    assert.equal(definition.multiplierTalentLevelKey, isLocal ? 'basic' : 'special')
    assert.equal(resolveEffectiveBaseMult(definition, { basic: 12, special: 8 }, 0).baseMult, isLocal ? 310 : 270)
  }
})

check('K3 四种等级下，采集、自建和克隆招式都按本次事件的成长设置结算', () => {
  const store = makeStore()
  const a = sourceSkill({ creationSource: 'nanoka', multiplierMode: 'growth',
    multiplierTalentLevelKey: 'basic', damagePercentage: 20000, damagePercentageGrowth: 1000 })
  const manual = { ...a, id: 'manual-growth', creationSource: 'manual' }
  const copy = snapshotSkill(a)
  const fixed = { ...a, id: 'fixed', multiplierMode: 'fixed' }
  const zeroGrowth = { ...a, id: 'zero-growth', damagePercentageGrowth: 0 }
  const skills = [a, manual, copy, fixed, zeroGrowth]
  store.presetSkills = skills
  const prepared = skills.map(skill => ({ id: 'prepare-' + skill.id, skillId: skill.id, skillSource: skill.source }))
  const flow = prepared.map(prep => ({ id: 'flow-' + prep.skillId, skillId: prep.skillId, skillSource: prep.skillSource, count: 1, staggerPhase: 'normal' }))
  for (const [level, rank, expected] of [[1, 0, 200], [12, 0, 310], [14, 3, 330], [16, 5, 350]]) {
    const teamSlots = [testSlot(owner, rank)]
    const skillTalentLevelsByAgent = { [owner]: { basic: level } }
    const { hits } = resolveFlow({
      teamSlots, slots: [{ prepared, flow }], findSkill: store.findSkill, skillTalentLevelsByAgent,
    })
    assert.deepEqual(hits.map(hit => hit.effectiveBaseMult), [expected, expected, expected, 250, 200])
    const runtime = createBuffCalculationRuntime({
      contextInput: {
        isMb: false, teamSlots, agents: [testAgent(owner)], wengines: [], bangboo: dummyBangboo(),
        bangbooRefine: 1, driveDiscs: [], mainSlotIndex: 0,
        driveDiscMainStats: createDefaultAffixDriveDiscMainStats(),
        enemyInput, baseDamageSource: 'atk', activeSlotPanels: { [owner]: makePanel() }, hits,
        skillTalentLevelsByAgent,
      },
      externalPanelPolicy: 'configured', mainExternal: null, sourceExtraGains: [],
    })
    for (const hit of hits) {
      const detail = runtime.getHitDetail(hit).evaluation
      const numbers = runtime.getHitNumbers(hit)
      assert.equal(detail.perHit, numbers.perHit)
      assert.equal(detail.result.skillMultiplierSources.direct.basePercent, hit.effectiveBaseMult)
      const note = buildSkillBaseMultNote(detail.hit.skill, detail.hit.skillTalentLevel, detail.hit.effectiveBaseMult)
      if (hit.skill.id === fixed.id) assert.equal(note, null)
      else assert.ok(note.endsWith('= ' + hit.effectiveBaseMult + '%'))
    }
  }
})

check('目录：持续跟随继承源、快照独立、缺源状态与候选', () => {
  const store = makeStore()
  const a = sourceSkill()
  const b = followSkill(a)
  const c = snapshotSkill(a)
  store.presetSkills = [a, b, c]
  assert.equal(store.findSkill(b.id)?.baseMult, 250)
  assert.equal(store.findSkill(b.id)?.name, b.name)
  assert.equal(store.findSkillRecord(b.id)?.name, b.name)
  assert.equal(store.skillRelationState(b.id), 'following')
  assert.equal(store.skillRelationState(c.id), 'current')
  assert.equal(store.skillRelationState(a.id), 'none')

  const updatedSource = sourceSkill({
    baseMult: 310, definitionRevision: 'a2', multiplierCorrectionPercent: 80,
  })
  store.presetSkills = [updatedSource, b, c]
  const effectiveB = store.findSkill(b.id)
  assert.equal(effectiveB?.baseMult, 310)
  assert.equal(effectiveB?.multiplierCorrectionPercent, 80)
  assert.equal(store.findSkill(c.id)?.multiplierCorrectionPercent, 100)
  assert.equal(effectiveB?.name, b.name)
  assert.equal(effectiveB?.id, b.id)
  assert.equal(store.findSkill(c.id)?.baseMult, 250)
  assert.equal(store.skillRelationState(c.id), 'changed')

  // 缺源：持续跟随从可用目录移除，但管理目录可追溯；快照继续可用但标记缺源。
  store.presetSkills = [b, c]
  assert.equal(store.findSkill(b.id), null)
  assert.equal(store.findSkillRecord(b.id)?.id, b.id)
  assert.equal(store.skillRelationState(b.id), 'missing')
  assert.equal(store.findSkill(c.id)?.baseMult, 250)
  assert.equal(store.skillRelationState(c.id), 'missing')
  assert.ok(!store.availableSkills.some(skill => skill.id === b.id))
  assert.ok(store.availableSkills.some(skill => skill.id === c.id))
  assert.ok(!store.skillsForAgent(owner).some(skill => skill.id === b.id))
  assert.ok(!store.skillsSelectableForGroup(owner, 'p3-group').some(skill => skill.id === b.id))
  assert.ok(store.skills.some(skill => skill.id === b.id))
})

check('目录：同号预设仍可管理，计算和选择不得误用，冲突解除后恢复', () => {
  const store = makeStore()
  const preset = sourceSkill({ id: 'p3-dup', name: '预设' })
  const custom = sourceSkill({ id: 'p3-dup', name: '自建', source: 'custom' })
  store.presetSkills = [preset]
  store.customSkills = [custom]
  assert.equal(store.findSkill('p3-dup'), null)
  assert.match(store.localArchiveConflict, /p3-dup/)
  assert.ok(!store.availableSkills.some(skill => skill.id === preset.id))
  assert.equal(store.findSkillRecord('p3-dup')?.name, '预设')
  assert.equal(store.skills.filter(skill => skill.id === 'p3-dup').length, 1)
  store.customSkills = []
  assert.equal(store.findSkill('p3-dup')?.name, '预设')
  assert.equal(store.localArchiveConflict, '')
})

check('publicAnomaly：成功读库保留来源/定义/版本，兜底不冒用版本', () => {
  const saved = {
    id: 'sk-public-anomaly-wind', name: '风属性异常（库内）', agentId: '', source: 'preset',
    damageType: 'attributeAnomaly', skillTypes: [], baseMult: 1300,
    multiplierMode: 'fixed', multiplierCorrectionPercent: 100,
    settlementMult: 0, element: '风', creationSource: 'nanoka', definitionRevision: 'rev-wind',
  }
  const kept = mergePublicAnomalyPresets([saved, { id: 'sk-public-anomaly-frost' }], false)
  const keptWind = kept.find(item => item.id === 'sk-public-anomaly-wind')
  assert.equal(keptWind?.baseMult, 1300)
  assert.equal(keptWind?.creationSource, 'nanoka')
  assert.equal(keptWind?.definitionRevision, 'rev-wind')
  assert.ok(!kept.some(item => item.id === 'sk-public-anomaly-frost'))

  const fallback = mergePublicAnomalyPresets([], true)
  const fallbackWind = fallback.find(item => item.id === 'sk-public-anomaly-wind')
  assert.equal(fallbackWind?.baseMult, 1250)
  assert.equal('definitionRevision' in fallbackWind, false)
  assert.equal('clonedFromSkillId' in fallbackWind, false)
  assert.equal('creationSource' in fallbackWind, false)
  assert.equal(fallback.length, PUBLIC_ANOMALY_SKILLS.length)
})

check('倍率：显式固定忽略成长痕迹，显式成长支持 0/0/负数', () => {
  const fixed = {
    baseMult: 250, damageType: 'normal', skillTypes: ['basic'], multSource: 'nanoka',
    damagePercentage: 20000, damagePercentageGrowth: 1000, multiplierMode: 'fixed',
  }
  const fixedResult = resolveEffectiveBaseMult(fixed, { basic: 12 }, 0)
  assert.equal(fixedResult.baseMult, 250)
  assert.equal(fixedResult.talentLevel, null)
  assert.equal(fixedResult.talentKey, null)
  assert.equal(buildSkillBaseMultNote(fixed, 12), null)

  const growth = { ...fixed, multiplierMode: 'growth', multiplierTalentLevelKey: 'basic' }
  assert.equal(resolveEffectiveBaseMult(growth, { basic: 12 }, 0).baseMult, 310)
  assert.ok(buildSkillBaseMultNote(growth, 12)?.includes('310'))

  const zero = {
    baseMult: 0, damageType: 'normal', skillTypes: ['basic'], multiplierMode: 'growth',
    multiplierTalentLevelKey: 'basic', damagePercentage: 0, damagePercentageGrowth: 0,
  }
  assert.equal(resolveEffectiveBaseMult(zero, { basic: 12 }, 0).baseMult, 0)
  const zeroNote = buildSkillBaseMultNote(zero, 12, 0)
  assert.ok(zeroNote?.includes('0%'))
  assert.ok(zeroNote?.includes('回落'))

  const negative = { ...zero, damagePercentageGrowth: -100 }
  assert.equal(resolveEffectiveBaseMult(negative, { basic: 12 }, 0).baseMult, -11)

  const unsupported = { ...growth, damageType: 'attributeAnomaly', baseMult: 50 }
  const unsupportedResult = resolveEffectiveBaseMult(unsupported, { basic: 12 }, 0)
  assert.equal(unsupportedResult.baseMult, 50)
  assert.equal(unsupportedResult.talentLevel, null)

  const legacy = {
    baseMult: 310, damageType: 'normal', skillTypes: ['special'], multSource: 'nanoka',
    damagePercentage: 20000, damagePercentageGrowth: 1000,
  }
  const noInferredGrowth = resolveEffectiveBaseMult(legacy, { special: 7 }, 0)
  assert.equal(noInferredGrowth.baseMult, 310)
  assert.equal(noInferredGrowth.talentLevel, null)
  assert.equal(computeNanokaBaseMultPercent(20000, 1000, 12), 310)
})

check('热缓存：源写入后同一 store 重新取得事件，副本 ID/详情/快路径同步更新', () => {
  clearHitEvalCache()
  const store = makeStore()
  const a = sourceSkill()
  const b = followSkill(a)
  store.presetSkills = [a, b]
  const prepared = [a, b].map(skill => ({ id: 'prep-' + skill.id, skillId: skill.id, skillSource: 'preset' }))
  const flow = prepared.map(prep => ({ id: 'row-' + prep.id, skillId: prep.skillId, skillSource: prep.skillSource, count: 1, staggerPhase: 'normal' }))
  function calculate() {
    return resolveFlow({
      slots: [{ prepared, flow }], teamSlots: [testSlot(owner, 6)],
      findSkill: store.findSkill,
      skillTalentLevelsByAgent: { [owner]: { basic: 12 } },
    })
  }
  function contextInput(hits) {
    return {
      isMb: false, teamSlots: [testSlot(owner, 6)], agents: [testAgent(owner)],
      wengines: [], bangboo: dummyBangboo(), bangbooRefine: 1, driveDiscs: [],
      mainSlotIndex: 0, driveDiscMainStats: createDefaultAffixDriveDiscMainStats(),
      enemyInput, baseDamageSource: 'atk', activeSlotPanels: { [owner]: makePanel() }, hits,
      skillTalentLevelsByAgent: { [owner]: { basic: 12 } },
    }
  }
  function runtimeFor(hits) {
    return createBuffCalculationRuntime({
      contextInput: contextInput(hits),
      externalPanelPolicy: 'configured', mainExternal: null, sourceExtraGains: [],
    })
  }

  const beforeHits = calculate().hits
  const hitB = beforeHits.find(hit => hit.skill.id === b.id)
  assert.ok(hitB, '跟随副本应生成事件')
  assert.equal(hitB.skill.name, b.name)
  assert.equal(hitB.effectiveBaseMult, 250)
  const runtime = runtimeFor(beforeHits)
  const numbersBefore = runtime.getHitNumbers(hitB)
  assert.ok(numbersBefore)
  const detailBefore = runtime.getHitDetail(hitB)
  assert.equal(detailBefore.evaluation.hit.effectiveBaseMult, 250)
  assert.equal(detailBefore.evaluation.hit.skill.id, b.id)
  assert.equal(numbersBefore.perHit, detailBefore.evaluation.perHit)
  const statsBefore = hitEvalCacheDebugStats()
  assert.equal(runtime.getHitNumbers(hitB).perHit, numbersBefore.perHit)
  assert.ok(hitEvalCacheDebugStats().hits > statsBefore.hits, '重复读取应命中热缓存')

  const updatedSource = sourceSkill({
    baseMult: 310, definitionRevision: 'a2', multiplierCorrectionPercent: 80,
  })
  store.presetSkills = [updatedSource, followSkill(updatedSource, { definitionRevision: 'b2' })]
  const afterHits = calculate().hits
  const refreshedHitB = afterHits.find(hit => hit.skill.id === b.id)
  assert.ok(refreshedHitB, '源写入后仍从同一 store 取得副本事件')
  assert.equal(refreshedHitB.id, 'row-prep-p3-b')
  assert.equal(refreshedHitB.skill.id, b.id)
  assert.equal(refreshedHitB.skill.name, b.name)
  assert.equal(refreshedHitB.effectiveBaseMult, 310)
  assert.equal(refreshedHitB.skill.multiplierCorrectionPercent, 80)

  const statsUpdated = hitEvalCacheDebugStats()
  const detailAfter = runtime.getHitDetail(refreshedHitB)
  assert.equal(detailAfter.evaluation.hit.effectiveBaseMult, 310)
  assert.equal(detailAfter.evaluation.hit.skill.id, b.id)
  assert.equal(detailAfter.evaluation.hit.skill.baseMult, 310)
  assert.equal(detailAfter.evaluation.result.skillMultiplierSources.direct.skillFactor, 0.8)
  assert.equal(detailAfter.evaluation.result.skillMultiplierSources.direct.panelFactor, 1)
  const numbersAfter = runtime.getHitNumbers(refreshedHitB)
  assert.ok(numbersAfter)
  assert.equal(numbersAfter.perHit, detailAfter.evaluation.perHit)
  assert.notEqual(numbersAfter.perHit, numbersBefore.perHit, '快路径不得命中旧倍率')
  assert.ok(hitEvalCacheDebugStats().misses >= statsUpdated.misses)

  // 直接求值入口与缓存入口读取同一条有效定义。
  const direct = evaluateSkillFlowHit(buildOptimalEvalContext(contextInput(afterHits)), null, refreshedHitB)
  assert.equal(direct.perHit, numbersAfter.perHit)
})

if (failed) {
  console.error(`\n${failed} 项失败`)
  process.exitCode = 1
} else {
  console.log('\n全部通过')
}
