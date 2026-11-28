/**
 * 招式条件与旧小类数据的输入校验（Spec v0.11 §2、§6.2）。
 *
 * 目的：任何写入或快照导入只要仍带旧小类限定（旧 `{ category, subcategoryId }`
 * 目标、旧 `skillCategory` / `skillSubcategoryId`、旧顶层小类/追击分区、招式旧锚点），
 * 就在写库前明确报错，绝不静默丢弃后当作「不限招式」。其他后端服务与 CLI 可直接
 * 复用这些断言函数。
 *
 * 只检查与招式条件/旧锚点直接相关的字段，无关属性不会被误拒。
 */
export const LEGACY_SKILL_CONDITION_CODE = 'LEGACY_SKILL_CONDITION'

/** 与 `zzz-hp/src/types/calculator.ts` 的 SkillTypeId 同步（Spec §2.1） */
export const BUFF_SKILL_TYPE_IDS = new Set([
  'basic',
  'dodge',
  'dash',
  'dodgeCounter',
  'assist',
  'special',
  'specialBasic',
  'specialEnhanced',
  'chain',
  'ultimate',
  'followUp',
  'destruction',
])

function legacySkillConditionError(message) {
  const error = new Error(message)
  error.code = LEGACY_SKILL_CONDITION_CODE
  return error
}

function hasOwnProperty(value, key) {
  return Boolean(value) && Object.prototype.hasOwnProperty.call(value, key)
}

function hasMeaningfulValue(value) {
  return value != null && value !== ''
}

/** 新格式目标：`{ kind: 'skillType', skillType }` 或 `{ kind: 'skill', skillId }` */
export function isSupportedBuffSkillTarget(target) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) return false
  if (target.kind === 'skillType') return BUFF_SKILL_TYPE_IDS.has(target.skillType)
  if (target.kind === 'skill') {
    return typeof target.skillId === 'string' && target.skillId.trim() !== ''
  }
  return false
}

/** 旧格式目标：带 `category` 或 `subcategoryId` 的对象 */
export function isLegacyBuffSkillTarget(target) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) return false
  return hasOwnProperty(target, 'category') || hasOwnProperty(target, 'subcategoryId')
}

/** 校验单个 BuffEffect 的招式条件字段 */
export function assertEffectSkillConditions(effect, label = '增益效果') {
  if (!effect || typeof effect !== 'object' || Array.isArray(effect)) return
  if (hasMeaningfulValue(effect.skillCategory)) {
    throw legacySkillConditionError(
      `${label}：效果仍带旧字段 skillCategory，请先完成离线迁移，不能当作不限招式。`,
    )
  }
  if (hasMeaningfulValue(effect.skillSubcategoryId)) {
    throw legacySkillConditionError(
      `${label}：效果仍带旧字段 skillSubcategoryId，请先完成离线迁移，不能当作不限招式。`,
    )
  }
  if (effect.skillTargets === undefined || effect.skillTargets === null) return
  if (!Array.isArray(effect.skillTargets)) {
    throw new Error(`${label}：skillTargets 必须是数组`)
  }
  for (const target of effect.skillTargets) {
    if (isLegacyBuffSkillTarget(target)) {
      throw legacySkillConditionError(
        `${label}：skillTargets 仍含旧形状 { category, subcategoryId }，请先完成离线迁移，不能当作不限招式。`,
      )
    }
    if (!isSupportedBuffSkillTarget(target)) {
      throw new Error(`${label}：skillTargets 含不支持的招式目标 ${JSON.stringify(target)}`)
    }
  }
}

/** 校验一组 BuffEffect */
export function assertEffectListSkillConditions(effects, label = '增益效果') {
  if (!Array.isArray(effects)) return
  for (const effect of effects) assertEffectSkillConditions(effect, label)
}

/** 校验一个增益包：`{ effects, effectBlocks: [{ effects }] }` */
export function assertBuffPackSkillConditions(pack, label = '增益效果') {
  if (!pack || typeof pack !== 'object') return
  assertEffectListSkillConditions(pack.effects, label)
  if (Array.isArray(pack.effectBlocks)) {
    for (const block of pack.effectBlocks) {
      if (block && typeof block === 'object') assertEffectListSkillConditions(block.effects, label)
    }
  }
}

/** 校验角色增益文档（含 7 档 mindscapeBuffs 增益包） */
export function assertAgentSkillConditions(agent, label = '角色增益') {
  if (!agent || typeof agent !== 'object') return
  if (Array.isArray(agent.mindscapeBuffs)) {
    for (const pack of agent.mindscapeBuffs) assertBuffPackSkillConditions(pack, label)
  }
}

/** 校验驱动盘增益文档 */
export function assertDriveDiscSkillConditions(doc, label = '驱动盘增益') {
  if (!doc || typeof doc !== 'object') return
  assertEffectListSkillConditions(doc.twoPieceEffects, label)
  if (Array.isArray(doc.twoPieceEffectBlocks)) {
    for (const block of doc.twoPieceEffectBlocks) {
      if (block && typeof block === 'object') assertEffectListSkillConditions(block.effects, label)
    }
  }
  assertBuffPackSkillConditions(doc.fourPieceBuffs, label)
}

/** 校验音擎增益文档 */
export function assertWengineSkillConditions(doc, label = '音擎增益') {
  if (!doc || typeof doc !== 'object') return
  assertBuffPackSkillConditions(doc.fixedBuffs, label)
  if (Array.isArray(doc.refinementBuffs)) {
    for (const pack of doc.refinementBuffs) assertBuffPackSkillConditions(pack, label)
  }
}

export function assertBangbooSkillConditions(doc, label = '邦布增益') {
  if (!doc || typeof doc !== 'object') return
  for (const effects of [doc.effects, doc.fixedEffects, ...(Array.isArray(doc.refinementEffects) ? doc.refinementEffects : [])]) {
    assertEffectListSkillConditions(effects, label)
  }
  assertBuffPackSkillConditions({ effectBlocks: doc.effectBlocks }, label)
  for (const effectBlocks of Array.isArray(doc.refinementEffectBlocks) ? doc.refinementEffectBlocks : []) {
    assertBuffPackSkillConditions({ effectBlocks }, label)
  }
}

/** 招式定义不得再带旧锚点 buffAnchorId */
export function assertSkillHasNoLegacyAnchor(skill, label = '招式') {
  if (!skill || typeof skill !== 'object') return
  if (hasMeaningfulValue(skill.buffAnchorId)) {
    throw legacySkillConditionError(
      `${label}：招式仍带旧锚点 buffAnchorId，请先完成离线迁移。`,
    )
  }
}

/** 校验整份增益快照：旧顶层分区 + 各集合的旧条件 */
export function assertSnapshotHasNoLegacySkillConditions(snapshot, label = '增益快照') {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return
  if (
    hasOwnProperty(snapshot, 'skillSubcategories') ||
    hasOwnProperty(snapshot, 'followUpSkillRules')
  ) {
    throw legacySkillConditionError(
      `${label}：仍包含旧招式小类 / 追加攻击规则分区，请先执行离线迁移后再导入。`,
    )
  }
  if (Array.isArray(snapshot.agents)) {
    for (const item of snapshot.agents) assertAgentSkillConditions(item, label)
  }
  if (Array.isArray(snapshot.driveDiscs)) {
    for (const item of snapshot.driveDiscs) assertDriveDiscSkillConditions(item, label)
  }
  if (Array.isArray(snapshot.bangboos)) {
    for (const item of snapshot.bangboos) assertBangbooSkillConditions(item, label)
  }
  if (Array.isArray(snapshot.wengines)) {
    for (const item of snapshot.wengines) assertWengineSkillConditions(item, label)
  }
  if (Array.isArray(snapshot.skills)) {
    for (const item of snapshot.skills) assertSkillHasNoLegacyAnchor(item, label)
  }
}
/** 仅对显式写入的文档检查嵌套效果、招式和事件。 */
export function assertCurrentSkillTargetDocument(value, label = '导入文件') {
  if (!value || typeof value !== 'object') return
  if (!Array.isArray(value)) {
    assertEffectSkillConditions(value, label)
    assertSkillHasNoLegacyAnchor(value, label)
    if (hasOwnProperty(value, 'category') && hasOwnProperty(value, 'subcategoryId')) {
      throw legacySkillConditionError(label + '仍包含旧招式目标，请先离线转换。')
    }
  }
  for (const child of Object.values(value)) assertCurrentSkillTargetDocument(child, label)
}
