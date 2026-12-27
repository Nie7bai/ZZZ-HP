import type {
  BuffApplySituation,
  BuffApplyTarget,
  BuffDamageType,
  BuffEffect,
  BuffEffectConvert,
  BuffEffectKind,
  BuffScope,
  BuffStatKey,
  BuffSkillTarget,
  CustomBuffStatKey,
} from '@/types/calculator'
import type { AffixLibraryEntryTarget } from '@/utils/affixLibrary'

export const EFFECT_SPEC_VERSION = 1 as const

/** 效果执行阶段。用户侧不再出现 stat/panel/gain 三族。 */
export type EffectStage = 'external' | 'combatPreConvert' | 'convert' | 'damageZone'

export type EffectOperation = 'add' | 'percentOfBase' | 'multiplyFactor' | 'convert'

/**
 * 稳定 stat 键。运行期禁止再压成无命名空间的裸增量袋。
 * 同一 BuffStatKey 可以出现在不同 stage / sourceFamily，互不覆盖。
 * 乘区定义登记的增益键以 `custom:<key>` 形式进来。
 */
export type EffectStatKey = BuffStatKey | CustomBuffStatKey

export type EffectSourceFamily = 'buff' | 'affix-stat' | 'affix-panel' | 'affix-gain'

export type EffectBeneficiary = BuffApplyTarget | { slot: number }

export interface EffectConditions {
  singleGroup?: string
  singleTeammateOnly?: boolean
  applySituation?: BuffApplySituation
  /** BuffEffect 的伤害类型条件（第二级；空 = 全部） */
  damageTypes?: BuffDamageType[]
  /** @deprecated 词条库仍用 general/skill；BuffEffect 不再写 scope */
  scope?: BuffScope[]
  /** 招式条件目标（Spec §2.4）：与 BuffEffect 顶层同形，兼容期可含旧档目标 */
  skillTargets?: BuffSkillTarget[]
  /** 招式目标待补（Spec §2.2）：优先于残留目标 */
  skillTargetsPendingReview?: true
  pendingCustomSkillRefs?: BuffEffect['pendingCustomSkillRefs']
  elementFilter?: 'all' | string[]
  applyProfession?: string | null
  teammateProfessions?: string[]
  teamProfession?: string | null
  teamProfessionValues?: Array<number | null> | null
  teamProfessionMinCount?: number | null
}

export type EffectSourcePolicy = 'remiel-self-radiance'

export interface EffectSpec {
  version: typeof EFFECT_SPEC_VERSION
  stat: EffectStatKey
  operation: EffectOperation
  stage: EffectStage
  beneficiary: EffectBeneficiary
  conditions: EffectConditions
  convert?: BuffEffectConvert
  sourcePolicy?: EffectSourcePolicy
}

export interface EffectInstance extends EffectSpec {
  instanceId: string
  sourceKey: string
  sourceFamily: EffectSourceFamily
  /** 叠层或词条档数 */
  quantity: number
  /** 已按 quantity 展开后的施加量（add / percentOfBase 用） */
  magnitude: number
  displayName?: string
  enabledDefault?: boolean
  stackable?: boolean
  maxStacks?: number
  valuePerStack?: number
  defaultStacks?: number
  /** 叠层 / 转模等旧 kind；operation 不表达 stacked */
  buffKind?: BuffEffectKind
  /**
   * 运行期额外 Buff 标记：由卡片构造时写入，构造/克隆/适配往返都要保留。
   * 它只表示"无需选择器启用"（Spec §5.1 第 8 项），不是持久化真值。
   */
  extraGain?: boolean
  sharedApplicationId?: string
  /** 旧 Buff 执行器回退；生产切换后删除 */
  legacyBuffEffect?: BuffEffect
  /** 迁移期回读旧词条 target */
  legacyAffixTarget?: AffixLibraryEntryTarget
}

export function beneficiaryToApplyTarget(
  beneficiary: EffectBeneficiary,
): BuffApplyTarget {
  return typeof beneficiary === 'string' ? beneficiary : 'self'
}

export interface EffectExecutionPlan {
  instances: readonly EffectInstance[]
  byStage: Record<EffectStage, readonly EffectInstance[]>
}

export function emptyStageBuckets(): Record<EffectStage, EffectInstance[]> {
  return {
    external: [],
    combatPreConvert: [],
    convert: [],
    damageZone: [],
  }
}

export function applyTargetToBeneficiary(applyTarget: BuffApplyTarget | undefined): EffectBeneficiary {
  return applyTarget ?? 'self'
}
