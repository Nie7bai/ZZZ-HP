import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { IDBFactory } from 'fake-indexeddb'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { importedSchemeKey, exportDamageCalcHistoryFromStorage, importDamageCalcHistoryIntoStorage, previewSchemeMerge } from '../src/utils/damageCalcHistory.ts'
import { collectSchemeRefs, groupFingerprint } from '../src/utils/schemePack.ts'
import { normalizeLegacyFlowSlots, normalizeFlowVariantArchive } from '../../zzz-hp-backend/src/shared/skillFlowArchive.js'
import { allEditableSchemeSlots } from '../src/utils/skillFlowVariants.ts'
import { affixInputsForAgent, normalizeBlankAffixCounts, schemeSlotPanels } from '../src/utils/agentPanelSources.ts'
import { migrateAttributeAnomalyNamingDeep } from '../src/utils/attributeAnomalyMigration.ts'
import { legacyFormulaBatch, unavailableGroupMembers } from '../src/utils/legacySkillFormulas.ts'
import { normalizeAffixDriveDiscMainStats, resetSchemeExcludedPanelFields } from '../src/types/calculatorPanel.ts'
import { skillDefinitionFingerprint, presetDefinitionIssue, inspectSchemePack, schemeEntryForVersion, schemeStructureIssue } from '../../zzz-hp-backend/src/shared/schemeValidation.js'
import { classifySkillDefinitionFormat, precheckSchemeConversion } from '../../zzz-hp-backend/scripts/skill-multiplier-offline-conversion.mjs'
import { REPO_ROOT } from './_paths.mjs'

function readPack(text) {
  const raw = JSON.parse(text)
  const definitions = inspectSchemePack(raw)
  const issue = definitions.issue || definitions.skillConflict
  if (issue) throw Error(issue)
  if (raw.type !== 'zzz-hp-schemes' || !raw.schemes || typeof raw.schemes !== 'object' ||
    Array.isArray(raw.schemes) || !Object.keys(raw.schemes).length || !Object.hasOwn(raw, 'version')) {
    throw Error('需要含有方案的已知版本 zzz-hp-schemes 文件')
  }
  const { customSkills = [], skillGroups = [] } = definitions
  const pack = { ...raw, customSkills: migrateAttributeAnomalyNamingDeep(customSkills), skillGroups }
  return pack
}

// 只允许用同 ID 且内容一致的备份补缺。旧版的空 multSource 有省略和 null 两种写法。
function donorIndex(files, field) {
  const fingerprint = field === 'customSkills' ? skillDefinitionFingerprint : groupFingerprint
  const index = new Map()
  for (const { file, pack } of files) {
    for (const item of pack[field]) {
      const value = item
      const prior = index.get(item.id)
      if (!prior) index.set(item.id, { file, value })
      else if (fingerprint(prior.value) !== fingerprint(value)) prior.conflict = true
    }
  }
  return index
}

function dependencies(entry, pack, sources, invalidSkills, reportedSkills) {
  const additions = []
  const errors = []
  const archive = entry.flowVariants === undefined
    ? normalizeLegacyFlowSlots(entry.slots) : normalizeFlowVariantArchive(entry.flowVariants)
  const damaged = archive.variants.find(variant => variant.kind === 'isolated')
  if (damaged) throw Error('存在隔离流程 ' + damaged.name + ' ' + damaged.reason)
  const { skillIds, groupIds } = collectSchemeRefs({ entry })
  const forcedCustom = new Set()
  const forcedPreset = new Set()
  for (const slot of allEditableSchemeSlots(entry)) {
    const preparedIds = new Set((slot.prepared ?? []).map(item => item.id))
    for (const row of slot.flow ?? []) {
      if (!preparedIds.has(row.preparedId)) errors.push({ field: 'preparedId', id: row.preparedId, reason: '流程缺少准备项' })
    }
    for (const item of slot.prepared ?? []) {
      if (item.skillSource === 'custom' && item.skillId) forcedCustom.add(item.skillId)
      if (item.skillSource === 'preset' && item.skillId) forcedPreset.add(item.skillId)
    }
  }
  function find(field, id, preset) {
    const local = pack[field].find(item => item.id === id)
    if (local || preset) return local ?? preset
    const donor = sources[field].get(id)
    if (!donor || donor.conflict) {
      errors.push({ field, id, reason: donor ? '同 ID 定义冲突' : '缺少定义' })
      return
    }
    additions.push({ field, id, from: donor.file, value: donor.value })
    return donor.value
  }
  for (const id of groupIds) {
    const preset = sources.groups.get(id)
    const group = find('skillGroups', id, preset)
    const issue = group && presetDefinitionIssue({ skillGroups: [group] }, sources)
    if (issue) errors.push({ field: 'skillGroups', id, reason: issue })
    for (const member of group?.members ?? []) skillIds.add(member.skillId)
  }
  for (const id of skillIds) {
    const preset = sources.skills.get(id)
    if (!preset && forcedPreset.has(id)) errors.push({ field: 'preset', id, reason: '当前库缺少预设招式' })
    else {
      const selected = find('customSkills', id, !forcedCustom.has(id) && preset)
      if (!selected || selected === preset) continue
      const reason = presetDefinitionIssue({ customSkills: [selected] }, sources) || invalidSkills.get(id) || (pack.customSkills.includes(selected)
        ? undefined : legacyFormulaBatch([selected], []).invalid.get(id))
      if (reason) {
        reportedSkills.add(id)
        errors.push({ field: 'customSkills', id, reason })
      }
    }
  }
  return { additions, errors }
}

function preparePack(pack, entries, catalogue) {
  const schemes = Object.fromEntries(entries.map(({ key }) => [key, pack.schemes[key]]))
  const currentId = Object.hasOwn(schemes, pack.currentId) ? pack.currentId : null
  const candidate = { ...pack, schemes, currentId, customSkills: [...pack.customSkills], skillGroups: [...pack.skillGroups] }
  for (const { additions } of entries) {
    for (const { field, id, value } of additions) {
      if (!candidate[field].some(item => item.id === id)) candidate[field].push(value)
    }
  }
  if (candidate.customSkills.some(skill => classifySkillDefinitionFormat(skill).kind !== 'current')) {
    // 旧倍率预检读取 slots。展开全部可编辑流程供检查，原来的流程归属不变。
    const flattened = Object.fromEntries(Object.entries(schemes).map(([key, entry]) =>
      [key, { slots: allEditableSchemeSlots(entry) }]))
    const check = precheckSchemeConversion({ catalogue, schemes: { ...candidate, schemes: flattened } })
    if (!check.schemeDocument) {
      const reasons = check.triggers.flatMap(t => t.reasons.map(r => [t.skillId, r.field, r.reason].join(' ')))
      throw Error([...new Set(reasons)].join(' / ') || '旧倍率无法等价转换')
    }
    candidate.customSkills = check.schemeDocument.customSkills
  }
  return candidate
}

function schemeStructure(pack) {
  return Object.values(pack.schemes).map(entry => {
    const isolated = entry.flowVariants?.variants?.find(row => row.kind === 'isolated')
    if (isolated) throw Error('存在隔离流程 ' + isolated.name + ' ' + isolated.reason)
    const slots = allEditableSchemeSlots(entry).map(slot => [
      (slot.prepared ?? []).map(item => [item.id, item.skillId || null, item.skillGroupId || null]),
      (slot.flow ?? []).map(row => [row.id, row.preparedId, row.count]),
    ])
    const team = (entry.teamSlots ?? []).map(slot => {
      if (!slot?.agentId) return null
      const { affixCounts, affixDriveDiscMainStats } = affixInputsForAgent(entry.slotPanels, slot.agentId, slot)
      const counts = affixCounts && normalizeBlankAffixCounts(affixCounts)
      return [slot.agentId, counts && Object.entries(counts).sort(), affixDriveDiscMainStats &&
        normalizeAffixDriveDiscMainStats(affixDriveDiscMainStats)]
    })
    const panels = Object.entries(schemeSlotPanels(migrateAttributeAnomalyNamingDeep(entry))).sort().map(([id, sources]) =>
      [id, sources.active, ...[sources.importedPanel, sources.affixDerivedPanel].map(panel =>
        panel && Object.entries(resetSchemeExcludedPanelFields(panel)).sort())])
    return JSON.stringify([entry.flowVariants?.variants?.length ?? 1, slots, team, panels])
  }).sort()
}

async function roundTrip(pack, catalogue, mode) {
  const storage = createCalculatorStorage({ factory: new IDBFactory(), databaseName: 'scheme-upgrade' })
  try {
    const json = JSON.stringify(pack)
    const all = Object.values(pack.schemes)
    const options = { mode, storage, presetGroups: catalogue.skillGroups, presetSkills: catalogue.skills }
    const expected = mode === 'merge' ? previewSchemeMerge(json, await storage.readFullSnapshot(), options) : all
    const result = await importDamageCalcHistoryIntoStorage(json, options)
    if (result.pendingSkillTargetCount) throw Error('有增益的招式条件待人工核对')
    if (result.missingSkillCount || result.missingGroupCount) throw Error('导入后仍有缺失的招式或技能组')
    // 覆盖输出必须逐份保留。空库合并按应用的内容去重规则验收，不能把任意跳过当作成功。
    if (result.errors.length || result.quarantinedCount || result.skipped !== all.length - expected.length ||
        result.added !== expected.length) {
      throw Error(result.errors.join(' / ') || '导入时存在跳过或隔离的方案')
    }
    const output = JSON.parse(await exportDamageCalcHistoryFromStorage(catalogue.skillGroups, { storage }))
    if (output.warnings?.length) throw Error(output.warnings.join(' / '))
    if (!isDeepStrictEqual(schemeStructure({ schemes: expected }), schemeStructure(output))) throw Error('流程、准备项引用、事件次数、面板或角色词条配置改变')
    return output
  } finally { storage.close() }
}

async function convertFile(pack, sources, catalogue, report) {
  const entries = []
  const { invalid } = legacyFormulaBatch(pack.customSkills, pack.skillGroups)
  const reported = new Set()
  const paths = new Map()
  for (const [key, raw] of Object.entries(pack.schemes)) {
    const entry = schemeEntryForVersion(raw, pack.version)
    const reason = schemeStructureIssue(entry)
    if (reason) {
      report.failed.push({ key, reason })
      continue
    }
    const path = importedSchemeKey(key, entry)
    if (!paths.has(path)) paths.set(path, [])
    paths.get(path).push({ key, entry })
  }
  for (const candidates of paths.values()) {
    if (candidates.length > 1) {
      for (const { key } of candidates) report.failed.push({ key, reason: '方案路径重复，请在原件副本中核对并改名' })
      continue
    }
    const [{ key, entry }] = candidates
    try {
      const { additions, errors } = dependencies(entry, pack, sources, invalid, reported)
      if (errors.length) report.failed.push({ key, errors })
      else entries.push({ key, additions })
    } catch (error) { report.failed.push({ key, reason: error.message }) }
  }
  // 健康定义照常随包保留。损坏的定义留在原文件，依赖它的方案按 ID 报告。
  for (const [id, reason] of invalid) {
    if (!reported.has(id)) report.failed.push({ field: 'customSkills', id, reason })
  }
  const validPack = { ...pack, customSkills: pack.customSkills.filter(skill => !invalid.has(skill.id.trim())) }
  async function convert(selected) {
    const candidate = preparePack(validPack, selected, catalogue)
    // 以实际输出的定义为准，含本次通过校验的跨文件补缺，不把失败方案带来的悬空组留给本机同号招式。
    const available = new Set([...sources.skills.keys(), ...candidate.customSkills.map(skill => skill.id.trim())])
    const rejectedGroups = []
    candidate.skillGroups = candidate.skillGroups.filter(group => {
      const missing = unavailableGroupMembers(group, invalid, available)
      if (!missing.length) return true
      rejectedGroups.push({ field: 'skillGroups', id: group.id, reason: '成员招式无法转换：' + missing.join('、') })
      return false
    })
    const output = await roundTrip(candidate, catalogue, 'replace')
    await roundTrip(output, catalogue, 'merge')
    return { output, rejectedGroups }
  }
  if (!entries.length) return
  let result
  try {
    result = await convert(entries)
  } catch (error) {
    if (entries.length === 1) {
      report.failed.push({ key: entries[0].key, reason: error.message })
      return
    }
    // 整包不通过时逐份定位，只重组通过的方案，禁止带着异常项输出。
    const accepted = []
    for (const item of entries) {
      try { await convert([item]); accepted.push(item) }
      catch (cause) { report.failed.push({ key: item.key, reason: cause.message }) }
    }
    if (!accepted.length) return
    result = await convert(accepted)
    entries.splice(0, entries.length, ...accepted)
  }
  report.failed.push(...result.rejectedGroups)
  report.converted = entries.map(({ key, additions }) => ({
    key, restored: additions.map(({ field, id, from }) => ({ field, id, from })),
  }))
  return result.output
}

export async function upgradeSchemeFolder({ input, out }) {
  if (!input || !out) throw Error('请指定 --input 方案目录和 --out 新目录')
  const catalogue = JSON.parse(readFileSync(join(REPO_ROOT, 'zzz-hp-backend/scripts/data/zzz-hp-calculator-buffs.json'), 'utf8'))
  const files = []
  const reports = []
  const seen = new Map()
  const names = readdirSync(input, { withFileTypes: true }).filter(d => d.isFile() && /\.json$/i.test(d.name))
  if (!names.length) throw Error('输入目录中没有 JSON 文件')
  for (const { name: file } of names.sort((a, b) => a.name.localeCompare(b.name))) {
    const report = { file, converted: [], failed: [] }
    reports.push(report)
    try {
      const text = readFileSync(join(input, file), 'utf8').replace(/^\uFEFF/, '')
      if (seen.has(text)) { report.duplicateOf = seen.get(text); continue }
      const pack = readPack(text)
      seen.set(text, file)
      files.push({ file, pack, report })
    } catch (error) { report.failed.push({ reason: error.message }) }
  }
  const sources = {
    skills: new Map(catalogue.skills.map(skill => [skill.id, skill])),
    groups: new Map(catalogue.skillGroups.map(group => [group.id, group])),
    customSkills: donorIndex(files, 'customSkills'), skillGroups: donorIndex(files, 'skillGroups'),
  }
  mkdirSync(out)
  const dest = join(out, 'converted')
  mkdirSync(dest)
  for (const { file, pack, report } of files) {
    let output
    try { output = await convertFile(pack, sources, catalogue, report) }
    catch (error) { report.failed.push({ reason: error.message }) }
    if (output) writeFileSync(join(dest, file), JSON.stringify(output, null, 2) + '\n', { flag: 'wx' })
  }
  const summary = {
    files: reports.length, duplicates: reports.filter(r => r.duplicateOf).length,
    converted: reports.reduce((n, r) => n + r.converted.length, 0),
    failed: reports.reduce((n, r) => n + r.failed.length, 0),
    report: resolve(out, 'report.json'),
  }
  writeFileSync(summary.report, JSON.stringify({ ...summary, results: reports }, null, 2) + '\n', { flag: 'wx' })
  return summary
}
