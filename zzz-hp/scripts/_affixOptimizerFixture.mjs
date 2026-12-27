import { invalidFlowOption } from '../../zzz-hp-backend/src/shared/skillFlowArchive.js'
import { diagnosticSchemes, resolveDiagnosticScheme } from './_diagnosticScheme.mjs'
import { createDefaultAffixDriveDiscMainStats } from '../src/types/calculatorPanel.ts'
import { createEmptyAgentBasePanel } from '../src/utils/calculatorUi.ts'
import { buildOptimalEvalContext } from '../src/utils/optimalAffixAlloc.ts'
import { resolveFlow, checkResolvedFlow, buildGenericPanelSkillContext } from '../src/utils/resolvedHit.ts'
import { schemeActivePanels, schemeAffixInputs } from '../src/utils/agentPanelSources.ts'
import { FRONTEND_ROOT, BUFFS_JSON, readJson } from './_paths.mjs'
import path from 'node:path'

export function makeCtx(overrides = {}) {
  return buildOptimalEvalContext({
    isMb: false,
    isFengYu: false,
    teamSlots: [
      { agentId: 'a', wengineId: 'none', twoPieceDriveDiscId: 'none', fourPieceDriveDiscId: 'none' },
    ],
    agents: [
      {
        id: 'a',
        name: '测试',
        element: '电',
        profession: '强攻',
        basePanel: {
          ...createEmptyAgentBasePanel(),
          hp: 9000, atk: 900, def: 700, critRate: 5, critDmg: 50,
          anomalyControl: 100, energyRegen: 120, directDmgMult: 100, attributeAnomalyMult: 125,
        },
      },
    ],
    wengines: [],
    bangboo: {
      id: 'none', name: 'x', avatar_image: null, effects: [],
      refinementEffects: [], fixedMods: {}, refinementMods: [],
    },
    bangbooRefine: 1,
    driveDiscs: [],
    mainSlotIndex: 0,
    driveDiscMainStats: createDefaultAffixDriveDiscMainStats(),
    enemyInput: {
      level: 60, defense: 952.8, resistanceType: 'normal',
      vulnerableMultiplier: 1, staggerMultiplier: 1.5, specialMultiplier: 1,
    },
    baseDamageSource: 'atk',
    skillContext: { element: '电', staggerPhase: 'stagger', damageKind: 'direct' },
    hits: undefined,
    ...overrides,
  })
}

/** 造 n 个直伤命中（用于让单次评估的成本随流程规模变化） */
export function makeHits(n, ownerAgentId = 'a') {
  const hits = []
  for (let i = 0; i < n; i += 1) {
    hits.push({
      id: `h${ownerAgentId}_${i}`,
      skill: {
        id: `s${i}`,
        name: `招式${i + 1}`,
        damageType: 'normal',
        element: '电',
        category: 'basic',
        subcategoryId: null,
        mult: 300 + i * 10,
      },
      ownerAgentId,
      anomalyPowerAgentId: null,
      triggerAgentId: null,
      count: 1,
      staggerPhase: 'stagger',
      critMode: 'expected',
      damageKind: 'direct',
      anomalySubKind: null,
      coords: [],
      isFollowUp: false,
      multOverrides: { directDmgMult: 300 + i * 10 },
      panelMods: null,
    })
  }
  return hits
}

export function readPenRateFixture() {
  const fixturePath = path.join(FRONTEND_ROOT, 'fixtures/pen-rate-alloc/ye-shiyuan-pen-rate.json')
  const fixtureName = '21叶琉千——叶释渊--测试不带东西'
  const pack = readJson(fixturePath)
  const scheme = Object.values(pack.schemes ?? {}).find((s) => s.name === fixtureName)
  if (!scheme) throw new Error('缺少方案：' + fixtureName)
  return { pack, scheme }
}

// 复用原有角色、空盘与增益条件。独立指定普通出招，不读取或转换旧组内容。
export function makePenRateFixture() {
  const { scheme } = readPenRateFixture()
  const prepared = [
    { id: 'a', skillId: 'sk-yeshunguang-direct-mtsgty6b', skillSource: 'preset' },
    { id: 'b', skillId: 'sk-yeshunguang-nk-1431025-main', skillSource: 'preset' },
    { id: 'c', skillId: 'sk-yeshunguang-nk-1431027-main', skillSource: 'preset' },
  ]
  const flow = ['a', 'b', 'c', 'a', 'b', 'a', 'b', 'c', 'a', 'b', 'a', 'c', 'b', 'c']
    .map((preparedId, index) => ({
      id: 'pen-' + index, ownerAgentId: 'yeshunguang', skillId: prepared.find(p => p.id === preparedId).skillId, skillSource: 'preset', count: 1,
      staggerPhase: 'stagger', critMode: 'expected',
    }))
  const slots = scheme.teamSlots.map((_, index) => ({ flow: index === 0 ? flow : [] }))
  const buffs = readJson(BUFFS_JSON)
  return buildSchemeFixture(buffs, resolveDiagnosticScheme({ ...scheme, slots, preparation: slots.map((_, i) => i ? [] : prepared), customSkills: [] }, buffs), 'atk')
}

export function makeSchemeFixture(pack, entry, baseDamageSource) {
  const issue = invalidFlowOption(entry?.slots)
  if (issue) throw new Error(issue)
  diagnosticSchemes(pack)
  const buffs = readJson(BUFFS_JSON)
  return buildSchemeFixture(buffs, resolveDiagnosticScheme(entry, buffs), baseDamageSource)
}

function buildSchemeFixture(buffs, { scheme, skillById }, baseDamageSource) {
  const mainSlot = scheme?.teamSlots?.[Number(scheme.activeSlot ?? 0)]
  const mainAgent = buffs.agents?.find((a) => a.id === mainSlot?.agentId)
  if (!mainAgent) throw new Error('缺少方案或主槽角色：' + (scheme?.name ?? '未选择'))
  const flowOptions = {
    slots: scheme.slots,
    teamSlots: scheme.teamSlots.map((s) => ({ agentId: s.agentId })),
    findSkill: (id) => skillById.get(id) ?? null,
  }
  const flow = resolveFlow(flowOptions)
  const problem = checkResolvedFlow(flowOptions, flow)
  if (problem) throw new Error(problem)
  const affixInputs = schemeAffixInputs(scheme, mainSlot.agentId)
  const enemyInput = scheme.panelState?.enemyInput ?? {
    level: 60, defense: 953, resistanceType: 'normal',
    vulnerableMultiplier: 1, staggerMultiplier: 1.5, specialMultiplier: 1,
  }
  const fixtureCtx = buildOptimalEvalContext({
    isMb: mainAgent.profession === '命破',
    isFengYu: mainAgent.profession === '锋御',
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
    mainSlotIndex: Number(scheme.activeSlot ?? 0),
    driveDiscMainStats: affixInputs.affixDriveDiscMainStats ?? {
      slot4MainStat: 'critDmg',
      slot5MainStat: 'externalAtkPercent',
      slot6MainStat: 'externalHpPercent',
    },
    enemyInput,
    baseDamageSource: baseDamageSource ??
      (mainAgent.profession === '命破' ? 'pierce' : mainAgent.profession === '锋御' ? 'def' : 'atk'),
    skillContext: buildGenericPanelSkillContext({
      element: mainAgent.element,
      staggerPhase: scheme.staggerPhase ?? 'stagger',
      damageKind: 'direct',
    }),
    buffSelection: null,
    slotBuffSelections: scheme.multiSlotBuffSelection ?? null,
    activeSlotPanels: schemeActivePanels(scheme),
    convertSlotPanels: scheme.convertSlotPanels ?? undefined,
    hits: flow.hits,
    resolveSubcategory: (id) =>
      (buffs.skillSubcategories ?? []).find((x) => x.id === id) ?? null,
    skillSubcategories: buffs.skillSubcategories,
    followUpSkillRules: buffs.followUpSkillRules,
  })
  return { fixtureCtx, flow }
}
