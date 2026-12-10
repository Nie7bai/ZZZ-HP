/**
 * 附加伤害独立招式（T38 P4a）发布快照一次性迁移。
 *
 * 依据 Spec v0.4 §4、§5 与 Plan v0.1 的 P4：
 * - 按固定 ID 映射给 7 个主招补出 `<原招式ID>-additional`（名称 `原招式名·精通附加伤害`）
 *   的独立预设施加伤害招式；原主招定义、预设组、方案与词条引用保持原样；
 * - 删除 7 个旧附加伤害效果的正本（`mindscapeBuffs[*].effectBlocks[*].effects`）
 *   与镜像（`mindscapeBuffs[*].effects`），含知更鸟 52% 旧项直接退役；
 * - 卡芙卡失衡易伤下限 `eff-mwxhc9qg-bzunhk` 保持原数值、启用与来源，
 *   仅在 `conditions.damageTypes` 增加 `additionalDamage`（正本与镜像各一份）。
 *
 * 供 P4b 数据库事务复用的离线导出（函数不读环境、不连数据库）：
 * - `ADDITIONAL_DAMAGE_SKILL_MAPPINGS`：冻结的 ID 映射数组，元素形状
 *   `{ sourceSkillId, sourceSkillName, agentId, multiplierPercent, legacyEffectId, legacyEffectValue }`；
 * - `buildAdditionalDamageSkillDefinition(mapping, sourceSkill?)`：新招式定义构造，
 *   返回现行预设合同的完整招式文档（含稳定 `definitionRevision`）；
 * - `convertCharacterMindscapeBuffs(mindscapeBuffs)`：角色影画增益数组转换，返回
 *   `{ mindscapeBuffs, removedEffects, extendedConditions, changed }`；
 * - `inspectAdditionalDamageEffects(owners)`：按「归属 + 影画数组」汇总 7 条旧效果
 *   去向、卡芙卡下限条件与 `before`/`after`/`partial` 状态，两个脚本共用；
 * - `RETIRED_ADDITIONAL_DAMAGE_EFFECTS` / `STAGGER_FLOOR_EFFECT` /
 *   `ADDITIONAL_DAMAGE_AFFECTED_AGENT_IDS`：旧效果、下限条件与受影响角色的唯一定义；
 * - `migrateAdditionalDamageSnapshot(snapshot)`：整份快照迁移，返回
 *   `{ snapshot, report }`（纯函数，不修改入参）。
 *
 * 用法：
 *   node scripts/migrate-additional-damage-snapshot.mjs                          # 预演仓库快照
 *   node scripts/migrate-additional-damage-snapshot.mjs --snapshot <file>        # 预演指定快照
 *   node scripts/migrate-additional-damage-snapshot.mjs --snapshot <file> --write  # 写入指定快照
 *   node scripts/migrate-additional-damage-snapshot.mjs --report <file>          # 另存报告
 *
 * `--write` 必须显式给出 `--snapshot`；缺省只预演、不写文件。写入后立即回读并重跑，
 * 断言第二次转换不再产生任何改动（可重复执行）。
 *
 * 退出码：0 = 成功（含「无需改动」）；1 = 数据不匹配、禁止写入或读写失败。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ADDITIONAL_DAMAGE_LABEL } from '../src/shared/skillDefinition.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_SNAPSHOT = path.join(__dirname, 'data', 'zzz-hp-calculator-buffs.json')

/** 基线招式条数与迁移后条数（Spec §5 / Plan P0）。 */
export const BASELINE_SKILL_COUNT = 1333
export const EXPECTED_SKILL_COUNT = 1340

const ADDITIONAL_DAMAGE_TYPE = 'additionalDamage'
const ADDITIONAL_DAMAGE_SKILL_ID_SUFFIX = '-additional'

/** Spec §5 的 7 个主招 → 新独立段映射；柳的两条主招共用同一个旧效果。 */
export const ADDITIONAL_DAMAGE_SKILL_MAPPINGS = Object.freeze([
  Object.freeze({
    sourceSkillId: 'sk-yanagi-disorder-mv0l7pqa',
    sourceSkillName: '强化特殊技-极性紊乱',
    agentId: 'yanagi',
    multiplierPercent: 3200,
    legacyEffectId: 'eff-mwx3ztmo-p8s8b9',
    legacyEffectValue: 3200,
  }),
  Object.freeze({
    sourceSkillId: 'sk-yanagi-disorder-mv0l80ea',
    sourceSkillName: '终结技-极性紊乱',
    agentId: 'yanagi',
    multiplierPercent: 3200,
    legacyEffectId: 'eff-mwx3ztmo-p8s8b9',
    legacyEffectValue: 3200,
  }),
  Object.freeze({
    sourceSkillId: 'sk-avatar_female_size03_kafka_en-disorder-mwx8u61p',
    sourceSkillName: '掣电',
    agentId: 'avatar_female_size03_kafka_en',
    multiplierPercent: 460,
    legacyEffectId: 'eff-mwx8prna-szhx8q',
    legacyEffectValue: 460,
  }),
  Object.freeze({
    sourceSkillId: 'sk-avatar_female_size03_kafka_en-disorder-mwxao3w5',
    sourceSkillName: '普通攻击：折磨·掣电',
    agentId: 'avatar_female_size03_kafka_en',
    multiplierPercent: 120,
    legacyEffectId: 'eff-mwxa6th0-sojpzv',
    legacyEffectValue: 120,
  }),
  Object.freeze({
    sourceSkillId: 'sk-avatar_female_size03_kafka_en-disorder-mwxant3i',
    sourceSkillName: '普通攻击：失序回响·掣电',
    agentId: 'avatar_female_size03_kafka_en',
    multiplierPercent: 1535,
    legacyEffectId: 'eff-mwxabi1e-p3be7i',
    legacyEffectValue: 1535,
  }),
  Object.freeze({
    sourceSkillId: 'sk-avatar_female_size03_kafka_en-disorder-mwxaoeri',
    sourceSkillName: '强化特殊技：暮夜猎曲·宣叙·掣电',
    agentId: 'avatar_female_size03_kafka_en',
    multiplierPercent: 1120,
    legacyEffectId: 'eff-mwxaho0y-wwwk0t',
    legacyEffectValue: 1120,
  }),
  Object.freeze({
    sourceSkillId: 'sk-avatar_female_size03_kafka_en-disorder-mwxaoqh9',
    sourceSkillName: '终结技：致昨日的挽歌·极性紊乱',
    agentId: 'avatar_female_size03_kafka_en',
    multiplierPercent: 1535,
    legacyEffectId: 'eff-mwxalck0-lnev0e',
    legacyEffectValue: 1535,
  }),
])

/** 知更鸟旧 52% 生命值附加项：随旧机制直接退役，不产生新段。 */
const RETIRED_ROBIN_LEGACY_EFFECT = Object.freeze({
  effectId: 'eff-mwxb3oyd-9jmnwd',
  agentId: 'avatar_female_size02_robin_en',
  value: 52,
})

/** 由映射与知更鸟退役项汇总 7 条旧效果；柳的两条主招共用同一个旧效果。 */
function buildRetiredAdditionalDamageEffects() {
  const byId = new Map()
  const add = ({ effectId, agentId, value, sourceSkillId }) => {
    const existing = byId.get(effectId)
    if (existing) {
      if (sourceSkillId) existing.sourceSkillIds.push(sourceSkillId)
      return
    }
    byId.set(effectId, { effectId, agentId, value, sourceSkillIds: sourceSkillId ? [sourceSkillId] : [] })
  }
  for (const mapping of ADDITIONAL_DAMAGE_SKILL_MAPPINGS) {
    add({
      effectId: mapping.legacyEffectId,
      agentId: mapping.agentId,
      value: mapping.legacyEffectValue,
      sourceSkillId: mapping.sourceSkillId,
    })
  }
  add({ ...RETIRED_ROBIN_LEGACY_EFFECT, sourceSkillId: null })
  return [...byId.values()].map((effect) =>
    Object.freeze({ ...effect, sourceSkillIds: Object.freeze([...effect.sourceSkillIds]) }),
  )
}

/** 本次退役的 7 条旧附加伤害效果：ID、归属角色、期望取值与关联主招。 */
export const RETIRED_ADDITIONAL_DAMAGE_EFFECTS = Object.freeze(buildRetiredAdditionalDamageEffects())

/** 7 个旧效果 ID 的唯一定义（清理与校验共用）。 */
export const LEGACY_ADDITIONAL_DAMAGE_EFFECT_IDS = Object.freeze(
  RETIRED_ADDITIONAL_DAMAGE_EFFECTS.map((effect) => effect.effectId),
)

/** 卡芙卡失衡易伤下限效果：保留原值、启用与来源，只扩类型条件。 */
export const STAGGER_FLOOR_EFFECT = Object.freeze({
  effectId: 'eff-mwxhc9qg-bzunhk',
  agentId: 'avatar_female_size03_kafka_en',
  requiredDamageType: 'disorder',
  addedDamageType: ADDITIONAL_DAMAGE_TYPE,
})
export const STAGGER_FLOOR_EFFECT_ID = STAGGER_FLOOR_EFFECT.effectId

/** 本次迁移唯一触及的三行角色：两行旧效果角色与卡芙卡的失衡下限条件。 */
export const ADDITIONAL_DAMAGE_AFFECTED_AGENT_IDS = Object.freeze([
  ...new Set([
    ...RETIRED_ADDITIONAL_DAMAGE_EFFECTS.map((effect) => effect.agentId),
    STAGGER_FLOOR_EFFECT.agentId,
  ]),
])

const RETIRED_EFFECT_ID_SET = new Set(LEGACY_ADDITIONAL_DAMAGE_EFFECT_IDS)

/** 迁移期数据断言错误；`code` 供调用方区分拒绝原因。 */
export class AdditionalDamageSnapshotError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   */
  constructor(message, code) {
    super(message)
    this.name = 'AdditionalDamageSnapshotError'
    this.code = code
  }
}

/** 键顺序无关的等价比较（用于既有定义/效果正本与镜像对拍）。 */
export function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalize(item)).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

/** 与后端 `skillDefinitionFingerprintInput` 一致的有效定义指纹输入。 */
function additionalDamageDefinitionFingerprintInput(definition) {
  return {
    name: definition.name,
    agentId: definition.agentId,
    damageType: definition.damageType,
    skillTypes: definition.skillTypes,
    element: definition.element,
    baseMult: definition.baseMult,
    settlementMult: definition.settlementMult,
    intrinsicMultipliers: null,
    note: definition.note,
    multiplierMode: definition.multiplierMode,
    multiplierTalentLevelKey: definition.multiplierTalentLevelKey,
    multiplierCorrectionPercent: definition.multiplierCorrectionPercent,
    isPolarDisorder: definition.isPolarDisorder,
    damagePercentage: null,
    damagePercentageGrowth: null,
  }
}

/** 稳定版本号：同一份有效定义始终得到同一 `definitionRevision`（可重复执行）。 */
export function computeAdditionalDamageDefinitionRevision(definition) {
  const digest = createHash('sha256')
    .update(JSON.stringify(additionalDamageDefinitionFingerprintInput(definition)))
    .digest('hex')
  return `skdef-${digest.slice(0, 24)}`
}

export function buildAdditionalDamageSkillId(sourceSkillId, suffix = ADDITIONAL_DAMAGE_SKILL_ID_SUFFIX) {
  return `${sourceSkillId}${suffix}`
}

export function buildAdditionalDamageSkillName(sourceSkillName) {
  return `${sourceSkillName}·${ADDITIONAL_DAMAGE_LABEL}`
}

/**
 * 按现行预设合同构造独立附加伤害招式。
 *
 * 字段全部来自映射的业务值：不继承主招的极性、结算模式、克隆关系、元素、时间
 * 补偿、原倍率修正与技能类别绑定。固定倍率取自映射，独立修正固定 100%。
 *
 * @param {{ sourceSkillId: string, sourceSkillName: string, agentId: string, multiplierPercent: number }} mapping
 * @param {Record<string, any> | null} [sourceSkill] 可选的源招式（给出时校验 id / 名称 / 归属）
 * @returns {Record<string, any>} 完整招式文档（含稳定 `definitionRevision`）
 */
export function buildAdditionalDamageSkillDefinition(mapping, sourceSkill = null) {
  if (!mapping || typeof mapping !== 'object') {
    throw new AdditionalDamageSnapshotError('缺少附加伤害映射', 'MAPPING_INVALID')
  }
  if (sourceSkill) {
    if (String(sourceSkill.id ?? '') !== mapping.sourceSkillId) {
      throw new AdditionalDamageSnapshotError(`源招式 ID 不符：${sourceSkill.id}`, 'SOURCE_SKILL_MISMATCH')
    }
    if (String(sourceSkill.name ?? '') !== mapping.sourceSkillName) {
      throw new AdditionalDamageSnapshotError(
        `源招式名称不符：${mapping.sourceSkillId} 期望「${mapping.sourceSkillName}」，实际「${sourceSkill.name}」`,
        'SOURCE_SKILL_MISMATCH',
      )
    }
    if (String(sourceSkill.agentId ?? '') !== mapping.agentId) {
      throw new AdditionalDamageSnapshotError(`源招式归属不符：${mapping.sourceSkillId}`, 'SOURCE_SKILL_MISMATCH')
    }
  }
  const definition = {
    id: buildAdditionalDamageSkillId(mapping.sourceSkillId),
    agentId: mapping.agentId,
    name: buildAdditionalDamageSkillName(mapping.sourceSkillName),
    source: 'preset',
    damageType: ADDITIONAL_DAMAGE_TYPE,
    skillTypes: [],
    baseMult: mapping.multiplierPercent,
    settlementMult: 0,
    multSource: null,
    element: '',
    ownerGroupId: null,
    note: '',
    creationSource: 'manual',
    clonedFromSkillId: null,
    multiplierMode: 'fixed',
    multiplierTalentLevelKey: null,
    multiplierCorrectionPercent: 100,
    isPolarDisorder: false,
    cloneRelationMode: 'none',
    definitionRevision: '',
    cloneSourceRevision: null,
  }
  definition.definitionRevision = computeAdditionalDamageDefinitionRevision(definition)
  return definition
}

/** T38 本机首次切换时使用的定义，用于核对旧名称和对应的修订号。 */
export function buildPreviouslyNamedAdditionalDamageSkillDefinition(mapping) {
  const definition = buildAdditionalDamageSkillDefinition(mapping)
  definition.name = `${mapping.sourceSkillName}·附加伤害`
  definition.definitionRevision = computeAdditionalDamageDefinitionRevision(definition)
  return definition
}

/** 卡芙卡失衡易伤下限效果的定义/取值/条件问题；空数组表示符合期望。 */
function findStaggerFloorEffectConflicts(effect) {
  const conflicts = []
  if (effect?.kind !== 'fixed' || effect?.stat !== 'disorderStaggerFloor') {
    conflicts.push(`失衡易伤下限效果定义不符：${STAGGER_FLOOR_EFFECT_ID}`)
  }
  const floorValue = effect?.value
  const numericFloorValue = typeof floorValue === 'string' ? Number(floorValue) : floorValue
  if (!Number.isFinite(numericFloorValue) || numericFloorValue <= 0) {
    conflicts.push(`失衡易伤下限效果取值无效：${STAGGER_FLOOR_EFFECT_ID} = ${floorValue}`)
  }
  const damageTypes = effect?.conditions?.damageTypes
  if (!Array.isArray(damageTypes) || !damageTypes.includes(STAGGER_FLOOR_EFFECT.requiredDamageType)) {
    conflicts.push(`失衡易伤下限效果缺少紊乱条件：${STAGGER_FLOOR_EFFECT_ID}`)
  }
  return conflicts
}

/** 给已校验的失衡易伤下限效果追加 `additionalDamage` 类型条件；只动 `damageTypes`。 */
function extendStaggerFloorDamageTypes(effect) {
  const conflicts = findStaggerFloorEffectConflicts(effect)
  if (conflicts.length > 0) {
    throw new AdditionalDamageSnapshotError(conflicts.join('；'), 'STAGGER_FLOOR_MISMATCH')
  }
  const damageTypes = effect.conditions.damageTypes
  if (damageTypes.includes(STAGGER_FLOOR_EFFECT.addedDamageType)) return false
  damageTypes.push(STAGGER_FLOOR_EFFECT.addedDamageType)
  return true
}

/**
 * 转换单个角色的影画增益数组（P4b 可直接用于 `mindscape_buffs` JSON）。
 *
 * - 删除 7 个旧附加伤害效果的正本与镜像；
 * - 卡芙卡失衡易伤下限效果的正本与镜像追加 `additionalDamage` 条件；
 * - 转换前后核对「正本展开 = 镜像」，其它记录与字段保持原样；
 * - 已转换过的输入返回 `changed: false`（可重复执行）。
 *
 * @param {Array<Record<string, any>>} mindscapeBuffs 角色 `mindscapeBuffs` 数组
 * @returns {{
 *   mindscapeBuffs: Array<Record<string, any>>,
 *   removedEffects: Array<{ effectId: string, location: 'effectBlocks' | 'effects' }>,
 *   extendedConditions: Array<{ effectId: string, damageTypes: string[] }>,
 *   changed: boolean,
 * }}
 */
export function convertCharacterMindscapeBuffs(mindscapeBuffs) {
  if (!Array.isArray(mindscapeBuffs)) {
    throw new AdditionalDamageSnapshotError('角色影画增益须为数组', 'MINDSCAPE_INVALID')
  }
  const next = structuredClone(mindscapeBuffs)
  const removedEffects = []
  const extendedConditions = []
  let changed = false
  next.forEach((pack, mindscapeIndex) => {
    if (!pack || typeof pack !== 'object') return
    const blocks = Array.isArray(pack.effectBlocks) ? pack.effectBlocks : []
    const mirror = Array.isArray(pack.effects) ? pack.effects : null
    if (mirror) {
      const flattened = blocks.flatMap((block) =>
        Array.isArray(block?.effects) ? block.effects : [],
      )
      if (canonicalize(flattened) !== canonicalize(mirror)) {
        throw new AdditionalDamageSnapshotError(
          `第 ${mindscapeIndex} 层影画效果镜像与正本不一致`,
          'MIRROR_MISMATCH',
        )
      }
    }
    for (const block of blocks) {
      if (!Array.isArray(block?.effects)) continue
      const retired = block.effects.filter((effect) => RETIRED_EFFECT_ID_SET.has(effect?.id))
      if (retired.length === 0) continue
      block.effects = block.effects.filter((effect) => !RETIRED_EFFECT_ID_SET.has(effect?.id))
      for (const effect of retired) removedEffects.push({ effectId: effect.id, location: 'effectBlocks' })
      changed = true
    }
    if (mirror) {
      const retired = mirror.filter((effect) => RETIRED_EFFECT_ID_SET.has(effect?.id))
      if (retired.length > 0) {
        pack.effects = mirror.filter((effect) => !RETIRED_EFFECT_ID_SET.has(effect?.id))
        for (const effect of retired) removedEffects.push({ effectId: effect.id, location: 'effects' })
        changed = true
      }
    }
    const primaryCopies = []
    for (const block of blocks) {
      for (const effect of Array.isArray(block?.effects) ? block.effects : []) {
        if (effect?.id === STAGGER_FLOOR_EFFECT_ID) primaryCopies.push(effect)
      }
    }
    const mirrorCopies = (Array.isArray(pack.effects) ? pack.effects : []).filter(
      (effect) => effect?.id === STAGGER_FLOOR_EFFECT_ID,
    )
    if (primaryCopies.length === 0 && mirrorCopies.length === 0) return
    if (primaryCopies.length !== 1 || mirrorCopies.length !== 1) {
      throw new AdditionalDamageSnapshotError(
        `第 ${mindscapeIndex} 层失衡易伤下限效果正本/镜像数量不符（${primaryCopies.length}/${mirrorCopies.length}）`,
        'STAGGER_FLOOR_MISMATCH',
      )
    }
    let extended = false
    for (const copy of [primaryCopies[0], mirrorCopies[0]]) {
      if (extendStaggerFloorDamageTypes(copy)) extended = true
    }
    if (extended) changed = true
    extendedConditions.push({
      effectId: STAGGER_FLOOR_EFFECT_ID,
      damageTypes: [...primaryCopies[0].conditions.damageTypes],
    })
  })
  return { mindscapeBuffs: next, removedEffects, extendedConditions, changed }
}

/**
 * 定位一份影画增益数组里指定效果 ID 的正本（effectBlocks[*].effects）与镜像（effects）。
 *
 * @param {Array<Record<string, any>>} mindscapeBuffs 角色 `mindscapeBuffs` 数组
 * @param {Iterable<string>} effectIds 需要定位的效果 ID
 * @returns {Map<string, {
 *   primaries: Array<{ mindscapeIndex: number, blockIndex: number, effectIndex: number, effect: Record<string, any> }>,
 *   mirrors: Array<{ mindscapeIndex: number, effectIndex: number, effect: Record<string, any> }>,
 * }>}
 */
function findMindscapeEffectOccurrences(mindscapeBuffs, effectIds) {
  const locations = new Map([...effectIds].map((effectId) => [effectId, { primaries: [], mirrors: [] }]))
  const packs = Array.isArray(mindscapeBuffs) ? mindscapeBuffs : []
  packs.forEach((pack, mindscapeIndex) => {
    const blocks = Array.isArray(pack?.effectBlocks) ? pack.effectBlocks : []
    blocks.forEach((block, blockIndex) => {
      const effects = Array.isArray(block?.effects) ? block.effects : []
      effects.forEach((effect, effectIndex) => {
        const record = locations.get(effect?.id)
        if (record) record.primaries.push({ mindscapeIndex, blockIndex, effectIndex, effect })
      })
    })
    const mirror = Array.isArray(pack?.effects) ? pack.effects : []
    mirror.forEach((effect, effectIndex) => {
      const record = locations.get(effect?.id)
      if (record) record.mirrors.push({ mindscapeIndex, effectIndex, effect })
    })
  })
  return locations
}

/** 把角色数组统一成「归属 + 影画数组」的检查视图。 */
function toEffectOwners(agents) {
  return agents.map((agent) => ({
    ownerId: String(agent?.id ?? ''),
    mindscapeBuffs: Array.isArray(agent?.mindscapeBuffs) ? agent.mindscapeBuffs : [],
  }))
}

/**
 * 汇总卡芙卡 135% 失衡易伤下限效果的正本/镜像、定义与当前类型条件。
 *
 * @param {Array<{ ownerId: string, mindscapeBuffs: Array<Record<string, any>> }>} owners
 * @returns {{ damageTypes: string[], extended: boolean, conflicts: string[] }}
 */
function inspectStaggerFloorEffect(owners) {
  const occurrences = owners.flatMap((owner) => {
    const record = findMindscapeEffectOccurrences(owner.mindscapeBuffs, [STAGGER_FLOOR_EFFECT_ID])
      .get(STAGGER_FLOOR_EFFECT_ID)
    return [
      ...record.primaries.map((item) => ({ ...item, ownerId: owner.ownerId, location: 'effectBlocks' })),
      ...record.mirrors.map((item) => ({ ...item, ownerId: owner.ownerId, location: 'effects' })),
    ]
  })
  const primaries = occurrences.filter((item) => item.location === 'effectBlocks')
  const mirrors = occurrences.filter((item) => item.location === 'effects')
  if (primaries.length !== 1 || mirrors.length !== 1) {
    return {
      damageTypes: [],
      extended: false,
      conflicts: [
        `失衡易伤下限效果数量不符：${STAGGER_FLOOR_EFFECT_ID} 正本 ${primaries.length} 条、镜像 ${mirrors.length} 条`,
      ],
    }
  }
  const [primary] = primaries
  const [mirror] = mirrors
  const conflicts = []
  if (primary.ownerId !== STAGGER_FLOOR_EFFECT.agentId || mirror.ownerId !== STAGGER_FLOOR_EFFECT.agentId) {
    conflicts.push(`失衡易伤下限效果归属不符：${STAGGER_FLOOR_EFFECT_ID} 期望 ${STAGGER_FLOOR_EFFECT.agentId}`)
  }
  if (primary.mindscapeIndex !== mirror.mindscapeIndex) {
    conflicts.push(`失衡易伤下限效果正本与镜像不在同一层影画：${STAGGER_FLOOR_EFFECT_ID}`)
  }
  if (canonicalize(primary.effect) !== canonicalize(mirror.effect)) {
    conflicts.push(`失衡易伤下限效果正本与镜像内容不一致：${STAGGER_FLOOR_EFFECT_ID}`)
  }
  conflicts.push(...findStaggerFloorEffectConflicts(primary.effect))
  const damageTypes = [...(primary.effect?.conditions?.damageTypes ?? [])]
  return {
    damageTypes,
    extended: damageTypes.includes(STAGGER_FLOOR_EFFECT.addedDamageType),
    conflicts,
  }
}

/**
 * 汇总三行角色当前的迁移状态：7 条旧附加伤害效果的去向与卡芙卡失衡下限条件。
 * `state` 按旧效果是否存在判定 `before` / `after` / `partial`；`conflicts` 非空即拒绝迁移。
 *
 * @param {Array<{ ownerId: string, mindscapeBuffs: Array<Record<string, any>> }>} owners
 * @returns {{
 *   state: 'before' | 'after' | 'partial',
 *   retiredEffects: Array<{ effectId: string, agentId: string, value: number, skillTargets: string[] }>,
 *   missingEffectIds: string[],
 *   staggerFloor: { damageTypes: string[], damageTypesBefore: string[], damageTypesAfter: string[], extended: boolean },
 *   conflicts: string[],
 * }}
 */
export function inspectAdditionalDamageEffects(owners) {
  const retiredEffects = []
  const missingEffectIds = []
  const conflicts = []
  for (const expected of RETIRED_ADDITIONAL_DAMAGE_EFFECTS) {
    const primaries = []
    const mirrors = []
    for (const owner of owners) {
      const record = findMindscapeEffectOccurrences(owner.mindscapeBuffs, [expected.effectId])
        .get(expected.effectId)
      for (const item of record.primaries) primaries.push({ ...item, ownerId: owner.ownerId })
      for (const item of record.mirrors) mirrors.push({ ...item, ownerId: owner.ownerId })
    }
    if (primaries.length === 0 && mirrors.length === 0) {
      missingEffectIds.push(expected.effectId)
      continue
    }
    if (primaries.length !== 1 || mirrors.length !== 1) {
      conflicts.push(`旧效果数量不符：${expected.effectId} 正本 ${primaries.length} 条、镜像 ${mirrors.length} 条`)
      continue
    }
    const [primary] = primaries
    const [mirror] = mirrors
    if (primary.ownerId !== expected.agentId || mirror.ownerId !== expected.agentId) {
      conflicts.push(
        `旧效果归属不符：${expected.effectId} 期望 ${expected.agentId}，实际 ${primary.ownerId}/${mirror.ownerId}`,
      )
    }
    if (primary.mindscapeIndex !== mirror.mindscapeIndex) {
      conflicts.push(`旧效果正本与镜像不在同一层影画：${expected.effectId}`)
    }
    if (canonicalize(primary.effect) !== canonicalize(mirror.effect)) {
      conflicts.push(`旧效果正本与镜像内容不一致：${expected.effectId}`)
    }
    if (primary.effect?.kind !== 'additionalDamage') {
      conflicts.push(`旧效果类型不符：${expected.effectId} = ${primary.effect?.kind}`)
    }
    if (Number(primary.effect?.value) !== expected.value) {
      conflicts.push(`旧效果取值不符：${expected.effectId} 期望 ${expected.value}，实际 ${primary.effect?.value}`)
    }
    const skillTargets = (primary.effect?.skillTargets ?? []).map((target) => target?.skillId).filter(Boolean)
    const missingTargets = expected.sourceSkillIds.filter((skillId) => !skillTargets.includes(skillId))
    if (missingTargets.length > 0) {
      conflicts.push(`旧效果未关联原招式：${expected.effectId} 缺少 ${missingTargets.join('、')}`)
    }
    retiredEffects.push({
      effectId: expected.effectId,
      agentId: expected.agentId,
      value: Number(primary.effect.value),
      skillTargets,
    })
  }
  const presentCount = retiredEffects.length
  const state =
    presentCount === RETIRED_ADDITIONAL_DAMAGE_EFFECTS.length ? 'before' : presentCount === 0 ? 'after' : 'partial'
  if (state === 'partial') {
    conflicts.push(`旧效果处于部分迁移状态：存在 ${presentCount} 个、缺失 ${missingEffectIds.length} 个`)
  }
  const stagger = inspectStaggerFloorEffect(owners)
  conflicts.push(...stagger.conflicts)
  if (state === 'before' && stagger.extended) {
    conflicts.push(`迁移前失衡易伤下限效果已含附加伤害条件：${STAGGER_FLOOR_EFFECT_ID}`)
  }
  if (state === 'after' && !stagger.extended) {
    conflicts.push(`迁移后失衡易伤下限效果缺少附加伤害条件：${STAGGER_FLOOR_EFFECT_ID}`)
  }
  return {
    state,
    retiredEffects,
    missingEffectIds,
    staggerFloor: {
      damageTypes: stagger.damageTypes,
      damageTypesBefore: stagger.extended
        ? stagger.damageTypes.filter((type) => type !== STAGGER_FLOOR_EFFECT.addedDamageType)
        : [...stagger.damageTypes],
      damageTypesAfter: stagger.extended
        ? [...stagger.damageTypes]
        : [...stagger.damageTypes, STAGGER_FLOOR_EFFECT.addedDamageType],
      extended: stagger.extended,
    },
    conflicts,
  }
}

/** 扫描除 `skills` 之外的分区，确认新招式 ID 未被任何引用占用。 */
function collectIdReferences(snapshot, ids) {
  const hits = []
  const walk = (node, location) => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${location}[${index}]`))
      return
    }
    if (!node || typeof node !== 'object') return
    for (const [key, value] of Object.entries(node)) {
      const childLocation = location ? `${location}.${key}` : key
      if (typeof value === 'string' && ids.has(value)) hits.push(`${childLocation} = ${value}`)
      else walk(value, childLocation)
    }
  }
  for (const [section, value] of Object.entries(snapshot)) {
    if (section === 'skills') continue
    walk(value, section)
  }
  return hits
}


/**
 * 迁移整份仓库快照（纯函数，不读环境、不写文件）。
 *
 * 前置断言：源招式 id / 名称 / 归属、旧效果位置与取值、新 ID 未被占用、效果镜像一致、
 * 招式条数为基线或迁移后条数。任一不符即抛错，保留源快照不动。
 *
 * @param {Record<string, any>} snapshot 计算器增益快照
 * @returns {{ snapshot: Record<string, any>, report: Record<string, any> }}
 */
export function migrateAdditionalDamageSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') {
    throw new AdditionalDamageSnapshotError('快照须为 JSON 对象', 'SNAPSHOT_INVALID')
  }
  const skills = Array.isArray(snapshot.skills) ? snapshot.skills : null
  if (!skills) throw new AdditionalDamageSnapshotError('快照缺少 skills 数组', 'SNAPSHOT_INVALID')
  const agents = Array.isArray(snapshot.agents) ? snapshot.agents : null
  if (!agents) throw new AdditionalDamageSnapshotError('快照缺少 agents 数组', 'SNAPSHOT_INVALID')

  const skillsBefore = skills.length
  if (skillsBefore !== BASELINE_SKILL_COUNT && skillsBefore !== EXPECTED_SKILL_COUNT) {
    throw new AdditionalDamageSnapshotError(
      `招式条数 ${skillsBefore} 不在 ${BASELINE_SKILL_COUNT}/${EXPECTED_SKILL_COUNT} 之内`,
      'SKILL_COUNT_MISMATCH',
    )
  }

  const addedSkills = []
  const existingSkills = []
  const renamedSkills = new Map()
  for (const mapping of ADDITIONAL_DAMAGE_SKILL_MAPPINGS) {
    const sourceSkill = skills.find((skill) => skill?.id === mapping.sourceSkillId)
    if (!sourceSkill) {
      throw new AdditionalDamageSnapshotError(`缺少源招式：${mapping.sourceSkillId}`, 'SOURCE_SKILL_MISSING')
    }
    const definition = buildAdditionalDamageSkillDefinition(mapping, sourceSkill)
    if (definition.id.length > 64) {
      throw new AdditionalDamageSnapshotError(`新招式 ID 超过 64 字符：${definition.id}`, 'TARGET_ID_TAKEN')
    }
    const existing = skills.find((skill) => skill?.id === definition.id)
    if (!existing) {
      addedSkills.push(definition)
      continue
    }
    const existingDefinition = canonicalize(existing)
    if (existingDefinition === canonicalize(definition)) {
      existingSkills.push(definition.id)
      continue
    }
    if (existingDefinition !== canonicalize(buildPreviouslyNamedAdditionalDamageSkillDefinition(mapping))) {
      throw new AdditionalDamageSnapshotError(`新招式 ID 已被占用：${definition.id}`, 'TARGET_ID_TAKEN')
    }
    renamedSkills.set(definition.id, definition)
  }
  const referenceHits = collectIdReferences(
    snapshot,
    new Set(addedSkills.map((definition) => definition.id)),
  )
  if (referenceHits.length > 0) {
    throw new AdditionalDamageSnapshotError(
      `新招式 ID 已被其它记录引用：${referenceHits.join('；')}`,
      'TARGET_ID_TAKEN',
    )
  }

  const effects = inspectAdditionalDamageEffects(toEffectOwners(agents))
  if (effects.conflicts.length > 0) {
    throw new AdditionalDamageSnapshotError(effects.conflicts.join('；'), 'EFFECT_MISMATCH')
  }
  const affectedAgents = new Set(ADDITIONAL_DAMAGE_AFFECTED_AGENT_IDS)
  const nextAgents = agents.map((agent) => {
    if (!affectedAgents.has(String(agent?.id ?? ''))) return agent
    const converted = convertCharacterMindscapeBuffs(agent.mindscapeBuffs ?? [])
    if (!converted.changed) return agent
    return { ...agent, mindscapeBuffs: converted.mindscapeBuffs }
  })

  const nextSkills = [...skills.map((skill) => renamedSkills.get(skill?.id) ?? skill), ...addedSkills]
  const nextSnapshot = { ...snapshot, skills: nextSkills, agents: nextAgents }
  const report = buildMigrationReport({
    snapshot: nextSnapshot,
    skillsBefore,
    addedSkills,
    existingSkills,
    renamedSkills,
    effects,
  })
  return { snapshot: nextSnapshot, report }
}

/** 迁移后复核并生成报告（旧效果已清除、新定义存在、镜像一致、条数为 1340）。 */
function buildMigrationReport({ snapshot, skillsBefore, addedSkills, existingSkills, renamedSkills, effects }) {
  const skills = snapshot.skills
  const skillIds = skills.map((skill) => String(skill?.id ?? ''))
  if (new Set(skillIds).size !== skillIds.length) {
    throw new AdditionalDamageSnapshotError('迁移后招式 ID 重复', 'SKILL_COUNT_MISMATCH')
  }
  if (skills.length !== EXPECTED_SKILL_COUNT) {
    throw new AdditionalDamageSnapshotError(
      `迁移后招式条数 ${skills.length} ≠ ${EXPECTED_SKILL_COUNT}`,
      'SKILL_COUNT_MISMATCH',
    )
  }
  const remaining = inspectAdditionalDamageEffects(toEffectOwners(snapshot.agents))
  if (remaining.conflicts.length > 0 || remaining.state !== 'after') {
    throw new AdditionalDamageSnapshotError(
      `迁移后未达到目标状态：${remaining.conflicts.join('；') || remaining.state}`,
      'EFFECT_MISMATCH',
    )
  }
  for (const mapping of ADDITIONAL_DAMAGE_SKILL_MAPPINGS) {
    const id = buildAdditionalDamageSkillId(mapping.sourceSkillId)
    if (!skillIds.includes(id)) {
      throw new AdditionalDamageSnapshotError(`迁移后缺少新招式：${id}`, 'SKILL_COUNT_MISMATCH')
    }
  }
  for (const agent of snapshot.agents) {
    const packs = Array.isArray(agent?.mindscapeBuffs) ? agent.mindscapeBuffs : []
    packs.forEach((pack, mindscapeIndex) => {
      const flattened = (Array.isArray(pack?.effectBlocks) ? pack.effectBlocks : []).flatMap((block) =>
        Array.isArray(block?.effects) ? block.effects : [],
      )
      if (Array.isArray(pack?.effects) && canonicalize(flattened) !== canonicalize(pack.effects)) {
        throw new AdditionalDamageSnapshotError(
          `迁移后效果镜像不一致：${agent.id} 第 ${mindscapeIndex} 层`,
          'MIRROR_MISMATCH',
        )
      }
    })
  }
  return {
    changed: addedSkills.length > 0 || renamedSkills.size > 0 || effects.retiredEffects.length > 0,
    skills: {
      before: skillsBefore,
      after: skills.length,
      added: addedSkills.map((definition) => ({
        id: definition.id,
        name: definition.name,
        agentId: definition.agentId,
        damageType: definition.damageType,
        multiplierMode: definition.multiplierMode,
        baseMult: definition.baseMult,
        multiplierCorrectionPercent: definition.multiplierCorrectionPercent,
        isPolarDisorder: definition.isPolarDisorder,
        definitionRevision: definition.definitionRevision,
      })),
      renamed: [...renamedSkills.keys()],
      alreadyPresent: existingSkills,
    },
    legacyEffectsRemoved: effects.retiredEffects,
    legacyEffectsAlreadyRemoved: effects.missingEffectIds,
    staggerFloorCondition: {
      effectId: STAGGER_FLOOR_EFFECT_ID,
      agentId: STAGGER_FLOOR_EFFECT.agentId,
      damageTypesBefore: effects.staggerFloor.damageTypesBefore,
      damageTypesAfter: effects.staggerFloor.damageTypesAfter,
    },
  }
}
function readOption(name) {
  const args = process.argv.slice(2)
  const index = args.indexOf(name)
  if (index !== -1) return args[index + 1] ?? null
  const prefixed = args.find((arg) => arg.startsWith(`${name}=`))
  return prefixed ? prefixed.slice(name.length + 1) : null
}

function printUsage() {
  console.log(
    [
      '用法：node scripts/migrate-additional-damage-snapshot.mjs [--snapshot <file>] [--write] [选项]',
      '',
      '  --snapshot <file>  目标快照；缺省为仓库脚本目录下的 data/zzz-hp-calculator-buffs.json',
      '  --write            写入目标快照；必须显式给出 --snapshot，缺省只预演',
      '  --report <file>    把完整报告写成 JSON',
      '  --help             打印本说明',
      '',
      '供 P4b 复用的导出：',
      '  ADDITIONAL_DAMAGE_SKILL_MAPPINGS                          7 条主招 → 新段映射',
      '  LEGACY_ADDITIONAL_DAMAGE_EFFECT_IDS                       7 个旧效果 ID',
      '  buildAdditionalDamageSkillDefinition(mapping, source?)    新招式定义（完整文档）',
      '  convertCharacterMindscapeBuffs(mindscapeBuffs)            影画增益数组转换',
      '  inspectAdditionalDamageEffects(owners)                    旧效果/下限条件的共用检查',
      '  migrateAdditionalDamageSnapshot(snapshot)                整份快照迁移',
    ].join('\n'),
  )
}

function printReport(report, meta) {
  console.log(
    JSON.stringify(
      {
        mode: meta.write ? 'write' : 'dry-run',
        snapshotFile: meta.snapshotFile,
        changed: report.changed,
        skills: report.skills,
        legacyEffectsRemoved: report.legacyEffectsRemoved,
        legacyEffectsAlreadyRemoved: report.legacyEffectsAlreadyRemoved,
        staggerFloorCondition: report.staggerFloorCondition,
        writeResult: report.writeResult ?? null,
      },
      null,
      2,
    ),
  )
  if (report.skills.added.length > 0) {
    console.log('\n新增独立招式：')
    for (const skill of report.skills.added) {
      console.log(`  + ${skill.agentId} ${skill.name}（${skill.baseMult}%） ${skill.id}`)
    }
  }
  if (report.legacyEffectsRemoved.length > 0) {
    console.log('\n删除旧附加伤害效果（正本 + 镜像）：')
    for (const effect of report.legacyEffectsRemoved) {
      console.log(`  - ${effect.agentId} ${effect.effectId} = ${effect.value}%`)
    }
  }
}

function main() {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    printUsage()
    return 0
  }
  const write = args.includes('--write')
  const snapshotOption = readOption('--snapshot')
  const reportPath = readOption('--report')
  if (write && !snapshotOption) {
    console.error('拒绝写入：--write 必须显式指定 --snapshot <目标快照>；缺省只预演。')
    return 1
  }
  const snapshotFile = snapshotOption ? path.resolve(snapshotOption) : DEFAULT_SNAPSHOT
  const raw = readFileSync(snapshotFile, 'utf8')
  const snapshot = JSON.parse(raw)
  const { snapshot: migrated, report } = migrateAdditionalDamageSnapshot(snapshot)

  const rerun = migrateAdditionalDamageSnapshot(migrated).report
  if (rerun.changed) {
    console.error('内部错误：同一快照第二次转换仍有改动，已中止。')
    return 1
  }

  if (write) {
    if (report.changed) {
      writeFileSync(snapshotFile, `${JSON.stringify(migrated, null, 2)}\n`, 'utf8')
      const reread = JSON.parse(readFileSync(snapshotFile, 'utf8'))
      const afterWrite = migrateAdditionalDamageSnapshot(reread).report
      if (afterWrite.changed) {
        console.error('写入后回读重跑仍有改动，请核对文件。')
        return 1
      }
      report.writeResult = {
        written: true,
        file: snapshotFile,
        idempotent: true,
        skillCount: afterWrite.skills.after,
      }
    } else {
      report.writeResult = { written: false, skipped: '无需改动' }
    }
  }

  printReport(report, { write, snapshotFile })
  if (reportPath) {
    writeFileSync(path.resolve(reportPath), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  }
  return 0
}

const invokedDirectly =
  process.argv[1] != null && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (invokedDirectly) {
  try {
    process.exitCode = main()
  } catch (error) {
    if (error instanceof AdditionalDamageSnapshotError) {
      console.error(`失败（${error.code}）：${error.message}`)
    } else {
      console.error(error)
    }
    process.exitCode = 1
  }
}
