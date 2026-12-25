export interface PanelStats {
  hp: number
  atk: number
  def: number
  critRate: number
  critDmg: number
  /** 锐爆伤害加成%（锋御局内展示；由 combatMods 写入 finalPanel） */
  sharpenCritDmgBonus: number
  dmgBonus: number
  ignoreDefense: number
  reduceDefense: number
  penRate: number
  pen: number
  resPen: number
  mastery: number
  /**
   * 冲击力（平铺值，与游戏面板一致，**不是百分比**）。
   *
   * 它不进伤害乘区，是**转模来源属性**：青衣「额外能力：阳关三叠」读局内冲击力
   * `(冲击力 − 120) × 600% → 攻击`，莱特的额外能力 / 影画 2 / 影画 6 读取局内转模前的冲击力。
   * 改动前 `PanelStats` 没有这个字段，转模取值恒为 0（青衣那条实测就是 0）。
   * 口径与缺口见 `dev-docs/calculator/affixes/affix-calc-manual.md` §1.9。
   */
  impact: number | null
  /** 异常掌控（不进伤害乘区） */
  anomalyControl: number | null
  /** 能量回复效率（不进伤害乘区） */
  energyRegen: number | null
  attributeAnomalyCritRate: number
  attributeAnomalyCritDmg: number
  turbulenceCritRate: number
  turbulenceCritDmg: number
  radianceCritRate: number
  radianceCritDmg: number
  disorderCritRate: number
  disorderCritDmg: number
  attributeAnomalyDmgBonus: number
  /** 异放暴击% */
  anomalyReleaseCritRate: number
  /** 异放爆伤% */
  anomalyReleaseCritDmg: number
  /** 异放倍率% */
  anomalyReleaseMult: number
  /** 异放增伤% */
  anomalyReleaseDmgBonus: number
  /** 直伤倍率%，默认 100（即 ×1） */
  directDmgMult: number
  /** 决算倍率%（仅来自增益，默认 0） */
  settlementDmgMult: number
  /** 属性异常倍率% */
  attributeAnomalyMult: number
  /** 紊乱基础倍率% */
  disorderBaseMult: number
  /** 异常持续时间（秒） */
  anomalyDuration: number
  /** 紊乱补偿倍率% */
  disorderCompMult: number
  /** 乱流基础倍率% */
  turbulenceBaseMult: number
  /** 乱流补偿倍率% */
  turbulenceCompMult: number
  /** 紊乱增伤% */
  disorderDmgBonus: number
  /** 乱流增伤% */
  turbulenceDmgBonus: number
  /** 耀变倍率% */
  radianceMult: number
  /** 耀变增伤% */
  radianceDmgBonus: number
  /** 耀变抗性穿透% */
  radianceResPen: number
  /** 特殊倍率% */
  specialMult: number
  /** 异化系数% */
  mutationCoeff: number
  /** 直伤倍率乘算修正（默认 1） */
  directDmgMultFactor: number
  /** 属性异常倍率乘算修正（默认 1） */
  attributeAnomalyMultFactor: number
  /** 异放倍率乘算修正（默认 1） */
  anomalyReleaseMultFactor: number
  /** 紊乱倍率乘算修正（默认 1） */
  disorderBaseMultFactor: number
  /** 乱流倍率乘算修正（默认 1） */
  turbulenceBaseMultFactor: number
  /** 耀变倍率乘算修正（默认 1） */
  radianceMultFactor: number
  /** 特殊倍率乘算修正（默认 1） */
  specialMultFactor: number
  /** 异化系数乘算修正（默认 1） */
  mutationCoeffFactor: number
}

export interface PanelStatDelta {
  hpFlat: number
  hpPercent: number
  atkFlat: number
  atkPercent: number
  critRate: number
  critDmg: number
  dmgBonus: number
  ignoreDefense: number
  reduceDefense: number
  penRate: number
  pen: number
  resPen: number
}

/** 词条数输入（副词条条数） */
export interface AffixCounts {
  hpFlat: number
  hpPercent: number
  atkFlat: number
  atkPercent: number
  defFlat: number
  defPercent: number
  pen: number
  critRate: number
  critDmg: number
  mastery: number
}

export type PanelCalcMode = 'panel' | 'affix' | 'optimal'

export type DriveDiscSlot4StatId =
  | 'critDmg'
  | 'critRate'
  | 'externalAtkPercent'
  | 'externalHpPercent'
  | 'mastery'
  | 'externalDefPercent'

export type DriveDiscSlot5StatId =
  | 'externalAtkPercent'
  | 'externalHpPercent'
  | 'externalDefPercent'
  | 'penRate'
  | 'dmgBonus'

export type DriveDiscSlot6StatId =
  | 'externalAtkPercent'
  | 'externalHpPercent'
  | 'externalDefPercent'
  | 'anomalyControl'
  | 'impact'
  | 'energyRegen'

export interface AffixDriveDiscMainStats {
  /** 空串 = 未选择（这份记录还没有数据） */
  slot4MainStat: DriveDiscSlot4StatId | ''
  slot5MainStat: DriveDiscSlot5StatId | ''
  slot6MainStat: DriveDiscSlot6StatId | ''
}

/**
 * 「未选择」状态：这份记录里还没有任何数据时就是它。
 *
 * 与 `createDefaultAffixDriveDiscMainStats()`（爆伤/攻击/生命那种具体配置）不同 ——
 * 那是**别人的配置**，凭空塞进来会让人以为「已经配好了」。
 */
export function createEmptyAffixDriveDiscMainStats(): AffixDriveDiscMainStats {
  return normalizeAffixDriveDiscMainStats()
}

/** 旧方案缺字段和主动留空都按未选择处理。保留非空原值，由号位校验识别错误。 */
export function normalizeAffixDriveDiscMainStats(
  mains?: Partial<AffixDriveDiscMainStats> | null,
): AffixDriveDiscMainStats {
  return {
    slot4MainStat: mains?.slot4MainStat ?? '',
    slot5MainStat: mains?.slot5MainStat ?? '',
    slot6MainStat: mains?.slot6MainStat ?? '',
  }
}

export function createDefaultAffixDriveDiscMainStats(): AffixDriveDiscMainStats {
  return {
    slot4MainStat: 'critDmg',
    slot5MainStat: 'externalAtkPercent',
    slot6MainStat: 'externalHpPercent',
  }
}

export function createEmptyAffixCounts(): AffixCounts {
  return {
    hpFlat: 0,
    hpPercent: 0,
    atkFlat: 0,
    atkPercent: 0,
    defFlat: 0,
    defPercent: 0,
    pen: 0,
    critRate: 0,
    critDmg: 0,
    mastery: 0,
  }
}

/** 数字输入框清空时 Vue 给出空串，预览按 0 档计算。缺失键和非空非法值不在此补齐。 */
export function normalizeBlankAffixCounts(counts: AffixCounts): AffixCounts {
  const result = { ...counts }
  for (const key of Object.keys(counts) as (keyof AffixCounts)[]) {
    const value: unknown = counts[key]
    if (value === '') result[key] = 0
  }
  return result
}

const requiredAffixKeys = Object.keys(createEmptyAffixCounts()) as (keyof AffixCounts)[]

function validAffixCount(value: number): boolean {
  return Number.isFinite(value) && value >= 0
}

export function missingAffixCountKeys(counts: AffixCounts) {
  return requiredAffixKeys.filter(key => !validAffixCount(counts[key]))
}

/** 缺失档数不能按零档重算；已保存面板仍可直接使用。 */
export function hasCompleteAffixCounts(counts: AffixCounts | undefined | null): counts is AffixCounts {
  return !!counts && requiredAffixKeys.every(key => validAffixCount(counts[key]))
}

/** 方案不持久化的乘区入口；缺字段时必须补成数字，否则 `undefined + convert` 会变成 NaN。 */
export const SCHEME_EXCLUDED_PANEL_DEFAULTS: Pick<
  PanelStats,
  'mutationCoeff' | 'mutationCoeffFactor'
> = {
  mutationCoeff: 0,
  mutationCoeffFactor: 100,
}

/**
 * 默认局外面板的模板。
 *
 * 原先 `createDefaultExternalPanel()` 每次调用都重新写一遍这 45 个字段的字面量。
 * 它在热路径上（词条求解每评估一次要补面板默认值数千次），实测剖析里
 * `fillPanelStatsDefaults` 自身占 9.8% CPU。模板不可变（全是数字），
 * 复用后仍每次返回新对象，调用方随便改都不会串。
 */
const DEFAULT_EXTERNAL_PANEL: PanelStats = {
  hp: 9873, atk: 4008, def: 0, critRate: 48.2, critDmg: 186, sharpenCritDmgBonus: 0, dmgBonus: 10,
  ignoreDefense: 0, reduceDefense: 0, penRate: 0, pen: 90, resPen: 0, mastery: 0,
  anomalyControl: 0, energyRegen: 0, impact: 0, attributeAnomalyCritRate: 0, attributeAnomalyCritDmg: 0,
    turbulenceCritRate: 0, turbulenceCritDmg: 0, radianceCritRate: 0, radianceCritDmg: 0,
    disorderCritRate: 0, disorderCritDmg: 0,
  attributeAnomalyDmgBonus: 0, anomalyReleaseCritRate: 0, anomalyReleaseCritDmg: 0,
  anomalyReleaseMult: 0, anomalyReleaseDmgBonus: 0, directDmgMult: 100,
  settlementDmgMult: 0, attributeAnomalyMult: 0, disorderBaseMult: 0, anomalyDuration: 0,
  disorderCompMult: 0, turbulenceBaseMult: 0, turbulenceCompMult: 0,
  disorderDmgBonus: 0, turbulenceDmgBonus: 0, directDmgMultFactor: 100,
  attributeAnomalyMultFactor: 100, anomalyReleaseMultFactor: 100, disorderBaseMultFactor: 100,
  turbulenceBaseMultFactor: 100, radianceMult: 0, radianceDmgBonus: 0,
  radianceResPen: 0, specialMult: 100, mutationCoeff: 0, radianceMultFactor: 100,
  specialMultFactor: 100, mutationCoeffFactor: 100,
}

export function createDefaultExternalPanel(): PanelStats {
  return { ...DEFAULT_EXTERNAL_PANEL }
}

/**
 * 「面板导入」表单里**要用户填**的那些字段（其余键是乘区入口，由模板给默认值，不由用户录入）。
 *
 * 单一事实来源：表单渲染与「填没填完」判定都用这一份，避免两处清单各写一半。
 *
 * `optional: true` 的字段**只渲染、不参与「填没填完」判定**：冲击力只对青衣/莱特这类
 * 转模角色有意义，把它设成必填会让别人的面板永远算「没填完」→ 伤害归 0。
 */
export const EXTERNAL_PANEL_INPUT_FIELDS: readonly {
  key: keyof PanelStats
  label: string
  /** label 后面的示例/补充说明：只展示，不参与「填没填完」判定 */
  hint?: string
  optional?: true
}[] = [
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
]

export type ExternalPanelInputKey = (typeof EXTERNAL_PANEL_INPUT_FIELDS)[number]['key']

/**
 * 「没有面板」用的空面板：用户录入的字段一律为 0，乘区入口取中性值。
 *
 * 与 `createDefaultExternalPanel()`（占位毕业面板，生命 9873 / 攻击 4008）**不是一回事**：
 * 那份数值是别人的配置，拿它算会凭空算出伤害。所有者口径（2026-09-12）：
 * **没有面板就不出伤害**（「没点导入就没有面板」之外的第二个必要条件）。
 */
export function createEmptyExternalPanel(): PanelStats {
  const panel = createDefaultExternalPanel()
  for (const field of EXTERNAL_PANEL_INPUT_FIELDS) panel[field.key] = 0
  panel.impact = panel.energyRegen = panel.anomalyControl = null
  panel.sharpenCritDmgBonus = 0
  return panel
}

/**
 * 面板导入草稿：录入项**留空就是 null**，不是 0、更不是占位毕业面板。
 *
 * 空是合法状态（所有者口径 2026-09-12）：用户没填就是没数据，工具不得替他填一个
 * 「看起来像配置」的数（那会让人以为已经配好了）。乘区入口那些键仍取模板默认值 ——
 * 它们不是用户数据，是公式入口。
 */
export type ExternalPanelDraft = Omit<PanelStats, ExternalPanelInputKey> &
  Record<ExternalPanelInputKey, number | null>

/** 空白草稿：录入项全部留空，等用户手填或截图识别填。 */
export function createEmptyExternalPanelDraft(): ExternalPanelDraft {
  const draft: ExternalPanelDraft = { ...createDefaultExternalPanel() }
  for (const field of EXTERNAL_PANEL_INPUT_FIELDS) draft[field.key] = null
  return draft
}

/**
 * 草稿里还没填的录入项（按表单顺序）。
 *
 * 可选字段（`optional`，如冲击力）不算「没填」：它们不参与计算、也不该拦住导入。
 */
export function missingExternalPanelInputs(
  draft: ExternalPanelDraft,
): { key: ExternalPanelInputKey; label: string }[] {
  return EXTERNAL_PANEL_INPUT_FIELDS.filter(
    (field) => !field.optional && draft[field.key] == null,
  ).map((field) => ({
    key: field.key,
    label: field.label,
  }))
}

/**
 * 草稿 → 完整面板。
 *
 * 无初始面板时缺必填项则拒绝。提供初始面板时，冲击力、异常掌控和能量回复留空表示未知，其余空项沿用初始面板。
 */
export function resolveExternalPanelDraft(
  draft: ExternalPanelDraft,
  fallback?: AgentBaseLike | null,
): PanelStats | null {
  const hasMissing = missingExternalPanelInputs(draft).length > 0
  if (hasMissing && !fallback) return null
  const panel = { ...(draft as PanelStats) }
  for (const field of EXTERNAL_PANEL_INPUT_FIELDS) {
    if (panel[field.key] != null) continue
    if (field.key === 'impact' || field.key === 'anomalyControl' || field.key === 'energyRegen') {
      panel[field.key] = null
    } else if (!field.optional && fallback) {
      const baseValue = (fallback as Record<string, unknown>)[field.key]
      panel[field.key] = typeof baseValue === 'number' && Number.isFinite(baseValue) ? baseValue : 0
    } else {
      panel[field.key] = 0
    }
  }
  return panel
}

/** 读盘 / 队友槽面板可能缺键；用默认值补齐后再进乘区。 */
export function fillPanelStatsDefaults(panel?: Partial<PanelStats> | null): PanelStats {
  return { ...DEFAULT_EXTERNAL_PANEL, impact: null, energyRegen: null, anomalyControl: null, ...panel }
}

/** 方案快照里把内部乘区入口重置为默认，而不是 delete（delete 会让后续加法得到 NaN）。 */
export function resetSchemeExcludedPanelFields<T extends Partial<PanelStats>>(panel: T): T {
  return { ...panel, ...SCHEME_EXCLUDED_PANEL_DEFAULTS }
}

/** 未录入时用的占位毕业面板（攻击 4008 等），不是角色自己的局外面板 */
export function isPlaceholderExternalPanel(
  panel: Pick<PanelStats, 'hp' | 'atk' | 'critRate' | 'critDmg'>,
): boolean {
  return panel.atk === 4008 && panel.hp === 9873 && panel.critRate === 48.2 && panel.critDmg === 186
}

export type AgentBaseLike = {
  hp: number
  atk: number
  def: number
  critRate: number
  critDmg: number
  dmgBonus: number
  penRate: number
  pen: number
  mastery?: number
  impact?: number | null
  anomalyControl: number | null
  energyRegen: number | null
  attributeAnomalyCritRate: number
  attributeAnomalyCritDmg: number
  attributeAnomalyDmgBonus: number
  directDmgMult: number
  attributeAnomalyMult: number
  disorderBaseMult: number
  anomalyDuration: number
  disorderCompMult: number
  turbulenceBaseMult: number
  turbulenceCompMult: number
  disorderDmgBonus: number
  turbulenceDmgBonus: number
  radianceMult: number
  radianceDmgBonus: number
  radianceResPen: number
  specialMult?: number
  mutationCoeff: number
}

export function applyAgentBaseToPanelStats(target: PanelStats, base: AgentBaseLike) {
  target.hp = base.hp
  target.atk = base.atk
  target.def = base.def
  target.critRate = base.critRate
  target.critDmg = base.critDmg
  target.dmgBonus = base.dmgBonus
  target.penRate = base.penRate
  target.pen = base.pen
  target.directDmgMult = base.directDmgMult
  target.attributeAnomalyMult = base.attributeAnomalyMult
  target.attributeAnomalyCritRate = base.attributeAnomalyCritRate
  target.attributeAnomalyCritDmg = base.attributeAnomalyCritDmg
  target.attributeAnomalyDmgBonus = base.attributeAnomalyDmgBonus
  target.impact = base.impact ?? null
  target.anomalyControl = base.anomalyControl
  target.energyRegen = base.energyRegen
  target.disorderBaseMult = base.disorderBaseMult
  target.anomalyDuration = base.anomalyDuration
  target.disorderCompMult = base.disorderCompMult
  target.turbulenceBaseMult = base.turbulenceBaseMult
  target.turbulenceCompMult = base.turbulenceCompMult
  target.disorderDmgBonus = base.disorderDmgBonus
  target.turbulenceDmgBonus = base.turbulenceDmgBonus
  target.radianceMult = base.radianceMult
  target.radianceDmgBonus = base.radianceDmgBonus
  target.radianceResPen = base.radianceResPen
  target.specialMult = base.specialMult ?? 100
  // 异化系数的基数 1 只在 computeMutationZone（1 + %/100）里加。
  // 角色基础面板的 mutationCoeff 不能再写进局外，否则会变成 1.22 + 1 = 2.22。
  if (typeof base.mastery === 'number') target.mastery = base.mastery
}

export function createExternalPanelFromAgentBase(base?: AgentBaseLike | null): PanelStats {
  const panel = createDefaultExternalPanel()
  if (base) applyAgentBaseToPanelStats(panel, base)
  return panel
}
