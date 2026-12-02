import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  classifySkillDefinitionFormat,
  collectSchemeSkillReferences,
  convertSkillCatalogueBatch,
  precheckSchemeConversion,
  resolveSkillConversion,
  runOfflineConversionCli,
} from './skill-multiplier-offline-conversion.mjs'

const RETIRED_INTRINSIC = (overrides = {}) => ({
  directDmgMult: 100,
  settlementDmgMult: 0,
  anomalyReleaseMult: 0,
  disorderMult: 0,
  directDmgMultFactor: 100,
  anomalyReleaseMultFactor: 100,
  disorderMultFactor: 100,
  ...overrides,
})

/** 冻结基线 p4/audit/baseline 中的真实预设：霜灼·破。 */
const MIYABI_DIRECT = {
  id: 'sk-miyabi-direct-muz2i0us',
  agentId: 'miyabi',
  name: '霜灼·破',
  source: 'preset',
  damageType: 'direct',
  skillTypes: [],
  baseMult: 1500,
  baseMultFactor: 100,
  settlementMult: 0,
  multSource: null,
  element: '冰',
  ownerGroupId: null,
  note: '',
  creationSource: 'manual',
  clonedFromSkillId: null,
  cloneRelationMode: 'none',
  definitionRevision: 'skdef-1d082c511c89d24949783b44',
  cloneSourceRevision: null,
}

/** 冻结基线中的真实预设：强化特殊技：符法千重-破。 */
const YIXUAN_DIRECT = {
  ...MIYABI_DIRECT,
  id: 'sk-yixuan-direct-mtwokbc9',
  agentId: 'yixuan',
  name: '强化特殊技：符法千重-破',
  skillTypes: ['specialEnhanced', 'special'],
  baseMult: 1200,
  definitionRevision: 'skdef-yixuan-placeholder',
}

/** 真实成长预设：冲刺攻击：突然惊吓（nanoka, Lv 成长）。 */
const ALEXANDRINA_GROWTH = {
  ...MIYABI_DIRECT,
  id: 'sk-alexandrina-nk-1211011-main',
  agentId: 'alexandrina',
  name: '冲刺攻击：突然惊吓',
  skillTypes: ['dodge', 'dash'],
  baseMult: 210.6,
  multSource: 'nanoka',
  damagePercentage: 10500,
  damagePercentageGrowth: 960,
  element: '电',
  creationSource: 'nanoka',
}

function schemePack(skillId) {
  return {
    type: 'zzz-hp-schemes',
    version: 4,
    dirs: {},
    schemes: {
      'k9/third': {
        id: 'k9/third',
        name: 'K9 第三份',
        savedAt: 1733000000000,
        teamSlots: [{ agentId: 'miyabi', rank: 0 }],
        activeSlot: 0,
        selectedBangbooId: '',
        bangbooRefine: 1,
        panelCalcMode: 'manual',
        panelState: {},
        slots: [
          {
            prepared: [
              {
                id: 'prep-1',
                skillId,
                skillSource: 'preset',
                extraMods: null,
              },
            ],
            flow: [{ id: 'flow-1', preparedId: 'prep-1', ownerAgentId: 'miyabi', count: 1 }],
          },
        ],
        folder: '',
        order: 0,
      },
    },
  }
}

test('§5.2 显式 fixed 夹带退役字段：仍按旧模式检查并拒绝上方 80 / 下方 70', () => {
  const skill = {
    ...MIYABI_DIRECT,
    baseMultFactor: 80,
    multiplierMode: 'fixed',
    intrinsicMultipliers: RETIRED_INTRINSIC({ directDmgMultFactor: 70 }),
  }
  const format = classifySkillDefinitionFormat(skill)
  assert.equal(format.kind, 'legacy-explicit')
  const result = resolveSkillConversion(skill)
  assert.equal(result.status, 'rejected')
  assert.equal(result.evidence.source, 'legacy-explicit')
  const reason = result.reasons.find((item) => item.field === 'baseMultFactor')
  assert.ok(reason)
  assert.equal(reason.oldValue, 80)
  assert.equal(reason.relatedIntrinsic.factorValue, 70)
})

test('§5.2 显式 growth 夹带退役字段：沿用显式等级键按成长转换', () => {
  const skill = {
    ...ALEXANDRINA_GROWTH,
    baseMultFactor: 100,
    multiplierMode: 'growth',
    multiplierTalentLevelKey: 'dodge',
    intrinsicMultipliers: { settlementDmgMult: 0 },
  }
  const result = resolveSkillConversion(skill)
  assert.equal(result.status, 'accepted')
  assert.equal(result.multiplierMode, 'growth')
  assert.equal(result.skill.multiplierMode, 'growth')
  assert.equal(result.skill.multiplierTalentLevelKey, 'dodge')
  assert.equal(result.skill.multiplierCorrectionPercent, 100)
})

test('§2.2 本轮字段夹带退役字段：原材料严格校验拒绝而非静默清理', () => {
  const byCorrection = {
    ...MIYABI_DIRECT,
    baseMultFactor: 100,
    multiplierCorrectionPercent: 25,
  }
  assert.equal(classifySkillDefinitionFormat(byCorrection).kind, 'mixed-retired')
  const correctionResult = resolveSkillConversion(byCorrection)
  assert.equal(correctionResult.status, 'rejected')
  assert.equal(correctionResult.evidence.source, 'mixed-retired')
  assert.equal(correctionResult.reasons[0].field, 'baseMultFactor')
  assert.equal(correctionResult.reasons[0].oldValue, 100)

  const byPolar = {
    ...MIYABI_DIRECT,
    baseMultFactor: 100,
    isPolarDisorder: false,
  }
  assert.equal(classifySkillDefinitionFormat(byPolar).kind, 'mixed-retired')
  assert.equal(resolveSkillConversion(byPolar).status, 'rejected')

  const byEvent = {
    ...MIYABI_DIRECT,
    baseMult: 0,
    multiplierMode: 'event',
    intrinsicMultipliers: RETIRED_INTRINSIC(),
  }
  assert.equal(classifySkillDefinitionFormat(byEvent).kind, 'mixed-retired')
  assert.equal(resolveSkillConversion(byEvent).status, 'rejected')

  const intrinsicRetired = {
    ...MIYABI_DIRECT,
    baseMultFactor: 100,
    multiplierCorrectionPercent: 100,
    intrinsicMultipliers: RETIRED_INTRINSIC({ directDmgMultFactor: 70 }),
  }
  const intrinsicResult = resolveSkillConversion(intrinsicRetired)
  assert.equal(intrinsicResult.status, 'rejected')
  assert.ok(
    intrinsicResult.reasons.some(
      (item) => item.field === 'intrinsicMultipliers.directDmgMultFactor' && item.oldValue === 70,
    ),
  )
})

test('K9 第一份：一条招式旧上方 80 覆盖与下方 70 共存 -> 0+1 批次拒绝', () => {
  const skill = {
    ...MIYABI_DIRECT,
    baseMultFactor: 80,
    multiplierMode: 'fixed',
    intrinsicMultipliers: RETIRED_INTRINSIC({ directDmgMultFactor: 70 }),
  }
  const report = convertSkillCatalogueBatch({ skills: [skill] })
  assert.equal(report.status, 'rejected')
  assert.equal(report.acceptedCount, 0)
  assert.equal(report.rejectedCount, 1)
  assert.equal(report.writeCount, 0)
  assert.equal(report.document, null)
  assert.equal(report.triggers[0].skillId, 'sk-miyabi-direct-muz2i0us')
  assert.equal(report.triggers[0].reasons[0].oldValue, 80)
})

test('K9 第二份：准备项抵消上方倍率后旧下方基础参与 -> 0+2 批次拒绝并定位样本', () => {
  const cancelled = {
    ...YIXUAN_DIRECT,
    baseMult: 70,
    intrinsicMultipliers: RETIRED_INTRINSIC({ directDmgMult: 50 }),
  }
  const companion = { ...MIYABI_DIRECT }
  const preparedExtraMods = [
    {
      skillId: 'sk-yixuan-direct-mtwokbc9',
      position: { schemeId: 'k9/second', slotIndex: 0, preparedIndex: 2, preparedId: 'prep-cancel' },
      baseMult: -70,
    },
  ]
  const report = convertSkillCatalogueBatch(
    { skills: [cancelled, companion] },
    { preparedExtraMods },
  )
  assert.equal(report.status, 'rejected')
  assert.equal(report.acceptedCount, 0)
  assert.equal(report.rejectedCount, 2)
  assert.equal(report.inputs.length, 2)
  assert.ok(report.inputs.every((item) => item.status === 'batch-rejected'))
  const trigger = report.triggers[0]
  assert.equal(trigger.skillId, 'sk-yixuan-direct-mtwokbc9')
  const zeroReason = trigger.reasons.find(
    (item) => item.field === 'intrinsicMultipliers.directDmgMult',
  )
  assert.ok(zeroReason)
  assert.equal(zeroReason.oldValue, 50)
  assert.equal(zeroReason.triggerSamples[0].position.preparedId, 'prep-cancel')
  assert.equal(zeroReason.triggerSamples[0].extraBaseMult, -70)
  assert.equal(zeroReason.triggerSamples[0].totalBaseMult, 0)
})

test('K9 第三份：一条可等价招式 + 实际引用 -> 1+0，引用与方案字段保持', () => {
  const catalogue = { agents: [], skills: [{ ...MIYABI_DIRECT }] }
  const pack = schemePack('sk-miyabi-direct-muz2i0us')
  const { references } = collectSchemeSkillReferences(pack)
  assert.equal(references.length, 1)
  assert.equal(references[0].schemeId, 'k9/third')
  assert.equal(references[0].slotIndex, 0)
  assert.equal(references[0].preparedIndex, 0)
  assert.equal(references[0].preparedId, 'prep-1')
  const report = precheckSchemeConversion({ catalogue, schemes: pack })
  assert.equal(report.status, 'accepted')
  assert.equal(report.acceptedCount, 1)
  assert.equal(report.rejectedCount, 0)
  assert.equal(report.writeCount, 1)
  const converted = report.document.skills[0]
  assert.equal(converted.id, 'sk-miyabi-direct-muz2i0us')
  assert.equal(converted.multiplierMode, 'fixed')
  assert.equal(converted.multiplierCorrectionPercent, 100)
  assert.equal(converted.isPolarDisorder, false)
  assert.equal(converted.baseMult, 1500)
  assert.equal(converted.definitionRevision, 'skdef-1d082c511c89d24949783b44')
  assert.deepEqual(report.document.agents, [])
  assert.deepEqual(report.schemeDocument, pack)
  assert.equal(report.inputs[0].references[0].skillId, 'sk-miyabi-direct-muz2i0us')
})

test('K9 旧零值回落与事件准备项覆写都须先证明等价', () => {
  for (const [baseMult, extra, field] of [
    [1500, -1500, 'baseMult'],
    [0, 17, 'extraMods.baseMult'],
  ]) {
    const skill = { ...MIYABI_DIRECT, baseMult }
    const pack = schemePack(skill.id)
    pack.schemes['k9/third'].slots[0].prepared[0].extraMods = { baseMult: extra }
    const before = JSON.stringify(pack)
    const report = precheckSchemeConversion({ catalogue: { skills: [skill] }, schemes: pack })
    assert.equal(report.status, 'rejected')
    assert.equal(report.writeCount, 0)
    assert.equal(report.schemeDocument, null)
    const reason = report.triggers[0].reasons.find(item => item.field === field)
    assert.ok(reason.triggerSamples.some(sample => sample.position?.preparedId === 'prep-1'))
    assert.equal(JSON.stringify(pack), before)
  }

  const growth = resolveSkillConversion({
    ...ALEXANDRINA_GROWTH, damagePercentage: -11000, damagePercentageGrowth: 1000,
  })
  assert.equal(growth.status, 'rejected')
  assert.ok(growth.reasons.some(item =>
    item.field === 'baseMult' && item.triggerSamples.some(sample => sample.level === 12),
  ))
})

test('方案引用的招式缺少切换前定义 -> 整批拒绝并定位引用', () => {
  const catalogue = { skills: [{ ...MIYABI_DIRECT }] }
  const pack = schemePack('sk-missing-definition')
  const report = precheckSchemeConversion({ catalogue, schemes: pack })
  assert.equal(report.status, 'rejected')
  assert.equal(report.writeCount, 0)
  assert.equal(report.missingReferences.length, 1)
  assert.equal(report.missingReferences[0].skillId, 'sk-missing-definition')
  assert.equal(report.missingReferences[0].preparedId, 'prep-1')
})

test('§5.2 动态/固定两路径冲突：拒绝原因同时写入触发样本 position 与加值', () => {
  const disorder = {
    ...MIYABI_DIRECT,
    id: 'sk-yanagi-disorder-mv0l7pqa',
    name: '紊乱',
    damageType: 'disorder',
    baseMult: 0,
    multiplierMode: 'fixed',
    intrinsicMultipliers: RETIRED_INTRINSIC({ disorderMultFactor: 15 }),
  }
  const preparedExtraMods = [
    {
      skillId: 'sk-yanagi-disorder-mv0l7pqa',
      position: { schemeId: 'k9/dynamic', slotIndex: 0, preparedIndex: 1, preparedId: 'prep-17' },
      baseMult: 17,
    },
  ]
  const report = convertSkillCatalogueBatch(
    { skills: [disorder] },
    { preparedExtraMods },
  )
  assert.equal(report.status, 'rejected')
  const conflict = report.triggers[0].reasons.find(
    (item) => item.field === 'intrinsicMultipliers.disorderMultFactor',
  )
  assert.ok(conflict)
  assert.ok(conflict.triggerSamples.some((sample) => sample.totalBaseMult === 0))
  assert.ok(conflict.triggerSamples.some((sample) => sample.totalBaseMult === 17))
  const preparedSample = conflict.triggerSamples.find(
    (sample) => sample.position && sample.position.preparedId === 'prep-17',
  )
  assert.ok(preparedSample)
  assert.equal(preparedSample.extraBaseMult, 17)
})

function writeJson(dir, name, value) {
  const file = join(dir, name)
  writeFileSync(file, JSON.stringify(value, null, 2), 'utf8')
  return file
}

test('CLI 拒绝批次：不建立候选、输入文件原字节不变、报告含逐条原因', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-offline-reject-'))
  const catalogue = {
    skills: [
      {
        ...MIYABI_DIRECT,
        baseMultFactor: 80,
        multiplierMode: 'fixed',
        intrinsicMultipliers: RETIRED_INTRINSIC({ directDmgMultFactor: 70 }),
      },
    ],
  }
  const catalogueFile = writeJson(dir, 'catalogue.json', catalogue)
  const beforeBytes = readFileSync(catalogueFile)
  const outFile = join(dir, 'candidate.json')
  writeFileSync(outFile, 'SENTINEL', 'utf8')
  const reportFile = join(dir, 'report.json')
  const exitCode = runOfflineConversionCli([
    '--catalogue', catalogueFile,
    '--out', outFile,
    '--report', reportFile,
  ])
  assert.equal(exitCode, 1)
  assert.equal(readFileSync(outFile, 'utf8'), 'SENTINEL')
  assert.deepEqual(readFileSync(catalogueFile), beforeBytes)
  const report = JSON.parse(readFileSync(reportFile, 'utf8'))
  assert.equal(report.status, 'rejected')
  assert.equal(report.acceptedCount, 0)
  assert.equal(report.rejectedCount, 1)
  assert.equal(report.writeCount, 0)
  assert.equal(report.candidatePath, null)
  assert.equal(report.triggers[0].reasons[0].oldValue, 80)
})

test('CLI 通过批次：写出候选与逐条对账，重跑字节一致且方案引用不变', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-offline-accept-'))
  const catalogueFile = writeJson(dir, 'catalogue.json', { skills: [{ ...MIYABI_DIRECT }] })
  const schemeFile = writeJson(dir, 'schemes.json', schemePack('sk-miyabi-direct-muz2i0us'))
  const outFile = join(dir, 'candidate.json')
  const reportFile = join(dir, 'report.json')
  const argv = [
    '--catalogue', catalogueFile,
    '--schemes', schemeFile,
    '--out', outFile,
    '--report', reportFile,
  ]
  assert.equal(runOfflineConversionCli(argv), 0)
  const firstBytes = readFileSync(outFile, 'utf8')
  const candidate = JSON.parse(firstBytes)
  assert.equal(candidate.type, 'zzz-hp-schemes')
  assert.equal(candidate.version, 4)
  assert.equal(candidate.schemes['k9/third'].slots[0].prepared[0].skillId, 'sk-miyabi-direct-muz2i0us')
  assert.equal(Object.hasOwn(candidate, 'customSkills'), false)
  const report = JSON.parse(readFileSync(reportFile, 'utf8'))
  assert.equal(report.status, 'accepted')
  assert.equal(report.acceptedCount, 1)
  assert.equal(report.inputs[0].references[0].preparedId, 'prep-1')
  assert.equal(report.candidatePath, outFile)
  assert.equal(report.inputPaths.catalogue, catalogueFile)
  assert.equal(report.inputPaths.schemes, schemeFile)

  assert.equal(runOfflineConversionCli(argv), 0)
  assert.equal(readFileSync(outFile, 'utf8'), firstBytes)
})

test('历史准备项 +17 触发柳 15% 动态紊乱最终分支绕过因子 -> 拒绝实际出现的历史方案', () => {
  const yanagi = {
    ...MIYABI_DIRECT,
    id: 'sk-yanagi-disorder-mv0l7pqa',
    agentId: 'yanagi',
    name: '紊乱',
    damageType: 'disorder',
    element: '',
    baseMult: 0,
    intrinsicMultipliers: RETIRED_INTRINSIC({ disorderMultFactor: 15 }),
  }
  const clean = resolveSkillConversion({ ...yanagi })
  assert.equal(clean.status, 'accepted')
  assert.equal(clean.multiplierCorrectionPercent, 15)
  assert.equal(clean.isPolarDisorder, true)

  const catalogue = { skills: [{ ...yanagi }] }
  const pack = {
    type: 'zzz-hp-schemes',
    version: 4,
    dirs: {},
    schemes: {
      'k9/yanagi-history': {
        id: 'k9/yanagi-history',
        name: '柳历史方案',
        slots: [
          {
            prepared: [
              {
                id: 'prep-17',
                skillId: 'sk-yanagi-disorder-mv0l7pqa',
                skillSource: 'preset',
                extraMods: { baseMult: 17 },
              },
            ],
            flow: [],
          },
        ],
      },
    },
  }
  const report = precheckSchemeConversion({ catalogue, schemes: pack })
  assert.equal(report.status, 'rejected')
  assert.equal(report.rejectedCount, 1)
  const reason = report.triggers[0].reasons.find(
    (item) => item.field === 'intrinsicMultipliers.disorderMultFactor',
  )
  assert.ok(reason)
  assert.equal(reason.oldValue, 15)
  const preparedSample = reason.triggerSamples.find(
    (sample) => sample.position && sample.position.preparedId === 'prep-17',
  )
  assert.ok(preparedSample)
  assert.equal(preparedSample.extraBaseMult, 17)
  assert.equal(preparedSample.totalBaseMult, 17)
})

/** 旧版浏览器自建招式原样（真实 zzz-hp-schemes 的自建分区条目）。 */
const CUSTOM_SKILL = {
  id: 'k9-custom',
  name: '旧自建招式',
  source: 'custom',
  agentId: 'k9-player',
  damageType: 'direct',
  skillTypes: ['basic'],
  baseMult: 250,
  baseMultFactor: 100,
  creationSource: 'manual',
  clonedFromSkillId: null,
  cloneRelationMode: 'none',
  definitionRevision: 'skdef-k9-custom',
  cloneSourceRevision: null,
}

/** 构造带独立 customSkills / skillGroups 分区的 zzz-hp-schemes 包。 */
function customSchemePack(options = {}) {
  const prepared = options.prepared ?? { id: 'prep-1', skillId: 'k9-custom', skillSource: 'custom' }
  const schemeId = options.schemeId ?? 'k9/custom'
  return {
    type: 'zzz-hp-schemes',
    version: 5,
    dirs: {},
    currentId: null,
    customSkills: options.customSkills ?? [],
    skillGroups: options.skillGroups ?? [],
    schemes: {
      [schemeId]: {
        id: schemeId,
        name: 'K9 自建批次',
        savedAt: 1,
        order: 0,
        folder: '',
        teamSlots: [{ agentId: 'k9-player' }],
        panelState: {},
        slots: [
          {
            prepared: [prepared],
            flow: [{ id: 'flow-1', preparedId: prepared.id, ownerAgentId: 'k9-player', count: 1 }],
          },
        ],
      },
    },
  }
}

test('真实旧自建招式与预设共同入批：成功时就地替换 customSkills 并保留其他分区', () => {
  const pack = customSchemePack({
    prepared: { id: 'prep-custom', skillId: 'k9-custom', skillSource: 'custom' },
    customSkills: [{ ...CUSTOM_SKILL }],
  })
  const report = precheckSchemeConversion({
    catalogue: { skills: [], skillGroups: [] },
    schemes: pack,
  })
  assert.equal(report.status, 'accepted')
  assert.equal(report.totalInputs, 1)
  assert.equal(report.acceptedCount, 1)
  assert.equal(report.rejectedCount, 0)
  assert.equal(report.writeCount, 1)
  assert.equal(report.inputs[0].partition, 'customSkills')
  const converted = report.schemeDocument.customSkills[0]
  assert.equal(converted.id, 'k9-custom')
  assert.equal(converted.multiplierMode, 'fixed')
  assert.equal(converted.multiplierCorrectionPercent, 100)
  assert.equal(converted.isPolarDisorder, false)
  assert.equal(converted.baseMult, 250)
  assert.equal(converted.definitionRevision, 'skdef-k9-custom')
  assert.equal(Object.hasOwn(converted, 'baseMultFactor'), false)
  assert.deepEqual(report.schemeDocument.schemes, pack.schemes)
  assert.deepEqual(report.document.skills, [])

  const mixed = precheckSchemeConversion({
    catalogue: { skills: [{ ...MIYABI_DIRECT }], skillGroups: [] },
    schemes: pack,
  })
  assert.equal(mixed.status, 'accepted')
  assert.equal(mixed.totalInputs, 2)
  assert.equal(mixed.acceptedCount, 2)
  assert.equal(mixed.document.skills[0].id, 'sk-miyabi-direct-muz2i0us')
  assert.equal(mixed.schemeDocument.customSkills[0].id, 'k9-custom')
})

test('方案内组含预设与自建成员：准备项 baseMult 展开到全部成员并记录 group/member 位置', () => {
  const group = {
    id: 'g-mixed',
    name: '混合组',
    source: 'custom',
    agentId: 'k9-player',
    members: [
      { skillId: MIYABI_DIRECT.id, order: 0, count: 1 },
      { skillId: 'k9-custom', order: 1, count: 2 },
    ],
  }
  const pack = customSchemePack({
    prepared: {
      id: 'prep-group',
      skillGroupId: 'g-mixed',
      skillSource: 'custom',
      extraMods: { baseMult: 30 },
    },
    customSkills: [{ ...CUSTOM_SKILL }],
    skillGroups: [group],
  })
  const report = precheckSchemeConversion({
    catalogue: { skills: [{ ...MIYABI_DIRECT }], skillGroups: [] },
    schemes: pack,
  })
  assert.equal(report.status, 'accepted')
  assert.equal(report.totalInputs, 2)
  assert.equal(report.acceptedCount, 2)
  assert.equal(report.schemeReferences.length, 2)
  const miyabiReference = report.schemeReferences.find(
    (item) => item.skillId === MIYABI_DIRECT.id,
  )
  const customReference = report.schemeReferences.find((item) => item.skillId === 'k9-custom')
  assert.equal(miyabiReference.schemeId, 'k9/custom')
  assert.equal(miyabiReference.preparedId, 'prep-group')
  assert.equal(miyabiReference.skillGroupId, 'g-mixed')
  assert.equal(miyabiReference.memberIndex, 0)
  assert.equal(customReference.memberIndex, 1)
  assert.equal(customReference.memberOrder, 1)
  for (const input of report.inputs) {
    assert.equal(input.evidence.sampleCount, 2)
  }
})

test('组准备项 +17 命中旧极性紊乱组成员 -> 整批拒绝并定位 group/member', () => {
  const oldPolar = {
    ...MIYABI_DIRECT,
    id: 'k9-polar',
    agentId: 'k9-player',
    name: '旧极性紊乱',
    damageType: 'disorder',
    element: '',
    baseMult: 0,
    intrinsicMultipliers: RETIRED_INTRINSIC({ disorderMultFactor: 15 }),
  }
  const group = {
    id: 'k9-group',
    name: '保留组',
    source: 'preset',
    agentId: 'k9-player',
    members: [{ skillId: 'k9-polar', order: 0, count: 1 }],
  }
  const pack = customSchemePack({
    prepared: {
      id: 'prepared-group',
      skillGroupId: 'k9-group',
      skillSource: 'preset',
      extraMods: { baseMult: 17 },
    },
  })
  const report = precheckSchemeConversion({
    catalogue: { skills: [oldPolar], skillGroups: [group] },
    schemes: pack,
  })
  assert.equal(report.status, 'rejected')
  assert.equal(report.acceptedCount, 0)
  assert.equal(report.rejectedCount, 1)
  assert.equal(report.writeCount, 0)
  assert.equal(report.schemeDocument, null)
  assert.equal(report.document, null)
  const reason = report.triggers[0].reasons.find(
    (item) => item.field === 'intrinsicMultipliers.disorderMultFactor',
  )
  assert.ok(reason)
  assert.equal(reason.oldValue, 15)
  const sample = reason.triggerSamples.find(
    (item) => item.position && item.position.preparedId === 'prepared-group',
  )
  assert.ok(sample)
  assert.equal(sample.position.skillGroupId, 'k9-group')
  assert.equal(sample.position.memberIndex, 0)
  assert.equal(sample.extraBaseMult, 17)
  assert.equal(sample.totalBaseMult, 17)
})

test('同 ID 招式在预设与自建分区定义不同 -> 依据不足并整批拒绝', () => {
  const presetCopy = { ...CUSTOM_SKILL, source: 'preset' }
  const customCopy = { ...CUSTOM_SKILL, baseMult: 300 }
  const pack = customSchemePack({
    prepared: { id: 'prep-dup', skillId: 'k9-custom', skillSource: 'custom' },
    customSkills: [customCopy],
  })
  const report = precheckSchemeConversion({
    catalogue: { skills: [presetCopy], skillGroups: [] },
    schemes: pack,
  })
  assert.equal(report.status, 'rejected')
  assert.equal(report.totalInputs, 2)
  assert.equal(report.rejectedCount, 2)
  assert.equal(report.writeCount, 0)
  assert.equal(report.document, null)
  assert.equal(report.schemeDocument, null)
  assert.ok(report.inputs.every((item) => item.status === 'batch-rejected'))
  assert.match(JSON.stringify(report), /依据不足/)
})

function followClone(overrides = {}) {
  return {
    ...MIYABI_DIRECT,
    id: 'clone-miyabi-follow',
    name: '克隆·跟随',
    source: 'custom',
    creationSource: 'clone',
    clonedFromSkillId: MIYABI_DIRECT.id,
    cloneRelationMode: 'follow',
    definitionRevision: 'skdef-clone-follow',
    cloneSourceRevision: MIYABI_DIRECT.definitionRevision,
    baseMultFactor: 100,
    ...overrides,
  }
}

test('持续跟随副本按实际预设源核对：一致时转换并保留 ID、关系与版本字段', () => {
  const pack = customSchemePack({
    prepared: { id: 'prep-follow', skillId: 'clone-miyabi-follow', skillSource: 'custom' },
    customSkills: [followClone()],
  })
  const report = precheckSchemeConversion({
    catalogue: { skills: [{ ...MIYABI_DIRECT }], skillGroups: [] },
    schemes: pack,
  })
  assert.equal(report.status, 'accepted')
  assert.equal(report.totalInputs, 2)
  const converted = report.schemeDocument.customSkills[0]
  assert.equal(converted.id, 'clone-miyabi-follow')
  assert.equal(converted.name, '克隆·跟随')
  assert.equal(converted.source, 'custom')
  assert.equal(converted.cloneRelationMode, 'follow')
  assert.equal(converted.clonedFromSkillId, MIYABI_DIRECT.id)
  assert.equal(converted.cloneSourceRevision, MIYABI_DIRECT.definitionRevision)
  assert.equal(converted.definitionRevision, 'skdef-clone-follow')
  assert.equal(converted.multiplierMode, 'fixed')
  assert.equal(converted.multiplierCorrectionPercent, 100)
  assert.equal(converted.baseMult, 1500)
  assert.equal(Object.hasOwn(converted, 'baseMultFactor'), false)
  const input = report.inputs.find((item) => item.skillId === 'clone-miyabi-follow')
  assert.equal(input.evidence.source, 'clone-follow')
  assert.equal(input.evidence.followSourceSkillId, MIYABI_DIRECT.id)
})

test('持续跟随源缺失、映射缺失或定义不一致 -> 拒绝受影响批次并报告依据不足', () => {
  const missingSource = precheckSchemeConversion({
    catalogue: { skills: [], skillGroups: [] },
    schemes: customSchemePack({
      prepared: { id: 'prep-follow', skillId: 'clone-miyabi-follow', skillSource: 'custom' },
      customSkills: [followClone()],
    }),
  })
  assert.equal(missingSource.status, 'rejected')
  assert.equal(missingSource.rejectedCount, 1)
  assert.match(JSON.stringify(missingSource), /缺少定义/)

  const missingMapping = precheckSchemeConversion({
    catalogue: { skills: [{ ...MIYABI_DIRECT }], skillGroups: [] },
    schemes: customSchemePack({
      prepared: { id: 'prep-follow', skillId: 'clone-miyabi-follow', skillSource: 'custom' },
      customSkills: [followClone({ clonedFromSkillId: null })],
    }),
  })
  assert.equal(missingMapping.status, 'rejected')
  assert.match(JSON.stringify(missingMapping), /缺少源招式映射/)

  const mismatched = precheckSchemeConversion({
    catalogue: { skills: [{ ...MIYABI_DIRECT }], skillGroups: [] },
    schemes: customSchemePack({
      prepared: { id: 'prep-follow', skillId: 'clone-miyabi-follow', skillSource: 'custom' },
      customSkills: [followClone({ baseMult: 1000 })],
    }),
  })
  assert.equal(mismatched.status, 'rejected')
  assert.equal(mismatched.rejectedCount, 2)
  assert.match(JSON.stringify(mismatched), /依据不足/)
})

test('快照副本按自身定义转换，不依赖源招式存在', () => {
  const snapshotClone = followClone({
    id: 'clone-miyabi-snapshot',
    cloneRelationMode: 'snapshot',
    cloneSourceRevision: 'skdef-old-source',
    baseMult: 1200,
  })
  const report = precheckSchemeConversion({
    catalogue: { skills: [], skillGroups: [] },
    schemes: customSchemePack({
      prepared: { id: 'prep-snapshot', skillId: 'clone-miyabi-snapshot', skillSource: 'custom' },
      customSkills: [snapshotClone],
    }),
  })
  assert.equal(report.status, 'accepted')
  const converted = report.schemeDocument.customSkills[0]
  assert.equal(converted.id, 'clone-miyabi-snapshot')
  assert.equal(converted.cloneRelationMode, 'snapshot')
  assert.equal(converted.multiplierMode, 'fixed')
  assert.equal(converted.baseMult, 1200)
})

test('方案引用技能组缺少定义或组成不一致 -> 整批拒绝且不建立候选', () => {
  const missing = precheckSchemeConversion({
    catalogue: { skills: [{ ...MIYABI_DIRECT }], skillGroups: [] },
    schemes: customSchemePack({
      prepared: { id: 'prep-g', skillGroupId: 'g-missing', skillSource: 'preset' },
    }),
  })
  assert.equal(missing.status, 'rejected')
  assert.equal(missing.rejectedCount, 1)
  assert.equal(missing.writeCount, 0)
  assert.equal(missing.inputs[0].status, 'batch-rejected')
  assert.match(JSON.stringify(missing), /g-missing/)

  const ambiguous = precheckSchemeConversion({
    catalogue: {
      skills: [{ ...MIYABI_DIRECT }],
      skillGroups: [{ id: 'g-dup', members: [{ skillId: MIYABI_DIRECT.id, order: 0, count: 1 }] }],
    },
    schemes: customSchemePack({
      prepared: { id: 'prep-g', skillGroupId: 'g-dup', skillSource: 'preset' },
      skillGroups: [
        {
          id: 'g-dup',
          members: [
            { skillId: MIYABI_DIRECT.id, order: 0, count: 1 },
            { skillId: 'k9-custom', order: 1, count: 1 },
          ],
        },
      ],
    }),
  })
  assert.equal(ambiguous.status, 'rejected')
  assert.match(JSON.stringify(ambiguous), /依据不足/)
})

test('CLI 成功：--schemes 时 --out 直接写现行方案文件，重跑候选字节稳定', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-offline-scheme-cli-'))
  const catalogueFile = writeJson(dir, 'catalogue.json', {
    skills: [{ ...MIYABI_DIRECT }],
    skillGroups: [],
  })
  const pack = customSchemePack({
    prepared: { id: 'prep-custom', skillId: 'k9-custom', skillSource: 'custom' },
    customSkills: [{ ...CUSTOM_SKILL }],
  })
  const schemeFile = writeJson(dir, 'schemes.json', pack)
  const outFile = join(dir, 'candidate.json')
  const reportFile = join(dir, 'report.json')
  const argv = [
    '--catalogue', catalogueFile,
    '--schemes', schemeFile,
    '--out', outFile,
    '--report', reportFile,
  ]
  assert.equal(runOfflineConversionCli(argv), 0)
  const candidate = JSON.parse(readFileSync(outFile, 'utf8'))
  assert.equal(candidate.type, 'zzz-hp-schemes')
  assert.equal(candidate.version, 5)
  assert.equal(candidate.customSkills[0].id, 'k9-custom')
  assert.equal(candidate.customSkills[0].multiplierMode, 'fixed')
  assert.equal(candidate.customSkills[0].baseMult, 250)
  assert.equal(candidate.schemes['k9/custom'].slots[0].prepared[0].skillId, 'k9-custom')
  const report = JSON.parse(readFileSync(reportFile, 'utf8'))
  assert.equal(report.status, 'accepted')
  assert.equal(report.totalInputs, 2)
  assert.equal(report.acceptedCount, 2)
  assert.equal(report.candidatePath, outFile)
  assert.equal(report.inputPaths.catalogue, catalogueFile)
  assert.equal(report.inputPaths.schemes, schemeFile)

  const rerunOut = join(dir, 'candidate-rerun.json')
  assert.equal(
    runOfflineConversionCli([
      '--catalogue', catalogueFile,
      '--schemes', outFile,
      '--out', rerunOut,
      '--report', join(dir, 'report-rerun.json'),
    ]),
    0,
  )
  assert.equal(readFileSync(rerunOut, 'utf8'), readFileSync(outFile, 'utf8'))
})

test('CLI 拒绝路径冲突：out/report 不得指向源输入或彼此相同', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-offline-path-guard-'))
  const catalogueFile = writeJson(dir, 'catalogue.json', { skills: [{ ...MIYABI_DIRECT }] })
  const schemeFile = writeJson(dir, 'schemes.json', schemePack('sk-miyabi-direct-muz2i0us'))
  const catalogueBytes = readFileSync(catalogueFile)
  const schemeBytes = readFileSync(schemeFile)

  assert.equal(
    runOfflineConversionCli(['--catalogue', catalogueFile, '--out', catalogueFile]),
    2,
  )
  assert.deepEqual(readFileSync(catalogueFile), catalogueBytes)

  assert.equal(
    runOfflineConversionCli([
      '--catalogue', catalogueFile,
      '--schemes', schemeFile,
      '--report', schemeFile,
    ]),
    2,
  )
  assert.deepEqual(readFileSync(schemeFile), schemeBytes)

  const sharedOut = join(dir, 'shared.json')
  assert.equal(
    runOfflineConversionCli([
      '--catalogue', catalogueFile,
      '--out', sharedOut,
      '--report', sharedOut,
    ]),
    2,
  )
  assert.equal(existsSync(sharedOut), false)
})

test('CLI 业务拒绝：总账准确、候选不存在、输入原字节不变', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-offline-business-reject-'))
  const yanagi = {
    ...MIYABI_DIRECT,
    id: 'sk-yanagi-disorder-mv0l7pqa',
    agentId: 'yanagi',
    name: '紊乱',
    damageType: 'disorder',
    element: '',
    baseMult: 0,
    intrinsicMultipliers: RETIRED_INTRINSIC({ disorderMultFactor: 15 }),
  }
  const catalogueFile = writeJson(dir, 'catalogue.json', { skills: [yanagi] })
  const pack = customSchemePack({
    prepared: {
      id: 'prep-17',
      skillId: 'sk-yanagi-disorder-mv0l7pqa',
      skillSource: 'preset',
      extraMods: { baseMult: 17 },
    },
  })
  const schemeFile = writeJson(dir, 'schemes.json', pack)
  const schemeBytes = readFileSync(schemeFile)
  const outFile = join(dir, 'candidate.json')
  writeFileSync(outFile, 'SENTINEL', 'utf8')
  const reportFile = join(dir, 'report.json')
  assert.equal(
    runOfflineConversionCli([
      '--catalogue', catalogueFile,
      '--schemes', schemeFile,
      '--out', outFile,
      '--report', reportFile,
    ]),
    1,
  )
  assert.equal(readFileSync(outFile, 'utf8'), 'SENTINEL')
  assert.deepEqual(readFileSync(schemeFile), schemeBytes)
  const report = JSON.parse(readFileSync(reportFile, 'utf8'))
  assert.equal(report.status, 'rejected')
  assert.equal(report.totalInputs, 1)
  assert.equal(report.acceptedCount, 0)
  assert.equal(report.rejectedCount, 1)
  assert.equal(report.writeCount, 0)
  assert.equal(report.candidatePath, null)
  assert.equal(report.inputPaths.schemes, schemeFile)
  assert.match(JSON.stringify(report.triggers), /prep-17/)
})
