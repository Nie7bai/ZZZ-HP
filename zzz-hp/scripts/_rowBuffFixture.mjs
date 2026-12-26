import { diagnosticSchemes, resolveDiagnosticScheme } from './_diagnosticScheme.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { resolveFlow } from '../src/utils/resolvedHit.ts'
import { schemeActivePanels, schemeAffixInputs } from '../src/utils/agentPanelSources.ts'
import { BUFFS_JSON, FRONTEND_ROOT } from './_paths.mjs'

// 每次新建命中和增益上下文，行级覆盖不能污染其他用例。
export function rowBuffFixture(schemeFile) {
  const file = schemeFile || path.join(FRONTEND_ROOT, 'fixtures/pen-rate-alloc/ye-shiyuan-pen-rate.json')
  if (!fs.existsSync(file)) throw new Error(`方案 JSON 不存在：${file}`)
  const buffs = JSON.parse(fs.readFileSync(BUFFS_JSON, 'utf8'))
  const schemePack = JSON.parse(fs.readFileSync(file, 'utf8'))
  const { scheme, skillById, slots = scheme.slots } = schemeFile
    ? resolveDiagnosticScheme(diagnosticSchemes(schemePack)[0], buffs)
    : historicalRowFixture(schemePack, buffs)

  const flowResult = resolveFlow({
    slots,
    teamSlots: scheme.teamSlots.map((s) => ({ agentId: s.agentId, rank: s.rank })),
    findSkill: (id) => skillById.get(id) ?? null,
    skillSubcategories: buffs.skillSubcategories,
  })

  const mainSlotIndex = Number(scheme.activeSlot ?? 0)
  const mainSlot = scheme.teamSlots[mainSlotIndex]
  const mainAgent = buffs.agents.find((a) => a.id === mainSlot.agentId)

  const contextInput = {
    isMb: mainAgent?.profession === '命破',
    isFengYu: mainAgent?.profession === '锋御',
    teamSlots: scheme.teamSlots,
    agents: buffs.agents,
    wengines: buffs.wengines,
    bangboo: {
      id: 'none',
      name: 'none',
      avatar_image: null,
      effects: [],
      refinementEffects: [],
      fixedMods: {},
      refinementMods: {},
    },
    bangbooRefine: 1,
    driveDiscs: buffs.driveDiscs,
    mainSlotIndex,
    driveDiscMainStats: schemeAffixInputs(scheme, mainSlot.agentId).affixDriveDiscMainStats ?? {
      slot4MainStat: 'mastery',
      slot5MainStat: 'dmgBonus',
      slot6MainStat: 'energyRegen',
    },
    enemyInput: {
      level: 60,
      defense: 953,
      resistanceType: 'normal',
      vulnerableMultiplier: 1,
      staggerMultiplier: 1.5,
      specialMultiplier: 1,
    },
    baseDamageSource:
      mainAgent?.profession === '命破' ? 'pierce' : mainAgent?.profession === '锋御' ? 'def' : 'atk',
    buffSelection: null,
    slotBuffSelections: scheme.multiSlotBuffSelection ?? null,
    activeSlotPanels: schemeActivePanels(scheme),
    convertSlotPanels: scheme.convertSlotPanels ?? undefined,
    hits: flowResult.hits,
    resolveSubcategory: (id) => buffs.skillSubcategories.find((x) => x.id === id) ?? null,
    skillSubcategories: buffs.skillSubcategories,
    followUpSkillRules: buffs.followUpSkillRules,
  }
  return { buffs, scheme, skillById, flowResult, mainAgent, contextInput }
}

// 固定的 preparedId 历史夹具只用预设，外部传入文件必须通过现行格式校验。
function historicalRowFixture(pack, buffs) {
  const scheme = Object.values(pack.schemes)[0]
  const slots = scheme.slots.map(slot => ({ flow: slot.flow.map(row => {
    const { preparedId, ...event } = row
    const { skillId, skillSource, anomalyPowerAgentId, triggerAgentId } = slot.prepared.find(item => item.id === preparedId)
    return { skillId, skillSource, anomalyPowerAgentId, triggerAgentId, ...event }
  }) }))
  return { scheme, slots, skillById: new Map(buffs.skills.map(skill => [skill.id, skill])) }
}
