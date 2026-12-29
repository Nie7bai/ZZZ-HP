import {
  AFFIX_VALUE_PER_COUNT, DRIVE_DISC_SLOT_4_OPTIONS, DRIVE_DISC_SLOT_5_OPTIONS, DRIVE_DISC_SLOT_6_OPTIONS,
} from './driveDiscRules.js'
import { SKILL_TALENT_LEVEL_KEYS, skillTalentLevelBoundsForRank } from './skillDefinition.js'

const mainStats = {
  slot4MainStat: DRIVE_DISC_SLOT_4_OPTIONS,
  slot5MainStat: DRIVE_DISC_SLOT_5_OPTIONS,
  slot6MainStat: DRIVE_DISC_SLOT_6_OPTIONS,
}
const record = value => value != null && typeof value === 'object' && !Array.isArray(value)
const nullableStats = new Set(['impact', 'anomalyControl', 'energyRegen'])

// 表单与存档共用录入字段。冲击、异常掌控和能量回复在历史面板中允许未知。
export const externalPanelFields = /** @type {const} */ ([
  { key: 'hp', label: '生命值' },
  { key: 'atk', label: '攻击力' },
  { key: 'def', label: '防御力' },
  { key: 'critRate', label: '暴击率%' },
  { key: 'critDmg', label: '爆伤%' },
  { key: 'dmgBonus', label: '增伤%' },
  { key: 'penRate', label: '穿透率%' },
  { key: 'pen', label: '穿透值' },
  // 无视防御/减防%：局外面板没有这一项（只有局内面板与增益侧才有），不作为录入项
  { key: 'mastery', label: '精通' },
  { key: 'anomalyControl', label: '异常掌控' },
  { key: 'energyRegen', label: 'SP 能量回复效率%', hint: '（填写示例：120）' },
  /** 转模来源（青衣 / 莱特）；不填按 0 算，不影响面板是否算「填齐」 */
  { key: 'impact', label: '冲击力', optional: true },
])
const requiredStats = externalPanelFields.filter(field => !nullableStats.has(field.key))

export function missingStoredPanelInputs(panel) {
  return requiredStats.filter(field => !Number.isFinite(panel[field.key])).map(field => field.label)
}

/** 输入已按队伍格式检查，选择器传入候选队伍。位置按界面从 1 开始。 */
export function duplicateAgentIssue(slots) {
  const ids = slots.map(slot => slot.agentId)
  const duplicate = ids.find((id, i) => id && ids.indexOf(id) !== i)
  if (!duplicate) return ''
  const positions = ids.flatMap((id, i) => id === duplicate ? [i + 1] : [])
  return '角色 ' + duplicate + ' 重复出现在槽位 ' + positions.join('、')
}

function panelSourcesIssue(sources) {
  if (!record(sources) || !['imported', 'affixDerived'].includes(sources.active)) return '面板来源无效'
  for (const key of ['importedPanel', 'affixDerivedPanel']) {
    const panel = sources[key]
    if (panel === undefined) continue
    if (!record(panel) || !Object.values(panel).some(Number.isFinite) ||
        Object.entries(panel).some(([stat, value]) => value !== undefined && !Number.isFinite(value) && !(value === null && nullableStats.has(stat)))) {
      return '局外面板数值无效'
    }
    const missing = missingStoredPanelInputs(panel)
    if (missing.length) return (key === 'importedPanel' ? '直录' : '词条') + '面板缺少' + missing.join('、')
  }
  const { importedConvertBaked: baked, affixCounts: counts, affixDriveDiscMainStats: mains } = sources
  if (baked !== undefined && (!sources.importedPanel || !record(baked) || !Object.values(baked).every(Number.isFinite))) {
    return '面板转模折算无效'
  }
  if (counts !== undefined && (!record(counts) || Object.entries(counts).some(([key, count]) =>
    !Object.hasOwn(AFFIX_VALUE_PER_COUNT, key) || (count !== '' && (!Number.isFinite(count) || count < 0))))) {
    return '副词条档数无效'
  }
  if (mains !== undefined && (!record(mains) || Object.entries(mains).some(([key, stat]) =>
    !Object.hasOwn(mainStats, key) || (stat !== '' && !mainStats[key].some(option => option.id === stat))))) {
    return '主属性与盘位不符'
  }
  const provenance = sources.provenance
  if (provenance !== undefined && (!record(provenance) ||
      [provenance.importedAt, provenance.affixDerivedAt].some(time => time !== undefined && !Number.isFinite(time)) ||
      (provenance.source !== undefined && !['screenshot','manual','affix'].includes(provenance.source)))) return '录入信息无效'
  return ''
}

function slotIssue(slot) {
  if ('affixCounts' in slot || 'affixDriveDiscMainStats' in slot) return '含旧版词条字段'
  const { agentId, skillTalentLevels: levels, panelSources, rank = 0, wengineRefine = 1 } = slot
  const equipment = [slot.wengineId, slot.twoPieceDriveDiscId, slot.fourPieceDriveDiscId]
  if (equipment.some(id => id !== undefined && typeof id !== 'string')) return '装备编号无效'
  if (!Number.isInteger(rank) || rank < 0 || rank > 6) return '影画无效'
  if (!Number.isInteger(wengineRefine) || wengineRefine < 1 || wengineRefine > 5) return '精炼无效'
  if (!agentId && (panelSources !== undefined || levels !== undefined || rank || wengineRefine !== 1 ||
      slot.discBuild !== undefined || equipment.some(id => id && id !== 'none'))) return '空槽带有角色配置'
  if (levels !== undefined) {
    const { min, max } = skillTalentLevelBoundsForRank(rank)
    if (!record(levels) || Object.entries(levels).some(([key, level]) =>
      !SKILL_TALENT_LEVEL_KEYS.includes(key) || !Number.isInteger(level) || level < min || level > max)) return '技能等级无效'
  }
  return panelSources === undefined ? '' : panelSourcesIssue(panelSources)
}

/** 只在容器和角色编号校验通过后检查，禁止将新旧两套配置混写。 */
export function slotConfigurationIssue(entry) {
  if ('slotPanels' in entry || 'anomalySlotPanels' in entry ||
      Object.hasOwn(entry.panelState ?? {}, 'skillTalentLevelsByAgent')) return '含旧版角色面板或技能等级表，请转换原件'
  for (const [index, slot] of entry.teamSlots.entries()) {
    const issue = slotIssue(slot)
    if (issue) return '槽位 ' + (index + 1) + ' ' + issue
  }
  return ''
}
