import type {
  AnomalyDamageSubKind,
  BaseDamageSource,
  DamageEventCritMode,
  SkillDamageType,
  SkillIntrinsicMultipliers,
} from '@/types/calculator'
import type { PanelStats } from '@/types/calculatorPanel'
import { isDirectSkillType, resolveSkillDamageFormula } from '@shared/skillDefinition.js'
import { effectiveAnomalyDuration, type AgentElement } from '@/utils/calculatorUi'
import {
  normalizeDamageEnemyInput,
  resolveEnemyResistanceForElement,
  type DamageEnemyInput,
  type EnemyResistanceType,
} from '@/utils/enemyResistance'
import {
  computeRemielSelfAnomalyBase,
  computeRemielSelfRadianceSpecialLevelZone,
  computeRemielSelfRadianceStandardLevelZone,
  type RemielSelfRadianceCalcInput,
} from '@/utils/remielUtils'
import {
  resolveSkillMultiplierCorrectionFactor,
  resolveSkillMults,
  type SkillMultiplierSources,
} from '@/utils/skillIntrinsicMultipliers'
import {
  composeDefensePanel,
  pickResPenPanel,
  pickZonePanel,
  type DamageZonePanels,
  type DamageZoneId,
} from '@/utils/damageZoneSourcePolicy'
// 只作类型导入：记录类型定义在 panelBuffCalc.ts，运行时不反向依赖（Spec §2.5 第 2 项）
import type { DamageInputUsage } from '@/utils/panelBuffCalc'
import { buildZoneResults } from '@/zones/results'
import { evaluateCoreZones } from '@/zones/builtins'
import type { CustomZoneFactor } from '@/zones/customZones'
import { buildStageTrace, resolveDamageChainId, type StageDefinition, type StageTraceEntry } from '@/zones/pipeline'
import { evaluateStageValue } from '@/zones/stageEval'
import {
  applyMutationZone,
  computeAdditionalDamageZones,
  computeAnomalyReleaseZones,
  computeAttributeAnomalyZones,
  computeDisorderZones,
  computeRadianceZones,
  computeTurbulenceZones,
  resolveMutationMultiplier,
  type SelfRadianceChain,
} from '@/zones/anomalyZones'
import {
  computeCritZones,
  computeDefenseZone,
  computeLevelZone,
  computeMasteryZone,
  computeSharpenCritExpectedZone,
  computeSharpenCritFullCritZone,
  computeSpecialMultiplier,
  computeVulnerableZone,
} from '@/zones/primitives'
import type { ZoneResult } from '@/zones/types'

export type { DamageEnemyInput, EnemyResistanceType }

export type { BaseDamageSource }

export interface DamageCalcInput {
  eventElement?: AgentElement
  finalPanel: PanelStats
  piercePower: number
  baseDamageSource: BaseDamageSource
  isMbMainAgent: boolean
  enemyInput: DamageEnemyInput
  combatVulnerable: number
  /** 直伤易伤%（仅直伤） */
  combatDirectVulnerable?: number
  /** 非直伤易伤%（异常类） */
  combatAnomalyVulnerable?: number
  /** 减伤%（全类型，从易伤区扣减） */
  combatDmgReduction?: number
  /** 直伤减伤% */
  combatDirectDmgReduction?: number
  /** 非直伤减伤% */
  combatAnomalyDmgReduction?: number
  /** 全局失衡易伤%（失衡/非失衡均生效） */
  combatGlobalStaggerVulnerable?: number
  /** 失衡易伤%（仅失衡期生效） */
  combatStaggerVulnerable: number
  /** 失衡易伤（仅失衡）% */
  combatStaggerVulnerableOnly?: number
  /**
   * 紊乱失衡易伤下限%（倍率口径：140 = 至少 ×1.4）。
   * 只在紊乱 / 极性紊乱事件里生效，其余伤害类型忽略。
   */
  combatDisorderStaggerFloor?: number
  /** 提供该下限的来源（展示用：如「队友 · 卡芙卡 · 0影」） */
  combatDisorderStaggerFloorProviders?: readonly string[]
  combatSpecial: number
  /** 贯穿增伤%（独立乘区，仅贯穿力基础直伤生效） */
  combatPierceDmgBonus?: number
  /** 浸染增伤%（独立乘区，所有直伤体系生效：普通直伤 / 命破 / 锋御） */
  combatImbueDmgBonus?: number
  /** 最终伤害%（独立乘区，直伤链最后一道：普通直伤 / 命破 / 锋御） */
  combatFinalDmgBonus?: number
  /**
   * 「附加伤害」段的独立固定倍率%（本事件自己的招式倍率）：
   * 每击基值 = round(异常类触发者局内精通 × 本值 / 100 × 倍率修正 / 100)。
   * 缺省表示本事件没有附加段；固定倍率 0 按实值结算。
   */
  additionalDamageMultOverride?: number | null
  /** 锐化伤害提升%（独立乘区，仅锐化路径生效；锋御专属） */
  combatSharpenDmgBonus?: number
  /** 锐爆伤害加成%（仅锐化路径） */
  combatSharpenCritDmgBonus?: number
  /**
   * 弱伤%：仅直伤 / 命破 / 锐化终链从增伤区扣减；不进异常 general。
   */
  combatDmgPenalty?: number
  /**
   * 自定义乘区增益（Phase 3b）：键由乘区定义登记，值按百分点加总。
   * 数据通路已接通；Phase 4b 接入方案求值后参与计算。
   */
  combatCustom?: Record<string, number>
  /**
   * 自定义乘区因子（Phase 3c）：由方案解析 + `evaluateCustomZoneFactors` 得到。
   * 与该次伤害的其他乘区连乘，并写入 `zones` 展示；默认空 = 不影响结果。
   */
  customZoneFactors?: readonly CustomZoneFactor[]
  /**
   * 锐化路径：防御力基础 + 锐爆区（可溢出）+ 不乘决算/贯穿增伤；
   * 锋御职业或招式 damageType=sharpen 时为 true。
   */
  useSharpenFormula?: boolean
  /** 当前是否处于失衡期 */
  staggerPhase?: 'normal' | 'stagger'
  /**
   * 帷幕易伤上限（倍率，如 2.1 = 210%）。非空时该招式改用「帷幕易伤」区：
   * 不区分失衡阶段，取**最终失衡易伤**（敌人基础 + 全局/失衡/仅失衡 Buff）截断到上限。
   * 目前仅叶瞬光的明心境招式、两个终结技与登场技传入。
   */
  curtainVulnerabilityCap?: number | null
  /** 招式持有者属性（直伤抗性区回落） */
  ownerAgentElement?: string
  /** 招式持有者抗性区基准属性（流明则取下一位非流明队友） */
  ownerAgentResistanceElement?: string | null
  /** 异常类触发者属性（展示等）；火/以太持续时间倍算优先用 triggerAgentElement */
  anomalyTriggerElement?: string
  /** @deprecated 结算不再取该字段；未传 owner/触发者时的页级预览回落 */
  mainAgentElement?: string
  /** @deprecated 结算不再取该字段；未传 owner 抗性时的页级预览回落 */
  mainAgentResistanceElement?: string | null
  /** 页级预览用的角色 id（展示用，不参与结算） */
  mainAgentId?: string
  /** 页级预览用的角色名（展示用，不参与结算） */
  mainAgentName?: string
  /** 异常子类 */
  anomalySubKind?: AnomalyDamageSubKind
  /**
   * 异常强度提供者最终面板（乱流/异放/紊乱/耀变的异常基础期望等）。
   * 命名含 trigger，实为 power provider，勿与 anomalyTriggerPanel（触发者）混淆。
   * 缺省时异常基础仍用 finalPanel（招式持有者）。
   */
  triggerFinalPanel?: PanelStats
  /** 异常强度提供者元素（与 triggerFinalPanel 同角色） */
  triggerAgentElement?: string
  /** 异常强度提供者抗性区基准属性（流明则取下一位非流明队友） */
  triggerAgentResistanceElement?: string | null
  /** 异常强度提供者 piercePower（命破等）；缺省用持有者 piercePower */
  triggerPiercePower?: number
  /**
   * 异常强度提供者基础伤害来源（已弃用语义）。
   * 异常基础一律用攻击力，引擎忽略本字段与 triggerIsMb 对基础来源的影响。
   */
  triggerBaseDamageSource?: BaseDamageSource
  /**
   * 异常强度提供者是否为命破。
   * 仅历史调用兼容；异常基础不再因此改用贯穿力或把防御区固定为 1。
   */
  triggerIsMb?: boolean
  /**
   * 决算启用状态对象（储存百分点）。只承载 settlementDmgMult：存在时取其中的值
   * （含明确的 0，压住面板回退），缺省时回落事件面板（Spec §3.3 第 1 项）。
   * 直伤 / 异放 / 紊乱的旧固有基础与修正已退役（Spec §2.2、§3.1）。
   */
  intrinsicMultipliers?: SkillIntrinsicMultipliers | null
  /**
   * 本事件有效招式的「倍率修正%」（Spec §2.2、§3.2 第 1 项）。
   * 缺省 100，直接 ÷100 后作为招式因子乘入实际伤害类型的倍率区一次；
   * 不走 multFactorPercent 的旧小数乘数兼容。直伤与决算共用本修正。
   */
  skillMultiplierCorrectionPercent?: number
  /**
   * 本事件有效招式是否为极性紊乱（Spec §2.2、§3.2 第 3 项）。
   * 只对紊乱事件生效，决定 hasPolarDisorder 与「仅极性紊乱」附加项。
   */
  isPolarDisorder?: boolean
  /**
   * 本事件实际采用的倍率来源（Spec §3.1，P3b 事件接线）。
   * 数值与详情两个结果入口都汇出同一 `skillMultiplierEvaluation`，不参与伤害数值计算。
   */
  skillMultiplierSource?: SkillMultiplierEvaluationSource
  /** @deprecated 直伤等级区请传 ownerAgentLevel */
  mainAgentLevel?: number
  /** 招式持有者等级（直伤等级区） */
  ownerAgentLevel?: number
  /** 异常强度提供者等级（异常基础等级区） */
  triggerAgentLevel?: number
  /**
   * 异常类触发者局内最终面板（与 triggerFinalPanel 不是同一角色语义）：
   * 属性异常/异放/耀变的类型增伤与倍率；以及所有异常类的减防/无视防御。
   * 紊乱/乱流类型增伤取 finalPanel（招式持有者）。
   */
  anomalyTriggerPanel?: PanelStats
  /** 队伍有蕾米埃尔时的异化系数乘区（预计算） */
  mutationZone?: number
  /** 耀变：蕾米埃尔耀变抗性穿透（非本人耀变时并入产生角色抗性区） */
  remielRadianceResPen?: number
  /** 耀变：蕾米埃尔本人作异常强度提供者时的专用结算输入 */
  remielSelfRadianceCalc?: RemielSelfRadianceCalcInput | null
  /** 招式填写紊乱最终倍率区%（有则直接作为倍率区，不再叠持续时间×补偿） */
  disorderZoneMultOverride?: number | null
  disorderZoneMultFactorOverride?: number | null
  /** 招式填写乱流最终倍率区%（有则直接作为倍率区，不再叠持续时间×补偿） */
  turbulenceZoneMultOverride?: number | null
  turbulenceZoneMultFactorOverride?: number | null
  /**
   * 本事件的伤害类型与暴击模式（计算链路收敛 Spec §2.5 第 2 项）。
   * 只用于给「实际采用了哪些字段」的观察记录标注口径，不改变任何计算分支。
   */
  eventDamageType?: SkillDamageType
  eventCritMode?: DamageEventCritMode
  /**
   * 已按运行时配置解析的链路阶段（Phase 4f）。
   * 决定轨迹里「有哪些阶段、什么顺序、叫什么」；阶段值仍按阶段 id 从现有计算映射。
   */
  chainId?: string
  chainStages?: StageDefinition[]
  /** 运行时方案禁用的阶段 id（用于把禁用反映到结算） */
  chainDisabledStageIds?: string[]
  /** 阶段参数 `adjustment`（倍率调整，按阶段 id） */
  chainStageAdjustments?: Record<string, number>
  /**
   * 实际采用观察器：与正式计算选择面板/字段的分支**同处**，只报告本事件最终用到的依赖。
   * 不传时零开销，行为完全不变。
   */
  onInputUsed?: (usage: DamageInputUsage) => void
}

/** 本事件实际采用的倍率来源（Spec §3.1、§4.3；P3b 事件接线）。 */
export type SkillMultiplierEvaluationSource = 'fixed' | 'growth' | 'event' | 'prepared'

/** 事件详情的只读倍率来源结果（P5 消费），不参与伤害数值计算。 */
export interface SkillMultiplierEvaluation {
  source: SkillMultiplierEvaluationSource
  /** 紊乱/乱流手填最终倍率%：存在时倍率区直接取该值 × 修正，不是时间补偿结果 */
  fixedFinalPercent?: number
}

export interface DamageCalcResult {
  baseDamage: number
  baseDamageSource: BaseDamageSource
  dmgMultiplier: number
  critRateRatio: number
  critDmgRatio: number
  critMultiplier: number
  penRateRatio: number
  ignoreDefenseRatio: number
  reduceDefenseRatio: number
  defenseFactor: number
  enemyResistance: number
  effectiveDefense: number
  defenseMultiplier: number
  resistanceMultiplier: number
  /** 当前结算路径使用的易伤区（直伤或非直伤） */
  vulnerableMultiplier: number
  /** 直伤易伤区 */
  directVulnerableMultiplier: number
  /** 非直伤（异常类）易伤区 */
  anomalyVulnerableMultiplier: number
  staggerMultiplier: number
  /** 失衡易伤区口径：curtain = 帷幕易伤（叶瞬光指定招式），缺省为普通失衡易伤 */
  staggerZoneKind?: 'curtain'
  /** 帷幕易伤上限（倍率，2.1 / 3）；仅 staggerZoneKind='curtain' 时有值 */
  staggerZoneCap?: number
  /**
   * 模块化乘区结果（Phase 1a 附加信息）：由 `src/zones` 注册表根据现有数值映射，
   * 不参与计算；旧字段仍是唯一计算来源。
   */
  zones?: Record<string, ZoneResult>
  /** 乘区方案版本（Phase 1 固定为 1；后续与可编辑方案对齐） */
  zoneSchemeVersion?: number
  /** 完整计算链路的阶段轨迹（Phase 4c）：用户端逐阶段展示的数据源 */
  pipeline?: {
    chainId: string
    stages: StageTraceEntry[]
    /** 紊乱失衡易伤下限（倍率）：非空时链路里标出「原值 → 抬后」 */
    staggerFloor?: number
    /** 抬下限之前的失衡易伤区 */
    staggerBase?: number
    /** 提供下限的来源（展示用） */
    staggerFloorProviders?: readonly string[]
  }
  specialMultiplier: number
  /** 贯穿增伤乘区（非贯穿基础时为 1） */
  pierceDmgMultiplier: number
  /** 浸染增伤乘区（独立乘区，所有直伤体系生效；异常类恒为 1） */
  imbueDmgMultiplier: number
  /** 最终伤害乘区（独立乘区，直伤链最后一道；异常类恒为 1） */
  finalDmgMultiplier: number
  /** 锐化伤害提升乘区（非锐化路径时为 1） */
  sharpenDmgMultiplier: number
  /** 是否走锐化公式 */
  useSharpenFormula: boolean
  /** 锐爆伤害 B（= 锐爆伤害加成/100，以角色数据为准） */
  sharpenCritDmgRatio: number
  /** 锐爆期望区 */
  sharpenCritZone: number
  /** 锐爆区（不暴击 = 1） */
  sharpenCritZoneNoCrit: number
  /** 锐爆区（必暴击：首段必中，溢出段仍按超出期望） */
  sharpenCritZoneFullCrit: number
  /**
   * 通用乘区（不含易伤区）：
   * 基础伤害 × 增伤区 × 防御区 × 抗性区 × 失衡易伤区
   */
  generalMultiplier: number
  directDmgMultZone: number
  /**
   * 本事件实际采用的倍率来源（P5 读法，Spec §3.3）：
   * - direct：直伤倍率区；settlement：决算倍率区；anomalyRelease：异放倍率区。
   *   各自给出实际基础%、招式修正倍率（skillFactor）、面板修正倍率（panelFactor）与最终乘区（zone）。
   * - 只在带实际采用观察器（详情）时提供；数值仍以对应 MultZone 字段为准。
   * - 紊乱 / 乱流的实际基础、时间与补偿读 disorderBaseMultRatio、effectiveAnomalyDuration、
   *   disorderCompMultRatio、disorderMultFactor、disorderZone（乱流对应 turbulence 前缀字段），
   *   不要按原始面板重算；disorderUsesFinalMultiplierZone / turbulenceUsesFinalMultiplierZone
   *   为 true 时倍率区由固定最终倍率直接给出，反推的基础与时间不是事件来源。
   */
  skillMultiplierSources?: SkillMultiplierSources
  /**
   * 本事件实际采用的倍率来源（P5 只读）：source 取本次合计来源，
   * fixedFinalPercent 只在紊乱/乱流手填最终倍率时出现。
   */
  skillMultiplierEvaluation?: SkillMultiplierEvaluation
  /** 本事件采用的招式倍率修正%（缺省 100） */
  skillMultiplierCorrectionPercent: number
  /** 本事件实际乘入倍率区的招式因子（= 修正% / 100） */
  skillMultiplierCorrectionRatio: number
  /** 决算倍率区（直伤大类下的独立伤害分量） */
  settlementDmgMultZone: number
  /** 直伤倍率分量期望伤害 */
  directDamageFromDirectMult: number
  /** 决算倍率分量期望伤害 */
  settlementDamageExpected: number
  directDamageExpected: number
  masteryZone: number
  levelZone: number
  /** 等级区所采用的角色等级（展示用） */
  levelZoneAgentLevel: number
  /** 属性异常增伤区（只含属性异常增伤自身字段） */
  attributeAnomalyDmgBonusZone: number
  /** 属性异常倍率区 */
  attributeAnomalyMultZone: number
  attributeAnomalyCritRateRatio: number
  attributeAnomalyCritDmgRatio: number
  /** 属性异常暴击区（期望形式：1 + 自身暴击率 × 自身爆伤） */
  attributeAnomalyCritZone: number
  /** 属性异常暴击区（暴击率强制为 1） */
  attributeAnomalyFullCritZone: number
  turbulenceCritZone: number
  turbulenceFullCritZone: number
  /** 异常基础期望（不含子类增伤/倍率/暴击区；本人耀变时为蕾米埃尔异常基础） */
  anomalyBaseExpected: number
  /** 「附加伤害」段每击基值 = round(触发者精通 × 固定倍率% / 100 × 修正% / 100) */
  additionalDamageBase?: number
  /** 「附加伤害」段期望伤害（已乘异化、最终伤害、自定义乘区与链上调整，并按击取整） */
  additionalDamageExpected?: number
  /** 「附加伤害」段不暴击伤害（同上口径，按击取整） */
  additionalDamageExpectedNoCrit?: number
  /** 「附加伤害」段必暴击伤害（同上口径，按击取整） */
  additionalDamageExpectedFullCrit?: number
  /** 是否走蕾米埃尔本人耀变专用公式 */
  remielSelfRadianceActive?: boolean
  remielSelfAnomalyBase?: number
  remielSelfSpecialLevelZone?: number
  remielSelfStandardLevelZone?: number
  remielSelfInCombatAtk?: number
  remielSelfInCombatMasteryZone?: number
  /** 本人耀变异常基础实际使用的异化系数区（本槽口径，可能与页级 mutationZone 不同） */
  remielSelfMutationZone?: number
  remielSelfResistanceElement?: string | null
  remielSelfDefenseMultiplier?: number
  remielSelfResistanceMultiplier?: number
  /** 属性异常期望伤害（自身暴击率加权；不含异放） */
  attributeAnomalyExpected: number
  /** 属性异常伤害（暴击率=0，不触发暴击） */
  attributeAnomalyExpectedNoCrit: number
  /** 属性异常伤害（暴击率=1，必定暴击） */
  attributeAnomalyExpectedFullCrit: number
  /** 异放增伤区（只含异放增伤，不再叠加属性异常增伤） */
  anomalyReleaseDmgBonusZone: number
  /** 异放倍率区 */
  anomalyReleaseMultZone: number
  /** 异放暴击区（单独期望形式，仅展示参考） */
  anomalyReleaseCritZone: number
  anomalyReleaseCritRateRatio: number
  anomalyReleaseCritDmgRatio: number
  anomalyReleaseFullCritZone: number
  /** 异放期望伤害（异放自身暴击率加权） */
  anomalyReleaseExpected: number
  /** 异放伤害（暴击率=0） */
  anomalyReleaseExpectedNoCrit: number
  /** 异放伤害（暴击率=1） */
  anomalyReleaseExpectedFullCrit: number
  effectiveAnomalyDuration: number
  /** 紊乱基础倍率分量（不含倍率修正、不含持续时间补偿） */
  disorderBaseMultRatio: number
  disorderCompMultRatio: number
  /** 紊乱倍率修正（含招式倍率修正，乘在倍率区上） */
  disorderMultFactor: number
  /** 紊乱倍率区是否由固定最终倍率直接给出（true 时基础与时间为反推值） */
  disorderUsesFinalMultiplierZone: boolean
  disorderZone: number
  disorderDmgBonusZone: number
  /** 紊乱暴击区（实际期望形式：1 + 紊乱暴击率 × 紊乱爆伤） */
  disorderCritZone: number
  /** 紊乱暴击区（暴击率强制为 1） */
  disorderFullCritZone: number
  /** 紊乱期望伤害（实际暴击率加权） */
  disorderExpected: number
  /** 紊乱伤害（暴击率=0） */
  disorderExpectedNoCrit: number
  /** 紊乱伤害（暴击率=1） */
  disorderExpectedFullCrit: number
  turbulenceBaseMultRatio: number
  turbulenceCompMultRatio: number
  /** 乱流倍率区是否由固定最终倍率直接给出（true 时基础与时间为反推值） */
  turbulenceUsesFinalMultiplierZone: boolean
  /** 乱流倍率修正（乘在倍率区上） */
  turbulenceMultFactor: number
  turbulenceZone: number
  /** 乱流增伤区（只含乱流增伤自身字段；不含属性异常增伤） */
  turbulenceDmgBonusZone: number
  /** 历史字段：乱流是否乘了非 1 的属性异常暴击区；现固定 false（乱流只吃自身暴击） */
  turbulenceUsesAnomalyCrit: boolean
  turbulenceExpected: number
  /** 乱流伤害（暴击率=0） */
  turbulenceExpectedNoCrit: number
  /** 乱流伤害（暴击率=1） */
  turbulenceExpectedFullCrit: number
  /** 有招式紊乱倍率贡献时为极性紊乱 */
  hasPolarDisorder: boolean
  /** 耀变增伤区（只含耀变增伤自身字段；不含属性异常增伤） */
  radianceDmgBonusZone: number
  /** 耀变倍率区 */
  radianceMultZone: number
  /** 特殊倍率乘区 */
  specialMultZone: number
  /** 异化系数乘区 */
  mutationZone: number
  /** 耀变暴击区（实际期望形式：1 + 耀变暴击率 × 耀变爆伤） */
  radianceCritZone: number
  /** 耀变暴击区（暴击率强制为 1） */
  radianceFullCritZone: number
  /** 耀变期望伤害 */
  radianceExpected: number
  radianceExpectedNoCrit: number
  radianceExpectedFullCrit: number
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max)
}

function round(value: number, precision = 2) {
  const factor = 10 ** precision
  return Math.round(value * factor) / factor
}

/**
 * 乘区原语已迁至 `src/zones/primitives.ts`；此处 re-export，保持既有调用点不变。
 */
export {
  PEN_RATE_CAP_PERCENT,
  computeDefenseZone,
  computeLevelZone,
  computeVulnerableZone,
  computeSharpenCritExpectedZone,
  computeSharpenCritFullCritZone,
  computeCritZones,
  computeMasteryZone,
  computeSpecialMultiplier,
} from '@/zones/primitives'

function resolveBaseDamageParts(options: {
  panel: PanelStats
  piercePower: number
  baseDamageSource: BaseDamageSource
  isMb: boolean
  useSharpenFormula?: boolean
}) {
  // 锋御/锐化优先于手动 baseDamageSource；命破优先于锐化不应同时成立
  if (options.useSharpenFormula) {
    return { baseDamage: options.panel.def, usedBaseSource: 'def' as const }
  }
  if (options.isMb || options.baseDamageSource === 'pierce') {
    return { baseDamage: options.piercePower, usedBaseSource: 'pierce' as const }
  }
  if (options.baseDamageSource === 'def') {
    return { baseDamage: options.panel.def, usedBaseSource: 'def' as const }
  }
  return { baseDamage: options.panel.atk, usedBaseSource: 'atk' as const }
}

function computeGeneralAndAnomalyBase(options: {
  panel: PanelStats
  piercePower: number
  baseDamageSource: BaseDamageSource
  isMb: boolean
  useSharpenFormula?: boolean
  enemyInput: DamageEnemyInput
  combatVulnerable: number
  combatDirectVulnerable: number
  combatAnomalyVulnerable: number
  combatDmgReduction: number
  combatDirectDmgReduction: number
  combatAnomalyDmgReduction: number
  combatGlobalStaggerVulnerable: number
  combatStaggerVulnerable: number
  combatStaggerVulnerableOnly: number
  /** 失衡易伤下限（倍率）；仅紊乱事件传入，缺省 null = 不设下限 */
  staggerFloor?: number | null
  combatSpecial: number
  combatPierceDmgBonus: number
  combatImbueDmgBonus?: number
  combatFinalDmgBonus?: number
  combatSharpenDmgBonus?: number
  staggerPhase: 'normal' | 'stagger'
  /** 帷幕易伤上限（倍率）；非空时失衡易伤区改为 min(最终失衡易伤, 上限)，不分阶段 */
  curtainVulnerabilityCap?: number | null
  /** 防御区穿透/减防分项；缺省与 panel 一致 */
  defensePanel?: Pick<PanelStats, 'penRate' | 'pen' | 'ignoreDefense' | 'reduceDefense'>
  /** 等级区所用角色等级 */
  agentLevel: number
  /** 抗性区所参照的属性（缺省回退全局 resistanceType） */
  resistanceElement?: string | null
  /** 抗性穿透额外加算（耀变：蕾米埃尔耀变抗性穿透） */
  extraResPen?: number
  /**
   * 抗性穿透数值来源面板。双代理异常下，抗性穿透/减少/无视等效果来自
   * 异常类触发者面板（触发者携带此类 buff），而非异常强度提供者；
   * 缺省回落 options.panel。
   */
  resPenSource?: PanelStats
}) {
  const panel = options.panel
  const defense = options.defensePanel ?? panel
  const extraResPen = options.extraResPen ?? 0

  const { baseDamage, usedBaseSource } = resolveBaseDamageParts({
    panel,
    piercePower: options.piercePower,
    baseDamageSource: options.baseDamageSource,
    isMb: options.isMb,
    useSharpenFormula: options.useSharpenFormula,
  })

  const { critRateRatio, critDmgRatio, critMultiplier } = computeCritZones(panel)

  const {
    penRateRatio,
    ignoreDefenseRatio,
    reduceDefenseRatio,
    defenseFactor,
    effectiveDefense,
    defenseMultiplier,
  } = computeDefenseZone({
    defensePanel: defense,
    isMb: options.isMb,
    enemyDefense: options.enemyInput.defense,
  })

  /**
   * 核心乘区走注册表管线（Phase 1b）：增伤 / 抗性 / 失衡（含帷幕）与通用乘区连乘。
   * 防御区明细仍由 computeDefenseZone 计算后传入，公式与旧链路逐位一致。
   */
  const {
    dmgMultiplier,
    resistanceMultiplier,
    enemyRes,
    staggerMultiplier,
    staggerMultiplierRaw,
    generalMultiplier,
  } = evaluateCoreZones({
    baseDamage,
    panel,
    defenseMultiplier,
    enemyInput: options.enemyInput,
    resistanceElement: options.resistanceElement,
    resPenSource: options.resPenSource ?? panel,
    extraResPen,
    staggerPhase: options.staggerPhase,
    curtainVulnerabilityCap: options.curtainVulnerabilityCap,
    combatGlobalStaggerVulnerable: options.combatGlobalStaggerVulnerable,
    combatStaggerVulnerable: options.combatStaggerVulnerable,
    combatStaggerVulnerableOnly: options.combatStaggerVulnerableOnly,
    staggerFloor: options.staggerFloor ?? null,
  })

  const enemyVulnerableBase = options.enemyInput.vulnerableMultiplier
  const directVulnerableMultiplier = computeVulnerableZone({
    enemyVulnerableBase,
    generalVulnerablePercent: options.combatVulnerable,
    pathVulnerablePercent: options.combatDirectVulnerable,
    generalReductionPercent: options.combatDmgReduction,
    pathReductionPercent: options.combatDirectDmgReduction,
  })
  const anomalyVulnerableMultiplier = computeVulnerableZone({
    enemyVulnerableBase,
    generalVulnerablePercent: options.combatVulnerable,
    pathVulnerablePercent: options.combatAnomalyVulnerable,
    generalReductionPercent: options.combatDmgReduction,
    pathReductionPercent: options.combatAnomalyDmgReduction,
  })

  const specialMultiplier = computeSpecialMultiplier(
    options.enemyInput.specialMultiplier,
    options.combatSpecial,
  )
  const pierceDmgBonusRatio = options.combatPierceDmgBonus / 100

  const pierceDmgMultiplier =
    usedBaseSource === 'pierce' ? 1 + pierceDmgBonusRatio : 1
  /** 浸染增伤：独立乘区，只作用于直伤体系（普通直伤 / 命破 / 锋御） */
  const imbueDmgMultiplier = Math.max(0, 1 + (options.combatImbueDmgBonus ?? 0) / 100)
  /** 最终伤害：独立乘区，直伤链最后一道 */
  const finalDmgMultiplier = Math.max(0, 1 + (options.combatFinalDmgBonus ?? 0) / 100)
  /** 锐化伤害提升：独立乘区，仅锐化路径生效（锋御专属，对标命破贯穿增伤） */
  const sharpenDmgMultiplier = options.useSharpenFormula
    ? Math.max(0, 1 + (options.combatSharpenDmgBonus ?? 0) / 100)
    : 1

  const masteryZone = computeMasteryZone(panel)
  const levelZone = computeLevelZone(options.agentLevel)
  const anomalyBaseExpected =
    generalMultiplier *
    Math.max(0, anomalyVulnerableMultiplier) *
    masteryZone *
    levelZone *
    Math.max(0, specialMultiplier)
  /**
   * 异常公共乘区（不含基础攻击项）：增伤 × 防御 × 抗性 × 失衡 × 易伤 × 精通区 × 等级区 × 特殊。
   * 附加段以自身取整基值乘这一整份乘数（Spec §3.2），不能由异常基础反推。
   */
  const anomalyCommonFactor =
    dmgMultiplier *
    defenseMultiplier *
    resistanceMultiplier *
    Math.max(0, staggerMultiplier) *
    Math.max(0, anomalyVulnerableMultiplier) *
    masteryZone *
    levelZone *
    Math.max(0, specialMultiplier)

  return {
    baseDamage,
    usedBaseSource,
    dmgMultiplier,
    critRateRatio,
    critDmgRatio,
    critMultiplier,
    penRateRatio,
    ignoreDefenseRatio,
    reduceDefenseRatio,
    defenseFactor,
    enemyRes,
    effectiveDefense,
    defenseMultiplier,
    resistanceMultiplier,
    directVulnerableMultiplier,
    anomalyVulnerableMultiplier,
    staggerMultiplier,
    staggerMultiplierRaw,
    specialMultiplier,
    pierceDmgMultiplier,
    imbueDmgMultiplier,
    finalDmgMultiplier,
    sharpenDmgMultiplier,
    generalMultiplier,
    masteryZone,
    levelZone,
    anomalyBaseExpected,
    anomalyCommonFactor,
  }
}

export function computeDamageResult(input: DamageCalcInput): DamageCalcResult {
  const panel = input.finalPanel
  const staggerPhase = input.staggerPhase ?? 'stagger'
  const explicitFormula =
    input.eventDamageType !== undefined ? resolveSkillDamageFormula(input.eventDamageType) : null
  const explicitDirectEvent =
    input.eventDamageType !== undefined && isDirectSkillType(input.eventDamageType)
  const effectiveBaseDamageSource = explicitFormula?.baseDamageSource ?? input.baseDamageSource
  const effectiveIsMbMainAgent = explicitFormula?.isMbMainAgent ?? input.isMbMainAgent
  const useSharpenFormula =
    (explicitFormula ? explicitFormula.useSharpenFormula : Boolean(input.useSharpenFormula)) &&
    !effectiveIsMbMainAgent
  const subKind =
    explicitFormula?.damageKind === 'anomaly'
      ? (input.eventDamageType as AnomalyDamageSubKind)
      : (input.anomalySubKind ?? 'attributeAnomaly')
  /**
   * 附加伤害是独立的异常类事件（Spec §3.1）。子类 id 由类型层登记；
   * 这里按字符串判定，登记前后都能识别。
   */
  const isAdditionalDamageEvent = String(subKind) === 'additionalDamage'
  const useTriggerBase =
    !explicitDirectEvent &&
    (subKind === 'attributeAnomaly' ||
      subKind === 'turbulence' ||
      subKind === 'anomalyRelease' ||
      subKind === 'disorder' ||
      subKind === 'radiance' ||
      isAdditionalDamageEvent) &&
    Boolean(input.triggerFinalPanel)

  const triggerPanel = input.triggerFinalPanel ?? panel
  const usesProducerMultPanel =
    useTriggerBase && (subKind === 'turbulence' || subKind === 'disorder')
  const multPanel = usesProducerMultPanel ? triggerPanel : panel

  const mainAgentLevel = input.mainAgentLevel ?? input.enemyInput.level
  const ownerAgentLevel = input.ownerAgentLevel ?? mainAgentLevel
  const triggerAgentLevel = input.triggerAgentLevel ?? mainAgentLevel
  const triggerAgentPanel = input.anomalyTriggerPanel ?? panel
  const zonePanels: DamageZonePanels = {
    owner: panel,
    powerProvider: triggerPanel,
    anomalyTrigger: triggerAgentPanel,
  }
  const routingKind = useTriggerBase ? subKind : 'direct'
  /**
   * 乘区归属的路由种类：附加伤害沿用异常类身份面板（与紊乱一致）。
   * 策略表登记该子类前用 anomaly 走同一张表，避免误读招式持有者。
   */
  const zoneRoutingKind = isAdditionalDamageEvent ? 'anomaly' : routingKind
  /**
   * 实际采用观察器（计算链路收敛 Spec §2.5 第 2 项）：只在**这里**（正式选面板/取字段的地方）
   * 报告，不重算公式。角色由面板对象identity判定，角色归属仍完全由既有政策决定。
   */
  const reportUse = input.onInputUsed
  const roleInputKey = {
    owner: 'finalPanel',
    powerProvider: 'triggerFinalPanel',
    anomalyTrigger: 'anomalyTriggerPanel',
  } as const
  // 同一份面板可能同时充当三个角色（单角色事件）；此时按 owner 记，不伪造第二份归属
  const roleOfPanel = (target: PanelStats): keyof typeof roleInputKey => {
    if (target === panel) return 'owner'
    if (target === triggerPanel) return 'powerProvider'
    return 'anomalyTrigger'
  }
  const markUse = (
    target: PanelStats,
    field: keyof PanelStats,
    resultKey: keyof DamageCalcResult,
    usedZones: DamageZoneId[] = [],
  ) => {
    if (!reportUse) return
    reportUse({ inputKey: roleInputKey[roleOfPanel(target)], field, resultKey, usedZones })
  }
  const ownerElement = input.eventElement ?? input.ownerAgentElement ?? input.mainAgentElement
  const ownerResistanceElement =
    (input.eventElement && input.eventElement !== '流明' ? input.eventElement : undefined) ??
    input.ownerAgentResistanceElement ?? input.mainAgentResistanceElement ?? ownerElement
  // 火/以太有效时间按「异常属性」倍算：与持续时间面板同源，取异常强度提供者属性
  // （乱流触发者固定为风，若误用触发者属性会导致火/以太补偿永远不 ×2）
  const durationElement =
    input.eventElement ?? input.triggerAgentElement ?? input.anomalyTriggerElement ?? ownerElement ?? ''
  /**
   * 异常类（属性异常/异放/耀变/紊乱/乱流）：类型增伤、倍率与异常暴击均取异常类触发者。
   * 紊乱/乱流的类型增伤与异常暴击此前取招式持有者，与规则不符，已改为异常类触发者。
   * 直伤不启用双代理人，取招式持有者（finalPanel）。
   * 注：招式持有者仅标记「这个伤害事件属于谁」，不参与异常类伤害的乘区归属。
   */
  const bonusPanel = pickZonePanel(zonePanels, 'anomalyTypeBonus', zoneRoutingKind)

  /** 招式倍率修正（Spec §3.2 第 1 项）：缺省 100，直接 ÷100 作为招式因子。 */
  const correctionFactor = resolveSkillMultiplierCorrectionFactor(
    input.skillMultiplierCorrectionPercent,
  )
  /**
   * 本事件实际伤害类型（Spec §3.1、§3.2 第 2 项）：招式因子只进入它的倍率区。
   * 缺省按既有路由推断：异常类取子类，其余按直伤。
   */
  const eventKind: SkillDamageType = input.eventDamageType ?? (useTriggerBase ? subKind : 'normal')
  /** 并行求值的非活动类型不乘招式因子。 */
  const zoneSkillFactor = (kind: SkillDamageType): number =>
    eventKind === kind ? correctionFactor : 1

  /**
   * 决算倍率区与三类倍率来源（Spec §3.3）：直伤/决算用招式持有者面板，
   * 异放用异常类触发者面板。固有决算对象存在时（含 settlementDmgMult: 0）
   * 压住面板回退。
   */
  const skillMults = resolveSkillMults({
    directPanel: panel,
    anomalyReleasePanel: bonusPanel,
    intrinsicMultipliers: input.intrinsicMultipliers,
    correctionPercent: input.skillMultiplierCorrectionPercent,
    activeDamageType: eventKind,
  })
  /** 极性紊乱只属于紊乱事件，其他子类忽略该输入（Spec §3.2 第 3 项）。 */
  const hasPolarDisorder = subKind === 'disorder' && input.isPolarDisorder === true

  /**
   * 紊乱失衡易伤下限（倍率）：只抬紊乱 / 极性紊乱，其他伤害类型一律不传
   * （卡芙卡：非失衡期 +40%、失衡期不足 140% 视为 140%）。
   */
  const disorderStaggerFloorRatio =
    subKind === 'disorder' || isAdditionalDamageEvent
      ? Math.max(0, (input.combatDisorderStaggerFloor ?? 0) / 100)
      : 0
  const disorderStaggerFloor =
    disorderStaggerFloorRatio > 0 ? disorderStaggerFloorRatio : null

  const mainParts = computeGeneralAndAnomalyBase({
    panel,
    piercePower: input.piercePower,
    baseDamageSource: effectiveBaseDamageSource,
    isMb: effectiveIsMbMainAgent,
    useSharpenFormula,
    enemyInput: input.enemyInput,
    combatVulnerable: input.combatVulnerable,
    combatDirectVulnerable: input.combatDirectVulnerable ?? 0,
    combatAnomalyVulnerable: input.combatAnomalyVulnerable ?? 0,
    combatDmgReduction: input.combatDmgReduction ?? 0,
    combatDirectDmgReduction: input.combatDirectDmgReduction ?? 0,
    combatAnomalyDmgReduction: input.combatAnomalyDmgReduction ?? 0,
    combatGlobalStaggerVulnerable: input.combatGlobalStaggerVulnerable ?? 0,
    combatStaggerVulnerable: input.combatStaggerVulnerable,
    combatStaggerVulnerableOnly: input.combatStaggerVulnerableOnly ?? 0,
    combatSpecial: input.combatSpecial,
    combatPierceDmgBonus: input.combatPierceDmgBonus ?? 0,
    combatImbueDmgBonus: input.combatImbueDmgBonus ?? 0,
    combatFinalDmgBonus: input.combatFinalDmgBonus ?? 0,
    combatSharpenDmgBonus: input.combatSharpenDmgBonus ?? 0,
    staggerPhase,
    curtainVulnerabilityCap: input.curtainVulnerabilityCap ?? null,
    agentLevel: ownerAgentLevel,
    resistanceElement: ownerResistanceElement,
    defensePanel: composeDefensePanel(zonePanels, 'direct'),
  })

  // 异常基础一律攻击力：面板取强度提供者（无则招式持有者）；不跟命破/锋御直伤规则
  const anomalyBasePanel = pickZonePanel(zonePanels, 'baseAtk', zoneRoutingKind)
  const anomalyBaseLevel = useTriggerBase ? triggerAgentLevel : ownerAgentLevel
  const anomalyBaseResistanceElement = input.eventElement && input.eventElement !== '流明'
    ? input.eventElement : useTriggerBase
    ? (input.triggerAgentResistanceElement ??
      input.triggerAgentElement ??
      ownerResistanceElement)
    : ownerResistanceElement
  const triggerParts = computeGeneralAndAnomalyBase({    panel: anomalyBasePanel,
    piercePower: useTriggerBase
      ? (input.triggerPiercePower ?? input.piercePower)
      : input.piercePower,
    baseDamageSource: 'atk',
    isMb: false,
    enemyInput: input.enemyInput,
    combatVulnerable: input.combatVulnerable,
    combatDirectVulnerable: input.combatDirectVulnerable ?? 0,
    combatAnomalyVulnerable: input.combatAnomalyVulnerable ?? 0,
    combatDmgReduction: input.combatDmgReduction ?? 0,
    combatDirectDmgReduction: input.combatDirectDmgReduction ?? 0,
    combatAnomalyDmgReduction: input.combatAnomalyDmgReduction ?? 0,
    combatGlobalStaggerVulnerable: input.combatGlobalStaggerVulnerable ?? 0,
    combatStaggerVulnerable: input.combatStaggerVulnerable,
    combatStaggerVulnerableOnly: input.combatStaggerVulnerableOnly ?? 0,
    combatSpecial: input.combatSpecial,
    combatPierceDmgBonus: input.combatPierceDmgBonus ?? 0,
    staggerPhase,
    curtainVulnerabilityCap: input.curtainVulnerabilityCap ?? null,
    staggerFloor: disorderStaggerFloor,
    agentLevel: anomalyBaseLevel,
    resistanceElement: anomalyBaseResistanceElement,
    // 异常基础防御区：穿透取强度提供者（或持有者），减防/无视取异常类触发者
    defensePanel: composeDefensePanel(zonePanels, zoneRoutingKind),
    resPenSource: pickResPenPanel(
      zonePanels,
      zoneRoutingKind,
      input.anomalyTriggerPanel != null,
    ),
    extraResPen: subKind === 'radiance' ? (input.remielRadianceResPen ?? 0) : 0,
  })
  // 有强度提供者时，展示用基础伤害/通用乘区跟异常基础；直伤仍用 mainParts
  const baseParts = useTriggerBase ? triggerParts : mainParts

  /** 直伤与决算倍率区沿用同一份实际倍率区记录（Spec §3.2 第 2 项）。 */
  const directDmgMultZone = skillMults.sources.direct.zone
  const settlementDmgMultZone = skillMults.settlementDmgMultZone

  /** 直伤/命破/锐化终链增伤区（含弱伤）；异常 general 仍用未扣弱伤的 dmgMultiplier */
  const combatDmgPenalty = input.combatDmgPenalty ?? 0
  const directDmgMultiplier = 1 + clamp((panel.dmgBonus - combatDmgPenalty) / 100, -0.95, 20)
  const directDmgPenaltyFactor =
    mainParts.dmgMultiplier > 0 ? directDmgMultiplier / mainParts.dmgMultiplier : 1

  const combatSharpenCritDmgBonus = input.combatSharpenCritDmgBonus ?? 0
  const sharpenCritDmgRatio = combatSharpenCritDmgBonus / 100
  const sharpenCritZone = computeSharpenCritExpectedZone(panel.critRate, combatSharpenCritDmgBonus)
  const sharpenCritZoneNoCrit = 1
  const sharpenCritZoneFullCrit = computeSharpenCritFullCritZone(
    panel.critRate,
    combatSharpenCritDmgBonus,
  )

  let directDamageFromDirectMult: number
  let settlementDamageExpected: number
  let directDamageExpected: number
  /**
   * 展示用增伤区必须与链上实际使用的增伤区一致：
   * 异常链不扣弱伤（取强度提供者面板的通用增伤区），直伤/命破/锐化链扣弱伤。
   */
  const reportedDmgMultiplier = useTriggerBase ? baseParts.dmgMultiplier : directDmgMultiplier
  const directGeneralMultiplier = mainParts.generalMultiplier * directDmgPenaltyFactor
  let reportedCritMultiplier = mainParts.critMultiplier
  let reportedPierceDmg = mainParts.pierceDmgMultiplier

  if (useSharpenFormula) {
    reportedCritMultiplier = sharpenCritZone
    reportedPierceDmg = 1
    const sharpenBaseChain =
      directGeneralMultiplier *
      Math.max(0, mainParts.directVulnerableMultiplier) *
      sharpenCritZone *
      Math.max(0, mainParts.specialMultiplier) *
      Math.max(0, mainParts.imbueDmgMultiplier) *
      Math.max(0, mainParts.sharpenDmgMultiplier)
    directDamageFromDirectMult = sharpenBaseChain * directDmgMultZone
    settlementDamageExpected = 0
    directDamageExpected = directDamageFromDirectMult
  } else {
    const directBaseChain =
      directGeneralMultiplier *
      Math.max(0, mainParts.directVulnerableMultiplier) *
      mainParts.critMultiplier *
      Math.max(0, mainParts.specialMultiplier) *
      Math.max(0, mainParts.imbueDmgMultiplier) *
      Math.max(0, mainParts.pierceDmgMultiplier)
    directDamageFromDirectMult = directBaseChain * directDmgMultZone
    settlementDamageExpected = directBaseChain * settlementDmgMultZone
    directDamageExpected = directDamageFromDirectMult + settlementDamageExpected
  }

  /**
   * 最终伤害区：**全局最后一道乘区**（直伤 / 属性异常 / 异放 / 紊乱 / 乱流 / 耀变都乘）。
   * 在各子类结果之外统一收口，避免与子类自己的乘区重复相乘。
   */
  const finalDmgMultiplier = Math.max(0, mainParts.finalDmgMultiplier)
  const withFinalDmg = (value: number) => value * finalDmgMultiplier
  directDamageFromDirectMult = withFinalDmg(directDamageFromDirectMult)
  settlementDamageExpected = withFinalDmg(settlementDamageExpected)
  directDamageExpected = withFinalDmg(directDamageExpected)

  // 异常乘区：全部异常子类（属性异常/异放/耀变/紊乱/乱流）的类型增伤、倍率与异常暴击均取异常类触发者（bonusPanel）；基础期望取异常强度提供者
  // 各子类**只吃自己的**暴击字段（不再蹭 anomalyCrit*），公式见 `src/zones/anomalyZones.ts`

  const remielSelf = subKind === 'radiance' ? (input.remielSelfRadianceCalc ?? null) : null

  const remielSelfRadianceActive = Boolean(remielSelf)
  /** 展示用：异常路径（含耀变本人）用非直伤易伤区，否则用直伤易伤区 */
  const pathVulnerableMultiplier = remielSelfRadianceActive
    ? mainParts.anomalyVulnerableMultiplier
    : useTriggerBase
      ? baseParts.anomalyVulnerableMultiplier
      : mainParts.directVulnerableMultiplier

  let remielSelfDefenseMultiplier = 1
  let remielSelfResistanceMultiplier = 1
  let remielSelfAnomalyBase: number | undefined
  let remielSelfSpecialLevelZone: number | undefined
  let remielSelfStandardLevelZone: number | undefined
  let remielSelfInCombatAtk: number | undefined
  let remielSelfInCombatMasteryZone: number | undefined
  let remielSelfMutationZone: number | undefined

  let anomalyBaseExpected = triggerParts.anomalyBaseExpected
  const remielSelfResistanceElement = input.eventElement
    ? anomalyBaseResistanceElement : remielSelf?.resistanceElement
  if (remielSelf) {
    remielSelfAnomalyBase = computeRemielSelfAnomalyBase(remielSelf)
    anomalyBaseExpected = remielSelfAnomalyBase
    remielSelfSpecialLevelZone = computeRemielSelfRadianceSpecialLevelZone(remielSelf.agentLevel)
    remielSelfStandardLevelZone = computeRemielSelfRadianceStandardLevelZone(remielSelf.agentLevel)
    remielSelfInCombatAtk = remielSelf.inCombatAtk
    remielSelfInCombatMasteryZone = remielSelf.inCombatMastery / 100
    remielSelfMutationZone = remielSelf.mutationZone
    // 本人耀变的三处替换：基础 / 防御 / 抗性（Spec §2.5 第 4 项）——在这里如实报告，不重算公式

    const defenseParts = computeDefenseZone({
      defensePanel: {
        penRate: remielSelf.penRate,
        pen: remielSelf.pen,
        ignoreDefense: triggerAgentPanel.ignoreDefense,
        reduceDefense: triggerAgentPanel.reduceDefense,
      },
      isMb: remielSelf.isMb,
      enemyDefense: input.enemyInput.defense,
    })
    remielSelfDefenseMultiplier = defenseParts.defenseMultiplier

    const enemyRes = remielSelfResistanceElement
      ? resolveEnemyResistanceForElement(
          normalizeDamageEnemyInput(input.enemyInput),
          remielSelfResistanceElement,
        )
      : 0
    remielSelfResistanceMultiplier =
      1 -
      enemyRes +
      clamp((remielSelf.resPen + remielSelf.radianceResPen) / 100, -2, 2)
  }
  // 异常类乘区原语在 `src/zones/anomalyZones.ts`；这里只负责选面板、定顺序与取整。
  const attributeAnomaly = computeAttributeAnomalyZones({
    panel: bonusPanel,
    correctionFactor: zoneSkillFactor('attributeAnomaly'),
    anomalyBaseExpected,
  })

  // 异放：基础用触发面板；增伤只吃异放增伤自身字段（不再叠加属性异常增伤）；
  // 暴击只吃异放暴击字段
  const anomalyRelease = computeAnomalyReleaseZones({
    panel: bonusPanel,
    multZone: skillMults.sources.anomalyRelease.zone,
    anomalyBaseExpected,
  })

  const effectiveDuration = effectiveAnomalyDuration(
    (useTriggerBase ? triggerPanel : panel).anomalyDuration || bonusPanel.anomalyDuration,
    durationElement,
  )

  // 普通紊乱只做原乘法：附加段改为独立事件，不再在此做基础加法项
  const disorder = computeDisorderZones({
    panel: bonusPanel,
    multPanel,
    correctionFactor: zoneSkillFactor('disorder'),
    effectiveDuration,
    zoneMultOverride: input.disorderZoneMultOverride,
    zoneMultFactorOverride: input.disorderZoneMultFactorOverride,
    anomalyBaseExpected: triggerParts.anomalyBaseExpected,
  })

  // 乱流增伤只吃乱流增伤自身字段（不再叠加属性异常增伤）；**只吃自己的**暴击（不再蹭异常暴击）
  const turbulence = computeTurbulenceZones({
    panel: bonusPanel,
    multPanel,
    correctionFactor: zoneSkillFactor('turbulence'),
    effectiveDuration,
    zoneMultOverride: input.turbulenceZoneMultOverride,
    zoneMultFactorOverride: input.turbulenceZoneMultFactorOverride,
    anomalyBaseExpected,
  })

  // 耀变增伤只吃耀变增伤自身字段（取异常类触发者面板，含队友赋予的耀变增伤）；
  // 不再叠加属性异常增伤
  const selfRadianceChain: SelfRadianceChain | null = remielSelfRadianceActive
    ? {
        defenseMultiplier: remielSelfDefenseMultiplier,
        resistanceMultiplier: remielSelfResistanceMultiplier,
        anomalyVulnerableMultiplier: mainParts.anomalyVulnerableMultiplier,
        staggerMultiplier: mainParts.staggerMultiplier,
        specialMultiplier: mainParts.specialMultiplier,
      }
    : null
  const radiance = computeRadianceZones({
    panel: bonusPanel,
    correctionFactor: zoneSkillFactor('radiance'),
    anomalyBaseExpected,
    selfRadianceChain,
  })

  /**
   * 附加伤害段（Spec §3.1—§3.2）：基值取本事件异常类触发者的局内精通，
   * 乘整份异常公共乘区（精通区来自异常强度提供者），再按紊乱增伤与紊乱暴击出三档。
   */
  const additionalDamageSegment = (() => {
    if (!isAdditionalDamageEvent) return null
    const fixedPercent = input.additionalDamageMultOverride
    if (fixedPercent == null || !Number.isFinite(Number(fixedPercent))) return null
    const additionalDamageBase = Math.round(
      triggerAgentPanel.mastery * (Math.max(0, Number(fixedPercent)) / 100) * correctionFactor,
    )
    return {
      base: additionalDamageBase,
      ...computeAdditionalDamageZones({
        panel: bonusPanel,
        baseDamage: additionalDamageBase,
        anomalyCommonFactor: triggerParts.anomalyCommonFactor,
      }),
    }
  })()

  const mutationMult = resolveMutationMultiplier(input.mutationZone)
  const applyMutation = (value: number) =>
    applyMutationZone(value, {
      mutationMultiplier: mutationMult,
      selfRadianceActive: remielSelfRadianceActive,
    })

  if (reportUse) {
    const anomalyEvent = !isDirectSkillType(eventKind)
    const selfEvent = eventKind === 'radiance' && remielSelf != null
    const critMode = input.eventCritMode ?? 'expected'
    const markCombat = (inputKey: DamageInputUsage['inputKey'], field: DamageInputUsage['field'], resultKey: keyof DamageCalcResult) => {
      reportUse({ inputKey, field, resultKey, usedZones: [] })
    }
    if (!selfEvent) {
      const basePanel = anomalyEvent ? anomalyBasePanel : panel
      if (anomalyEvent) {
        if (!isAdditionalDamageEvent) {
          markUse(basePanel, 'atk', 'anomalyBaseExpected', ['baseAtk'])
        }
        markUse(basePanel, 'mastery', 'masteryZone', ['mastery'])
      } else if (mainParts.usedBaseSource === 'pierce') {
        markUse(panel, 'hp', 'baseDamage', ['baseAtk'])
        markUse(panel, 'atk', 'baseDamage', ['baseAtk'])
        markCombat('piercePower', 'pierce', 'baseDamage')
        markCombat('combatPierceDmgBonus', 'pierceDmgBonus', 'pierceDmgMultiplier')
      } else markUse(panel, mainParts.usedBaseSource, 'baseDamage', ['baseAtk'])
      markUse(basePanel, 'dmgBonus', 'dmgMultiplier', ['dmgBonus'])
      const defenseKind = anomalyEvent ? zoneRoutingKind : 'direct'
      if (anomalyEvent || !effectiveIsMbMainAgent) {
        const penPanel = pickZonePanel(zonePanels, 'penRate', defenseKind)
        markUse(penPanel, 'penRate', 'defenseFactor', ['penRate'])
        markUse(penPanel, 'pen', 'effectiveDefense', ['pen'])
        markUse(zonePanels.anomalyTrigger, 'ignoreDefense', 'defenseFactor', ['reduceDefense'])
        markUse(zonePanels.anomalyTrigger, 'reduceDefense', 'defenseFactor', ['reduceDefense'])
      }
      markUse(anomalyEvent ? pickResPenPanel(zonePanels, zoneRoutingKind, input.anomalyTriggerPanel != null) : panel,
        'resPen', 'resistanceMultiplier', ['resPen'])
    } else {
      for (const field of ['inCombatAtk', 'inCombatMastery', 'mutationZone', 'penRate', 'pen', 'resPen', 'radianceResPen'] as const) {
        reportUse({ inputKey: 'remielSelfRadianceCalc', field,
          resultKey: field === 'inCombatAtk' || field === 'inCombatMastery' || field === 'mutationZone'
            ? 'anomalyBaseExpected' : field === 'resPen' || field === 'radianceResPen' ? 'resistanceMultiplier' : 'defenseFactor',
          usedZones: field === 'inCombatAtk' ? ['baseAtk'] : field === 'inCombatMastery' ? ['mastery']
            : field === 'penRate' ? ['penRate'] : field === 'pen' ? ['pen'] : field === 'mutationZone' ? [] : ['resPen'],
        })
      }
      markUse(triggerAgentPanel, 'ignoreDefense', 'defenseFactor', ['reduceDefense'])
      markUse(triggerAgentPanel, 'reduceDefense', 'defenseFactor', ['reduceDefense'])
    }
    markCombat('combatVulnerable', 'vulnerable', 'vulnerableMultiplier')
    markCombat('combatDmgReduction', 'dmgReduction', 'vulnerableMultiplier')
    markCombat(anomalyEvent ? 'combatAnomalyVulnerable' : 'combatDirectVulnerable',
      anomalyEvent ? 'anomalyVulnerable' : 'directVulnerable', 'vulnerableMultiplier')
    markCombat(anomalyEvent ? 'combatAnomalyDmgReduction' : 'combatDirectDmgReduction',
      anomalyEvent ? 'anomalyDmgReduction' : 'directDmgReduction', 'vulnerableMultiplier')
    markCombat('combatGlobalStaggerVulnerable', 'globalStaggerVulnerable', 'staggerMultiplier')
    if (staggerPhase === 'stagger' || input.curtainVulnerabilityCap != null) {
      markCombat('combatStaggerVulnerable', 'staggerVulnerable', 'staggerMultiplier')
      markCombat('combatStaggerVulnerableOnly', 'staggerVulnerableOnly', 'staggerMultiplier')
    }
    // 紊乱失衡易伤下限：只有紊乱事件真正把它抬进失衡易伤区
    if (disorderStaggerFloor != null) {
      markCombat('combatDisorderStaggerFloor', 'disorderStaggerFloor', 'staggerMultiplier')
    }
    markCombat('combatSpecial', 'special', 'specialMultiplier')
    markCombat('combatFinalDmgBonus', 'finalDmgBonus', 'finalDmgMultiplier')
    if (!anomalyEvent) {
      markCombat('combatDmgPenalty', 'dmgPenalty', 'dmgMultiplier')
      if (useSharpenFormula) {
        markCombat('combatSharpenDmgBonus', 'sharpenDmgBonus', 'sharpenDmgMultiplier')
        if (critMode !== 'noCrit') {
          markUse(panel, 'critRate', 'sharpenCritZone', ['dmgBonus'])
          markCombat('combatSharpenCritDmgBonus', 'sharpenCritDmgBonus', 'sharpenCritZone')
        }
      } else {
        if (critMode === 'expected') markUse(panel, 'critRate', 'critMultiplier', ['dmgBonus'])
        if (critMode !== 'noCrit') markUse(panel, 'critDmg', 'critMultiplier', ['dmgBonus'])
      }
      markCombat('combatImbueDmgBonus', 'imbueDmgBonus', 'imbueDmgMultiplier')
      if (skillMults.sources?.direct.usesPanelBase) markUse(panel, 'directDmgMult', 'directDmgMultZone', ['anomalyTypeBonus'])
      if (!useSharpenFormula && skillMults.sources?.settlement.usesPanelBase) markUse(panel, 'settlementDmgMult', 'settlementDmgMultZone', ['anomalyTypeBonus'])
      markUse(panel, 'directDmgMultFactor', 'directDmgMultZone', ['anomalyTypeBonus'])
    } else {
      // 五个子类各报自己的增伤字段：属性异常只报 attributeAnomalyDmgBonus，
      // 异放/乱流/耀变不得把属性异常增伤报成本事件采用的字段
      const prefix =
        eventKind === 'attributeAnomaly'
          ? 'attributeAnomaly'
          : isAdditionalDamageEvent
            ? 'disorder'
            : eventKind
      const bonusResult = `${prefix}DmgBonusZone` as keyof DamageCalcResult
      const critResult = `${prefix}CritZone` as keyof DamageCalcResult
      markUse(bonusPanel, `${prefix}DmgBonus` as keyof PanelStats, bonusResult, ['anomalyTypeBonus'])
      if (critMode === 'expected') markUse(bonusPanel, `${prefix}CritRate` as keyof PanelStats, critResult, ['anomalyCrit'])
      if (critMode !== 'noCrit') markUse(bonusPanel, `${prefix}CritDmg` as keyof PanelStats, critResult, ['anomalyCrit'])
      if (isAdditionalDamageEvent) {
        markUse(triggerAgentPanel, 'mastery', 'additionalDamageBase', ['mastery'])
      }
      if (eventKind === 'attributeAnomaly') {
        markUse(bonusPanel, 'attributeAnomalyMult', 'attributeAnomalyMultZone', ['anomalyTypeBonus'])
        markUse(bonusPanel, 'attributeAnomalyMultFactor', 'attributeAnomalyMultZone', ['anomalyTypeBonus'])
      } else if (eventKind === 'anomalyRelease') {
        if (skillMults.sources?.anomalyRelease.usesPanelBase) markUse(bonusPanel, 'anomalyReleaseMult', 'anomalyReleaseMultZone', ['anomalyTypeBonus'])
        markUse(bonusPanel, 'anomalyReleaseMultFactor', 'anomalyReleaseMultZone', ['anomalyTypeBonus'])
      } else if (eventKind === 'disorder' || eventKind === 'turbulence') {
        const overridden = eventKind === 'disorder' ? input.disorderZoneMultOverride != null : input.turbulenceZoneMultOverride != null
        if (!overridden) {
          if (eventKind !== 'disorder' || skillMults.sources?.disorderFromPanel) {
            markUse(multPanel, `${prefix}BaseMult` as keyof PanelStats, `${prefix}BaseMultRatio` as keyof DamageCalcResult, ['anomalyTypeBonus'])
          }
          markUse(multPanel, `${prefix}CompMult` as keyof PanelStats, `${prefix}CompMultRatio` as keyof DamageCalcResult, ['anomalyTypeBonus'])
          const durationPanel = (useTriggerBase ? triggerPanel : panel).anomalyDuration ? (useTriggerBase ? triggerPanel : panel) : bonusPanel
          markUse(durationPanel, 'anomalyDuration', 'effectiveAnomalyDuration', ['anomalyTypeBonus'])
        }
        markUse(multPanel, `${prefix}BaseMultFactor` as keyof PanelStats, `${prefix}MultFactor` as keyof DamageCalcResult, ['anomalyTypeBonus'])
      } else if (eventKind === 'radiance') {
        for (const field of ['radianceMult', 'radianceMultFactor'] as const) markUse(bonusPanel, field, 'radianceMultZone', ['anomalyTypeBonus'])
        if (selfEvent) for (const field of ['specialMult', 'specialMultFactor'] as const) markUse(bonusPanel, field, 'specialMultZone', ['anomalyTypeBonus'])
        else reportUse({ inputKey: 'remielRadianceResPen', field: 'radianceResPen', resultKey: 'resistanceMultiplier', usedZones: ['resPen'] })
      }
      if (!selfEvent) for (const field of ['mutationCoeff', 'mutationCoeffFactor'] as const) {
        reportUse({ inputKey: 'mutationZone', field, resultKey: 'mutationZone', usedZones: [] })
      }
    }
  }

  const customZoneFactors = input.customZoneFactors ?? []
  const customZoneProduct = customZoneFactors.reduce((product, factor) => product * factor.value, 1)
  const damageValues = {
    directDamageFromDirectMult,
    settlementDamageExpected,
    directDamageExpected,
    attributeAnomalyExpected: withFinalDmg(applyMutation(attributeAnomaly.expected)),
    attributeAnomalyExpectedNoCrit: withFinalDmg(applyMutation(attributeAnomaly.expectedNoCrit)),
    attributeAnomalyExpectedFullCrit: withFinalDmg(applyMutation(attributeAnomaly.expectedFullCrit)),
    anomalyReleaseExpected: withFinalDmg(applyMutation(anomalyRelease.expected)),
    anomalyReleaseExpectedNoCrit: withFinalDmg(applyMutation(anomalyRelease.expectedNoCrit)),
    anomalyReleaseExpectedFullCrit: withFinalDmg(applyMutation(anomalyRelease.expectedFullCrit)),
    disorderExpected: withFinalDmg(applyMutation(disorder.expected)),
    disorderExpectedNoCrit: withFinalDmg(applyMutation(disorder.expectedNoCrit)),
    disorderExpectedFullCrit: withFinalDmg(applyMutation(disorder.expectedFullCrit)),
    turbulenceExpected: withFinalDmg(applyMutation(turbulence.expected)),
    turbulenceExpectedNoCrit: withFinalDmg(applyMutation(turbulence.expectedNoCrit)),
    turbulenceExpectedFullCrit: withFinalDmg(applyMutation(turbulence.expectedFullCrit)),
    radianceExpected: withFinalDmg(applyMutation(radiance.expected)),
    radianceExpectedNoCrit: withFinalDmg(applyMutation(radiance.expectedNoCrit)),
    radianceExpectedFullCrit: withFinalDmg(applyMutation(radiance.expectedFullCrit)),
  }
  const damageKeys = Object.keys(damageValues) as Array<keyof typeof damageValues>
  for (const key of damageKeys) {
    damageValues[key] = round(damageValues[key] * customZoneProduct, 0)
  }
  /**
   * 附加伤害段与主段分开取整：不参与主段倍率区（Spec §3.2）。
   * 异化、最终伤害与自定义乘区在此收口，链上开关与额外乘区在下面统一结算；
   * 三档都先保留未取整值，等全部适用因素乘完再按击舍入一次。
   */
  const additionalDamageValues = additionalDamageSegment
    ? {
        additionalDamageExpected:
          withFinalDmg(applyMutation(additionalDamageSegment.expected)) * customZoneProduct,
        additionalDamageExpectedNoCrit:
          withFinalDmg(applyMutation(additionalDamageSegment.expectedNoCrit)) * customZoneProduct,
        additionalDamageExpectedFullCrit:
          withFinalDmg(applyMutation(additionalDamageSegment.expectedFullCrit)) * customZoneProduct,
      }
    : {}
  const additionalDamageKeys = [
    'additionalDamageExpected',
    'additionalDamageExpectedNoCrit',
    'additionalDamageExpectedFullCrit',
  ] as const

  const result: DamageCalcResult = {
    ...damageValues,
    ...additionalDamageValues,
    baseDamage: round(baseParts.baseDamage, 2),
    baseDamageSource: baseParts.usedBaseSource,
    dmgMultiplier: round(reportedDmgMultiplier, 4),
    critRateRatio: round(
      useSharpenFormula ? clamp(panel.critRate / 100, 0, 2) : mainParts.critRateRatio,
      4,
    ),
    critDmgRatio: round(mainParts.critDmgRatio, 4),
    critMultiplier: round(reportedCritMultiplier, 4),
    penRateRatio: round(baseParts.penRateRatio, 4),
    ignoreDefenseRatio: round(baseParts.ignoreDefenseRatio, 4),
    reduceDefenseRatio: round(baseParts.reduceDefenseRatio, 4),
    defenseFactor: round(baseParts.defenseFactor, 4),
    enemyResistance: baseParts.enemyRes,
    effectiveDefense: round(baseParts.effectiveDefense, 2),
    defenseMultiplier: round(baseParts.defenseMultiplier, 4),
    resistanceMultiplier: round(baseParts.resistanceMultiplier, 4),
    vulnerableMultiplier: round(pathVulnerableMultiplier, 4),
    directVulnerableMultiplier: round(mainParts.directVulnerableMultiplier, 4),
    anomalyVulnerableMultiplier: round(triggerParts.anomalyVulnerableMultiplier, 4),
    staggerMultiplier: round(
      (useTriggerBase ? triggerParts : mainParts).staggerMultiplier,
      4,
    ),
    staggerZoneKind: input.curtainVulnerabilityCap != null ? 'curtain' : undefined,
    staggerZoneCap: input.curtainVulnerabilityCap ?? undefined,
    specialMultiplier: round(mainParts.specialMultiplier, 4),
    pierceDmgMultiplier: round(reportedPierceDmg, 4),
    imbueDmgMultiplier: round(mainParts.imbueDmgMultiplier, 4),
    finalDmgMultiplier: round(mainParts.finalDmgMultiplier, 4),
    sharpenDmgMultiplier: round(mainParts.sharpenDmgMultiplier, 4),
    useSharpenFormula,
    sharpenCritDmgRatio: round(sharpenCritDmgRatio, 4),
    sharpenCritZone: round(sharpenCritZone, 4),
    sharpenCritZoneNoCrit: round(sharpenCritZoneNoCrit, 4),
    sharpenCritZoneFullCrit: round(sharpenCritZoneFullCrit, 4),
    generalMultiplier: round(
      useTriggerBase ? triggerParts.generalMultiplier : directGeneralMultiplier,
      2,
    ),
    directDmgMultZone: round(directDmgMultZone, 4),
    ...(reportUse ? { skillMultiplierSources: skillMults.sources } : {}),
    ...(input.skillMultiplierSource ? {
      skillMultiplierEvaluation: {
        source: input.skillMultiplierSource,
        ...(input.disorderZoneMultOverride != null
          ? { fixedFinalPercent: input.disorderZoneMultOverride }
          : input.turbulenceZoneMultOverride != null
            ? { fixedFinalPercent: input.turbulenceZoneMultOverride }
            : {}),
      },
    } : {}),
    skillMultiplierCorrectionPercent: round(
      input.skillMultiplierCorrectionPercent ?? 100,
      4,
    ),
    skillMultiplierCorrectionRatio: correctionFactor,
    settlementDmgMultZone: round(useSharpenFormula ? 0 : settlementDmgMultZone, 4),
    masteryZone: round(triggerParts.masteryZone, 4),
    levelZone: round(triggerParts.levelZone, 4),
    levelZoneAgentLevel: anomalyBaseLevel,
    attributeAnomalyDmgBonusZone: round(attributeAnomaly.dmgBonusZone, 4),
    attributeAnomalyMultZone: round(attributeAnomaly.multZone, 4),
    attributeAnomalyCritRateRatio: round(attributeAnomaly.critRateRatio, 4),
    attributeAnomalyCritDmgRatio: round(attributeAnomaly.critDmgRatio, 4),
    attributeAnomalyCritZone: round(attributeAnomaly.critZone, 4),
    attributeAnomalyFullCritZone: round(attributeAnomaly.fullCritZone, 4),
    turbulenceCritZone: round(turbulence.critZone, 4),
    turbulenceFullCritZone: round(turbulence.fullCritZone, 4),
    anomalyBaseExpected: round(anomalyBaseExpected, 0),
    remielSelfRadianceActive,
    remielSelfAnomalyBase: remielSelfAnomalyBase
      ? round(remielSelfAnomalyBase, 0)
      : undefined,
    remielSelfSpecialLevelZone: remielSelfSpecialLevelZone
      ? round(remielSelfSpecialLevelZone, 4)
      : undefined,
    remielSelfStandardLevelZone: remielSelfStandardLevelZone
      ? round(remielSelfStandardLevelZone, 4)
      : undefined,
    remielSelfInCombatAtk:
      remielSelfInCombatAtk != null ? round(remielSelfInCombatAtk, 4) : undefined,
    remielSelfInCombatMasteryZone: remielSelfInCombatMasteryZone
      ? round(remielSelfInCombatMasteryZone, 4)
      : undefined,
    remielSelfMutationZone: remielSelfMutationZone
      ? round(remielSelfMutationZone, 4)
      : undefined,
    remielSelfResistanceElement: remielSelfResistanceElement ?? undefined,
    remielSelfDefenseMultiplier: remielSelfRadianceActive
      ? round(remielSelfDefenseMultiplier, 4)
      : undefined,
    remielSelfResistanceMultiplier: remielSelfRadianceActive
      ? round(remielSelfResistanceMultiplier, 4)
      : undefined,
    anomalyReleaseDmgBonusZone: round(anomalyRelease.dmgBonusZone, 4),
    anomalyReleaseMultZone: round(anomalyRelease.multZone, 4),
    anomalyReleaseCritZone: round(anomalyRelease.critZone, 4),
    anomalyReleaseCritRateRatio: round(anomalyRelease.critRateRatio, 4),
    anomalyReleaseCritDmgRatio: round(anomalyRelease.critDmgRatio, 4),
    anomalyReleaseFullCritZone: round(anomalyRelease.fullCritZone, 4),
    effectiveAnomalyDuration: round(effectiveDuration, 4),
    disorderBaseMultRatio: round(disorder.baseMultRatio, 4),
    disorderCompMultRatio: round(disorder.compMultRatio, 4),
    disorderMultFactor: round(disorder.multFactor, 4),
    ...(additionalDamageSegment ? { additionalDamageBase: additionalDamageSegment.base } : {}),
    disorderZone: round(disorder.zone, 4),
    disorderUsesFinalMultiplierZone: input.disorderZoneMultOverride != null,
    disorderDmgBonusZone: round(disorder.dmgBonusZone, 4),
    disorderCritZone: round(disorder.critZone, 4),
    disorderFullCritZone: round(disorder.fullCritZone, 4),
    turbulenceBaseMultRatio: round(turbulence.baseMultRatio, 4),
    turbulenceCompMultRatio: round(turbulence.compMultRatio, 4),
    turbulenceMultFactor: round(turbulence.multFactor, 4),
    turbulenceZone: round(turbulence.zone, 4),
    turbulenceUsesFinalMultiplierZone: input.turbulenceZoneMultOverride != null,
    turbulenceDmgBonusZone: round(turbulence.dmgBonusZone, 4),
    turbulenceUsesAnomalyCrit: false,
    hasPolarDisorder,
    radianceDmgBonusZone: round(radiance.dmgBonusZone, 4),
    radianceMultZone: round(radiance.multZone, 4),
    specialMultZone: round(radiance.specialMultZone, 4),
    mutationZone: round(mutationMult, 4),
    radianceCritZone: round(radiance.critZone, 4),
    radianceFullCritZone: round(radiance.fullCritZone, 4),
  }
  const zones = buildZoneResults(result)
  for (const factor of customZoneFactors) {
    zones[factor.key] = {
      key: factor.key,
      label: factor.label,
      order: factor.order,
      group: 'custom',
      value: factor.value,
      ...(factor.scaledPercentInputs ? { scaledPercentInputs: factor.scaledPercentInputs } : {}),
    }
  }
  const chainId = input.chainId ?? resolveDamageChainId({
    damageKind: input.eventDamageType ?? (useTriggerBase ? subKind : 'normal'),
    isSelfRadiance: remielSelfRadianceActive,
  })
  const usesDirectDamageStages = chainId === 'direct' || chainId === 'sharpen' || chainId === 'pierce'
  const stageValues: Record<string, number | undefined> = {}
  // 锐化 / 命破也属直伤体系：阶段值按直伤口径取（各自链路只展示自己有的阶段）
  if (usesDirectDamageStages) {
    Object.assign(stageValues, {
      base: result.baseDamage,
      dmg: directDmgMultiplier,
      defense: result.defenseMultiplier,
      resistance: result.resistanceMultiplier,
      stagger: result.staggerMultiplier,
      vulnerable: result.vulnerableMultiplier,
      crit: reportedCritMultiplier,
      directMult: result.directDmgMultZone,
      settlement: result.settlementDmgMultZone,
      pierce: result.pierceDmgMultiplier,
      imbue: result.imbueDmgMultiplier,
      sharpen: result.sharpenDmgMultiplier,
      finalDmg: result.finalDmgMultiplier,
      special: result.specialMultiplier,
      final: result.directDamageExpected,
    })
  } else if (chainId === 'radiance-self') {
    Object.assign(stageValues, {
      selfAtk: result.remielSelfInCombatAtk,
      selfMastery: result.remielSelfInCombatMasteryZone,
      specialLevel: result.remielSelfSpecialLevelZone,
      mutation: result.remielSelfMutationZone,
      defense: result.remielSelfDefenseMultiplier,
      resistance: result.remielSelfResistanceMultiplier,
      vulnerable: result.anomalyVulnerableMultiplier,
      stagger: result.staggerMultiplier,
      radianceBonus: result.radianceDmgBonusZone,
      radianceMult: result.radianceMultZone,
      crit: result.radianceCritZone,
      special: result.specialMultiplier,
      finalDmg: result.finalDmgMultiplier,
      final: result.radianceExpected,
    })
  } else {
    // 附加伤害段复用紊乱的增伤与暴击口径；mult 固定为 1——固定倍率已计入本段基值，不能再乘一次
    const subtypeZones = subKind === 'attributeAnomaly'
      ? { bonus: result.attributeAnomalyDmgBonusZone, mult: result.attributeAnomalyMultZone, crit: result.attributeAnomalyCritZone, final: result.attributeAnomalyExpected }
      : subKind === 'anomalyRelease'
        ? { bonus: result.anomalyReleaseDmgBonusZone, mult: result.anomalyReleaseMultZone, crit: result.anomalyReleaseCritZone, final: result.anomalyReleaseExpected }
        : subKind === 'disorder'
          ? { bonus: result.disorderDmgBonusZone, mult: result.disorderZone, crit: result.disorderCritZone, final: result.disorderExpected }
          : subKind === 'turbulence'
            ? { bonus: result.turbulenceDmgBonusZone, mult: result.turbulenceZone, crit: result.turbulenceCritZone, final: result.turbulenceExpected }
            : isAdditionalDamageEvent
              ? { bonus: result.disorderDmgBonusZone, mult: 1, crit: result.disorderCritZone, final: result.additionalDamageExpected }
              : { bonus: result.radianceDmgBonusZone, mult: result.radianceMultZone, crit: result.radianceCritZone, final: result.radianceExpected }
    Object.assign(stageValues, {
      base: isAdditionalDamageEvent ? result.additionalDamageBase : triggerParts.baseDamage,
      dmg: triggerParts.dmgMultiplier,
      defense: triggerParts.defenseMultiplier,
      resistance: triggerParts.resistanceMultiplier,
      stagger: triggerParts.staggerMultiplier,
      vulnerable: triggerParts.anomalyVulnerableMultiplier,
      mastery: triggerParts.masteryZone,
      level: triggerParts.levelZone,
      mutation: result.mutationZone,
      dmgBonus: subtypeZones.bonus,
      mult: subtypeZones.mult,
      crit: subtypeZones.crit,
      special: triggerParts.specialMultiplier,
      finalDmg: result.finalDmgMultiplier,
      final: subtypeZones.final,
    })
  }
  // Phase 4f-3：运行时新增阶段按白名单模块求值；新增 multiplier 阶段作为额外因子
  let extraStageFactor = 1
  for (const stage of input.chainStages ?? []) {
    if (typeof stageValues[stage.id] === 'number') continue
    const value = evaluateStageValue(stage, stageValues, {
      panel: panel as unknown as Record<string, number>,
      enemyInput: input.enemyInput as unknown as Record<string, number>,
      customMods: input.combatCustom,
    })
    if (value == null) continue
    stageValues[stage.id] = value
    if (stage.kind === 'multiplier') extraStageFactor *= value
  }
  // 编译成链路阶段的自定义乘区（providers=all）：结果里补 zone 行，展示与末尾因子路径一致
  const sumCustomMods = (keys: unknown): number => {
    if (!Array.isArray(keys)) return 0
    let sum = 0
    for (const key of keys) {
      const value = Number((input.combatCustom ?? {})[key as string])
      if (Number.isFinite(value)) sum += value
    }
    return sum
  }
  for (const stage of input.chainStages ?? []) {
    if (stage.group !== 'scheme') continue
    const value = stageValues[stage.id]
    if (typeof value !== 'number') continue
    const params = (stage.params ?? {}) as Record<string, unknown>
    const scaled = stage.module === 'scaledPercentSum'
    const basePercent = scaled || stage.module === 'percentSum' ? sumCustomMods(params.statKeys) : 0
    const scalingPercent = scaled ? sumCustomMods(params.scalingStatKeys) : 0
    zones[stage.id] = {
      key: stage.id,
      label: stage.label,
      order: stage.order,
      group: 'custom',
      value,
      ...(scaled
        ? {
            scaledPercentInputs: {
              basePercent,
              scalingPercent,
              unboundedFactor: 1 + (basePercent / 100) * (1 + scalingPercent / 100),
            },
          }
        : {}),
    }
  }

  // Phase 4f-2：阶段的启用/禁用与 `params.adjustment` 反映到结算
  let stageAdjustment = extraStageFactor
  for (const stageId of input.chainDisabledStageIds ?? []) {
    const value = stageValues[stageId]
    if (typeof value === 'number' && Number.isFinite(value) && value !== 0) {
      stageAdjustment /= value
    }
  }
  for (const ratio of Object.values(input.chainStageAdjustments ?? {})) {
    if (Number.isFinite(ratio) && ratio >= 0) stageAdjustment *= ratio
  }
  if (stageAdjustment !== 1) {
    for (const key of damageKeys) {
      result[key] = round(result[key] * stageAdjustment, 0)
    }
    if (usesDirectDamageStages) stageValues.final = result.directDamageExpected
    else if (chainId === 'radiance-self') stageValues.final = result.radianceExpected
    else if (subKind === 'attributeAnomaly') stageValues.final = result.attributeAnomalyExpected
    else if (subKind === 'anomalyRelease') stageValues.final = result.anomalyReleaseExpected
    else if (subKind === 'disorder') stageValues.final = result.disorderExpected
    else if (subKind === 'turbulence') stageValues.final = result.turbulenceExpected
    else if (isAdditionalDamageEvent) stageValues.final = result.additionalDamageExpected
    else stageValues.final = result.radianceExpected
  }
  /**
   * 附加段同样吃链路开关、链路调整与额外乘区（含仅经 extraStageFactor 生效的自定义乘区），
   * 在所有适用因素之后按击舍入一次；主段保持既有取整写法，不并入本段。
   */
  for (const key of additionalDamageKeys) {
    const value = result[key]
    if (typeof value === 'number') result[key] = round(value * stageAdjustment, 0)
  }
  if (additionalDamageSegment && typeof result.additionalDamageExpected === 'number') {
    stageValues.final = result.additionalDamageExpected
  }
  const stageTrace = buildStageTrace(chainId, stageValues, input.chainStages)
  const pipeline =
    disorderStaggerFloor == null
      ? stageTrace
      : {
          ...stageTrace,
          staggerFloor: disorderStaggerFloor,
          staggerBase: round((useTriggerBase ? triggerParts : mainParts).staggerMultiplierRaw, 4),
          ...(input.combatDisorderStaggerFloorProviders?.length
            ? { staggerFloorProviders: input.combatDisorderStaggerFloorProviders }
            : {}),
        }
  return { ...result, zones, zoneSchemeVersion: 1, pipeline }
}
