import type {
  BuffStatModifiers,
  DamageCalcKind,
  DamageEvent,
  DamageEventCritMode,
  SkillSource,
  StaggerPhase,
} from '@/types/calculator'
import type {
  AffixCounts,
  AffixDriveDiscMainStats,
  PanelCalcMode,
  PanelStats,
} from '@/types/calculatorPanel'
import type { CharacterAttrKey } from '@/types/calculator'
import type { DamageEnemyInput, EnemyResistanceType } from '@/utils/enemyResistance'
import type { MultiSlotBuffSelection } from '@/utils/panelBuffCalc'
import type { AgentElement } from '@/utils/calculatorUi'

/** 兼容旧存档的敌方环境快照 */
export type DamageCalcEnemyInputSnapshot = DamageEnemyInput & {
  resistanceType?: EnemyResistanceType
}

/** 局外面板的两种来源：面板导入 / 词条导入 */
export type AgentPanelSourceKind = 'imported' | 'affixDerived'

/** 来源的来历与时间：仅界面显示与排查用，**计算链路不得读取** */
export interface AgentPanelProvenance {
  /** 该角色「面板导入」那份的写入时间 */
  importedAt?: number
  /** 该角色「词条导入」那份的写入时间 */
  affixDerivedAt?: number
  source?: 'screenshot' | 'manual' | 'affix'
}

/**
 * 每个角色的两份局外面板 —— **平级**，字段名刻意不叫「主 / 备」。
 *
 * - 两份各带来历、互不覆盖：一次导入只写当前这一路，另一份原样保留；
 * - `active` 是每角色一份的显式状态，落进方案库与工作草稿；
 * - 词条数与 4/5/6 主属性挂在**各自的来源记录**里，只服务「词条导入」这一路；
 * - 下游只读 `active` 那份（`resolveActivePanel`），不接收也不查询来源。
 */
export interface AgentPanelSources {
  /** 「面板导入」那份：游戏里看到的数字（截图识别或手打） */
  importedPanel?: PanelStats
  /** 「词条导入」那份：按条数算出来的数字 */
  affixDerivedPanel?: PanelStats
  /** 生成 affixDerivedPanel 的输入，只服务「词条导入」这一路的再次编辑 */
  affixCounts?: AffixCounts
  affixDriveDiscMainStats?: AffixDriveDiscMainStats
  /** 当前生效的那份 */
  active: AgentPanelSourceKind
  /**
   * 「面板导入」那份数字里**已经含着**的转模折算（按属性；正数 = 面板里已多算这么多）。
   *
   * 游戏角色面板已经把「初始属性 → 初始属性」这类被动折算进显示值，而计算器按
   * 「面板是折算前的初始面板」建模。取面板给计算时先扣掉这里记录的量，再由转模效果加回：
   * 局内最终面板回到用户填的数字，词条边际收益（如一条爆伤 ≈ 0.7 条暴击）仍然成立。
   * 见 `utils/panelImportConvertBaked.ts`。缺失 = 老数据，载入时补算。
   */
  importedConvertBaked?: Partial<Record<CharacterAttrKey, number>>
  /** 来历与时间，仅展示与排查用；计算链路不得读取 */
  provenance?: AgentPanelProvenance
}

export interface DamageCalcTeamSlotSnapshot {
  panelSources?: AgentPanelSources
  skillTalentLevels?: import('@/utils/skillTalentLevels').SkillTalentLevels
  agentId: string
  rank: number
  wengineId: string
  wengineRefine: number
  discBuild?: import('@/utils/driveDiscBuild').DiscBuild
  twoPieceDriveDiscId: string
  fourPieceDriveDiscId: string
  /** @deprecated 已迁入 `slotPanels[agentId].affixDriveDiscMainStats`（v4 迁移时清除） */
  affixDriveDiscMainStats?: AffixDriveDiscMainStats
  /** @deprecated 已迁入 `slotPanels[agentId].affixCounts`（v4 迁移时清除） */
  affixCounts?: AffixCounts
}

export interface DamageCalcPanelSnapshot {
  externalPanel: PanelStats
  /**
   * 每人一份五大类技能等级，缺省按影画上限取值（见 skillTalentLevels）。
   * 用于按技能等级成长的招式倍率和读取技能等级的增益。
   */
  skillTalentLevelsByAgent?: Record<
    string,
    import('@/utils/skillTalentLevels').SkillTalentLevels
  >
  /**
   * @deprecated 旧格式的扁平额外 Buff 属性（扁平增益模型时代）。**当前没有任何读取点**：
   * 归一化只在 `PanelCalcSection.loadSnapshot` 对 `extraGains` 做，这里的数据会被**静默忽略**
   * （既不转成条目、也不计入"已跳过 N 条"提示）。用户 2026-10-26 明确：这类旧数据丢了可接受，
   * 不做兼容迁移。字段本身的删除按代办 T23 处理。
   */
  extraMods?: BuffStatModifiers
  /** 额外 Buff 卡片（类型定义唯一来源：`@/types/extraBuff`） */
  extraGains?: import('@/types/extraBuff').ExtraBuffGain[]
  enemyInput: DamageCalcEnemyInputSnapshot
}

/**
 * 命名方案 / 导出包允许持有的面板快照。
 * 旧包里的 baseDamageSource 已在读取清洗（sanitizeSchemePanelState）中剥离并忽略，
 * 不再出现在类型、导出或运行时上下文中。
 */
export type DamageCalcSchemePanelSnapshot = DamageCalcPanelSnapshot
// ===================== 准备阶段 / 流程（新架构，跟方案走） =====================

export interface PreparedSkill {
  id: string
  skillId: string
  skillSource: SkillSource
  unboundReason?: string
  alias?: string | null
}

/** 一条流程行的 buff 例外（只存"与全局不同"的禁用项；缺省/空 = 全部继承全局） */
export interface FlowBuffOverride {
  /** 按单条效果禁用（下钻） */
  disabledEffectIds?: string[] | null
  /**
   * 按效果覆盖叠层数（缺省/无该键 = 继承全局层数；2026-10-08 对齐局内增益）
   */
  stacksByEffectId?: Record<string, number> | null
}

/** 流程中一次普通招式编排。 */
export interface FlowEntry {
  elementOverride?: AgentElement | null
  id: string
  /** 仅在本流程、本槽位内标识编排分组。成员次数必须为 1。 */
  editorGroupId?: string
  /** 该流程所属角色；为将来三条流程合并显示预留 */
  ownerAgentId: string
  skillId: string
  skillSource: SkillSource
  /** 本行次数 */
  count: number
  staggerPhase: StaggerPhase
  critMode: DamageEventCritMode
  /**
   * 本行的 buff 例外（仅该方案实例；缺省/空 = 全部继承全局勾选）。
   * 只允许"禁用"（减法语义）：与全局一致的一律不写，老数据读到即继承。
   */
  buffOverrides?: FlowBuffOverride | null
  /** 未指定时分别使用行所属角色。 */
  anomalyPowerAgentId?: string | null
  triggerAgentId?: string | null
}

/**
 * 方案里的一个槽位，**按下标对齐 `teamSlots`**。
 * 不另存 agentId，避免换人后两处不同步。
 */
export interface FlowSlot {
  flow: FlowEntry[]
}

/** 仅编辑器组合准备列表和当前出招。 */
export interface SchemeSlot extends FlowSlot {
  prepared: PreparedSkill[]
}

/** 仅供编排界面使用。after 为本槽位前方的招式数，同一间隔可连续放多行。 */
export interface FlowBlankRow {
  id: string
  slotIndex: number
  after: number
  note: string
}

/** 健康流程的编排；损坏条目的原始 JSON 不参与编辑、计算或引用改写。 */
export type SkillFlowVariant =
  | { id: string; name: string; kind: 'editable'; slots: FlowSlot[]; blankRows?: FlowBlankRow[] }
  | { id: string; name: string; kind: 'isolated'; reason: string; rawJson: string }

export interface SkillFlowVariantArchive {
  activeId: string | null
  variants: SkillFlowVariant[]
}

export interface SchemeFlowStorage {
  preparation?: PreparedSkill[][]
  slots?: FlowSlot[]
  flowVariants?: SkillFlowVariantArchive
}

/** 计算页当前工作草稿（刷新后恢复；不是方案库里的命名方案） */
export interface DamageCalcWorkingDraft extends SchemeFlowStorage {
  customSkills: import('@/types/calculator').Skill[]
  savedAt: number
  loadedSchemeId: string
  /** 打开来源正文时的版本；旧草稿缺省时保持未知。 */
  loadedSchemeRevision?: number
  teamSlots: DamageCalcTeamSlotSnapshot[]
  activeSlot: number
  selectedBangbooId: string
  bangbooRefine: number
  panelCalcMode: PanelCalcMode
  /**
   * 面板快照 —— 「敌方与环境」与「额外 Buff」**只在这里**，没有顶层字段。
   * 卸载时允许省略，只能沿用同一份草稿的面板。恢复要求完整快照。
   */
  panelState?: DamageCalcSchemePanelSnapshot | null
  /** @deprecated v4 起改用 `slotPanels`（迁移时读取，写完即清） */
  anomalySlotPanels?: Record<string, PanelStats>
  /** 每个角色的两份局外面板（面板导入 / 词条导入）与当前激活那份 */
  slotPanels?: Record<string, AgentPanelSources>
  staggerPhase?: StaggerPhase
  multiSlotBuffSelection?: MultiSlotBuffSelection
  /** 危局/防卫/临界场地 Buff 筛选（跟草稿走，避免返回页面后重置并反写怪物） */
  envBuffMode?: 'none' | 'crisis' | 'defense' | 'deduction'
  envBuffVersion?: string
  envBuffPhaseId?: string
  envBuffFrontierId?: string
  envBuffNodeId?: string
  /** 从预设原子生成草稿时保留环境勾选快照，页面恢复可按名称重建。 */
  envBuffChecks?: DamageCalcHistoryEntry['envBuffChecks']
}

type WorkspaceEnvironment = Pick<DamageCalcWorkingDraft,
  'envBuffMode' | 'envBuffVersion' | 'envBuffPhaseId' | 'envBuffFrontierId' | 'envBuffNodeId'>

/** 每份配置独立补齐环境，缺项不能继承当前页面。 */
export function resolveWorkspaceEnvironment(source: WorkspaceEnvironment = {}): Required<WorkspaceEnvironment> {
  return {
    envBuffMode: source.envBuffMode ?? 'none',
    envBuffVersion: source.envBuffVersion ?? '',
    envBuffPhaseId: source.envBuffPhaseId ?? '',
    envBuffFrontierId: source.envBuffFrontierId ?? '',
    envBuffNodeId: source.envBuffNodeId ?? '',
  }
}

/** 命名方案进入编辑会话的可持久快照，不带方案路径、来源和展示信息。 */
export function draftFromScheme(entry: DamageCalcHistoryEntry, revision?: number): DamageCalcWorkingDraft {
  return {
    customSkills: JSON.parse(JSON.stringify(entry.customSkills)),
    loadedSchemeId: entry.id,
    ...(revision !== undefined ? { loadedSchemeRevision: revision } : {}),
    savedAt: Date.now(),
    teamSlots: entry.teamSlots,
    activeSlot: entry.activeSlot,
    selectedBangbooId: entry.selectedBangbooId,
    bangbooRefine: entry.bangbooRefine,
    panelCalcMode: entry.panelCalcMode,
    panelState: entry.panelState,
    slotPanels: entry.slotPanels,
    anomalySlotPanels: entry.anomalySlotPanels,
    preparation: entry.preparation,
    ...(entry.flowVariants !== undefined ? { flowVariants: entry.flowVariants } : { slots: entry.slots ?? [] }),
    staggerPhase: entry.staggerPhase,
    multiSlotBuffSelection: entry.multiSlotBuffSelection,
    ...resolveWorkspaceEnvironment(entry),
    envBuffChecks: entry.envBuffChecks,
  }
}

export interface DamageCalcHistoryEntry extends SchemeFlowStorage {
  customSkills: import('@/types/calculator').Skill[]
  /** 本机使用稳定 UUID，交换包使用路径键 */
  id: string
  name: string
  savedAt: number
  teamSlots: DamageCalcTeamSlotSnapshot[]
  activeSlot: number
  selectedBangbooId: string
  bangbooRefine: number
  panelCalcMode: PanelCalcMode
  panelState: DamageCalcSchemePanelSnapshot
  /** @deprecated v4 起改用 `slotPanels`（迁移时读取，写完即清） */
  anomalySlotPanels?: Record<string, PanelStats>
  /** 每个角色的两份局外面板（面板导入 / 词条导入）与当前激活那份 */
  slotPanels?: Record<string, AgentPanelSources>
  /** @deprecated 3.1.6.4 未上线遗留；v3 迁移时清除 */
  directEvents?: DamageEvent[]
  /** @deprecated 3.1.6.4 未上线遗留；v3 迁移时清除 */
  anomalyEvents?: DamageEvent[]
  /** 直伤事件展示名（跟方案；不绑定全局自动写回） */
  directEventModeName?: string | null
  /** 异常事件展示名（跟方案） */
  anomalyEventModeName?: string | null
  /** 伤害类型（direct / anomaly） */
  damageKind?: DamageCalcKind
  /** 失衡阶段（stagger / normal） */
  staggerPhase?: StaggerPhase
  /** Buff 勾选状态（按槽位 + 全队） */
  multiSlotBuffSelection?: MultiSlotBuffSelection
  /**
   * 危局 / 防卫 / 临界的环境筛选（跟方案走；缺省 = 加载时不切换环境）。
   * 字段与 `DamageCalcWorkingDraft` 同名同义，恢复路径共用 `applyWorkingState`。
   */
  envBuffMode?: 'none' | 'crisis' | 'defense' | 'deduction'
  envBuffVersion?: string
  envBuffPhaseId?: string
  envBuffFrontierId?: string
  envBuffNodeId?: string
  /** 环境 Buff 勾选快照，仅按当前目录中相同来源、效果身份和作用范围恢复 */
  envBuffChecks?: import('@/utils/schemeEnvironmentBuff').SchemeEnvironmentBuffChecks
  /** 方案库目录分组（路径，根目录为空串） */
  folder: string
  /** 同目录内排序权重（小在前） */
  order: number
  /** 来源：缺省 = 用户自己保存；preset = 从共用方案复制来的只读副本 */
  origin?: 'preset' | 'user'
  /** 来源共用方案 id（仅展示 / 溯源；不参与计算） */
  sharedPresetId?: string
  /**
   * 保存时生效的运行时乘区方案版本（库里已启用方案的最高 `version`；没有运行时方案时不写）。
   * 只用于溯源：加载与计算都不读这个字段。
   */
  zoneSchemeVersion?: number
  /** 保存时生效的运行时计算链路版本（`chainId → version`；内置链路不在其中） */
  damageChainVersions?: Record<string, number>
}

/** 目录节点元数据 */
export interface SchemeFolderMeta {
  createdAt: number
  order: number
}

/** 方案库存储结构（对齐 zzz-dev 路径树） */
export const SCHEME_STORE_VERSION = 4
export { SCHEME_PACK_VERSION } from '@shared/schemeValidation.js'

export interface SchemeStore {
  version: number
  dirs: Record<string, SchemeFolderMeta>
  schemes: Record<string, DamageCalcHistoryEntry>
}

/** 导出包结构 */
export interface DamageCalcHistoryExport {
  type: 'zzz-hp-schemes'
  version: number
  exportedAt: number
  dirs: Record<string, SchemeFolderMeta>
  schemes: Record<string, DamageCalcHistoryEntry>
  currentId?: string | null
  /** 导出时的缺失招式及重名提醒 */
  warnings?: string[]
}

export type SchemePackImportMode = 'replace' | 'merge'

/** 导入结果 */
export interface DamageCalcHistoryImportResult {
  added: number
  skipped: number
  quarantinedCount?: number
  isolationWarning?: string
  /** 方案内隔离流程的位置及原因，与整条方案隔离分开提示 */
  isolatedFlowWarnings?: string[]
  errors: string[]
  customSkillCount: number
  renamed: number
  pendingSkillTargetCount?: number
  mode: SchemePackImportMode
  /** 旧导出包没有自建招式字段，覆盖后流程可能变成「招式已删除」 */
  loadedId: string
}
