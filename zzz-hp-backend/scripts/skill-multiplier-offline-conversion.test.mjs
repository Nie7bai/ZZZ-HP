import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  classifySkillDefinitionFormat,
  convertSkillCatalogueBatch,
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

test('旧方案转换选项在读取文件前拒绝，保留原文件', () => {
  const dir = mkdtempSync(join(tmpdir(), 'original-'))
  const original = join(dir,'original.json')
  const out = join(dir,'new.json')
  writeFileSync(original,'{ "version": 4 }')
  assert.equal(runOfflineConversionCli(['--catalogue',original,'--schemes',original,'--out',out]),2)
  assert.equal(readFileSync(original,'utf8'),'{ "version": 4 }')
  assert.equal(existsSync(out),false)
})
