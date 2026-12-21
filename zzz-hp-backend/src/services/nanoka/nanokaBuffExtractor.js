import { isDirectSkillType } from '../../shared/skillDefinition.js'
import { requiredBuffDamageTypes } from '../../shared/damageZoneRegistry.js'
/**
 * nanoka「增益」抽取 —— **v3「关键字槽位」模型（纯函数：不联网、不读库、不写库）**。
 *
 * 规格：`dev-docs/data/nanoka/nanoka-buff-extract-spec-v2-2026-10-16.md`（v2 仍然有效的部分 + 文末「v3 变更」）。
 *
 * 两阶段、三层：
 * ```
 * 层A 原文（nanoka 原文，只读，**无条件入库**）
 *   │  阶段1（本文件 extractKeywordEffects）：切句 → 抽 9 槽位 → 指代/省略/修饰词归一
 * 层B 关键字（9 槽位，可编辑；**人的主战场**，**也入库**，带 `[关键字]` 前缀便于检索）
 *   │  阶段2（本文件 mapKeywordsToEffect）：**纯查表**，确定性映射，规则各自单测
 * 层C 增益效果（= 「增益块」全字段）
 * ```
 *
 * v3 关键口径（与 v2 的差异都写在本文件里，规格文件另有一节）：
 *   1. **删掉「不解析（仅存原文）」开关**：原文无条件入库、关键字也入库，没有"选不选进"的开关。
 *   2. **招式限定 = 条件**（不是来源 / 落点）：文本限定某招式时，条件槽位记 `限定招式：X`，
 *      并复用技能库招式目标（`skillTargets`）关联到该招式；
 *      **招式目标关联不上 → 这条不录**（不新建挂载点、不动任何 schema）。
 *   3. 招式文本抽出的效果与其他效果一样进**角色增益块**（槽位 0 / 影画 i），只是带「限定招式」条件；
 *      原文 + 关键字写进该技能的「描述」字段（技能库 = `calculator_skills.note`）。
 *   4. 槽位显示规则（`无` 默认隐藏 / `无法提取` 用 ⚠X + [补]）是**界面**的事，本文件只保证
 *      9 槽位**不许缺格**，且 `无` 与 `无法提取` 严格区分。
 *
 * 四类来源（都扫）：核心被动 / 额外能力 / 影画 1–6 / 招式文本 / 音擎精炼 1–5。
 */
import { isCustomBuffStatKey } from '../../utils/calculatorBuffFields.js'
import { normalizeNewBuffSkillTarget, skillTypesSatisfy } from '../../shared/skillTargets.js'
import { normalizeTeammateProfessions } from '../../utils/buffEffectConditions.js'
import { PROFESSION_ID_LABELS } from './nanokaBasicsMapper.js'
import { readMechanic, stateTransition } from './nanokaBuffMechanics.js'
import { collectRecipientFacts, recipientRelation, isSingleRecipient, readDamageClause, readRecipient, releaseAnchors, singleRecipient, tagSingleRecipient, transfersToEntrant } from './nanokaBuffDamageContext.js'
import { normalizeSkillName } from './nanokaSkillMapper.js'
import { baseElement, elementName } from './nanokaSkillElement.js'
import { consumedLimits, consumedVariant, selectVariants, triggeredVariants } from './nanokaBuffSkillVariants.js'
import { prepareSkillText, skillEvidence, SKILL_SLOT_LABELS } from './nanokaBuffSkillContext.js'
import { planScalingClauses, readScalingSource, splitParallelStats } from './nanokaBuffScaling.js'

// ================================================================== 槽位定义

/** 该维度「这句话里没出现」 */
export const NONE = '无'
/** 该维度「出现了但归不了类」——**绝不能拿 `无` 糊过去**（用户铁律：解析不出来就是 `无法提取`） */
export const UNABLE = '无法提取'

/** 该维度缺失/读不出（给白名单校验用） */
export function isUNABLEValue(value) {
  if (Array.isArray(value)) return value.includes(UNABLE)
  return String(value ?? '').trim() === UNABLE
}

/**
 * 槽位 id（顺序即界面 / 文本里的顺序）。
 *
 * 常规 9 槽位 + **元素** + **生效范围**：
 *   - **元素**（用户 2026-10-16「元素不拆条」）：`elementFilter` 本来就是数组 → 允许复数；
 *   - **生效范围**（用户 2026-10-16 二次确认）：工具里**有**子类限定字段，就是编辑器「生效范围」下拉
 *     （`scope`）；原来的「限定招式」并进这一格。
 * **复数白名单 = 条件、元素**（其他槽位仍单值，多值即拆条）。
 */
export const SLOT_IDS = [
  'stat',
  'elements',
  'action',
  'value',
  'unit',
  'target',
  'conditions',
  'teammateProfessions',
  'scope',
  'stacks',
  'enabledDefault',
  'duration',
  'object',
]

/** 允许复数的槽位（白名单） */
export const MULTI_SLOT_IDS = ['conditions', 'elements', 'teammateProfessions']

/** 槽位中文名（`关键字：属性=… 动作=…` 的标签） */
export const SLOT_LABELS = {
  stat: '属性',
  elements: '元素',
  action: '动作',
  value: '数值',
  unit: '单位',
  target: '目标',
  conditions: '条件',
  teammateProfessions: '队友职业（满足任一）',
  scope: '作用域',
  stacks: '层数',
  enabledDefault: '默认启用',
  duration: '时长',
  object: '对象',
}

/**
 * 伤害类型槽位沿用 `scope` 字段，`无` 表示不限类型。招式限定独立传递。
 */
const DIRECT_TYPES = ['normal', 'pierce', 'sharpen']
const SCOPE_TYPES = new Map([
  ['锐化', ['sharpen']],
  ['直接攻击', DIRECT_TYPES],
  ['直接攻击和异放', [...DIRECT_TYPES, 'anomalyRelease']],
  ['属性异常类伤害', ['attributeAnomaly', 'turbulence', 'radiance', 'anomalyRelease']],
  ['强击伤害', ['attributeAnomaly', 'turbulence', 'anomalyRelease']],
  ['风化伤害', ['attributeAnomaly', 'anomalyRelease']],
])
export const SCOPE_OPTIONS = [NONE, ...SCOPE_TYPES.keys(), '属性异常', '紊乱', '乱流', '异放', '耀变', '异化系数']

/** 作用域槽位中文名对应的内部取值。 */
export const SCOPE_SLOT_TO_ID = {
  [NONE]: '',
  锐化: 'sharpen',
  属性异常: 'attributeAnomaly',
  紊乱: 'disorder',
  乱流: 'turbulence',
  异放: 'anomalyRelease',
  耀变: 'radiance',
  异化系数: 'mutation',
}

/**
 * 阶段1：从子句里认「生效范围」。先认**明确点名子类**的措辞（异放 / 耀变 / 乱流 / 紊乱 / 异化系数），
 * 再认显式限定属性异常的措辞。
 */
const SCOPE_RULES = [
  { id: '异放', re: /\[?异放\]?/ },
  { id: '耀变', re: /\[?耀变\]?/ },
  { id: '乱流', re: /\[?乱流\]?/ },
  { id: '紊乱', re: /\[?紊乱\]?/ },
  { id: '异化系数', re: /异化系数/ },
  {
    id: '属性异常',
    re: /(?:仅|只|限定)(?:对|对处于)?(?:属性)?异常(?:伤害)?(?:状态)?(?:生效|计入|计算|有效)|(?:属性)?异常伤害(?:计算|结算|生效)时/,
  },
]

/** 认一条子句的生效范围（没认出来 = `无` = 通用） */
export function detectScope(text) {
  const source = String(text ?? '')
  for (const rule of SCOPE_RULES) {
    if (rule.re.test(source)) return rule.id
  }
  return NONE
}

/** 关键字入库前缀（v3 变更 2：关键字入库，带前缀/索引便于检索） */
export const KEYWORD_PREFIX = '[关键字]'

/** 采集词表中的独立乘区属性与正式增益字段。 */
const EMBER_MARK_SCALING_LABEL = '烬痕积攒量提升'
const INDEPENDENT_ZONE_PERCENT_STATS = {
  异化系数: 'mutationCoeff',
  直伤倍率提升: 'directDmgMult',
  直伤倍率修正: 'directDmgMultFactor',
  决算倍率提升: 'settlementDmgMult',
  紊乱倍率提升: 'disorderBaseMult',
  乱流倍率提升: 'turbulenceBaseMult',
  紊乱失衡易伤下限: 'disorderStaggerFloor',
  耀变抗性穿透: 'radianceResPen',
  锐化增伤: 'sharpenDmgBonus',
  仅失衡易伤: 'staggerVulnerableOnly',
  烬痕比例: 'custom:emberMarkRatio',
  [EMBER_MARK_SCALING_LABEL]: 'custom:emberMarkAccumulationBonus',
  最终伤害比例: 'custom:finalDamageRatio',
  最终伤害: 'finalDmgBonus',
  一布之力比例: 'custom:bangbooMightRatio',
}

const SHARPEN_CRIT_DMG_LABEL = '锐爆伤害加成'

/** 阶段2 词表里的 stat 键对应的中文标签 */
export const STAT_LABELS = {
  ...Object.fromEntries(
    Object.entries(INDEPENDENT_ZONE_PERCENT_STATS).map(([label, stat]) => [stat, label]),
  ),
  hp: '生命值',
  inCombatHpPercent: '局内生命值',
  inCombatAtkPercent: '局内攻击力',
  inCombatDefPercent: '局内防御力',
  externalHpPercent: '局外生命值',
  externalAtkPercent: '局外攻击力',
  externalDefPercent: '局外防御力',
  atk: '攻击力（固定）',
  def: '防御力（固定）',
  dmgBonus: '增伤',
  skillDmgBonus: '招式增伤',
  skillMultiplierBonus: '招式倍率加成',
  critRate: '暴击率',
  critDmg: '暴击伤害',
  sharpenCritDmgBonus: SHARPEN_CRIT_DMG_LABEL,
  penRate: '穿透率',
  reduceDefense: '无视防御',
  resPen: '抗性穿透',
  mastery: '异常精通',
  anomalyControl: '异常掌控',
  anomalyControlPercent: '异常掌控%（局外）',
  impactPercent: '冲击力',
  energyRegen: '能量自动回复',
  energyRegenFlat: '能量回复（固定）',
  vulnerable: '失衡易伤',
  dmgReduction: '受到伤害降低',
  anomalyDuration: '异常持续时间',
  attributeAnomalyCritRate: '属性异常暴击率',
  attributeAnomalyCritDmg: '属性异常暴击伤害',
  attributeAnomalyDmgBonus: '属性异常增伤',
  anomalyReleaseDmgBonus: '异放增伤',
  anomalyReleaseMult: '异放倍率提升',
  anomalyReleaseMultFactor: '异放倍率修正',
  disorderDmgBonus: '紊乱增伤',
  turbulenceDmgBonus: '乱流增伤',
  anomalyReleaseCritRate: '异放暴击率',
  anomalyReleaseCritDmg: '异放暴击伤害',
  radianceDmgBonus: '耀变增伤',
  turbulenceCritRate: '乱流暴击率',
  turbulenceCritDmg: '乱流暴击伤害',
  radianceCritRate: '耀变暴击率',
  radianceCritDmg: '耀变暴击伤害',
  disorderCritRate: '紊乱暴击率',
  disorderCritDmg: '紊乱暴击伤害',
  directVulnerable: '直伤易伤',
  anomalyVulnerable: '异常易伤',
  pierce: '贯穿力',
  pierceDmgBonus: '贯穿增伤',
  special: '特殊',
}

/** 属性槽位里的 `<元素>属性伤害`（旧字样，**仍然识别**；输出统一走「增伤 + 元素槽」） */
const ELEMENT_STAT_RE = new RegExp('^' + elementName + '属性伤害$')
const ELEMENT_DAMAGE_RE = new RegExp(elementName + '属性伤害')

/** 元素（属性槽位里的 `<元素>属性伤害` 用它拆 elementFilter） */
const STANDARD_ELEMENTS = ['物理', '火', '冰', '电', '以太', '风']
export const ELEMENTS = [...STANDARD_ELEMENTS, '流明']

/**
 * 属性槽位下拉的选项集（界面用控件而非打字；`无` / `无法提取` 是显式选项）。
 *
 * **结构性原则（用户 2026-10-16）**：阶段1 的 `属性` 槽位写的是**工具语义**（工具字段的中文语义名），
 * **不是游戏字面**——游戏描述不合理的措辞在阶段1 就改写成工具语义（见 `GAME_LITERAL_REWRITES`），
 * 阶段2 因此只是「属性 → 字段键」的一张表。
 */
export const STAT_OPTIONS = [
  '增伤',
  '招式增伤',
  '属性异常增伤',
  '异放增伤',
  '异放倍率提升',
  '异放倍率修正',
  '乱流增伤',
  '耀变增伤',
  '紊乱增伤',
  ...Object.keys(INDEPENDENT_ZONE_PERCENT_STATS),
  '异放暴击率',
  '异放暴击伤害',
  '乱流暴击率',
  '乱流暴击伤害',
  '耀变暴击率',
  '耀变暴击伤害',
  '紊乱暴击率',
  '紊乱暴击伤害',
  '属性异常暴击率',
  '属性异常暴击伤害',
  '异常精通',
  '异常掌控',
  '暴击率',
  '暴击伤害',
  SHARPEN_CRIT_DMG_LABEL,
  '攻击力（局外）',
  '攻击力（局内）',
  '攻击力（固定）',
  '生命值',
  '生命值（局内）',
  '防御力',
  '减防',
  '抗性穿透',
  '穿透率',
  '穿透',
  '贯穿力',
  '贯穿增伤',
  '冲击力',
  '易伤',
  '失衡易伤',
  '失衡易伤（全局）',
  '直伤易伤',
  '异常易伤',
  '受到伤害降低',
  '能量自动回复',
  '持续时间',
  '异常持续时间',
  '技能等级',
]

/**
 * 动作槽位：**必须有**（缺即 `无法提取`，规格 §二）；`为/是/达到` 这类系词按 `提升` 归一。
 *
 * 用户 2026-10-16 二次确认（最终口径）：**动作表固定 4 个**：
 *   - `提升` / `降低` —— 作用于**目标**：易伤 `vulnerable` / `reduceDefense` / `resPen`；
 *   - `无视`           —— 无视防御 / 抗性 → `reduceDefense` / `resPen`；
 *   - `转化`           —— **转模，走专用槽位**（见 `CONVERT_SLOT_IDS`）：`kind='convert'`、`effect.value≡0`。
 * **「回复」已去掉**：`生命回复` / `立即回复 N 点能量` 这类既没有动作、阶段2 也查不到字段 →
 * 在阶段1 结束时按「可映射性预检」整条进**废原文**（见 `checkKeywordMappable`）。
 * 不进动作表的动词（`获得` / `视为` / `替代` / `进入…状态`）同样当条件用，或进废原文。
 * 除「转化」外，其余动作共用**常规 9 槽位**。
 */
export const ACTION_OPTIONS = ['提升', '降低', '无视', '转化']

/**
 * 转模（动作=`转化`）专用槽位（用户 2026-10-16 二次确认，字段对齐
 * `calculatorBuffService.normalizeConvert`）。`目标属性` 就是常规 `属性` 槽位（= `effect.stat`）；
 * 下面这 5 个是转模独有的，阶段二的字段区用它们**取代** 数值 / 单位。
 */
export const CONVERT_SLOT_IDS = [
  'convertFrom',
  'convertPanelSource',
  'convertRatio',
  'convertInitialBase',
  'convertCap',
]

/** 转模专用槽位中文名（文案定稿，用户 2026-10-16；括号里是它对应的 `normalizeConvert` 字段） */
export const CONVERT_SLOT_LABELS = {
  convertFrom: '读取属性', // convert.from
  convertPanelSource: '取哪一层', // convert.panelSource
  convertRatio: '折算比例', // convert.ratioPercent
  convertInitialBase: '折算门槛',
  convertCap: '上限', // convert.cap
}

/** 转模槽位的悬浮提示（界面直接显示，字典唯一来源在这里） */
export const CONVERT_SLOT_HINTS = {
  convertFrom: '读取属性：超过折算门槛的部分 × 折算比例 = 本条增益',
  convertPanelSource: '取哪一层：局外面板 / 局内转模前面板',
  convertRatio: '折算比例：百分数填法（150 = 150%）',
  convertInitialBase: '只折算超过门槛的部分，留空按零计算',
  convertCap: '上限：折算结果的绝对值上限（cap）',
}

/**
 * `convert.from` 取值（与 `normalizeConvert` 的 ATTRS 同源）。
 * **顺序即界面下拉顺序**（用户 2026-10-16）：常用属性在前 → `角色等级(level)`、`技能等级（特殊技）`
 * 在后（库里真有数据：蕾米埃尔 特殊技等级×150% → 增伤；希格莉德 等级×1200% → 攻击上限 720）→
 * 其余 4 个技能类别来源垫底保留。
 */
export const CONVERT_FROM_OPTIONS = [
  'hp',
  'atk',
  'def',
  'critRate',
  'critDmg',
  'mastery',
  'anomalyControl',
  'energyRegen',
  'penRate',
  'impact',
  'pierce',
  'level',
  'skillLevelSpecial',
  'skillLevelBasic',
  'skillLevelDodge',
  'skillLevelAssist',
  'skillLevelChainUltimate',
]

/** 读取属性中文名（阶段1 认词 + 界面下拉） */
export const CONVERT_FROM_LABELS = {
  hp: '生命值',
  atk: '攻击力',
  def: '防御力',
  critRate: '暴击率',
  critDmg: '暴击伤害',
  mastery: '异常精通',
  anomalyControl: '异常掌控',
  energyRegen: '能量自动回复',
  penRate: '穿透率',
  impact: '冲击力',
  pierce: '穿透值',
  level: '角色等级',
  skillLevelSpecial: '技能等级（特殊技）',
  skillLevelBasic: '技能等级（普通攻击）',
  skillLevelDodge: '技能等级（闪避）',
  skillLevelAssist: '技能等级（支援技）',
  skillLevelChainUltimate: '技能等级（连携技/终结技）',
}

/** 取哪一层（`convert.panelSource`） */
export const CONVERT_PANEL_SOURCE_OPTIONS = ['external', 'final']

/** 取哪一层中文名 */
export const CONVERT_PANEL_SOURCE_LABELS = {
  external: '进战外面板',
  final: '最终面板',
}

/** 目标槽位：`无` = 默认自身（规格 §二） */
const APPLY_TARGET_BY_LABEL = { 自身: 'self', 全队: 'team', 仅队友: 'teammates', 单角色增益: 'single' }
export const TARGET_OPTIONS = Object.keys(APPLY_TARGET_BY_LABEL)

/** 对象槽位（增益作用在谁 / 什么上） */
export const OBJECT_OPTIONS = ['当前招式', '装备者', '敌人', '能量']

/** 单位槽位：**只与数值成对**（`%` / `点`；纯数写 `无`） */
export const UNIT_OPTIONS = ['%', '点', '秒']

/** 层数槽位下拉（数值部分用 `stackMax` 数字输入，界面拼成 `最多 12 层`） */
export const STACK_OPTIONS = [NONE, UNABLE]

/** 时长槽位下拉（数值部分用 `durationSeconds` 数字输入，界面拼成 `15 秒`） */
export const DURATION_OPTIONS = [NONE, UNABLE]

const PROFESSIONS = Object.values(PROFESSION_ID_LABELS)
const beneficiaryProfessionCondition = (profession) => `仅${profession}代理人`
const PROFESSION_CONDITION_RE = new RegExp(`^仅(${PROFESSIONS.join('|')})代理人$`)
const countCondition = ({ profession, count }) => '队内' + profession + '恰好' + count + '人'
const COUNT_CONDITION_RE = new RegExp('^队内(' + PROFESSIONS.join('|') + ')恰好([123])人$')
const SINGLE_COUNT = /^(?:且)?(?:若|当)?(?:队伍中|队伍内|队内)\[?([^\]]{2})\]?(?:角色|代理人)(?:数量|人数)(?:为|是)([123])(?:人|名)?时$/
const LEGACY_MANUAL_STATE_CONDITION = '状态需手动启用'
const SITUATION_CONDITION_RE =
  /^(?:当|若|在)?(?:攻击(?:处于)?|(?:敌人|目标)处于)?(非失衡|失衡)(?:期|状态下?|状态期间)?(?:的?(?:敌人|目标))?(?:时|期间)?$/

function readApplySituationCondition(value) {
  if (/^失衡期与非失衡期(?:均生效|都生效)$/.test(value)) return 'global'
  const phase = SITUATION_CONDITION_RE.exec(value)?.[1]
  if (phase === '失衡') return 'stagger'
  return phase === '非失衡' ? 'non_stagger' : null
}

function isSupportedCondition(value) {
  return PROFESSION_CONDITION_RE.test(value) || COUNT_CONDITION_RE.test(value) || readApplySituationCondition(value) !== null
}

/** 条件列表按正式增益字段提供可编辑选项。 */
export const CONDITION_OPTIONS = [
  NONE,
  '攻击失衡敌人时',
  '攻击非失衡敌人时',
  ...PROFESSIONS.map(beneficiaryProfessionCondition),
  ...PROFESSIONS.flatMap((profession) => [1, 2, 3].map((count) => countCondition({ profession, count }))),
  UNABLE,
]

/**
 * 给界面用的下拉选项集（含 `无` / `无法提取` 这些显式选项）——**唯一来源**，随接口下发。
 * `元素` 是**多选**（`ELEMENTS`），`条件` 也是多值；其余槽位单值。
 */
export const SLOT_OPTIONS = {
  stat: [...STAT_OPTIONS, NONE, UNABLE],
  elements: [...ELEMENTS, NONE],
  action: [...ACTION_OPTIONS, UNABLE],
  value: 'number',
  unit: [...UNIT_OPTIONS, NONE],
  target: [...TARGET_OPTIONS, NONE, UNABLE],
  conditions: CONDITION_OPTIONS,
  teammateProfessions: [...PROFESSIONS, NONE, UNABLE],
  scope: SCOPE_OPTIONS,
  stacks: STACK_OPTIONS,
  enabledDefault: [NONE, '开启', '关闭'],
  duration: DURATION_OPTIONS,
  object: [...OBJECT_OPTIONS, NONE, UNABLE],
  // —— 转模（动作=转化）专用槽位
  convertFrom: [...CONVERT_FROM_OPTIONS, UNABLE],
  convertPanelSource: CONVERT_PANEL_SOURCE_OPTIONS,
  convertRatio: 'number',
  convertInitialBase: 'number',
  convertCap: 'number',
}

/** 槽位取值是否「阻断」（`无法提取`） */
export function isUnable(value) {
  if (value === UNABLE) return true
  if (Array.isArray(value)) return value.includes(UNABLE)
  return false
}

/** 该条有哪些槽位标了 `无法提取` → 阻断自动映射（规格 §二硬规则 7） */
export function unableSlotsOf(effect) {
  const slots = effect?.slots ?? {}
  return SLOT_IDS.filter((id) => isUnable(slots[id]))
}

/** 该槽位是不是「无值」（`无` / 空）——**界面默认隐藏**的判据（v3 变更 1） */
export function isEmptySlot(value) {
  if (value === null || value === undefined) return true
  if (Array.isArray(value)) return value.every((item) => isEmptySlot(item))
  const text = String(value).trim()
  return !text || text === NONE
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// ================================================================== 文本工具

// 保留已核对的通用属性术语，供离线重跑旧详情或词表暂不可用时使用。
const NANOKA_TERM_FALLBACKS = {
  3000015: '锐暴伤害',
  3000039: '[毁伤]',
}

/** 展开空术语标签，再去富文本、运行时模板和图标占位。 */
export function cleanNanokaText(raw, termNames) {
  return String(raw ?? '')
    .replace(/<Term:(\d+)>\s*<\/Term>/g, (_, id) => {
      const name = termNames?.[id]
      return typeof name === 'string' && name.trim() ? name.trim() : NANOKA_TERM_FALLBACKS[id] ?? ''
    })
    .replace(/<IconMap:[^>]*>/g, '')
    .replace(/\{[^{}]*\}/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/\\n/g, '\n')
    .replace(/\r/g, '')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

/** 抽一个片段里的全部数值：`{ value, unit, percent }`（`12%` → 12） */
export function extractNumbers(text) {
  const out = []
  const re = /\d+(?:\.\d+)?%?/g
  let match
  while ((match = re.exec(String(text ?? ''))) !== null) {
    const raw = match[0]
    const percent = raw.endsWith('%')
    const value = Number(percent ? raw.slice(0, -1) : raw)
    if (!Number.isFinite(value)) continue
    out.push({ value, unit: percent ? '%' : '点', percent })
  }
  return out
}

/** 抬头句的「前提头」特征（用于把 `前提：效果` 这类写在同一个子句里的情况拆开） */
const PREMISE_HEAD_RE =
  /时|若|存在|触发|达到|大于|不足|处于|状态|条件|队伍|敌人|目标|持有|装备|发动|命中|持续|以上|以下|每/
// 没有逗号时，只有后半句另起受益者才拆。对当前一击无视防御等限制保留原句。
const ELEMENT_TRIGGER = new RegExp('^[^%]*?造成' + elementName +
  '(?:属性)?(?:贯穿|锐化)?伤害(?:时|后)(?=(?:自身|装备者|全队(?:角色)?)(?:的)?(?:攻击力|防御力|暴击|异常精通|穿透率|造成的|获得))')

/** 把 `前提：效果` 拆成两个子句（`：` 不在括号里、且前半句像前提时才拆） */
function splitClauseAtColon(clause) {
  const colon = [...clause.matchAll(/\[[^\]]*\]|【[^】]*】|「[^」]*」|[：:]/g)]
    .find(([token]) => token === '：' || token === ':')
  const index = colon?.index ?? -1
  if (index <= 0) return [clause]
  const head = clause.slice(0, index)
  const tail = clause.slice(index + 1).trim()
  if (!tail) return [clause]
  if (!PREMISE_HEAD_RE.test(head) && !/(?:获得|获取|施加)\[[^\]]+\]效果$/.test(head)) return [clause]
  return [`${head}：`, tail]
}

/**
 * 切句：先按 `。；\n` 切「句（unit）」，再按 `，,` 切「子句」。返回 `[{ text, clauses }]`。
 *
 * ⚠ **抬头句合并**（用户 2026-10-16 报的 bug）：以 `：` 结尾的「抬头句」（如
 * 「…时发动：」「…时触发：」）**并入下一句**，因为它的作用范围就是它引领的那句描述。
 * 不合并的话，抬头句会变成独立的一句并让 `prefix` 泄漏到后面**别的句子**上
 * （实例：烬火追魂第 4 句凭空多出「下一次普通换入、快速支援、招架支援换入前场时发动」，
 * 还因此误判出「限定招式：招架支援 + 快速支援」）。
 */
export function splitUnits(text, extraAbility = false) {
  const cleaned = cleanNanokaText(text)
  if (!cleaned) return []
  // 分号是硬边界，连悬空的“时触发：”也不能并入分号后的正文。
  return cleaned.split(/[；;]/).flatMap(section => {
    const merged = []
    for (const part of section.split(/[。\n]/)) {
      const unit = part.trim()
      if (!unit) continue
      const previous = merged.at(-1)
      if (previous && /[：:]$/.test(previous)) merged[merged.length - 1] += unit
      else merged.push(unit)
    }
    // 仅额外能力段首明示的编队门槛可以跨句。普通招式、状态与命中条件仍按句解析。
    const head = extraAbility && /^([^：:，,]+时触发)\s*[：:]/.exec(merged[0])?.[1]
    const teamGate = head && TEAMMATE_REQUIREMENT_RE.test(head) ? head : null
    return merged.map(unit => {
      const clauses = []
      for (const clause of (unit.match(/(?:\[[^\]]*\]|[^，,\[]|\[(?![^\]]*\]))+/g) ?? [])
        .map(item => item.trim())
        .filter(Boolean)) {
        const trigger = ELEMENT_TRIGGER.exec(clause)?.[0]
        if (trigger) clauses.push(trigger, clause.slice(trigger.length))
        else clauses.push(...splitClauseAtColon(clause))
      }
      return { text: unit, clauses, ...(teamGate ? { teamGate } : {}) }
    })
  })
}

/** 判定用的文本：去掉角色 / 音擎自身名与 `N号` 这类名字里的数字（「11号」的 11 不是增益数值） */
export function numberSafeText(text, selfNames = []) {
  let out = String(text ?? '')
  for (const name of selfNames) {
    if (!name) continue
    out = out.split(name).join('')
  }
  return out.replace(/[「」]?\d+号[「」]?/g, '')
}

/**
 * 抽「增益数值」token：与 `extractNumbers` 同口径，但**剔掉自身名里的数字**
 * （「11号」的 11 不是增益数值；判定靠数字后面紧跟 `号`）。
 */
function gainNumbers(text) {
  const source = String(text ?? '')
  const out = []
  const re = /\d+(?:\.\d+)?%?/g
  let match
  while ((match = re.exec(source)) !== null) {
    const raw = match[0]
    if (source[match.index + raw.length] === '号') continue
    const percent = raw.endsWith('%')
    const value = Number(percent ? raw.slice(0, -1) : raw)
    if (!Number.isFinite(value)) continue
    out.push({ value, unit: percent ? '%' : '点', percent, index: match.index, end: re.lastIndex })
  }
  return out
}

/**
 * 层数：**`层` 不是单位**（规格 §二硬规则 1）。
 * 只认「叠层」语义（`最多(叠加) N 层` / `每层`）；`充能 / 资源层数` 不算（走「不产条」）。
 */
// “每秒最多获得一层”限制获取频率，“达到三层时”限制触发，两者都不是总层数。
const STACK_COUNT = '(?:\\d+|[一二两三四五六七八九十]{1,3})'
const STACK_LIMIT = new RegExp(
  '(?:(?:最多|至多|最高|上限(?:为|是)?)(?:可|可以)?(?:被)?(?:叠加|叠|拥有|持有|累积|累计)?(?:至|到)?|叠加(?:至|到)?|可叠至)' +
  '\\s*(' + STACK_COUNT + ')\\s*(层|次)',
)
const STACK_RATE = /(?:秒内|每[\d.]+秒|每名|每个|每种|每次|同一(?:个)?招式|单次)[^，。；]*(?:最多|至多)[^，。；]*(?:获得|提供|叠加|累积|累计|施加)[一二两三四五六七八九十\d]+层/
export const STACK_GATE = /(?:叠满|满层|达到层数上限|叠加(?:至|到)(?:最大层数|层数上限)|(?:拥有|持有|达到|叠加到|叠加至|叠至|满|层数大于等于)[一二两三四五六七八九十\d]+层(?:该|此)?(?:\[[^\]]+\])?(?:增益)?(?:效果)?)(?:后|时|期间)/
const LAYER = /每(?:拥有|有|持有|获得|叠加|累积|累计)?(?<amount>[一二两三四五六七八九十\d]+)?层(?!充能|资源|(?:增益)?(?:效果)?(?:单独|独立)结算)(?<name>\[[^\]]+\])?/
const PERIODIC_INCREMENT = /^每(?:隔)?\d+(?:\.\d+)?秒(?=(?:该|此)(?:增益)?效果额外(?:提升|提高|增加))/
const STACK_TOTAL = /^(?:该(?:增益)?效果)?(?:最多|至多|最高)(?:额外)?(?:提升|增加|提高)(\d+(?:\.\d+)?)(点|%)$/
const STACK_BENEFIT = /提升|增加|提高|降低|减少|无视|转化|转换/
const STACK_GRANT = /(?:获得|施加|获取|提供|累积|累计)(?:了)?(?:[一二两三四五六七八九十\d/]+层)?(\[[^\]]+\])(?:效果|状态)?(?:[（(].*)?$/

function stackCount(text) {
  if (/^\d+$/.test(text)) return Number(text)
  const digits = '零一二三四五六七八九'
  const [tens, ones] = text.replace('两', '二').split('十')
  if (ones == null) return digits.indexOf(tens)
  return (tens ? digits.indexOf(tens) : 1) * 10 + digits.indexOf(ones)
}

export function readStackInfo(text) {
  const limits = new Set()
  let perStack = false
  for (const clause of String(text ?? '').split(/[，,。；]/)) {
    if (/(?:层|所有)(?:充能|资源)/.test(clause) || STACK_GATE.test(clause) || STACK_RATE.test(clause)) continue
    const match = STACK_LIMIT.exec(clause)
    if (match && !clause.slice(0, match.index).endsWith('每') && (match[2] === '层' || /叠加/.test(match[0]))) {
      const count = stackCount(match[1])
      if (Number.isSafeInteger(count) && count > 0) limits.add(count)
    }
    if (LAYER.test(clause) || PERIODIC_INCREMENT.test(clause)) perStack = true
  }
  return { maxStacks: limits.size === 1 ? [...limits][0] : null, perStack, mentioned: limits.size > 0 || perStack }
}

/**
 * 时长：`持续 15 秒` → 15（`时长` 独立槽位：不进数值、阶段2 不转化，规格 §二硬规则 4）。
 * 「N 秒内最多触发一次」是**触发上限**（条件），不是时长，先剔掉再判。
 * 「该效果的**持续时间**提升 2 秒」里 `持续时间` 是**属性**（不是时长槽位）→ 不标 `无法提取`。
 */
export function readDurationInfo(text) {
  const source = String(text ?? '').replace(/\d+\s*秒内最多触发[^，。；]*/g, '')
  const match = /持续(?:时间)?(?:为)?\s*(\d+(?:\.\d+)?)\s*秒/.exec(source)
  const durationAsStat = /持续时间(?:提升|增加|延长|缩短|降低|减少)/.test(source)
  const vague = /持续(?:时间)?\s*(?:一段|数|若干)?\s*(?:秒|时间)/.test(source)
  const mentioned =
    match !== null || /时限|持续时间限制|限制时间/.test(source) || (vague && !durationAsStat)
  return {
    seconds: match ? Number(match[1]) : null,
    mentioned,
  }
}

const CONVERT_VERB_RE = /转化|转换为|换算为|转为/

function scalingParts({ sourceText, targetText, unit, convertFrom, convertInitialBase,
  convertRatio, convertCap, totalCap, maximumGain, releaseElements }) {
  return {
    targetText, unit, convertFrom, convertInitialBase, convertRatio, convertCap, totalCap, maximumGain,
    ...(releaseElements ? { releaseElements } : {}),
    convertPanelSource: readPanelSource(sourceText, convertFrom),
    fromLabel: CONVERT_FROM_LABELS[convertFrom] ?? '',
    reason: '',
  }
}

function readPanelSource(text, from) {
  if (/最终面板|局内|最终值/.test(text)) return /局外|初始/.test(text) ? UNABLE : 'final'
  if (/局外|初始/.test(text) || from === 'level') return 'external'
  // 未标明的普通属性默认读取局内转模前面板，并在生成效果时提示核对。
  return 'final'
}

export function isConvertClause(text) {
  const source = String(text ?? '')
  return CONVERT_VERB_RE.test(source) || planScalingClauses(source.split(/[，,]/)).conversions.size > 0
}

/**
 * 读「转模」（动作=`转化`）的专用槽位：来源属性 / 取值层 / 比例% / 折算门槛 / 上限。
 * 读不出的槽位一律 `无法提取`（**不许拿 `无` 糊过去**；那条进阶段二等用户补）。
 *
 * 两种句式都认：
 *   1. 显式转化动词：`每1点攻击力转化为1.5点生命值`
 *   2. 按点转模：`每点超过的异常掌控会使得该效果的暴击率额外提升0.7%`
 *
 * @param {string} text 该条关键字所在的完整文本（本子句 + 条件前缀）
 * @returns {{ convertFrom:string, convertPanelSource:string, convertRatio:number|string,
 *   convertInitialBase:number|string|null, convertCap:number|string|null, fromLabel:string, targetText:string, reason:string }}
 */
export function readConvertParts(text) {
  const source = String(text ?? '').replace(/％/g, '%')
  const [scaling] = planScalingClauses(source.split(/[，,]/)).conversions.values()
  if (scaling) return scalingParts(scaling)
  const marker = CONVERT_VERB_RE.exec(source)
  const before = marker ? source.slice(0, marker.index) : source
  const after = marker ? source.slice(marker.index + marker[0].length) : source
  // 「…会使得/使/令 X 提升 Y」：转模的目标属性在「使得」之后
  const pivot = /(?:会?使得|令|使)/.exec(after)
  const targetText = pivot ? after.slice(pivot.index + pivot[0].length) : after

  const convertFrom = readScalingSource(before) ?? UNABLE

  const convertPanelSource = readPanelSource(before, convertFrom)

  // 比例：取「转化」后面**第一个**数值（`1点攻击力转化为1.5点生命值` → 1.5）；
  // 「上限 / 基础值」那两个数字不算比例，先剔掉。
  const ratioSource = after
    .replace(/上限\s*(?:为)?\s*[:：]?\s*\d+(?:\.\d+)?\s*%?/g, '')
    .replace(/(?:基础值|初始值)\s*[:：]?\s*\d+(?:\.\d+)?\s*%?/g, '')
  const ratioTokens = gainNumbers(ratioSource)
  const convertRatio = marker && ratioTokens.length === 1 ? ratioTokens[0].value : UNABLE

  const explicitBase = /(?:基础值|初始值)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*%?/.exec(source)
  // 「每点**超过** X 的…」/「大于 X 的部分」/「超出部分」：X 是**基础值**（不参与折算的那部分），
  // 用户 2026-10-16 报的坑：不落基础值 → 阶段2 会把全部来源值都折算进去（多算 X）。
  const exceedBase =
    /(?:超过|大于|高于|超出|多于)\s*(\d+(?:\.\d+)?)\s*(?:点|%|层)?/.exec(source) ??
    /(?:超过|大于|高于|超出|多于)[^，。；]{0,8}?(\d+(?:\.\d+)?)/.exec(source)
  const capMatch = /上限\s*(?:为)?\s*[:：]?\s*(\d+(?:\.\d+)?)\s*%?/.exec(source)

  return {
    convertFrom,
    convertPanelSource,
    convertRatio,
    convertInitialBase: explicitBase ? Number(explicitBase[1]) : exceedBase ? Number(exceedBase[1]) : null,
    convertCap: capMatch ? Number(capMatch[1]) : null,
    fromLabel: CONVERT_FROM_LABELS[convertFrom] ?? '',
    targetText,
    reason: convertFrom === UNABLE && convertRatio === UNABLE ? '转模的来源属性与比例都读不出' : '',
  }
}

/** 层数槽位文本（`最多 12 层` / `无` / `无法提取`） */
export function formatStacks(maxStacks, value) {
  if (value === UNABLE || value === NONE) return value
  if (Number.isFinite(Number(maxStacks)) && Number(maxStacks) > 0) return `最多 ${maxStacks} 层`
  return UNABLE
}

/** 时长槽位文本（`15 秒` / `无` / `无法提取`） */
export function formatDuration(seconds, value) {
  if (value === UNABLE || value === NONE) return value
  if (Number.isFinite(Number(seconds)) && Number(seconds) > 0) return `${seconds} 秒`
  return UNABLE
}

/**
 * 关键字 → 一行人类可读文本：`属性=… 动作=… 数值=… 单位=… 目标=… 条件=… 层数=… 时长=… 对象=…`
 * 动作=`转化` 时，后面再补**转模专用槽位**（来源属性 / 取值层 / 比例% / 折算门槛 / 上限）。
 */
export function formatKeywordSlots(slots, convert = null) {
  const show = (value) => {
    if (Array.isArray(value)) return value.join(' + ')
    if (value === null || value === undefined || value === '') return NONE
    return String(value)
  }
  const parts = SLOT_IDS.map((id) => `${SLOT_LABELS[id]}=${show(slots?.[id])}`)
  if (convert) {
    for (const id of CONVERT_SLOT_IDS) {
      parts.push(`${CONVERT_SLOT_LABELS[id]}=${show(convert?.[id])}`)
    }
  }
  return parts.join(' ')
}

/**
 * 关键字入库行（v3 变更 2）：`[关键字] 属性=…`；一条原文有 N 条关键字时带**序号索引**便于检索。
 * 只有一条时写 `[关键字]`，多条时写 `[关键字 1]`、`[关键字 2]`…
 */
export function formatKeywordLine(slots, index = 0, total = 1, convert = null) {
  const prefix = total > 1 ? `[关键字 ${index + 1}]` : KEYWORD_PREFIX
  return `${prefix} ${formatKeywordSlots(slots, convert)}`
}
/**
 * 一段原文的入库文本：`原文：…` + N 行 `[关键字] …`（**追加不覆盖**，规格 §四）。
 * v3：原文与关键字**都**入库，没有"选不选进"的开关；**废原文不入库**（只管传本条的关键字）。
 */
export function formatSourceBlock({ rawText, effects } = {}) {
  const list = Array.isArray(effects) ? effects : []
  const lines = [`原文：${String(rawText ?? '').trim()}`]
  list.forEach((effect, index) => {
    const slots = effect?.slots ?? effect
    const convert =
      slots?.action === '转化' || effect?.convert ? (effect?.convert ?? null) : null
    lines.push(formatKeywordLine(slots, index, list.length, convert))
  })
  return lines.join('\n')
}

// ================================================================== 招式目标

/**
 * 招式名 → 招式大类（复用仓库 `SkillCategoryId` 口径）。
 * **顺序即优先级**：越具体的越靠前（`强化特殊技` 必须先于 `特殊技`）。
 */
export const SKILL_LIMIT_RULES = [
  { name: '强化特殊技', skillType: 'specialEnhanced' },
  { name: '特殊技', skillType: 'special' },
  { name: '普通攻击', skillType: 'basic' },
  { name: '冲刺攻击', skillType: 'dash' },
  { name: '闪避反击', skillType: 'dodgeCounter' },
  { name: '闪避', skillType: 'dodge' },
  { name: '招架支援', skillType: 'assist' },
  { name: '快速支援', skillType: 'assist' },
  { name: '支援突击', skillType: 'assist' },
  { name: '支援技', skillType: 'assist' },
  { name: '支援攻击', skillType: 'assist' },
  { name: '连携技', skillType: 'chain' },
  { name: '终结技', skillType: 'ultimate' },
  { name: '追加攻击', skillType: 'followUp' },
]

/** 招式限定句里容易出现、但不是招式名的词（防误判） */
const SKILL_LIMIT_STOPWORDS = ['招式', '技能', '伤害', '增益']

/**
 * 从一段文本里找出「被限定的招式」。
 * 判据：命中 `SKILL_LIMIT_RULES` 里的招式名（`[普通攻击]` / `强化特殊技` 都算）。
 * `招式` / `技能` 这类泛称**不算**限定（否则任何增益句都会被判成"限定招式"）。
 */
export function detectSkillLimits(text) {
  const source = String(text ?? '')
  if (!source) return []
  const found = []
  const typeText = source.replace(BRACKETED_SKILL_TITLE_RE, '')
  for (const rule of SKILL_LIMIT_RULES) {
    if (SKILL_LIMIT_STOPWORDS.includes(rule.name)) continue
    const namedPattern = new RegExp(String.raw`\[${rule.name}[：:]([^\]]+)\]`, 'g')
    for (const match of source.matchAll(namedPattern)) {
      const title = `${rule.name}：${match[1]}`
      if (!found.some((item) => item.title === title)) found.push({ ...rule, title })
    }
    if (typeText.includes(rule.name)) found.push({ ...rule })
  }
  // 更具体的招式名命中时，吃掉被它包含的泛称（同一个招式，不该算两条限定）
  const suppress = [
    ['强化特殊技', '特殊技'],
    ['闪避反击', '闪避'],
    ['招架支援', '支援技'],
    ['快速支援', '支援技'],
    ['支援突击', '支援技'],
  ]
  let out = found
  for (const [specific, generic] of suppress) {
    if (out.some((item) => item.name === specific)) {
      out = out.filter((item) => item.name !== generic || item.title || typeText.includes(`[${generic}]`))
    }
  }
  return out
}

const SKILL_NAMES_PATTERN = SKILL_LIMIT_RULES.map(({ name }) => name).join('|')
const BRACKETED_SKILL_TITLE_RE = new RegExp(String.raw`\[(?:${SKILL_NAMES_PATTERN})[:：][^\]]+\]`, 'g')
const SKILL_NAME_PATTERN = String.raw`(?:\[(?:${SKILL_NAMES_PATTERN})(?:[:：][^\]]+)?\]|(?:${SKILL_NAMES_PATTERN}))`
const SKILL_LIST_PATTERN = String.raw`${SKILL_NAME_PATTERN}(?:\s*(?:以及|[、和与及或])\s*${SKILL_NAME_PATTERN})*`
const SKILLS_HITTING_PATTERN = String.raw`${SKILL_LIST_PATTERN}命中[^，。；]*?时`
const BENEFITING_SKILL_RE = new RegExp(
  [
    String.raw`${SKILL_LIST_PATTERN}(?=\s*(?:的|(?:对(?:其|目标|敌人))?所?造成|(?:锐[化爆暴])?伤害|暴击(?:率|伤害)|(?:也|还|将|可)*无视|受益|生效|累积蓄力时长的额外伤害))`,
    String.raw`${SKILL_LIST_PATTERN}(?=对(?:处于)?(?:非)?失衡(?:状态)?下?的(?:目标|敌人)造成)`,
    String.raw`${SKILL_LIST_PATTERN}(?=对(?:拥有|带有|处于)\[[^\]]+\](?:标记|状态)?的(?:目标|敌人)造成)`,
    String.raw`${SKILLS_HITTING_PATTERN}(?=所?造成的?伤害)`,
    String.raw`(?:仅对|仅限|限定)\s*${SKILL_LIST_PATTERN}`,
  ].join('|'),
  'g',
)
const CURRENT_SKILL_PREMISE_RE = new RegExp(
  String.raw`在${SKILL_LIST_PATTERN}中|${SKILLS_HITTING_PATTERN}|下(?:一)?次发动${SKILL_LIST_PATTERN}时`,
)
const SKILL_HIT_RE = new RegExp(SKILLS_HITTING_PATTERN)

/** 按效果限定招式。「在某招式中」可以明确「招式造成的伤害」的指代范围。 */
function detectBenefitingSkills(effectText, effectPremises) {
  const text = effectText.replace(/\[[^\]]+\]\s*状态/g, '状态')
  const explicit = [...text.matchAll(BENEFITING_SKILL_RE)].map(([name]) => name)
  if (explicit.length) return detectSkillLimits(explicit.join('、'))
  const premises = effectPremises.map((premise) => premise.replace(/\[[^\]]+\]\s*状态/g, '状态'))
  if (/^招式(?:所)?造成的?伤害/.test(text)) {
    const currentSkillMentions = premises.map((premise) => CURRENT_SKILL_PREMISE_RE.exec(premise)?.[0]).filter(Boolean)
    return currentSkillMentions.length === 1 ? detectSkillLimits(currentSkillMentions[0]) : []
  }
  if (!/(?:该|此|本|当前)招式/.test(text)) return []
  const referenced = premises.map(detectSkillLimits).filter((limits) => limits.length)
  return referenced.length === 1 ? referenced[0] : []
}

// 只给明确的并列受益项补齐非标准招式名。不能从一串限定中悄悄丢掉中间的未知招式。
const NAMED_BENEFIT = /(\[[^\]]+\](?:\s*(?:以及|[、和与及或])\s*\[[^\]]+\])*)(?:效果)?(?:的|对(?:其|目标))?(?:所?造成的?)?(?:暴击(?:率|伤害)|伤害(?:无视|提升|提高|增加)|无视|穿透率)/
const CURRENT_ACTION = /(?:本次|此次|该|当前)(?:招式|攻击)|招式(?:的|将会|将|对其|对目标|所?造成|剩余时间内)/
const SHORT_CONTINUATION = /^(?:且|并且|并|同时)?(?:暴击率|暴击伤害|无视|穿透率)/
const DAMAGE_SUBJECT = /^(?:且|同时|并)?(?:无视|使本次攻击|伤害提升|造成的(?:贯穿|物理|以太|火|冰|电|风)?伤害)/
const MOVE_IN_ACTION = new RegExp(String.raw`(${SKILL_LIST_PATTERN})(?:的(?:连续斩击|终结一击|最后一击|激光|重击)|重击)?(?:命中[^，。；]*?时|造成伤害时|中|(?:发动)?期间|的打断等级|招式攻击期间)`)

// 只把原文明示的某一击缩小到这一段。“最后一击”缺少明确分段时不按列表顺序猜。
function narrowHit(limits, text, local) {
  return limits.map(limit => {
    if (!limit.title || !text.includes('[' + limit.title + ']')) return limit
    const suffix = text.split('[' + limit.title + ']').at(-1)
    const part = /^(?:中发动|的)?(终结一击|最后一击|第[一二三四五六七八九十\d]+段)/.exec(suffix)?.[1] ??
      /^(?:中发动|的)([一-龥]{2,10}击)(?=命中|造成|期间|时|，|$)/.exec(suffix)?.[1]
    if (!part) return limit
    const title = normalizeSkillName(limit.title)
    const names = local.filter(s => normalizeSkillName(s.name).startsWith(title + '·') ||
      normalizeSkillName(s.name).startsWith(title + '第'))
    if (!names.length) return limit
    return { ...limit, segment: part }
  })
}

function matchPart(name, segment) {
  if (/^第.*段$/.test(segment)) {
    return name.replace(/^第/, '').replace(/最[大小]$/, '') === segment.slice(1)
  }
  if (/^(?:终结|最后)一击$/.test(segment)) return /^(?:终结|最后)一击$/.test(name)
  return name === segment
}

function benefitList(text, local) {
  const list = NAMED_BENEFIT.exec(text)?.[1]
  if (!list) return null
  const names = stateLabelNames(list)
  const known = detectSkillLimits(list)
  const extra = names.filter(name => !detectSkillLimits('[' + name + ']').length)
  if (!extra.length || /异常|紊乱|异放|耀变|乱流|强击|风化|灼烧|毁伤|锐化/.test(extra.join(''))) return null
  const recognized = extra.some(name => local.some(s => s.damageType === 'normal' &&
    [name, name + '·额外'].some(title => normalizeSkillName(s.name) === normalizeSkillName(title))))
  if (!recognized && !known.length) return null
  return [...known, ...extra.map(name => ({ name, title: name, untyped: true }))]
}

// 同句局部指代优先。附带的“命中时”不能限定此后所有增益，只有指明本次攻击或省略受益招式时才回查。
function relatedSkills({ group, before, pending, prior, context, local, damage, selfNames }) {
  if (/(?:敌人|敌方|目标)(?:的)?(?:防御力|[^，。；]{0,8}抗性)(?:降低|减少|下降)/.test(group)) return { limits: [] }
  if (damage?.aliases) {
    return { limits: damage.aliases.flatMap(s => detectSkillLimits('[' + s.title + ']').map(move => ({
      ...move, ...(s.projectile ? { projectile: damage.alias } : { alias: damage.alias }),
    }))) }
  }
  if (damage?.mechanic) {
    const limits = damage.owner ? detectSkillLimits(damage.owner) : []
    if (damage.checkParts) {
      for (const limit of limits) {
        const sources = limit.title && context?.moveText?.(limit.title)
        if (sources?.length === 1) limit.description = sources[0].text
      }
    }
    return { limits: damage.segment ? limits.map(s => ({ ...s, segment: damage.segment })) : limits }
  }
  if (!damage) {
    const preceding = before.at(-1) ?? ''
    const counter = /^后(?:继|续)反击造成的伤害/.test(group) && /成功格挡攻击时\s*$/.test(preceding)
    const finishing = /^([\u4e00-\u9fa5]{1,6}终结)一击造成的伤害/.exec(group)
    if (counter || finishing && preceding.endsWith(finishing[1] + '一击时')) {
      const parent = counter ? detectSkillLimits(before.at(-2) ?? '') : []
      const parts = local.filter(s => {
        if (s.creationSource !== 'nanoka' || s.damageType !== 'normal') return false
        if (counter) return s.name.endsWith('·格挡反击') && parent.some(p => s.name.startsWith(p.name + '：'))
        return s.name.includes(finishing[1] + '伤害倍率') || s.name.endsWith('·' + finishing[1] + '一击')
      })
      if (parts.length && (counter ? parts.length === parent.length && parent.every(p =>
        parts.some(s => s.name.startsWith(p.name + '：'))) : parts.length === 1)) {
        return { limits: parts.map(s => ({ title: s.name, name: s.name, eventType: s.damageType })),
          note: '仅指向原文所述的反击或终结段，请核对后启用' }
      }
      return { limits: [{ name: counter ? '格挡反击' : finishing[1] + '一击' }], note: '命中段无法唯一确定' }
    }
    const consumed = /^(?:且|并)?\[([^\]]+)\]造成的伤害(?:额外)?提升/.exec(group)?.[1]
    if (consumed && before.some(s => s.includes('消耗') && s.endsWith('[' + consumed + ']'))) {
      return { limits: [{ title: consumed, name: consumed, untyped: true }], note: '只限该次消耗所产生的同名伤害' }
    }
    if (/^该招式的\[[^\]]+\]积攒量/.test(group) && /^下次发动.+使目标积攒.+时$/.test(preceding)) {
      const limits = detectSkillLimits(preceding)
      return { limits: limits.length ? limits : [{ name: '该招式' }], note: '只限下一次发动的招式，请核对变体后启用' }
    }
    const joint = /^(\[[^\]]+[：:][^\]]+\])及其触发\[([^\]]+)\]的伤害无视/.exec(group)
    const namedEvent = /^([^\[\]]*)\[([^\]]+)\]造成的伤害无视/.exec(group)
    const label = joint?.[2] || namedEvent?.[2]
    if (label && !detectSkillLimits('[' + label + ']').length &&
        (joint || selfNames.includes(namedEvent[1]) || !namedEvent[1])) {
      const root = joint && normalizeSkillName(joint[1].slice(1, -1))
      const event = normalizeSkillName(label)
      const matching = local.filter(s => {
        const name = normalizeSkillName(s.name)
        return root ? name === root + '·' + event : name === event || name.endsWith('·' + event)
      })
      if (matching.length && matching.every(s => s.damageType === matching[0].damageType)) {
        const limits = joint ? detectSkillLimits(joint[1]) : []
        return { limits: limits.concat(matching.map(s => ({ name: s.name, title: s.name, eventType: s.damageType }))),
          note: '按明确点名的伤害段限定，请核对本体和额外结算范围' }
      }
    }
  }
  const named = !damage && benefitList(group, local)
  if (named) return { limits: named, note: '已按实际招式名称关联特殊攻击，请核对适用的伤害段' }
  const previous = before.at(-1) ?? ''
  if (damage?.release) {
    if (damage.pair) return { limits: [damage.pair] }
    const trigger = before.slice(-3).find(c => /命中.*时$/.test(c))
    const limits = detectSkillLimits(trigger).length ? detectSkillLimits(trigger)
      : detectSkillLimits('[' + (context?.skillTitle || '') + ']').filter(s => s.title)
    return { limits }
  }
  if (damage) {
    const prefix = damage.prefix
    const named = benefitList(prefix + '伤害提升', local)
    if (named?.length) return { limits: named }
    const direct = detectSkillLimits(prefix)
    if (direct.length) return { limits: direct }
  }
  const explicit = damage ? [] : detectBenefitingSkills(group, [])
  if (explicit.length) {
    for (const limit of explicit) {
      if (limit.title && group.includes('强化版[' + limit.title + ']')) limit.enhanced = true
    }
    const first = /^([^\[\]]*)(\[[^\]]+\])$/.exec(previous)
    const leading = first && (!first[1] || selfNames.includes(first[1]) || selfNames.includes(first[1].replace(/^「|」$/g, '')))
      ? first[2] : null
    if (leading && group.startsWith('[') && detectSkillLimits(leading).length) {
      return { limits: detectSkillLimits(leading + '、' + group), note: '同一列表跨逗号，已合并前一项，请核对' }
    }
    return { limits: explicit }
  }
  if ((SHORT_CONTINUATION.test(group) || /^对(?:普通|精英|首领)敌人造成的伤害额外/.test(group)) &&
    prior?.skillLimits?.length && !pending.length && !prior.convert &&
    /(?:暴击率|暴击伤害|增伤|穿透率|抗性穿透|减防)/.test(prior.slots.stat)) {
    return { limits: prior.skillLimits, note: '与紧邻的前项共用招式范围，请核对' }
  }
  const refers = CURRENT_ACTION.test(group) || SHORT_CONTINUATION.test(group) && /本次攻击必定/.test(previous)
  if (refers) {
    const byResource = consumedLimits(group, before, context, detectSkillLimits)
    if (byResource) return byResource
    const alias = /发动\[([^\]]+攻击)\]时$/.exec(previous)?.[1]
    if (alias && context?.actionOwners && !detectSkillLimits(previous).length) {
      const owners = context.actionOwners(alias)
      const limits = owners.flatMap(s => detectSkillLimits('[' + s.title + ']').map(move => ({ ...move, segment: s.part })))
      if (limits.length) return { limits, note: '按招式说明中明确发动的[' + alias + ']关联' +
        (owners.some(s => s.mixed) ? '，包含复合攻击，请核对各段后启用' : '，请核对招式范围') }
      return { limits: [{ name: alias }], note: '未找到对应的攻击说明，需核对招式' }
    }
    const event = /触发\[([^\]]+)\](?:效果)?时招式/.exec(group)?.[1] ??
      (/^消耗\d+层/.test(previous) && /触发\[([^\]]+)\](?:效果)?时$/.exec(before.at(-2))?.[1] || undefined) ??
      /触发\[([^\]]+)\](?:效果)?时$/.exec(previous)?.[1]
    if (event && context?.hitOwners) {
      const sources = context.hitOwners(event).filter(s => s.raw !== before.concat(group).join('，'))
      const owner = MOVE_IN_ACTION.exec(previous)?.[1] ?? (sources.length === 1 ? sources[0].owner : '')
      const variants = triggeredVariants(detectSkillLimits(owner), event, local)
      if (variants) return variants
      if (sources.length === 1) return { limits: detectSkillLimits(sources[0].owner), note: '沿用' + describeSource(sources[0]) + '触发的[' + event + ']，请核对适用招式' }
      if (sources.length > 1) return { limits: [{ name: event }], note: '同名触发对应多组招式，需人工确认' }
    }
  }
  if (refers || damage || DAMAGE_SUBJECT.test(group) && /命中.*时$|造成伤害时$/.test(previous)) {
    const recent = /招式攻击期间.*时$/.test(previous) && /招式剩余时间内/.test(group) ? [previous] : before.slice(-3)
    if (refers && /^或.*发动\[.+\]时$/.test(previous) && /中发动/.test(recent.at(-2) ?? '')) {
      return { limits: detectSkillLimits(recent.slice(-2).join('、')), note: '同一招式效果有并列触发，请核对各自的命中段' }
    }
    const matches = recent.map(c => MOVE_IN_ACTION.exec(c)?.[1] ??
      (damage?.count || refers ? /发动(?:蓄力完成后的)?(\[[^\]]+\])(?:时|第[一二三四五六七八九十\d]+段攻击)$/.exec(c)?.[1] : null)).filter(Boolean)
    if (matches.length === 1 && !/(?:队友|其他角色|全队|友方|任意角色)/.test(recent.join('')) &&
      !recent.some(c => /(?:获得|持续\d|提升[\d.]+%|自身(?!\d))/.test(c) && !c.includes(matches[0]))) {
      return { limits: detectSkillLimits(matches[0]), note: '按同句中发动或命中的招式限定，请核对命中段' }
    }
  }
  const limits = detectBenefitingSkills(group, pending)
  if (!limits.length && context?.skillTitle && /^(?:本次|该|此|当前)?招式(?:对其|对目标)?(?:造成的伤害|的暴击|无视)/.test(group) &&
    !pending.some(c => detectSkillLimits(c).length)) {
    limits.push(...detectSkillLimits('[' + context.skillTitle + ']').filter(s => s.title))
  }
  return { limits }
}

/**
 * 招式限定 → 现行 BuffSkillTarget。
 *
 * - 只写招式类型：直接输出受支持的 skillType；
 * - 明确点名（[普通攻击：专项]）：按同角色、明确类型和 normalizeSkillName 在现有 Skill 中找 ID；
 *   没有整招时允许同名招式的明确分段。重名、变体、缺资料仍需人工确认。
 */
export function resolveSkillAnchors({ limits = [], agentId = '', skills = [], damageType = '', elements = [] } = {}) {
  const list = Array.isArray(limits) ? limits : []
  const labels = list.map((item) => String(item?.title ?? item?.name ?? ''))
  if (!list.length) {
    return { ok: true, labels, skillTargets: [], pendingTargets: [], reason: '' }
  }
  const id = String(agentId ?? '')
  const localSkills = (Array.isArray(skills) ? skills : []).filter(
    (skill) => id && String(skill?.agentId ?? '') === id,
  )
  const skillTargets = []
  const pendingTargets = []
  let fromSegments = false
  const seen = new Set()
  const pushTarget = (target) => {
    const key = target.kind === 'skill' ? `skill|${target.skillId}` : `skillType|${target.skillType}`
    if (seen.has(key)) return
    seen.add(key)
    skillTargets.push(target)
  }
  for (const limit of list) {
    const title = String(limit?.title ?? '').trim()
    if (!title) {
      const target = normalizeNewBuffSkillTarget({ kind: 'skillType', skillType: limit?.skillType })
      if (target) pushTarget(target)
      else pendingTargets.push({ name: String(limit?.name ?? ''), candidateSkillIds: [] })
      continue
    }
    const wanted = normalizeSkillName(title)
    const eligible = localSkills.filter(skill => {
      if (skill?.id == null || String(skill.id).trim() === '') return false
      if (limit.eventType) return skill.damageType === limit.eventType
      if (limit?.untyped && skill.damageType !== 'normal') return false
      if (damageType) return skill.damageType === damageType && (!['normal', 'pierce'].includes(damageType) || !limit.skillType || skillTypesSatisfy(skill.skillTypes, limit.skillType))
      return !limit?.skillType || skillTypesSatisfy(skill?.skillTypes, limit.skillType)
    })
    const matches = eligible.filter(skill => normalizeSkillName(skill.name) === wanted)
    if (limit.projectile) {
      const parts = eligible.filter(s => {
        const name = normalizeSkillName(s.name)
        if (!name.startsWith(wanted + '·') || s.creationSource !== 'nanoka' || s.damageType !== 'normal') return false
        const part = name.slice(wanted.length + 1).replace(/^(?:额外|延长射击)/, '').replace(/每秒$/, '')
        return part === limit.projectile
      })
      if (!parts.length || new Set(parts.map(s => s.name)).size !== parts.length) {
        pendingTargets.push({ name: title + '·' + limit.projectile, candidateSkillIds: parts.map(s => String(s.id)) })
      } else {
        fromSegments = true
        for (const part of parts) pushTarget({ kind: 'skill', skillId: String(part.id) })
      }
      continue
    }
    const requiresVariant = limit.segment || limit.variantElement || limit.enhanced
    if (matches.length === 1 && !requiresVariant) {
      // 整招命中后只补同一伤害类型的显式分段。
      pushTarget({ kind: 'skill', skillId: String(matches[0].id) })
      if (!limit.untyped && !limit.eventType && matches[0].creationSource === 'nanoka' &&
          !limit.alias && !limit.segment && !damageType) {
        // 同名本体和独立的收尾段可以并存，不带入其他强化版本。
        const end = eligible.filter(s => s.creationSource === 'nanoka' && s.damageType === matches[0].damageType &&
          ['·终结一击', '·最后一击'].some(tail => normalizeSkillName(s.name) === wanted + tail))
        if (end.length === 1) {
          fromSegments = true
          pushTarget({ kind: 'skill', skillId: String(end[0].id) })
        } else if (end.length > 1) pendingTargets.push({ name: title, candidateSkillIds: end.map(s => String(s.id)) })
      }
      if (limit.alias) {
        const extra = eligible.filter(s => s.creationSource === 'nanoka' && s.damageType === matches[0].damageType &&
          normalizeSkillName(s.name) === wanted + '·[' + limit.alias + ']额外')
        if (extra.length === 1) pushTarget({ kind: 'skill', skillId: String(extra[0].id) })
        if (extra.length > 1) pendingTargets.push({ name: title, candidateSkillIds: extra.map(s => String(s.id)) })
      }
      continue
    }
    // 同一招拆成多条伤害段时，明确指向整招的增益覆盖各段。·强化 / ·极等独立变体不能混入。
    const segments = matches.length && !requiresVariant ? [] : eligible.filter(s => {
      const name = normalizeSkillName(s.name)
      return name.startsWith(wanted + '·') || (name.startsWith(wanted) && /^[一二三四五六七八九十]+式$/.test(name.slice(wanted.length))) || (name.startsWith(wanted + '第') && /\s第[一二三四五六七八九十\d]+段$/.test(s.name))
    })
    const variants = selectVariants(segments, wanted, limit, elements)
    if (variants) {
      if (variants.length) {
        fromSegments = true
        for (const s of variants) pushTarget({ kind: 'skill', skillId: String(s.id) })
      } else pendingTargets.push({ name: title, candidateSkillIds: [...matches, ...segments].map(s => String(s.id)) })
      continue
    }
    if (limit.segment) {
      const candidates = segments.filter(s => s.creationSource === 'nanoka' && ['normal', 'pierce'].includes(s.damageType) &&
        matchPart(normalizeSkillName(s.name).slice(wanted.length).replace(/^·/, ''), limit.segment))
      const minMax = /^第.*段$/.test(limit.segment) && candidates.length === 2 &&
        candidates.some(s => s.name.endsWith('最小')) && candidates.some(s => s.name.endsWith('最大'))
      if (candidates.length === 1 || minMax) {
        fromSegments = true
        for (const s of candidates) pushTarget({ kind: 'skill', skillId: String(s.id) })
      } else pendingTargets.push({ name: title + '·' + limit.segment, candidateSkillIds: segments.map(s => String(s.id)) })
      continue
    }
    const segmentNames = segments.map(s => normalizeSkillName(s.name).slice(wanted.length).replace(/^·/, ''))
    if (segmentNames.length && new Set(segmentNames).size === segmentNames.length &&
      segmentNames.every(s => (limit.untyped && s === '额外') ||
        (limit.description && /^(?:持续[\u4e00-\u9fa5]{1,5}|[\u4e00-\u9fa5]{1,5}冲击)$/.test(s) && limit.description.includes(s)) ||
        (limit.alias && (s === limit.name || /^(?:突进|冲刺|连续)?单次(?:撞击|斩击|伤害)$/.test(s))) || s === wanted.split('：').at(-1) + '总' || /^(?:连续攻击|突进攻击|斩击|激光(?:最小|最大)|消耗\d+点[\u4e00-\u9fa5]{1,12}|[一二三四五六七八九十]+(?:式|级蓄力)|第?[一二三四五六七八九十\d]+段(?:蓄力)?(?:斩击|连续斩击|下砸|攻击|伤害|射击)?|终结一击|最后一击|蓄力期间总)$/.test(s)) &&
      segments.every(s => (damageType ? s.damageType === damageType : ['normal', 'pierce', 'sharpen'].includes(s.damageType) && s.damageType === segments[0].damageType) && s.creationSource === 'nanoka')) {
      // 没有倍率标签的普通分段也可能是混合元素，使用招式库已确认的逐段元素，不用角色元素补空。
      const types = segments.map(s => baseElement(s.element))
      const mixed = elements.length && new Set(types).size > 1
      const selected = !mixed ? segments : types.every(t => ELEMENTS.includes(t))
        ? segments.filter((_, i) => elements.includes(types[i])) : []
      if (!selected.length) {
        pendingTargets.push({ name: title, candidateSkillIds: segments.map(s => String(s.id)) })
        continue
      }
      fromSegments = true
      for (const skill of selected) pushTarget({ kind: 'skill', skillId: String(skill.id) })
      continue
    }
    pendingTargets.push({
      name: title,
      candidateSkillIds: [...matches, ...segments].map((skill) => String(skill.id)),
    })
  }
  const ok = pendingTargets.length === 0
  return {
    ok,
    labels,
    skillTargets,
    pendingTargets,
    ...(fromSegments ? { fromSegments } : {}),
    reason: ok ? '' : '招式目标需要人工确认',
  }
}

// ================================================================== 阶段1：槽位抽取

// 同句里只有伤害相关的那一项可用。先配对再丢弃积蓄项，避免把两个百分比都送入抗穿。
const BUILDUP_STAT = /异常积蓄(?:效率|值|抗性)/
const GAIN_EXTENSION = /(?:提升|提高|增加|加成|增益)效果(?:还|会|可|将|再|额外)*(?:维持|持续|延长)[\d.]+秒$/
const ELEMENT_PREFIX = `(?:全|${ELEMENTS.join('|')})?(?:属性)?`
const PAIRED_STAT = `暴击率|暴击伤害|攻击力|防御力|穿透率|${ELEMENT_PREFIX}(?:伤害抗性|异常积蓄(?:抗性|效率|值))`
const SHARED_RESISTANCE_DROP = new RegExp(`^${ELEMENT_PREFIX}异常积蓄抗性降低\\d+(?:\\.\\d+)?%$`)
const BUILDUP_PAIR = new RegExp(
  `^(.*?)(${PAIRED_STAT})(?:以及|[和与及、])(${PAIRED_STAT})(分别|均)?(提升|提高|增加|降低|下降)(.+)$`,
)
function isolateBuildupPair(clause) {
  if (!BUILDUP_STAT.test(clause)) return null
  const ignore = /^(.*?无视(?:目标|敌人)?)([\d.]+%[^%]+?抗性)[和与及、]([\d.]+%[^%]+?抗性)$/.exec(clause)
  if (ignore && BUILDUP_STAT.test(ignore[2]) !== BUILDUP_STAT.test(ignore[3])) {
    return ignore[1] + (BUILDUP_STAT.test(ignore[2]) ? ignore[3] : ignore[2])
  }
  const actions = /^([^%]+(?:提升|提高|增加|降低|下降)[\d.]+%)(?:以及|[和与及、并])([^%]+(?:提升|提高|增加|降低|下降)[\d.]+%)$/.exec(clause)
  if (actions && BUILDUP_STAT.test(actions[1]) !== BUILDUP_STAT.test(actions[2])) {
    if (BUILDUP_STAT.test(actions[2])) return actions[1]
    // “全队角色积蓄效率提升…和暴击率提升…”的省略主语仍是全队。
    const subject = /^(?:使|令)?(?:全队|队伍中其他|队伍中所有)(?:\[[^\]]+\])?(?:代理人|角色)?的?/.exec(actions[1])
    return subject && /^(?:暴击率|暴击伤害|攻击力|防御力|穿透率)/.test(actions[2]) ? subject[0] + actions[2] : actions[2]
  }
  const pair = BUILDUP_PAIR.exec(clause)
  if (!pair || BUILDUP_STAT.test(pair[2]) === BUILDUP_STAT.test(pair[3])) return null
  const [, prefix, left, right, qualifier, action, tail] = pair
  const values = tail.split(/以及|[和与及、/／]/)
  if (!values.every(v => /^\d+(?:\.\d+)?%$/.test(v)) || values.length !== (qualifier === '分别' ? 2 : 1)) return ''
  const first = !BUILDUP_STAT.test(left)
  return prefix + (first ? left : right) + action + (first ? values[0] : values.at(-1))
}

// 先区分数值修饰的对象。异常积蓄与伤害共用一个数值时，仍保留伤害那一项。
function outsideDamageStats(clause, previous) {
  if (/异常积蓄抗性/.test(clause) && !/(?:伤害|属性)抗性|抗性穿透/.test(clause)) {
    return '异常积蓄抗性影响异常积蓄，不能作为伤害抗性穿透'
  }
  const buildup = /(?:异常积蓄(?:效率|值)(?:额外)?(?:提升|提高|增加|降低)[\d.]+%|(?:提升|提高|增加)[^，。；%]{0,12}异常积蓄(?:效率|值))$/
  if (buildup.test(clause) && !/伤害(?:和|与|及|、)|(?:同时|并)(?:额外)?(?:提高|提升|增加)/.test(clause)) {
    return '异常积蓄效率或积蓄值不计入伤害加成，来源面板和比例只作依据'
  }
  if (buildup.test(previous) && /^(?:最多|最高|至多)(?:额外)?(?:提升|增加|提高)[\d.]+%$/.test(clause)) {
    return '前项的积蓄上限，不单列面板收益'
  }
  if (GAIN_EXTENSION.test(clause)) {
    return '延续已有增益的时长，秒数不能作为属性增量'
  }
  if (/^(?:使|令|让)?(?:敌人|敌方(?:目标)?|目标)造成的?伤害(?:降低|减少|下降)[\d.]+%$/.test(clause) ||
    /^攻击者造成的?伤害(?:降低|减少|下降)[\d.]+%$/.test(clause) &&
    /(?:格挡|招架|防御|闪避)敌人(?:的)?攻击|受到敌人(?:的)?攻击/.test(previous)) {
    return '受到攻击后降低敌方输出，不扣减我方造成的伤害'
  }
  return ''
}

/**
 * 强负信号（**有数值也不产增益条**）：这些句子看起来像增益，但仓库里没有对应字段
 * （或属于别的线：招式倍率 / 生命值回复 / 资源点数）。
 *
 * v3：这类句子统一进「**废原文**」区（带丢弃原因，**不入库**，确认写入后丢弃）。
 * 与我方减伤一起是「整条丢弃」；`无法提取` 只是**槽位级**标记，那条仍然进阶段二等用户补。
 */
const HARD_SKIP_RULES = [
  { re: /获取效率|充能效率/, reason: '资源获取效率（仓库无对应字段）' },
  { re: /获得\d+(?:\.\d+)?层充能|消耗\d+(?:\.\d+)?层充能/, reason: '充能资源（不是增益叠层）' },
  {
    re: /(?:回复|恢复|补充)[^，。；]{0,10}生命值|生命值(?:回复|恢复)/,
    reason: '生命值回复（仓库无对应字段）',
  },
  {
    re: /每\s*\d+(?:\.\d+)?\s*秒(?:受到|造成)|每\s*\d+(?:\.\d+)?\s*秒[^，。；]{0,6}伤害/,
    reason: '周期伤害（归招式 / 异常线）',
  },
  { re: /(?:达到|为)最(?:大|小)值/, reason: '阈值说明（无新增数值）' },
  { re: /(?:造成|附加|受到)(?:相当于|等同于|等于)?(?:自身|其)?\d+(?:\.\d+)?%(?:的)?(?:攻击力|最大生命值|生命值|防御力|贯穿力)[^，。；]{0,12}伤害/,
    reason: '按面板属性计算的伤害倍率，保留原文供招式倍率核对' },
  { re: /(?:最大)?生命值(?:消耗|最[多低]降低至|降低至|消耗速度)|消耗(?:最大)?生命值(?:速度)?(?:减少|降低|增加)|消耗速度(?:减少|降低|增加)|喧响值(?:增加|提升|降低)|(?:根据|基于).*(?:额外)?提升.*伤害的效果提升为原本的/,
    reason: '资源消耗、剩余下限或原效果修正，不是面板属性增益' },
  { re: /(?:额外)?造成(?:相当于|等同于|等于)?[^，。；%]{0,25}\d+(?:\.\d+)?%(?:的)?(?:攻击力|最大生命值|生命值|防御力|贯穿力)的(?:[\u4e00-\u9fa5]{1,6})?伤害/,
    reason: '按面板比例造成伤害，不是面板属性增益' },
  { re: /(?:造成的?)?失衡值(?:额外)?(?:提升|提高|增加|降低)/, reason: '失衡值变化，不能作为伤害增益' },
  { re: /(?<!失衡易伤)倍率/, reason: '倍率（归招式线）' },
  { re: /失衡易伤倍率(?:视为|提升至|提升效果提升)|特殊失衡易伤倍率/, reason: '改写已有易伤或特殊倍率，不能作为新增易伤' },
  { re: /(?:提供|获得|获取|持有)\d+层|每层(?:充能|资源)/, reason: '获得或消耗层数，不是增益数值' },
  { re: /(?:提供|获得|施加)[^，。；]*\d+(?:\.\d+)?%[^，。；]*护盾/, reason: '护盾量不是面板加成' },
  { re: /获得\d+(?:\.\d+)?点|消耗\d+(?:\.\d+)?点|最多拥有\d+(?:\.\d+)?点/, reason: '资源点数（仓库无对应字段）' },
  { re: /(?:获得|消耗|上限(?:为)?)\s*\d+(?:\.\d+)?\s*次/,
    reason: '状态 / 次数（仓库无对应字段）' },
  // 「使某个既有机制的易伤上限提升至 X%」：工具没有「改上限」字段 → 废原文
  {
    re: /(?:易伤|增伤|加成|减伤|穿透)[^，。；]{0,12}上限\s*(?:提升|增加|提高|至|为)/,
    reason: '改既有机制的上限（工具无「改上限」字段）',
  },
]

/** 结构句：只描述层数 / 时长 / 刷新，本身不产效果（由 unit 级后处理消费） */
const STRUCTURAL_RE =
  /^(?:最多|至多|上限)?(?:叠加)?\d+层(?:效果)?$|每层(?:效果)?(?:单独|独立)结算|^持续\d+(?:\.\d+)?秒$|^(?:重复触发)?刷新|^\d+(?:\.\d+)?秒内最多触发|(?:效果|提升)(?:全队唯一|不可叠加)$/

/** 触发上限 / 冷却尾巴（跟在增益句后面 → 补进该条的「条件」槽位） */
const TRAILING_LIMIT_RE = /\d+\s*秒内最多触发|最多触发(?:一次|\d+次)|冷却时间|内置冷却|刷新持续时间/

/** 阈值句（`大于 155 点` / `达到 255 点` / `不足 40 点`）：**永远**当条件，不产数值 */
const THRESHOLD_RE =
  /(?:大于|小于|超过|不足|达到|至少|高于|低于|不小于|不少于|等于|至多|最多拥有)\s*(?:等于|超过)?\s*\d+(?:\.\d+)?\s*(?:点|%|层)?/

/** 条件句尾巴：`…时` / `…后` / `…期间` / `…触发` */
const CONDITION_TAIL_RE = /(?:时|后|期间|情况下|状态下|触发)[：:]?$|^(?:若|如果|当|在)[^，。；]*$/

/** 指代 / 修饰词（`该增益效果` / `额外提升` / `再次提升`）：阶段1 归一 */
const REFERENCE_RE =
  /该(?:增益)?效果|上述效果|该增益|此效果|该效果|同样|额外提升|额外增加|再次提升|继续提升|额外获得/

/**
 * **异常语境判定**（用户 2026-10-16 报的坑）：同一句/子句说的是「（属性）异常伤害」时，
 * 后面那个「暴击率 / 暴击伤害 / 增伤」属于**属性异常暴击区**，不能落成普通 `critRate` / `critDmg`。
 *   - 本句出现「属性异常伤害 / 异常伤害 / 异常暴击」→ 打开异常语境（**按句重置**）；
 *   - 同句后面的子句（含用「该效果 / 该增益效果」指代的那句）**继承**这个语境。
 * 对照正例（1641 额外能力）：`…受到属性异常伤害的暴击伤害提升15%` → `attributeAnomalyCritDmg=15`；
 * 反例守则（1041 额外能力）：本句没有异常词时，「该增益效果额外提升 22.5%」不许判成异常区。
 */
const ANOMALY_MARK_RE = /(?:属性)?异常伤害|异常暴击|\[?强击\]?伤害(?:触发|发生|产生)?暴击/

/** 异常语境下要改写的属性（工具语义 → 异常区字段名） */
const ANOMALY_STAT_MAP = {
  暴击率: '属性异常暴击率',
  暴击伤害: '属性异常暴击伤害',
  增伤: '属性异常增伤',
}

/** 队伍 / 自身 指代 */
const TEAM_RE = /全队|队伍全体|我方全体|我方所有|队伍中所有|队伍中全体|所有(?:友方)?单位|友方全体/
const SELF_RE = /自身|自己|装备者|本角色|当前操作角色/

/**
 * **游戏字面 → 工具语义** 的改写表（用户 2026-10-16 的结构性原则，只作说明 + 单测锚点）。
 *
 * 阶段1 输出的关键字必须是**工具语义**，不是游戏字面：游戏描述不合理的措辞在这里就改写掉
 * （把改写结果直接写进关键字的 `属性` 槽位），阶段2 才能保持"纯查表"。
 * 实际改写逻辑就在下面的 `STAT_RULES_INTERNAL`（顺序即优先级）；这张表是它的**可读清单**，
 * 单测按这张表逐条钉住。
 */
export const GAME_LITERAL_REWRITES = [
  {
    literal: '（目标/敌人）受到的伤害提升 X%',
    stat: '增伤',
    note: '⚠ 游戏描述不合理：实为**增伤**（`dmgBonus`），**不是**易伤 `vulnerable`',
  },
  {
    literal: '（目标/敌人）受到的伤害降低 X%',
    stat: '增伤',
    note: '同上；动作=降低 → 阶段2 取负号',
  },
  {
    literal: '失衡状态下受到的伤害提升 X%',
    stat: '失衡易伤',
    note: '→ `staggerVulnerable`（仅失衡期计入），条件槽位同时记失衡',
  },
  {
    literal: '失衡期与非失衡期均…',
    stat: '失衡易伤（全局）',
    note: '→ `globalStaggerVulnerable`（扳机式）',
  },
  {
    literal: '无视目标 X% 防御力',
    stat: '减防',
    note: '→ `reduceDefense`（动作=无视）',
  },
  {
    literal: '目标防御力降低 X%',
    stat: '减防',
    note: '→ `reduceDefense`（动作=降低）',
  },
  {
    literal: '无视目标 X% 抗性',
    stat: '抗性穿透',
    note: '→ `resPen`',
  },
]

/** 属性词典（**顺序即优先级**；取值与 `STAT_OPTIONS` 一一对应，写**工具语义**） */
const STAT_RULES_INTERNAL = [
  {
    keyword: EMBER_MARK_SCALING_LABEL,
    re: /(?:\[烬痕\]|烬痕)积攒量(?:额外)?(?:提升|增加|提高)(?=\s*\d+(?:\.\d+)?\s*[%％])/,
  },
  ...Object.keys(INDEPENDENT_ZONE_PERCENT_STATS).map((keyword) => ({
    keyword,
    re: new RegExp(`${keyword}[」】\\]]?\\s*(?:额外)?(?:提升|增加|提高|降低|减少|下降|[+＋])`),
  })),
  // ① 失衡易伤家族（「失衡状态下受到的伤害提升」）：全局/均生效的版本在阶段1 由作用域文本判定
  {
    keyword: '失衡易伤',
    re: /(?:失衡(?:状态|期|阶段)?)[^，。；]{0,14}(?:受到的伤害|受到伤害)(?:提升|增加|提高|降低|减少|下降)|失衡易伤/,
  },
  // ② 限定过主语（直伤 / 异常）的易伤仍是各自字段
  {
    keyword: '直伤易伤',
    re: /(?:敌人|敌方|目标|对方)[^，。；]{0,10}受到的直(?:伤|击)伤害(?:提升|增加|提高|降低|减少|下降)|直伤易伤/,
  },
  {
    keyword: '异常易伤',
    re: /(?:敌人|敌方|目标|对方)[^，。；]{0,12}受到的(?:属性)?异常伤害(?:提升|增加|提高|降低|减少|下降)|异常易伤/,
  },
  // ③ ⚠ 游戏描述坑：「（目标/敌人）受到的伤害提升 / 降低 X%」= **增伤**（不是易伤）
  {
    keyword: '增伤',
    re: /(?:敌人|敌方|目标|对方)[^，。；]{0,10}(?:受到的伤害|受到伤害)(?:提升|增加|提高|降低|减少|下降)/,
  },
  // ④ 减防 / 抗性穿透（无视 / 降低 的落法）
  { keyword: '减防', re: /(?:无视|降低|减少)[^，。；]{0,8}防御力|防御力(?:降低|减少|下降)/ },
  { keyword: '抗性穿透', re: /(?:无视|降低|减少|削减)[^，。；]*抗性|抗性(?:将|会)?(?:额外)?(?:穿透|降低|减少|下降)/ },
  { keyword: '贯穿力', re: /贯穿力/ },
  { keyword: '锐化增伤', re: /锐化伤害(?:额外)?(?:提升|增加|提高|加成)|锐化增伤/ },
  { keyword: '贯穿增伤', re: /贯穿伤害(?:额外)?(?:提升|增加|提高|加成)|贯穿增伤/ },
  { keyword: '招式增伤', re: /招式(?:造成的)?伤害|招式增伤|技能(?:造成的)?伤害|技能伤害/ },
  { keyword: '属性异常暴击伤害', re: /属性异常伤害(?:的)?暴击伤害|异常伤害(?:的)?暴击伤害|异常暴击伤害/ },
  { keyword: '属性异常暴击率', re: /属性异常伤害(?:的)?暴击率|异常伤害(?:的)?暴击率|异常暴击率/ },
  { keyword: '异常精通', re: /异常精通/ },
  { keyword: '异常掌控', re: /异常掌控/ },
  { keyword: '属性异常增伤', re: /属性异常伤害|异常伤害/ },
  { keyword: SHARPEN_CRIT_DMG_LABEL, re: /锐[爆暴]伤害/ },
  { keyword: '暴击率', re: /暴击率/ },
  { keyword: '暴击伤害', re: /暴击伤害/ },
  {
    keyword: '',
    test: (t) => ELEMENT_DAMAGE_RE.test(t.replace(BRACKETED_SKILL_TITLE_RE, '')),
    keywordOf: (t) => baseElement(ELEMENT_DAMAGE_RE.exec(t.replace(BRACKETED_SKILL_TITLE_RE, ''))[1]) + '属性伤害',
  },
  { keyword: '全属性伤害', re: /全属性伤害/ },
  { keyword: '能量自动回复', re: /能量(?:自动)?(?:回复|恢复|回能)|回能(?:效率|速度)|能量(?:效率|速度)/ },
  // 「能量」本身没有工具字段（瞬时回能 = 废原文，见 v3.12/v3.13）
  { keyword: '攻击力', re: /攻击力|基础攻击力/ },
  { keyword: '生命值', re: /生命值|生命上限/ },
  { keyword: '防御力', re: /防御力/ },
  { keyword: '穿透率', re: /穿透率/ },
  { keyword: '穿透', re: /穿透值|穿透(?!率)/ },
  { keyword: '冲击力', re: /冲击力/ },
  { keyword: '持续时间', re: /持续时间(?:提升|增加|延长|缩短|降低|减少)/ },
  { keyword: '技能等级', re: /技能等级/ },
  // ⑤ 兜底增伤（最泛的「造成的伤害提升 / 增伤」）
  { keyword: '增伤', re: /造成的伤害|伤害(?:额外)?(?:提升|增加|提高|加成)|增伤/ },
]

/**
 * 把「属性」再按上下文细化成工具语义：攻击力按局内 / 局外 / 固定拆开（用户点名的语义名）。
 * 返回新的属性取值。
 */
export function refineStatKeyword(keyword, { text = '', unit = '' } = {}) {
  const stat = String(keyword ?? '')
  if (stat !== '攻击力') return stat
  if (unit === '点') return '攻击力（固定）'
  if (/局内|最终面板|最终值/.test(String(text ?? ''))) return '攻击力（局内）'
  return '攻击力（局外）'
}

/**
 * 动作词典（**动作必须有**；`为/是/达到` 这类系词按 `提升` 归一）。
 * `回复` **不在表里**（用户 2026-10-16 最终口径）：回复类句子走可映射性预检 → 废原文。
 */
const ACTION_RULES_INTERNAL = [
  { keyword: '无视', re: /无视/ },
  { keyword: '降低', re: /降低|减少|下降|衰减|削减/ },
  { keyword: '转化', re: /转化|转换为|换算为|转为/ },
  { keyword: '提升', re: /提升|增加|提高|提供|加成|强化|增长/ },
]

const IMPLICIT_ACTION_RE = /(?:为|是|达到|达)\s*\d|[+＋]\s*\d/

/**
 * 我方减伤**不存在**（用户 2026-10-16 二次确认）：仓库里的 `dmgReduction` 等字段是
 * 「**目标**的减伤」语义（从输出里扣），不是角色自身减伤 → 这类句子进**废原文**。
 * 注意区分：**「敌方受到的伤害提升」= 易伤 `vulnerable`，是增益，要留**。
 */
const SELF_DAMAGE_REDUCTION_RE =
  /(?:受到(?:的)?伤害(?:降低|减少|下降)|伤害减免|减伤|受伤(?:降低|减少))/

/** 不进动作表的动词（`获得` / `视为` / `替代` / `进入…状态`）：当条件用，或进废原文 */
const NON_ACTION_VERB_RE = /获得|视为|替代|进入[^，。；]{0,8}状态/

/** 伤害描述句（`造成火属性伤害` 这类纯描述，不是增益） */
const DAMAGE_STATEMENT_RE = /造成[^，。；]{0,12}伤害|视为[^，。；]{0,12}伤害/

/** 增益动词（判定「这句是不是在说增益」用） */
const BUFF_VERB_RE = /提升|增加|提高|降低|减少|无视|回复|恢复|获得|提供|加成|强化|增长|转化/

/** 属性槽位：命中即返回具体 keyword（未命中返回 ''） */
function detectStatKeyword(text) {
  for (const rule of STAT_RULES_INTERNAL) {
    if (rule.test ? rule.test(text) : rule.re.test(text)) {
      return rule.keywordOf ? rule.keywordOf(text) : rule.keyword
    }
  }
  return ''
}

/** 动作槽位：`{ value, source }`（未命中 → `无法提取`） */
function detectAction(text) {
  for (const rule of ACTION_RULES_INTERNAL) {
    if (rule.re.test(text)) return { value: rule.keyword, source: 'literal' }
  }
  if (IMPLICIT_ACTION_RE.test(text)) return { value: '提升', source: 'implicit' }
  return { value: UNABLE, source: 'unable' }
}

/** 烬痕的基础比例与积攒量提升是同一乘区的两个属性。 */
const EMBER_MARK_ACCUMULATION_RULES = [
  {
    type: 'named',
    pattern: /^(?<actor>[^，。；\s]+?)发动(?<names>\[[^\]]+\](?:、\[[^\]]+\])*)命中敌人造成伤害时，(?:均)?可使目标积攒(?:\[烬痕\])?，\[烬痕\]量等同于招式造成的实际伤害的(?<percent>\d+(?:\.\d+)?)%$/,
    description: '自身，按原文列出的招式匹配',
  },
  {
    type: 'destruction',
    pattern: /^全队(?:代理人|角色)?造成的\[毁伤\](?:伤害)?(?:也)?可使目标积攒等同于(?:该次)?实际伤害的?(?<percent>\d+(?:\.\d+)?)%的\[烬痕\]$/,
    description: '全队，招式类型限定毁伤',
  },
  {
    type: 'otherSharpen',
    pattern: /^(?<actor>[^，。；\s]+?)发动(?:其他|其余)招式命中敌人造成锐化伤害时，(?:也)?可使目标积攒(?<term>\[烬痕\])?，积攒量等同于(?:该次)?实际伤害的(?<percent>\d+(?:\.\d+)?)%$/,
    description: '自身，排除核心被动已列招式和毁伤段，匹配其余锐化招式',
  },
  {
    type: 'amountIncrease',
    stat: EMBER_MARK_SCALING_LABEL,
    pattern: /^全队(?:代理人|角色)?(?:触发|造成的?)(?:\[毁伤\]|毁伤)(?:伤害)?(?:和|或|、)(?<actor>[^，。；\s]+?)(?:使|令)敌人积攒(?:\[烬痕\]|烬痕)时，(?:最终结算的)?(?:\[烬痕\]|烬痕)(?:积攒量|量)(?:额外)?(?:提升|增加|提高)(?<percent>\d+(?:\.\d+)?)\s*[%％]$/,
    description: '拆成两条：自身不限招式，另一个目标仅队友且招式类型限定毁伤。',
  },
]

function readEmberMarkAccumulation(text, rule, selfNames) {
  const groups = rule.pattern.exec(text)?.groups
  if (!groups) return null
  if (groups.actor && selfNames.length && ![...selfNames, '自身', '自己'].includes(groups.actor)) return null
  const names = Array.from((groups.names ?? '').matchAll(/\[([^\]]+)\]/g), ([, name]) => name)
  return { type: rule.type, names, value: Number(groups.percent), explicit: Boolean(groups.term) }
}

function resolveEmberMarkTargets({ names, otherSharpen, agentId, profession, skills }) {
  const pending = (reason) => ({ ok: false, labels: names, skillTargets: [], pendingTargets: [], reason })
  if (!names.length) return pending('缺少核心被动的烬痕招式名单，需手工确认其余锐化招式')

  const localSkills = skills.filter((skill) => String(skill.agentId) === agentId)
  const ordinaryDirectSkills = localSkills.filter((skill) =>
    isDirectSkillType(skill.damageType) && !skill.skillTypes?.includes('destruction'),
  )
  const namedSkills = new Set()
  const missing = []
  for (const name of names) {
    const normalized = normalizeSkillName(name)
    const matches = ordinaryDirectSkills.filter((skill) => {
      const skillName = normalizeSkillName(skill.name)
      return skillName === normalized || skillName.startsWith(`${normalized}·`)
    })
    if (!matches.length) {
      missing.push({ name, candidateSkillIds: [] })
      continue
    }
    for (const skill of matches) namedSkills.add(skill)
  }
  if (missing.length) {
    return { ok: false, labels: names, skillTargets: [], pendingTargets: missing, reason: `缺少招式「${missing[0].name}」，请先采集招式或手工补范围` }
  }
  const selected = otherSharpen
    ? ordinaryDirectSkills.filter((skill) =>
        !namedSkills.has(skill) && profession !== '命破' &&
        (skill.damageType === 'sharpen' || profession === '锋御'),
      )
    : [...namedSkills]
  if (!selected.length) return pending('没有可绑定的其余锐化招式，需手工确认范围')

  const skillTargets = selected.map((skill) => ({ kind: 'skill', skillId: String(skill.id) }))
  return {
    ok: true,
    labels: selected.map((skill) => skill.name),
    skillTargets,
    pendingTargets: [],
    reason: '',
  }
}

function extractEmberMarkKeywords({ text, unitIndex, index, origin, selfNames, agentId, emberMarkContext }) {
  const [namedRule] = EMBER_MARK_ACCUMULATION_RULES
  for (const rule of EMBER_MARK_ACCUMULATION_RULES) {
    const accumulation = readEmberMarkAccumulation(text, rule, selfNames)
    if (!accumulation) continue
    const { type, value } = accumulation
    const amountIncrease = type === 'amountIncrease'
    const team = type === 'destruction' || amountIncrease
    const otherSharpen = type === 'otherSharpen'
    const names = otherSharpen
      ? splitUnits(emberMarkContext.corePassiveText).flatMap(({ text: unit }) =>
          readEmberMarkAccumulation(unit, namedRule, selfNames)?.names ?? [],
        )
      : accumulation.names
    // 未展开的术语只有在同一角色核心被动明确记载烬痕时才可视为烬痕。
    if (otherSharpen && !accumulation.explicit && !names.length) continue
    const anchorInfo = team
      ? {
          ok: true,
          labels: ['毁伤'],
          skillTargets: [{ kind: 'skillType', skillType: 'destruction' }],
          pendingTargets: [],
          reason: '',
        }
      : resolveEmberMarkTargets({
          names, otherSharpen, agentId,
          profession: emberMarkContext.profession,
          skills: emberMarkContext.skills ?? [],
        })
    const rows = amountIncrease
      ? [
          { target: '自身', limits: { ok: true, labels: [], skillTargets: [], pendingTargets: [], reason: '' } },
          { target: '仅队友', limits: anchorInfo },
        ]
      : [{ target: team ? '全队' : '自身', limits: anchorInfo }]
    return rows.map(({ target, limits }, offset) => {
      const single = limits.skillTargets.length === 1 ? limits.skillTargets[0] : null
      return {
        id: `${origin}#${index + offset}`,
        origin,
        index: index + offset,
        unitIndex,
        unitText: text,
        sentence: text,
        slots: createSlots({
          stat: { value: rule.stat ?? '烬痕比例' }, action: { value: '提升' }, value: { value },
          unit: { value: '%' }, target: { value: target }, scope: { value: otherSharpen ? '锐化' : NONE },
        }),
        sources: createSources({
          stat: { source: 'literal' }, action: { source: 'implicit' }, value: { source: 'literal' },
          unit: { source: 'literal' }, target: { source: team ? 'literal' : 'implicit' },
          scope: { source: otherSharpen ? 'literal' : 'default' },
        }),
        convert: null,
        stackMax: null,
        durationSeconds: null,
        anchors: { ...limits },
        recorded: limits.ok,
        dropReason: limits.reason,
      }
    })
  }
  return []
}

/** 阈值短语（永远当条件，数值不进「数值」槽位） */
function extractThresholds(text) {
  const found = []
  const re = new RegExp(THRESHOLD_RE.source, 'g')
  let match
  while ((match = re.exec(String(text ?? ''))) !== null) found.push(match[0].trim())
  return found
}

/** 条件句判定：阈值句恒为条件；`…时/后/期间` 且（去掉自身名后）无数字时也是条件 */
function isConditionOnly(text, selfNames = []) {
  if (STACK_GATE.test(text) || SINGLE_COUNT.test(text)) return true
  if (extractThresholds(text).length) return true
  if (!CONDITION_TAIL_RE.test(text) && !TEAMMATE_REQUIREMENT_RE.test(text)) return false
  return gainNumbers(numberSafeText(text, selfNames)).length === 0
}

/** `无` 条件（无条件 = 全局） */
function noCondition() {
  return [NONE]
}

function conditionList(parts) {
  const list = []
  for (const part of parts) {
    const text = String(part ?? '').trim()
    if (!text || text === NONE) continue
    if (!list.includes(text)) list.push(text)
  }
  return list.length ? list : noCondition()
}

const TEAMMATE_REQUIREMENT_RE =
  /^(?:当|若)?(?:队伍中|队伍内|队内|队友中?|队伍)(?:存在|包含|拥有|有)(.+?)(?:时(?:触发|生效|发动)?)?$/
const TEAMMATE_PROFESSION_RE = new RegExp(
  String.raw`^(?:其他|另一名|至少一名)?(?:\[(${PROFESSIONS.join('|')})\]|(${PROFESSIONS.join('|')}))(?:角色|代理人|职业)?$`,
)

/** 只读纯职业条件。分隔项含阵营、属性或并且关系时，整项留作待补。 */
function readTeammateRequirement(conditionText) {
  const list = TEAMMATE_REQUIREMENT_RE.exec(conditionText)?.[1]
  if (!list) return null
  const options = list.split(/或者|或|、/).map((item) => item.trim())
  if (options.length > 1 && !list.includes('或')) return null
  const professions = options.map((item) => {
    const match = TEAMMATE_PROFESSION_RE.exec(item.replace(/【([^】]+)】/g, '[$1]').replace(/\s+/g, ''))
    return match?.[1] ?? match?.[2]
  })
  return professions.every(Boolean) ? normalizeTeammateProfessions(professions) : null
}

// 分号范围内每条效果独立校验，包括提前产出的转模增量与后置拆出的增益。
function applyTeamGate(effect, gate) {
  if (!gate) return
  const { slots } = effect
  const roles = readTeammateRequirement(gate)
  if (!roles) {
    slots.conditions = conditionList([...slots.conditions, UNABLE])
    effect.reviewReasons.push('队伍门槛含阵营、属性或其他未建模条件，请核对分号前的完整要求')
    return
  }
  const current = (slots.teammateProfessions ?? []).filter(role => role !== NONE)
  if (!current.length || current.join('/') === roles.join('/')) {
    slots.teammateProfessions = roles
  } else {
    slots.teammateProfessions = [UNABLE]
    effect.reviewReasons.push('编队门槛与本句另有职业要求，不能合成满足其一，请核对')
  }
}

function splitTeammateRequirements(conditions, inherited = []) {
  const requirements = new Map(inherited.map((roles) => [roles.join('/'), roles]))
  const remaining = []
  for (const condition of conditions) {
    const roles = readTeammateRequirement(condition)
    if (roles) requirements.set(roles.join('/'), roles)
    else remaining.push(condition)
  }
  return { requirements: [...requirements.values()], remaining }
}

/**
 * **槽位值白名单（结构性硬校验）** —— 用户铁律：*解析不出来就是 `无法提取`，
 * 绝不允许把原文粘进槽位*（把原句塞进条件槽等于伪造「可转换」）。
 *
 * 每个槽位的合法取值只有两类：
 *   a. 来自**该槽位的枚举 / 词表**（属性、动作、单位、目标、作用域、条件可选项、元素…）；
 *   b. 字面量 `无` 或 `无法提取`。
 * 其余任何值（原句片段、含标点的长文本、超长字符串…）→ **一律改写成 `无法提取`**，
 * 并在该条上记 `unmappableSlots`，**不写 note、不冒充条件**。
 */
const SLOT_VALUE_PREDICATES = {
  stat: (value) => STAT_OPTIONS.includes(value) || Object.prototype.hasOwnProperty.call(STAT_TABLE, value),
  elements: (value) => ELEMENTS.includes(value),
  action: (value) => ACTION_OPTIONS.includes(value),
  value: (value) => /^\d+(?:\.\d+)?%?$/.test(String(value).trim()),
  unit: (value) => UNIT_OPTIONS.includes(value),
  target: (value) => TARGET_OPTIONS.includes(value),
  conditions: isSupportedCondition,
  teammateProfessions: (value) => PROFESSIONS.includes(value),
  scope: (value) => SCOPE_OPTIONS.includes(value),
  stacks: (value) => /^(?:最多\s*)?\d+\s*层$/.test(String(value).trim()),
  enabledDefault: (value) => value === '开启' || value === '关闭',
  duration: (value) => /^\d+(?:\.\d+)?\s*秒$/.test(String(value).trim()),
  object: (value) => OBJECT_OPTIONS.includes(value),
}

/** 单值槽位：词表外 → `无法提取`；多值槽位（条件 / 元素）：词表外的项剔掉并追加 `无法提取` */
export function enforceSlotWhitelist(slots = {}) {
  const out = { ...slots }
  const violations = []
  const isAllowed = (id, value) => {
    const text = String(value ?? '').trim()
    if (!text || text === NONE || text === UNABLE) return true
    const predicate = SLOT_VALUE_PREDICATES[id]
    if (!predicate) return true
    // 硬护栏：任何含句读的长文本都不可能是枚举值
    if (text.length > 24 || /[。；：，、！？]/.test(text)) return false
    return predicate(text)
  }
  for (const id of SLOT_IDS) {
    const value = out[id]
    if (Array.isArray(value)) {
      const kept = []
      let hit = false
      for (const item of value) {
        if (isAllowed(id, item)) {
          if (!kept.includes(item)) kept.push(item)
          continue
        }
        hit = true
        violations.push({ slot: id, value: String(item), reason: 'unmappable-condition' })
      }
      if (hit) kept.push(UNABLE)
      out[id] = kept.length ? kept : [NONE]
      continue
    }
    if (!isAllowed(id, value)) {
      violations.push({ slot: id, value: String(value), reason: 'unmappable-condition' })
      out[id] = UNABLE
    }
  }
  return { slots: out, violations }
}

/**
 * **解析规则对照表**（用户 2026-10-16 欠账）：从本文件的词表 / 规则**自动导出**，
 * 单一事实来源（不许手写第二份）。前端「解析规则」弹窗与 `dev-docs/nanoka-buff-rules-*.md`
 * 都吃这一份数据。
 *
 * @returns {{ version:string, groups:Array<{ id:string, title:string, items:Array<{game:string, slot:string, field:string, note:string}> }> }}
 */
/**
 * **合集扇出**（**抽取层**映射表；用户 2026-10-16）⭐
 *
 * 游戏原文里有些词是「合集」：一个词在语义上覆盖多个子类，而工具字段是**分离**的
 * → 一句原文按这张表扇出成**多条独立效果**（每条可单独勾选/删除）。
 *
 * ⚠️ 边界（用户强调）：
 *   - 这张表**只决定"这句原文生成哪几条效果"**；生成出来的就是普通效果对象；
 *   - 合集信息（`collection`）**只用于抽取结果与界面回显**：写入库前剔除、
 *     **不进结算、不被字段定义 / scope 数组 / 迁移 / 校验引用**；
 *   - 界面徽章「合集：属性伤害」只是**来源提示**，不是数据层属性。
 *
 * 口径（用户给定）：属性伤害 = 异常 / 异放 / 乱流 / 耀变（**不含紊乱**）；
 * 属性暴击 / 属性暴击伤害同口径（不含紊乱）；紊乱以后可能补。
 * 单一目标词（「异放伤害」「异常精通」…）**不被合集吃掉** —— 它们解析出的 stat
 * 不在下表的 `primaryStats` 里，天然不匹配。
 */
export const COLLECTION_FANOUT_RULES = [
  {
    id: 'attribute-damage',
    title: '属性伤害',
    /** 原文匹配（**前面不能是元素字**，否则是「火属性伤害」= 元素增伤，不扇出） */
    re: /(?:^|[^物理火冰电以太风])属性(?:异常)?伤害/,
    /** 当前解析出的 stat（合集代表值） */
    primaryStats: new Set(['属性异常增伤', '增伤']),
    targets: [
      // 落**专用字段**（用户 2026-10-16：有专用字段就落专用字段，不要「共用字段 + scope」）→ 作用域槽位保持「无」
      { stat: '属性异常增伤', scopeSlot: '无' },
      { stat: '异放增伤', scopeSlot: '无' },
      { stat: '乱流增伤', scopeSlot: '无' },
      { stat: '耀变增伤', scopeSlot: '无' },
    ],
    note: '合集 = 属性异常 / 异放 / 乱流 / 耀变（不含紊乱）',
  },
  {
    id: 'attribute-crit-rate',
    title: '属性暴击',
    re: /(?:^|[^物理火冰电以太风])属性(?:异常(?:伤害的?)?)?暴击率|属性暴击(?!伤害)/,
    primaryStats: new Set(['属性异常暴击率', '暴击率']),
    targets: [
      { stat: '属性异常暴击率', scopeSlot: '无' },
      { stat: '异放暴击率', scopeSlot: '无' },
      { stat: '乱流暴击率', scopeSlot: '无' },
      { stat: '耀变暴击率', scopeSlot: '无' },
    ],
    note: '合集 = 属性异常 / 异放 / 乱流 / 耀变（不含紊乱）',
  },
  {
    id: 'attribute-crit-dmg',
    title: '属性暴击伤害',
    re: /(?:^|[^物理火冰电以太风])属性(?:异常(?:伤害的?)?)?暴击伤害/,
    primaryStats: new Set(['属性异常暴击伤害', '暴击伤害']),
    targets: [
      { stat: '属性异常暴击伤害', scopeSlot: '无' },
      { stat: '异放暴击伤害', scopeSlot: '无' },
      { stat: '乱流暴击伤害', scopeSlot: '无' },
      { stat: '耀变暴击伤害', scopeSlot: '无' },
    ],
    note: '合集 = 属性异常 / 异放 / 乱流 / 耀变（不含紊乱）',
  },
]

/** 命中合集规则（只看本句文本 + 当前 stat） */
function matchCollectionRule(clauseText, statKeyword, elementsSlot) {
  const text = String(clauseText ?? '')
  // 「全属性伤害」= 不限元素的元素增伤（单一目标词）→ 不按合集处理
  if (/全属性/.test(text) || String(statKeyword ?? '').startsWith('全属性')) return null
  for (const rule of COLLECTION_FANOUT_RULES) {
    if (!rule.re.test(text)) continue
    if (!rule.primaryStats.has(String(statKeyword ?? ''))) continue
    // 「火属性伤害」= 元素增伤（元素槽有值）→ 不是合集
    if (elementsSlot && elementsSlot !== NONE) continue
    return rule
  }
  return null
}

/**
 * 把一条关键字效果按合集规则扇出成多条（**纯函数**；不命中就原样返回 `[effect]`）。
 * 每条扇出项带 `collection` 元数据（抽取/界面用，入库前剔除）。
 */
export function planCollectionFanOut({ effect, clauseText, statKeyword, effectsLength = 0, namedAnomaly = false }) {
  const elementsSlot = Array.isArray(effect?.slots?.elements)
    ? effect.slots.elements.find((item) => item && item !== NONE) ?? NONE
    : effect?.slots?.elements
  // 点名异常只覆盖同元素的异常、异放和乱流。风没有同元素乱流；明确并列的乱流另行处理。
  const family = namedAnomaly && elementsSlot && elementsSlot !== NONE &&
    COLLECTION_FANOUT_RULES.find(rule => rule.targets[0].stat === statKeyword)
  const rule = family ? {
    id: 'element-' + family.id, title: elementsSlot + '属性异常',
    targets: family.targets.filter(t => !t.stat.startsWith('耀变') && (elementsSlot !== '风' || !t.stat.startsWith('乱流'))),
    note: '仅限' + elementsSlot + '属性的异常、异放' + (elementsSlot === '风' ? '' : '、乱流') + '，不扩展到耀变或紊乱',
  } : matchCollectionRule(clauseText, statKeyword, elementsSlot)
  if (!rule) return [effect]
  return rule.targets.map((target, offset) => ({
    ...effect,
    id: `${effect.origin}#${effectsLength + offset}`,
    index: effectsLength + offset,
    slots: { ...effect.slots, stat: target.stat, scope: target.scopeSlot },
    sources: { ...effect.sources, stat: 'literal', scope: 'literal' },
    /** 合集元数据（**不入库**）：界面徽章「合集：属性伤害」用它 */
    collection: { id: rule.id, title: rule.title, note: rule.note, targetStat: target.stat },
  }))
}

export function buildCollectionFanOutRulesTable() {
  return COLLECTION_FANOUT_RULES.map((rule) => ({
    id: rule.id,
    title: rule.title,
    targets: rule.targets.map((target) => `${target.stat}（作用域=${target.scopeSlot}）`),
    note: rule.note,
  }))
}

/**
 * **子类专用字段**（用户 2026-10-16 口径）：工具里**有专用字段**的子类就落专用字段，
 * **不要**「共用字段 + scope」（例：「异放伤害」→ `anomalyReleaseDmgBonus`，不是 `dmgBonus` + `scope:['anomalyRelease']`）。
 *
 * `scope` 只用于**没有专用字段**的场合（例：限定某子类的暴击 —— 等第 3 项把
 * `turbulence/radiance/disorder Crit*` 建好后，暴击类也一律落专用字段）。
 *
 * 判定：属性槽位是「增伤 / 属性异常增伤」这一族 + 本句或作用域槽出现子类词。
 */
const SUBKIND_DEDICATED = [
  { label: '异放', re: /异放/, damage: '异放增伤', critRate: '异放暴击率', critDmg: '异放暴击伤害' },
  { label: '乱流', re: /乱流/, damage: '乱流增伤', critRate: '乱流暴击率', critDmg: '乱流暴击伤害' },
  { label: '耀变', re: /耀变/, damage: '耀变增伤', critRate: '耀变暴击率', critDmg: '耀变暴击伤害' },
  { label: '紊乱', re: /紊乱/, damage: '紊乱增伤', critRate: '紊乱暴击率', critDmg: '紊乱暴击伤害' },
  // 「异常」放最后（最泛）：它本身就落在 attributeAnomalyDmgBonus / attributeAnomalyCritRate / attributeAnomalyCritDmg 这些专用字段上
  {
    label: '属性异常（强击）',
    re: /强击|属性异常|异常/,
    damage: '属性异常增伤',
    critRate: '属性异常暴击率',
    critDmg: '属性异常暴击伤害',
  },
]

/** 「增伤」族 */
const DAMAGE_FAMILY_STATS = new Set(['增伤', '属性异常增伤', '全属性伤害'])
/** 「暴击率」族 */
const CRIT_RATE_FAMILY_STATS = new Set(['暴击率', '属性异常暴击率'])
/** 「暴击伤害」族 */
const CRIT_DMG_FAMILY_STATS = new Set(['暴击伤害', '属性异常暴击伤害'])

/**
 * 命中子类专用字段（返回 `{ label, stat }`；不命中返回 null）。
 *
 * 覆盖三族：增伤 / 暴击率 / 暴击伤害 —— **有专用字段就落专用字段**（用户 2026-10-16）。
 */
export function detectSubkindDedicatedField({ statKeyword, scopeText = '' }) {
  const keyword = String(statKeyword ?? '')
  const family = DAMAGE_FAMILY_STATS.has(keyword)
    ? 'damage'
    : CRIT_RATE_FAMILY_STATS.has(keyword)
      ? 'critRate'
      : CRIT_DMG_FAMILY_STATS.has(keyword)
        ? 'critDmg'
        : ''
  if (!family) return null
  // 仅看**作用域槽位**（它由本句解析而来）；绝不用整块原文，否则会误伤同一块里的其它句
  const haystack = String(scopeText ?? '')
  for (const rule of SUBKIND_DEDICATED) {
    if (rule.re.test(haystack)) return { label: rule.label, stat: rule[family] }
  }
  return null
}

export function buildRulesTable() {
  const items = (game, slot, field, note = '') => ({ game, slot, field, note })
  const reText = (value) => String(value)
  const groups = [
    {
      id: 'collection-fanout',
      title: '合集扇出（**抽取层映射**：原文合集词 → 生成哪几条效果；与"工具支持哪些字段"无关）',
      items: [
        ...COLLECTION_FANOUT_RULES.flatMap((rule) =>
          rule.targets.map((target) =>
            items(
              reText(rule.re),
              `属性=${target.stat}`,
              `作用域=${target.scopeSlot}`,
              `${rule.title}；${rule.note}`,
            ),
          ),
        ),
        items('单一目标词（「异放伤害」「异常精通」…）', '保持 1 条', '', '不被合集吃掉（stat 不在合集的 primaryStats 里）'),
        items('「火属性伤害」这类<元素>属性伤害', '保持 1 条（元素增伤）', '', '前一个字是元素字 → 不按合集处理'),
        items('合集信息（`collection`）', '不入库 / 不进结算', '', '只用于抽取结果与界面徽章「合集：…」来源提示'),
      ],
    },
    {
      id: 'stat',
      title: '属性/字段清单（**工具层**：游戏措辞 → 关键字「属性」槽位 → 阶段2 字段）',
      items: STAT_RULES_INTERNAL.map((rule) =>
        items(
          reText(rule.re),
          rule.keyword,
          Object.values(STAT_TABLE[rule.keyword] ?? {})[0] ?? '（词表里没有对应字段 → 废原文）',
          '',
        ),
      ),
    },
    {
      id: 'stat-alias',
      title: '属性别名（老数据 / 手动补词：属性值 → 阶段2 字段）',
      items: Object.entries(STAT_TABLE).map(([keyword, byUnit]) =>
        items('（手动 / 老字样）', keyword, Object.values(byUnit)[0] ?? '', `单位档：${Object.keys(byUnit).join(' / ')}`),
      ),
    },
    {
      id: 'ember-mark-accumulation',
      title: '烬痕积攒量',
      items: EMBER_MARK_ACCUMULATION_RULES.map(({ pattern, stat = '烬痕比例', description }) =>
        items(reText(pattern), stat, INDEPENDENT_ZONE_PERCENT_STATS[stat], description),
      ),
    },
    {
      id: 'action',
      title: '动作词表（→ 关键字「动作」槽位；无「回复」）',
      items: ACTION_RULES_INTERNAL.map((rule) => items(reText(rule.re), rule.keyword, '', '')),
    },
    {
      id: 'literal',
      title: '游戏字面改写规则（游戏原文 → 工具语义 → 阶段2 字段）',
      items: GAME_LITERAL_REWRITES.map((rule) =>
        items(
          rule.game ?? '',
          rule.tool ?? rule.keyword ?? '',
          rule.field ?? '',
          rule.note ?? `动作：${rule.action ?? ''}`,
        ),
      ),
    },
    {
      id: 'anomaly',
      title: '异常语境（本句有「属性异常伤害 / 异常暴击」时改写属性）',
      items: Object.entries(ANOMALY_STAT_MAP).map(([from, to]) =>
        items(`本句出现 ${reText(ANOMALY_MARK_RE)}`, to, Object.values(STAT_TABLE[to] ?? {})[0] ?? '', `原属性：${from}`),
      ),
    },
    {
      id: 'convert',
      title: '转模（动作=转化）专用槽位与吸收规则',
      items: [
        ...CONVERT_SLOT_IDS.map((id) => items(CONVERT_SLOT_HINTS[id] ?? '', CONVERT_SLOT_LABELS[id], '', '')),
        ...ABSORBED_CONDITION_RULES.map((rule) =>
          items(reText(rule.re), `条件被吸收 → ${rule.absorbed}`, 'convert.initialBase', '只折算超过门槛的部分，缺省输入另填'),
        ),
      ],
    },
    {
      id: 'scope',
      title: '伤害类型与限定招式',
      items: [
        ...SCOPE_RULES.map((rule) =>
          items(reText(rule.re), rule.id, SCOPE_SLOT_TO_ID[rule.id] ?? '', ''),
        ),
        items('原文限定招式类型或点名招式', '限定招式', 'skillTargets', '可选择招式类型或具体招式，与伤害类型同时限制。点名招式无法唯一匹配时待人工确认。'),
        items('（没认出来）', NONE, 'general（不写 scope）', ''),
      ],
    },
    {
      id: 'target',
      title: '目标判定（以主语为准：点名角色 → 自身；无主语 + 敌人状态 → 全队）',
      items: [
        // 规则① 最高优先：点名角色 / 自身类主语
        items('句子里点名角色（本角色名，如「菲欧妮…」「11号…」）', '自身', 'applyTarget=self', '规则① 最高优先（压过敌人状态→全队）'),
        items('句子写「自身 / 自己 / 装备者 / 该代理人 / 本角色」', '自身', 'applyTarget=self', '规则①'),
        // 规则② 无主语（泛指）+ 敌人状态限定
        items(
          '无主语（泛指）+ 敌人状态句式（「[X]状态下的敌人受到…」「对[X]状态下的敌人造成…」）',
          '全队',
          'applyTarget=team',
          `规则② **增伤与暴击族都适用**；note 写固定短语：${ENEMY_STATUS_TARGET_NOTE}`,
        ),
        ...ENEMY_STATUS_CRIT_STATS_LIST.map((stat) =>
          items(
            `属性=${stat} + 敌人状态句式（形如「[X]状态下的敌人受到…」）且未限定施放者`,
            '全队',
            'applyTarget=team',
            `note 写固定短语：${ENEMY_STATUS_TARGET_NOTE}`,
          ),
        ),
        // 规则③ 无主语、也不带敌人状态 → 不动
        items('无主语且**不带**敌人状态（例：「造成的伤害提升20%」）', '沿用既有默认', '', '规则③ 保持现状，不改成全队'),
        // 指回前句（放在规则②之前）
        items(
          '句中含「该增益效果 / 该效果 / 该增益 / 上述效果」且**同段前一条已有目标**',
          '沿用被指向那条的目标（通常 自身）',
          'sources.target=refer-back',
          '指回前句回落：不因为句中出现「…状态下的敌人」就翻成全队（条件仍用 applySituation 表达）',
        ),
        items('句中有指回词但**前一条没有自身增益可回落**', '按规则②判（无主语 + 敌人状态 → 全队）', '', '边界'),
        // 规则⑤ 敌人削弱族：按动作分（用户 2026-10-17）
        ...ENEMY_DEBUFF_STATS_LIST.flatMap((stat) => [
          items(
            `属性=${stat} + 动作=**无视**（形如「无视目标15%抗性 / 无视敌人40%防御力」）`,
            '自身',
            'applyTarget=self',
            '穿透是**施放者自己**的属性（2026-10-17 修正）；判成全队会让队友都吃这份穿透',
          ),
          items(
            `属性=${stat} + 动作=**降低 / 减少**（形如「防御力降低20%」）`,
            '全队',
            'applyTarget=team',
            '对敌削弱，队友同样受益；原文没写明给谁时界面标淡色「默认」',
          ),
        ]),
        items('原文明确写「全队 / 我方全体 / 队伍中所有…」', '全队', 'applyTarget=team', '字面写明的全队（最先判）'),
        items('其他属性没写明给谁', NONE, 'applyTarget=self', ''),
      ],
    },
    {
      id: 'condition',
      title: '条件判定（只取本句 / 同义反复丢弃 / 落不到字段写「无法提取」）',
      items: [
        items('条件只允许来自**它自己那句**（抬头句已并入下一句）', '本句条件', '', '跨句汇聚 = bug'),
        ...INTRINSIC_PREMISE_RULES.map((rule) =>
          items(reText(rule.re), '条件=无（同义反复，丢弃）', '', `属性自带的定义性前提：${rule.stats.join(' / ')}`),
        ),
        items(
          '获得状态，随后描述增益或引用该状态',
          '触发条件=无法提取',
          'enabledDefault=true（默认）',
          '状态名保留原文。可以唯一关联时继承明确的受益职业，有歧义时由人工确认。',
        ),
        items(
          '效果子句直接限定招式，或明确指向前文唯一的招式',
          '限定受益招式',
          'skillTargets',
          '触发招式留在获得状态的原文中。效果明确限定失衡时才写入对应生效情形。',
        ),
        items(
          '队友中有某职业或另一职业',
          '队友职业（满足任一）',
          'teammateProfessions',
          '从增益提供者以外的队伍位置检查。只接受可以完整识别的职业列表。',
        ),
        ...CONDITION_OPTIONS.filter((option) => isSupportedCondition(option)).map((option) =>
          items(option, option, PROFESSION_CONDITION_RE.test(option) ? 'applyProfession' : 'applySituation'),
        ),
        items('其余条件（未建模的触发器、周期等）', UNABLE, '', '标记待补，按软槽位规则映射'),
      ],
    },
    {
      id: 'slot-whitelist',
      title: '槽位白名单硬校验（词表外的值一律改写成「无法提取」）',
      items: SLOT_IDS.map((id) =>
        items('（结构性校验）', id, '', SLOT_WHITELIST_DESCRIPTIONS[id] ?? '词表 / 无 / 无法提取'),
      ),
    },
    {
      id: 'waste',
      title: '废原文判定（整条丢弃 · 带原因 · 不入库）',
      items: HARD_SKIP_RULES.map((rule) => items(reText(rule.re), '废原文', '', rule.reason)),
    },
    {
      id: 'mappable',
      title: '可映射性预检（阶段1 末：进阶段2 还是废原文）',
      items: [
        items('动作 / 属性 = 无法提取（或空）', '留阶段2', 'blocked / 待补', '等人补，不丢'),
        items('动作认得，但属性在词表里查不到字段', '废原文', '', '整条在阶段1 结束'),
        items('命中机制 / 舍弃模式（我方减伤、生命回复、回能、无敌…）', '废原文', '', '在更早的步骤就丢弃'),
      ],
    },
  ]
  return { version: '2026-10-16', groups }
}

/**
 * **属性自带的定义性前提**（同义反复）表（用户 2026-10-16）：
 * 属性是**暴伤族**时，「暴击时 / 触发暴击时」这类前提是该属性**自带的生效前提**，
 * 属于同义反复 → 条件**丢弃**（`无`），既不标 `无法提取`、也不进 note。
 * 反例守则：属性 = 增伤 / 攻击力 / 减防 / 异常精通… 时，「暴击时」**不是**同义反复
 * （工具是期望值计算，没有这个条件）→ `无法提取`，**绝不能**丢掉条件当无条件生效。
 */
const INTRINSIC_PREMISE_RULES = [
  { stats: ['暴击伤害', '属性异常暴击伤害', '异放暴击伤害'], re: /暴击/ },
]

/**
 * **被专用字段吸收的条件**（用户 2026-10-16）：条件本身没有对应字段，但它的**信息已经落到别的槽位**了
 * —— 那就不该再标 `无法提取`（也不是同义反复，是「已吸收」）：
 *   - 转模的「初始值 > X」阈值 → `基础值(initialBase)`（`每点超过155点…`）。
 */
const ABSORBED_CONDITION_RULES = [
  { absorbed: '基础值', re: /(?:超过|大于|高于|超出|多于)\s*\d+(?:\.\d+)?/ },
]

/**
 * **结构句**（刷新口径 / 每层单独结算…）：根本不是条件，也不该标 `无法提取`
 * ——它只描述刷新与结算方式，原文照旧整段入库 → 从条件槽里丢掉。
 */
const STRUCTURAL_CONDITION_RE = /刷新|单独结算|独立结算|重复触发|再次触发/

/**
 * 工具**能表达**的条件（其余一律 `无法提取`）：
 *   - 失衡 / 非失衡 → `applySituation`
 *   - 队伍 / 职业条件 → `applyProfession` / `teamProfession*`
 *   - 默认启用和队友职业分别由各自槽位映射
 * （元素限定走 `元素` 槽位、招式限定单独用招式目标、层数走 `层数` 槽位）
 *
 * 判据本体在文件上方（`CONDITION_OPTIONS` 反向过滤要用它，所以定义提前了）。
 */

/**
 * 条件分类（阶段1，**按句**）：
 *   1. **同义反复**（属性自带前提）→ 丢弃（`droppedTautology`，界面可标淡色提示）；
 *   2. **被专用字段吸收**（转模的「初始值 > X」→ `基础值`）→ 丢弃（`absorbed`）；
 *   3. 工具能表达的 → 保留文本（阶段2 落 `applySituation` / 职业队伍条件）；
 *   4. 其余（触发器、状态、周期…）→ 该槽位写 `无法提取`（阻断自动映射、阶段2 标红待补）。
 *
 * @returns {{ value:string[], droppedTautology:string[], absorbed:string[], unable:string[] }}
 */
export function classifyConditions({ conditions = [], statValue = '', isConvert = false } = {}) {
  const kept = []
  const droppedTautology = []
  const absorbed = []
  const unable = []
  for (const raw of Array.isArray(conditions) ? conditions : []) {
    const text = String(raw ?? '').trim()
    if (!text || text === NONE) continue
    const intrinsic = INTRINSIC_PREMISE_RULES.find(
      (rule) => rule.stats.includes(String(statValue)) && rule.re.test(text),
    )
    if (intrinsic) {
      droppedTautology.push(text)
      continue
    }
    if (isConvert && ABSORBED_CONDITION_RULES.some((rule) => rule.re.test(text))) {
      absorbed.push(text)
      continue
    }
    if (STRUCTURAL_CONDITION_RE.test(text)) {
      absorbed.push(text)
      continue
    }
    const counts = SINGLE_COUNT.exec(text)
    if (counts && PROFESSIONS.includes(counts[1])) {
      const label = countCondition({ profession: counts[1], count: counts[2] })
      if (!kept.includes(label)) kept.push(label)
      continue
    }
    if (isSupportedCondition(text)) {
      if (!kept.includes(text)) kept.push(text)
      continue
    }
    if (!unable.includes(text)) unable.push(text)
  }
  return {
    // 能表达的保留；落不到字段的写「无法提取」（两者混在一起时该条照样被阻断，等人补）
    value:
      kept.length || unable.length ? [...kept, ...(unable.length ? [UNABLE] : [])] : noCondition(),
    droppedTautology,
    absorbed,
    unable,
  }
}

const STATE_LABEL_LIST = String.raw`\[[^\]]+\](?:\s*(?:以及|[、和与及或])\s*\[[^\]]+\])*`
const STATE_GRANT_RE = new RegExp(
  String.raw`^(?<before>.*)(?<verb>获得|获取|进入|施加)(?:了)?\s*(?:(?<labels>${STATE_LABEL_LIST})\s*(?<stateWord>状态|效果)?|(?<plain>[^\s\[\]，。；]{0,24})状态)(?:后)?$`,
)
const STATE_USE_RE = new RegExp(
  String.raw`^(?:在|(?:当|若)?[^，。；[\]]*?(?:处于|持有|拥有))?\s*(?:(?<labels>${STATE_LABEL_LIST})\s*(?:状态|效果)|(?:该|此)?状态|(?<plain>[^\s\[\]，。；]{1,24}?)状态)(?:下|期间|时|中)(?<effectText>.*)$`,
)

function stateLabelNames(labels) {
  return [...(labels ?? '').matchAll(/\[([^\]]+)\]/g)].map(([, name]) => name.trim())
}

function readStateUse(clause, knownNames) {
  if (/^(?:该|此)(?:效果|状态)(?:会|将)?提供/.test(clause)) return { names: [], effectText: clause }
  const providing = /^\[([^\]]+)\](?:效果|状态)(?:会|将)?提供(?:等同于|相当于)/.exec(clause)
  if (providing && knownNames.has(providing[1])) return { names: [providing[1]], effectText: clause }
  const holder = /^(?:处于|在)?\[([^\]]+)\](?:(?:状态|效果)下的(?:角色|代理人)|生效期间)(.*)$/.exec(clause)
  if (holder && knownNames.has(holder[1]) && (!holder[2] || BUFF_VERB_RE.test(holder[2]))) {
    return { names: [holder[1]], effectText: holder[2] }
  }
  const named = /^(?:当|若)?(?:处于|拥有|持有|在)\[([^\]]+)\](?:的角色|期间|时|下)(.*)$/.exec(clause)
  if (named && knownNames.has(named[1]) && (!named[2] || BUFF_VERB_RE.test(named[2]))) {
    return { names: [named[1]], effectText: named[2] }
  }
  const match = STATE_USE_RE.exec(clause)
  if (!match || (match.groups.plain && !knownNames.has(match.groups.plain))) return null
  const { labels, plain, effectText: remainder } = match.groups
  const effectText = remainder.replace(/^[：:]/, '').trim()
  if (effectText && (/^的/.test(effectText) || !BUFF_VERB_RE.test(effectText))) return null
  return { names: plain ? [plain] : stateLabelNames(labels), effectText }
}

function readStateGrant(clause, referencedNames) {
  const match = STATE_GRANT_RE.exec(clause.replace(/[：:]$/, ''))
  if (!match) return null
  const { before, verb, labels, plain, stateWord } = match.groups
  if (/(?:尚未|未|没有|无法|不能|不再|不会)$/.test(before)) return null
  const names = labels ? stateLabelNames(labels) : plain ? [plain] : []
  if (labels && !stateWord && verb !== '进入' && !names.every((name) =>
    name.endsWith('状态') || referencedNames?.has(name))) return null

  const team = /全队(?:\[(?<profession>[^\]]+)\])?(?:代理人|角色)?$/.exec(before)
  const profession = team?.groups.profession ?? ''
  const teamTarget = Boolean(team && (!profession || PROFESSIONS.includes(profession)))
  const beforeTarget = team ? before.slice(0, team.index).trim() : before.trim()
  const trigger = /^.*(?:时|后|期间)(?=(?:可|会|将|便|则|立即|同时)*$)/.exec(beforeTarget)?.[0] ?? ''
  if (!trigger && gainNumbers(beforeTarget).length && detectStatKeyword(beforeTarget) &&
    detectAction(beforeTarget).value !== UNABLE) return null
  return { names, trigger, teamTarget, profession: teamTarget ? profession : '' }
}

/** 同名仅用于对照原文。匿名引用只查当前句与紧邻前一句。 */
function resolveStateGrant(grants, names, sentenceIndex) {
  if (names.length > 1) return { resolution: 'ambiguous', grant: null }
  const nearby = grants.filter((item) => item.sentenceIndex >= sentenceIndex - 1)
  const named = names[0] ? grants.filter((item) => item.names.includes(names[0])) : []
  const candidates = names.length
    ? named.length ? named : nearby.filter((item) => item.sentenceIndex === sentenceIndex && !item.names.length)
    : nearby
  const [grant] = candidates
  if (!grant) return { resolution: 'unresolved', grant: null }
  if (candidates.length > 1 || (!names.length && grant.names.length > 1)) {
    return { resolution: 'ambiguous', grant: null }
  }
  return { resolution: 'linked', grant }
}

// 省略主语的“还会使其…”只能从明确、唯一的同名状态授予中取得受益范围。
function resolveHolderGrant(name, localGrants, coreText, currentText, sourceContext) {
  const grants = localGrants.filter((grant) => grant.names.includes(name))
  if (sourceContext) grants.push(...sourceContext.namedGrants(name))
  if (!sourceContext?.hasCore && coreText && coreText !== currentText) {
    for (const unit of splitUnits(coreText)) {
      for (const clause of unit.clauses) {
        const grant = readStateGrant(clause, new Set([name]))
        if (grant?.names.includes(name)) grants.push(grant)
      }
    }
  }
  return grants.length === 1 && grants[0].teamTarget ? grants[0] : null
}

// 只在一次采集内建索引。严格按状态名、影画与潜能分隔，禁止匿名指代跨块。
export function prepareAgentSources(sources, termNames) {
  const prepared = sources.map(source => {
    if (!isPlainObject(source)) throw new Error('角色原文格式不正确')
    const { rawText, units } = prepareSkillText(source, text => cleanNanokaText(text, termNames), text => splitUnits(text, source.slot === 'extra'))
    return { source, rawText, units }
  })
  const hasCore = sources.some(source => source.slot === 'core')
  const named = new Map()
  const hitEvents = new Map()
  const recipients = new Map()
  const attackLabels = new Map()
  const transitions = new Map()
  const resources = new Map()
  const consumed = new Map()
  const scaledStates = new Map()
  const moveDescriptions = new Map()
  const actions = new Map()
  const stacks = new Map()
  function add(index, name, value) {
    if (!name || /[：:]/.test(name)) return
    if (!index.has(name)) index.set(name, [])
    index.get(name).push(value)
  }
  for (const { source, units } of prepared) {
    const location = {
      slot: source.slot, title: cleanNanokaText(source.title || source.skillDesc?.skillName || source.slotLabel),
      potential: source.skillData?.potential || '', rank: source.containerIndex || 0,
    }
    if (source.slot?.startsWith('skill-')) {
      const key = normalizeSkillName(location.title)
      if (!moveDescriptions.has(key)) moveDescriptions.set(key, [])
      moveDescriptions.get(key).push({ ...location, text: units.map(u => u.text).join('。') })
    }
    for (const [sentenceIndex, unit] of units.entries()) {
      const from = { ...location, sentenceIndex, raw: unit.originalText ?? unit.text }
      for (const [name, facts] of collectStackFacts(unit.clauses)) {
        if (facts.limits.length || facts.targets.length || facts.durations.length) add(stacks, name, { ...from, ...facts })
      }
      for (const [clauseIndex, clause] of unit.clauses.entries()) {
        const scaled = /全队(?:角色|代理人)获得\[([^\]]+)\](?:状态|效果)$/.exec(clause)
        if (scaled && source.slot?.startsWith('skill-') && !/不会|不再|不能|无法/.test(clause)) {
          add(scaledStates, scaled[1], { ...from, unit })
        }
        const change = stateTransition(clause)
        if (change) add(transitions, change.name, { ...from, ...change })
        collectRecipientFacts(clause, from, (name, fact) => add(recipients, name, fact))
        const spent = /^招式发动时消耗\d+点\[([^\]]+)\]$/.exec(clause)
        if (spent && unit.clauses.some(c => /^触发(?:1|一)次\[异放\]效果$/.test(c))) {
          const triggers = unit.clauses.filter(c => /命中.+时$/.test(c) && detectSkillLimits(c).length === 1)
          if (triggers.length === 1) add(resources, spent[1], { ...from, owner: triggers[0] })
        }
        const inside = /中触发\[([^\]]+)\](?:效果)?时$/.exec(clause)
        if (inside && MOVE_IN_ACTION.test(clause)) {
          add(hitEvents, inside[1], { ...from, owner: MOVE_IN_ACTION.exec(clause)[1] })
        }
        if (source.slot?.startsWith('skill-') && detectSkillLimits('[' + location.title + ']').some(s => s.title)) {
          const type = location.title.split(/[：:]/)[0]
          const variant = consumedVariant(unit.clauses, clauseIndex, units[0]?.text)
          if (variant) add(consumed, variant.resource, { ...from, ...variant })
          if (clause.startsWith(type + '为[') && clause.endsWith(']')) {
            add(attackLabels, clause.slice(type.length + 2, -1), from)
          }
          const shot = /^(?:会)?发射([\u4e00-\u9fa5]{2,8})$/.exec(clause)
          if (shot) add(attackLabels, shot[1], { ...from, projectile: true })
          for (const part of clause.matchAll(/(?:使用|发动|进行)(?:多段|大范围)?\[([^\]]+攻击)\]|(第[一二三四五六七八九十\d]+段)(?:攻击为)?\[([^\]]+攻击)\]/g)) {
            const label = part[1] || part[3]
            if (detectSkillLimits('[' + label + ']').length || /不会|无法|不能|未发动/.test(clause)) continue
            add(actions, label, { ...from, part: part[2], mixed: /并以\[.+\]收尾/.test(clause) })
          }
        }
        const event = /^(?:会|将)?(?:对其|对目标|对敌人)?触发\[([^\]]+)\]效果$/.exec(clause)
        if (event) {
          const owner = unit.clauses.slice(0, clauseIndex).filter(c => /命中.*时$/.test(c) && detectSkillLimits(c).length)
          if (owner.length === 1) add(hitEvents, event[1], { ...from, owner: owner[0] })
        }
        const labels = stateLabelNames(clause)
        const grant = readStateGrant(clause, new Set(labels))
        if (!grant || grant.names.length !== 1 || /(?:敌人|敌方|目标)(?:身上)?(?:施加|获得|进入)/.test(clause)) continue
        const { requirements } = splitTeammateRequirements(unit.clauses.slice(0, clauseIndex).concat(grant.trigger).filter(Boolean))
        const duration = readDurationInfo(unit.clauses[clauseIndex + 1]).seconds
        const selfTarget = /(?:自身|自己|装备者)(?:获得|获取|进入)/.test(clause) || /^进入/.test(clause)
        add(named, grant.names[0], { ...grant, ...from, clauseIndex, duration, requirements, selfTarget })
      }
    }
  }
  return prepared.map(({ source, rawText, units }) => {
    const potential = source.skillData?.potential || ''
    const allowed = fact => fact.slot !== source.slot && !fact.rank &&
      (!fact.potential || fact.potential === potential || (!potential && fact.potential === '0'))
    const find = (index, name) => (index.get(name) ?? []).filter(allowed)
    const namedGrants = name => find(named, name)
    const stackInfo = name => (stacks.get(name) ?? []).filter(fact => allowed(fact) || fact.slot === source.slot)
    const names = [...named.keys()].filter(name => namedGrants(name).length)
    const skillTitle = source.skillDesc?.skillName || (source.slot?.startsWith('skill-') ? source.title : '')
    const holderGrants = name => (named.get(name) ?? []).filter(fact => allowed(fact) || fact.slot === source.slot)
    const actionOwners = name => find(actions, name)
    const moveText = title => find(moveDescriptions, normalizeSkillName(title))
    const scaledGrants = name => find(scaledStates, name)
    const lifeCycle = name => (transitions.get(name) ?? []).filter(f => allowed(f) || f.slot === source.slot)
    const recipientFacts = name => (recipients.get(name) ?? []).filter(f => allowed(f) || f.slot === source.slot)
    const attackOwners = name => find(attackLabels, name)
    const releaseOwners = name => find(resources, name)
    const hitOwners = name => (hitEvents.get(name) ?? []).filter(fact => allowed(fact) || fact.slot === source.slot)
    const consumedAttacks = name => find(consumed, name)
    return { ...source, sourceContext: { rawText, units, hasCore, namedGrants, stackInfo, names, skillTitle, hitOwners, actionOwners, holderGrants, recipientFacts, attackOwners, releaseOwners, lifeCycle, scaledGrants, moveText, consumedAttacks } }
  })
}

function resolveNamedState(context, local, names) {
  if (!context || local.resolution !== 'unresolved' || names.length !== 1) return local
  const candidates = context.namedGrants(names[0])
  if (candidates.length === 1) return { resolution: 'linked', grant: candidates[0] }
  return candidates.length ? { resolution: 'ambiguous', grant: null } : local
}

function describeSource(source) {
  return (source.title || source.slot) + ' 第' + (source.sentenceIndex + 1) + '句'
}

function linkStackSources(bindings, context) {
  if (!context) return
  for (const binding of bindings.values()) {
    if (!binding.name || binding.limits.length) continue
    const candidates = context.stackInfo(binding.name)
    if (!candidates.length) continue
    const limits = candidates.flatMap(fact => fact.limits)
    if (!limits.length) continue
    binding.external = candidates
    // 互相矛盾的上限继续交给 applyStackBinding 判为无法提取。
    binding.limits = limits
    if (candidates.length === 1 && uniqueValue(limits)) {
      binding.seconds ??= uniqueValue(candidates[0].durations)
      binding.target ??= uniqueValue(candidates[0].targets)
    }
  }
}

function readInlineSkillTrigger(clause) {
  const match = /^(?<trigger>.*?(?:发动|施放|释放|使用|命中|触发)[^，。；]*?(?:时|后|期间))(?<effect>.+)$/.exec(clause)
  if (!match) return null
  const { trigger, effect } = match.groups
  if (/^所?造成的?伤害/.test(effect) && SKILL_HIT_RE.test(trigger)) return null
  return detectSkillLimits(trigger).length && BUFF_VERB_RE.test(effect) && gainNumbers(effect).length
    ? { trigger, effect: effect.trim() }
    : null
}

function readExplicitStaggerCondition(effectText) {
  const phase = /对(?:处于)?(非失衡|失衡)(?:状态下?|期)?的?敌人造成[^，。；]*?伤害/.exec(effectText)?.[1]
  return phase ? `攻击${phase}敌人时` : ''
}

/**
 * 目标槽位判定 —— **以主语为准**（用户 2026-10-16 定稿，覆盖"按属性分"的写法）：
 *
 * 1. 句子里**点名了角色**（本角色名 / `自身` / `自己` / `装备者` / `该代理人` / `本角色`）→ `自身`；
 * 2. 句子里**没有主语（泛指）**且带**敌人状态限定**（「[X]状态下的敌人受到…」「对[X]状态下的敌人造成…」）
 *    → `全队`（note 写固定短语；**增伤与暴击族都适用**）；
 * 3. 无主语、也不带敌人状态（例：「造成的伤害提升 20%」）→ **沿用既有默认**（不动）；
 * 4. 减防 / 抗穿 / 易伤族先按**动作**分（用户 2026-10-17 修正，见下「敌人削弱族」）：
 *    「无视…抗性 / 防御」= 施放者自己的穿透 → `自身`；「降低 / 减少…」= 敌人侧削弱 → `全队`。
 * 5. 原文明确写「全队 / 我方…」→ 字面 `全队`（最先判）。
 *
 * `unitText` = 整句：**敌人状态句式常写在抬头**（被 `，` 切成子句后子句里没有它）→ 这条看整句；
 * 而「点名角色 / 自身」按**子句**认（避免同句后半句提到角色名就把前面的泛指句判成自身，
 * 例：1641 核心被动「…暴击伤害为25%，若菲欧妮的初始异常掌控大于155点…」后半句有角色名，
 * 但前面两条暴击句仍是泛指 → 全队）。
 *
 * 附：**指回前句回落**（用户 2026-10-16，放在规则②之前）——句子含「该增益效果 / 该效果 / 该增益 /
 * 上述效果」这类指回前文的词，且**同段前一条已有目标**（通常是自身增益）→ 沿用那条的目标，
 * 不因为句中出现「…状态下的敌人」就翻成 `全队`。例：「…火属性伤害提升10%，攻击处于失衡状态下的
 * 敌人时，该增益效果额外提升22.5%」→ 22.5% 那条仍是 `自身`（条件用 `applySituation=stagger` 表达）。
 */
function detectTarget(clauseText, selfNames, inherited, statValue = '', unitText = '', prevTarget = '') {
  const text = String(clauseText ?? '')
  const sentence = String(unitText ?? '') || text
  if (/(?:全队|队伍中)(?:的)?其他(?:角色|代理人)|除(?:自身|自己|装备者)以外的(?:所有|其他)?(?:角色|代理人)|仅队友/.test(text)) {
    return { value: '仅队友', source: 'literal' }
  }
  if (TEAM_RE.test(text) || /^(?:我方)?友方(?:单位|角色|代理人)的/.test(text)) {
    return { value: '全队', source: 'literal' }
  }
  // 敌人削弱族（减防 / 抗穿 / 易伤家族）：先分**动作**再定目标（用户 2026-10-17 修正）——
  //   ① 明确写「自身 / 自己 / 装备者」→ 自身；
  //   ② **「无视…抗性 / 无视…防御」= 施放者自己的穿透属性**（动作是无视，不是给敌人挂 debuff）
  //      → 自身。例：「菲欧妮无视目标15%全属性伤害抗性」主语是她自己，不能算全队；
  //   ③ 「降低 / 减少 / 下降 / 削减…」= 挂在敌人身上的削弱 → 默认全队（原文没写明给谁时标「默认」）。
  if (ENEMY_DEBUFF_STATS.has(String(statValue ?? ''))) {
    if (/自身|自己|装备者/.test(text)) return { value: '自身', source: 'literal' }
    if (PENETRATION_RE.test(text) && !DEBUFF_ACTION_RE.test(text)) {
      return { value: '自身', source: 'literal' }
    }
    return { value: '全队', source: /敌人|敌方|目标|对方/.test(text) ? 'literal' : 'default-team' }
  }
  // ① 点名角色 / 自身类主语 → 自身（最高优先，压过「敌人状态 → 全队」）
  for (const name of selfNames) {
    if (name && text.includes(name)) return { value: '自身', source: 'literal' }
  }
  if (SELF_MARKER_RE.test(text) || SELF_RE.test(text)) return { value: '自身', source: 'literal' }
  // ①.5 指回前句：句中有「该增益效果 / 该效果 / 该增益 / 上述效果」且前一条已有目标 → 沿用它的目标
  if (BACKREF_RE.test(text) && prevTarget && prevTarget !== NONE && prevTarget !== UNABLE) {
    return { value: prevTarget, source: 'refer-back' }
  }
  // ② 无主语（泛指）+ 敌人状态限定 → 全队（增伤 / 暴击族都适用）
  if (ENEMY_STATUS_RE.test(sentence)) return { value: '全队', source: 'default-team-enemy-status' }
  // ③ 其余：沿用既有默认（继承 / `无`）
  if (inherited) return { value: inherited, source: 'inherited' }
  return { value: NONE, source: 'default' }
}

/** 指回前文的词（用户 2026-10-16：这类句子沿用被指向那条的目标，不按敌人状态翻全队） */
const BACKREF_RE = /该增益效果|该效果|该增益|上述效果|此增益效果/

/**
 * **穿透类动作**（用户 2026-10-17）：「无视…抗性 / 无视…防御 / …穿透」是**施放者自己**的属性，
 * 写在谁的句子里就只作用在谁身上 → 目标 `自身`。
 * 与之相对的是 `DEBUFF_ACTION_RE`（降低 / 减少 / 下降 / 削减）—— 那是给敌人挂的削弱，默认全队。
 */
const PENETRATION_RE = /无视|穿透/

/** **对敌削弱动作**：降低 / 减少 / 下降 / 削减 → 敌人侧 debuff，默认全队 */
const DEBUFF_ACTION_RE = /降低|减少|下降|削减/

/**
 * **敌人状态（泛指）→ 目标默认全队**（用户 2026-10-16 定稿）：
 * 句子没有主语（泛指）、带敌人状态限定（形如「[X]状态下的敌人受到…」）→ `目标 = 全队`，
 * note 写固定短语（不是原文）：`目标默认：条件为敌人状态、未限定施放者`。
 * 实例：1641 核心被动第 3 句 → `attributeAnomalyCritRate=30 / attributeAnomalyCritDmg=25`，两者都 team；
 * 一旦句子里点名角色（「菲欧妮对[灼蚀]状态下的敌人造成的伤害提升30%」）→ 回落 `自身`。
 */
const ENEMY_STATUS_CRIT_STATS = new Set(['属性异常暴击率', '属性异常暴击伤害', '暴击率', '暴击伤害'])

/** 「[X]状态下的敌人…」这类**敌人状态**主语句式 */
const ENEMY_STATUS_RE =
  /\(?[「【[]?[^」】\]]{1,12}[」】\]]?\)?状态下?的?敌[人方]|状态下的敌[人方]|处于[^，。；]{0,12}状态的敌[人方]/

/**
 * 「点名角色 / 自身类主语」的写法（用户 2026-10-16 规则①）：
 * 本角色名（`selfNames`，如「菲欧妮」「11号」）+ `自身 / 自己 / 装备者 / 该代理人 / 本角色`。
 */
const SELF_MARKER_RE = /自身|自己|装备者|该代理人|本角色/

/** 目标默认全队时的固定短语（结构化短语白名单，不粘原文） */
const ENEMY_STATUS_TARGET_NOTE = '目标默认：条件为敌人状态、未限定施放者'

/**
 * **敌人削弱族**（用户 2026-10-16 定族、2026-10-17 修判定）：
 *
 * 这族属性的目标**按动作分**，不按「属性名」一刀切：
 *   - 动作 = **无视**（`PENETRATION_RE`，「无视目标15%抗性 / 无视敌人40%防御力」）→ **自身**。
 *     语义：穿透是**施放者自己**打出去的属性，判成 team 会让三个队友都吃这份穿透（数值高估）。
 *     用户 2026-10-17 判例：「菲欧妮无视目标15%全属性伤害抗性」主语是菲欧妮自己 → 自身。
 *   - 动作 = **降低 / 减少 / 下降 / 削减**（`DEBUFF_ACTION_RE`）→ 挂在敌人身上的削弱，
 *     队友同样受益 → **默认全队**（原文没写明给谁时 `source=default-team`，界面标「默认」）。
 *   - 易伤族（失衡易伤 / 易伤）不受影响：人工记录一致用全队。
 *
 * 依据（全库人工记录）：`staggerVulnerable` team=13/self=0、`globalStaggerVulnerable` team=2/self=0、
 * `reduceDefense` team=19/self=26、`resPen` team=23/self=51 —— 减防 / 抗穿本来就是**多数自身**，
 * 旧规则「一律全队」把这些拧成了全队。
 * 只有原文明确写「自身 / 自己 / 装备者」时才走 literal 自身（那时 `detectTarget` 已判成 literal）。
 */
const ENEMY_DEBUFF_STATS = new Set([
  '减防',
  '抗性穿透',
  '失衡易伤',
  '失衡易伤（全局）',
  '易伤',
  '直伤易伤',
  '异常易伤',
])

/** 同上（数组形态，给规则表导出用） */
const ENEMY_DEBUFF_STATS_LIST = [...ENEMY_DEBUFF_STATS]

/** 敌人状态 + 暴击族（数组形态，给规则表导出用；判定在 `detectTarget`） */
const ENEMY_STATUS_CRIT_STATS_LIST = [...ENEMY_STATUS_CRIT_STATS]

/** 槽位白名单的说明文字（规则表导出用；真正的判定在 `SLOT_VALUE_PREDICATES`） */
const SLOT_WHITELIST_DESCRIPTIONS = {
  stat: '属性词表 / `无` / `无法提取`',
  elements: '元素词表（可多选：物理 / 火 / 冰 / 电 / 以太 / 风）/ `无`',
  action: '动作词表（提升 / 降低 / 无视 / 转化）/ `无法提取`',
  value: '纯数字 / `无` / `无法提取`',
  unit: '单位词表（% / 点）/ `无`',
  target: '目标词表（自身 / 全队 / 仅队友）/ `无`',
  conditions: '作用情况、受益职业，其余为 `无法提取`',
  teammateProfessions: '可选择多个队友职业，符合任一项即可',
  scope: '伤害类型词表（锐化 / 属性异常 / 紊乱 / 乱流 / 异放 / 耀变 / 异化系数）/ `无`',
  stacks: '`最多 N 层` / `N 层` / `无` / `无法提取`',
  enabledDefault: '开启 / 关闭，缺省沿用默认启用',
  duration: '`N 秒` 作为备注',
  object: '原文对象信息，当前招式仅用于备注',
}

/** 敌人削弱族的目标兜底已并入 `detectTarget`（`default-team` = 原文没写明给谁） */

/** 对象槽位判定（增益作用在谁 / 什么上） */
function detectObject(clauseText, action, inherited) {
  const text = String(clauseText ?? '')
  if (/当前招式|该招式|本招式|招式发动期间/.test(text)) {
    return { value: '当前招式', source: 'literal' }
  }
  if (/能量/.test(text) && /回复|恢复|回能/.test(text)) return { value: '能量', source: 'literal' }
  if (/敌人|目标/.test(text) && (action === '无视' || action === '降低')) {
    return { value: '敌人', source: 'literal' }
  }
  if (inherited) return { value: inherited, source: 'inherited' }
  return { value: NONE, source: 'default' }
}

/** 一条关键字的槽位（**不许缺格**） */
function createSlots({
  stat, elements, action, value, unit, target, conditions, teammateProfessions,
  scope, stacks, duration, object,
}) {
  return {
    stat: stat?.value ?? NONE,
    elements: Array.isArray(elements) && elements.length ? [...elements] : [NONE],
    action: action?.value ?? UNABLE,
    value: value?.value ?? UNABLE,
    unit: unit?.value ?? NONE,
    target: target?.value ?? NONE,
    conditions: conditions?.value ?? noCondition(),
    teammateProfessions: teammateProfessions ?? [NONE],
    scope: scope?.value ?? NONE,
    stacks: stacks ?? NONE,
    enabledDefault: NONE,
    duration: duration ?? NONE,
    object: object?.value ?? NONE,
  }
}

/** 槽位取值的来源（界面用来区分「原文写的」/「继承来的」/「默认」/「读不出」） */
function createSources({ stat, elements, action, value, unit, target, conditions, scope, stacks, duration, object }) {
  return {
    stat: stat?.source ?? 'default',
    elements: Array.isArray(elements) && elements.length ? 'literal' : 'default',
    action: action?.source ?? 'unable',
    value: value?.source ?? 'unable',
    unit: unit?.source ?? 'default',
    target: target?.source ?? 'default',
    conditions: conditions?.source ?? 'default',
    scope: scope?.source ?? 'default',
    stacks: stacks?.source ?? 'default',
    duration: duration?.source ?? 'default',
    object: object?.source ?? 'default',
  }
}

/**
 * 把一条子句按「数值」切成若干段，凡是不带属性/动作词的尾段并回前一段
 * （避免把「[普通攻击]、[冲刺攻击]造成的伤害提升3%」这类定语拆错）。
 */
function splitClauseIntoGroups(clause) {
  const frontValues = /^提升((?:\d+(?:\.\d+)?[%点](?:攻击力|防御力|暴击率|暴击伤害|穿透率|异常精通)(?:和|及|与|、|$)){2,})$/.exec(clause)
  if (frontValues && !/[和及与、]$/.test(clause)) {
    return frontValues[1].split(/[和及与、]/).map(s => s.replace(/^([\d.]+[%点])(.+)$/, '$2提升$1'))
  }
  // 两组斜线必须等长。招式名称内部的分隔符不能用来配对数值。
  const list = /^(.*?)(\[[^\]]+\](?:[/／]\[[^\]]+\])+)(造成的(?:最终)?伤害|伤害|暴击率|暴击伤害)(?:分别)?(提升|增加|提高)([\d.]+%(?:[/／][\d.]+%)*)$/.exec(clause)
  if (list) {
    const titles = list[2].match(/\[[^\]]+\]/g)
    if (titles.every(t => detectSkillLimits(t).length === 1)) {
      const values = list[5].split(/[/／]/)
      if (values.length === 1) return [clause.replace(list[2], titles.join('、'))]
      if (titles.length !== values.length || !values.every(v => /^\d+(?:\.\d+)?%$/.test(v))) return []
      return titles.map((t, i) => list[1] + t + list[3] + list[4] + values[i])
    }
  }
  const pair = /^(.*?)(\[[^\]]+\])(?:伤害)?[与和及、](\[(?:乱流|紊乱|耀变|异放)\])(伤害(?:提升效果额外)?(?:提升|增加|提高)\d+(?:\.\d+)?%)$/.exec(clause)
  if (pair && Object.hasOwn(ANOMALY_ELEMENT, pair[2].slice(1, -1))) {
    return [pair[1] + pair[2] + pair[4], pair[1] + pair[3] + pair[4]]
  }
  const parallel = splitParallelStats(clause)
  if (parallel) return parallel
  const numbers = gainNumbers(clause)
  if (numbers.length <= 1) return [clause]
  const segments = []
  let start = 0
  for (const token of numbers) {
    const end = token.end
    segments.push(clause.slice(start, end))
    start = end
  }
  if (start < clause.length) segments.push(clause.slice(start))
  const merged = []
  for (const segment of segments) {
    const hasStat = Boolean(detectStatKeyword(segment))
    const hasAction = detectAction(segment).value !== UNABLE
    if (merged.length && !hasStat && !hasAction) merged[merged.length - 1] += segment
    else merged.push(segment)
  }
  return merged.map((text) => text.trim()).filter(Boolean)
}

const ANOMALY_ELEMENT = { 感电: '电', 灼烧: '火', 侵蚀: '以太', 强击: '物理', 畏缩: '物理', 霜寒: '冰', 风化: '风' }

// 只认明确的异常效果，或紧邻的「施加[X]效果时，该效果…」。持续 10 秒不是持续时间加 10 秒。
function durationElement(text, previous) {
  const duration = /(?:\[([^\]]+)\](?:效果|状态)?|该效果)的?持续时间(?:提升|增加|延长)\d+(?:\.\d+)?秒$/.exec(text) ??
    /施加的\[([^\]]+)\]效果延长\d+(?:\.\d+)?秒$/.exec(text)
  if (!duration || /上限|延长至|提升至|最多/.test(text)) return null
  const name = duration[1] ?? /施加\[([^\]]+)\]效果时$/.exec(previous)?.[1]
  return Object.hasOwn(ANOMALY_ELEMENT, name) ? ANOMALY_ELEMENT[name] : null
}

const elementList = new RegExp('((?:' + elementName + '(?:属性)?(?:[、和与及或]|以及))*' + elementName +
  ')(?:属性)?(?:贯穿|锐化)?(?:伤害|抗性)', 'g')
const elementToken = new RegExp(elementName, 'g')
function detectElements(text) {
  const withoutTitles = text.replace(BRACKETED_SKILL_TITLE_RE, '')
  const matches = withoutTitles.matchAll(elementList)
  const hits = new Set()
  for (const [, list] of matches) {
    for (const element of list.match(elementToken)) hits.add(baseElement(element))
  }
  return ELEMENTS.filter((element) => hits.has(element))
}

// 影画中“提升至”是替换。只有同一被动、同一状态、同一属性与唯一的每层原值才可换算增量。
// 同一状态的持有者已有固定加成，后续改为原值的若干倍时，只补差额。
// 严格核对原始来源、状态、主语、属性和唯一数值，防止混入别的加成、上限或层数。
function revisedHolderGain(clause, before, context) {
  const increase = /^(持有者|持盾者|持盾人)的(攻击力|防御力|暴击率|暴击伤害|穿透率|异常精通|贯穿力)(?:提升|提高)效果提升至原本的(\d+(?:\.\d+)?)%$/.exec(clause)
  if (!increase) return null
  const source = /^\[(核心被动|额外能力)(?:[：:][^\]]+)?\]中$/.exec(before[0])?.[1]
  const base = source === '核心被动' ? context.corePassiveText : source === '额外能力' ? context.extraPassiveText : ''
  const states = before.filter(s => /^\[[^\]]+\](?:存在|持续)期间$/.test(s))
  if (!base || states.length !== 1 || !(Number(increase[3]) > 100)) return {}
  const prefix = increase[1] + '的' + increase[2]
  const originals = splitUnits(base).flatMap(({ clauses }) =>
    clauses.filter((c, i) => clauses[i - 1] === states[0] && c.startsWith(prefix)))
  if (originals.length !== 1) return {}
  const value = /^(?:提升|提高|增加)(\d+(?:\.\d+)?)(点|%)$/.exec(originals[0].slice(prefix.length))
  if (!value || !(Number(value[1]) > 0)) return {}
  const delta = Number((Number(value[1]) * (Number(increase[3]) - 100) / 100).toPrecision(12))
  return { text: prefix + '提升' + delta + value[2], label: stateLabelNames(states[0])[0],
    note: source + '原值为' + value[1] + value[2] + '，仅计新增部分，请与同一状态一起启用' }
}

function revisedLayer(clause, previous, context) {
  if (!clause.includes('每层') || !clause.includes('提升至')) return null
  const ref = /^(?:\[(核心被动|额外能力)(?:[：:][^\]]+)?\]中)?每层(\[[^\]]+\])提供的(失衡易伤倍率|暴击率|暴击伤害|穿透率|攻击力|防御力|异常精通)(?:提升效果)?提升至(原本的)?(\d+(?:\.\d+)?)(%|点)$/.exec(clause)
  if (!ref) return null
  const slot = ref[1] ?? /^\[(核心被动|额外能力)(?:[：:][^\]]+)?\]中$/.exec(previous)?.[1]
  const base = slot === '核心被动' ? context.corePassiveText : slot === '额外能力' ? context.extraPassiveText : ''
  if (!base || (ref[4] && ref[6] !== '%')) return {}
  const candidates = splitUnits(base).flatMap(unit => unit.clauses)
    .filter(text => text.includes('每层' + ref[2]) && text.includes(ref[3]))
  if (candidates.length !== 1) return {}
  const original = candidates[0]
  const gain = /(?:提升|增加|提高)(\d+(?:\.\d+)?)(%|点)$/.exec(original)
  if (!gain || (!ref[4] && gain[2] !== ref[6]) || gainNumbers(original).length !== 1 ||
    !original.startsWith('每层' + ref[2]) || /根据|基于|至多|最高|随|每次/.test(original)) return {}
  const old = Number(gain[1])
  const delta = ref[4] ? old * (Number(ref[5]) / 100 - 1) : Number(ref[5]) - old
  if (!(old > 0 && delta > 0)) return {}
  return {
    text: original.slice(0, gain.index) + '提升' + Number(delta.toPrecision(12)) + gain[2],
    note: slot + '每层原值为' + gain[1] + gain[2] + '，仅计算新增部分，需与原效果保持相同层数',
  }
}

function stackLimitName(clause) {
  return /\[[^\]]+\](?=(?:效果)?(?:最多|最高|至多|上限|可叠|层数))/.exec(clause)?.[0] ??
    /层(\[[^\]]+\])/.exec(clause)?.[1]
}

/** 只在相邻原文中按完整状态名对照层数。招式标题和“满层后”不构成授予。 */
function collectStackFacts(clauses) {
  const facts = new Map()
  let current = null
  for (const clause of clauses) {
    if (STACK_RATE.test(clause)) continue
    if (STACK_GATE.test(clause)) {
      current = null
      continue
    }
    const grant = STACK_GRANT.exec(clause)?.[1]
    const layer = LAYER.exec(clause)
    const { maxStacks } = readStackInfo(clause)
    const namedLimit = maxStacks && stackLimitName(clause)
    const name = namedLimit || layer?.groups.name || grant
    if (name) {
      if (!facts.has(name)) facts.set(name, { limits: [], durations: [], targets: [] })
      current = facts.get(name)
      if (grant && /全队(?:角色|代理人)?(?:获得|获取)|为全队(?:角色|代理人)?提供/.test(clause)) current.targets.push('全队')
      if (grant && /(?:自身|装备者)(?:获得|获取)/.test(clause)) current.targets.push('自身')
    } else if (!maxStacks && !/持续|刷新|触发一次/.test(clause) &&
      (CONDITION_TAIL_RE.test(clause) || BUFF_VERB_RE.test(clause) || /获得|施加|提供/.test(clause))) {
      current = null
    }
    if (!current) continue
    if (maxStacks) current.limits.push(maxStacks)
    const duration = readDurationInfo(clause).seconds
    if (duration) current.durations.push(duration)
  }
  return facts
}

function uniqueValue(values) {
  return new Set(values).size === 1 ? values[0] : null
}

/** 将前置“每拥有一层”、同名状态和后置的增益上限对应到原子句，不跨越新的触发条件。 */
export function planStackClauses(clauses, previous = [], next = []) {
  const bindings = new Map()
  const absorbed = new Set()
  if (!clauses.some((text) => LAYER.test(text) || PERIODIC_INCREMENT.test(text) || STACK_GRANT.test(text))) {
    return { bindings, absorbed }
  }
  const facts = [previous, clauses, next.slice(0, 1)].map(collectStackFacts)
  let pending = null
  for (const [i, text] of clauses.entries()) {
    if (STACK_GATE.test(text) || STACK_RATE.test(text)) {
      pending = null
      continue
    }
    const layer = LAYER.exec(text)
    const timed = PERIODIC_INCREMENT.test(text)
    const grant = STACK_GRANT.exec(text)?.[1]
    if (layer || timed || grant) {
      const name = layer?.groups.name ?? grant
      const refs = name ? facts.map((part) => part.get(name)).filter(Boolean) : []
      const limits = refs.flatMap((part) => part.limits)
      const directGrant = grant && !layer
      // “获得一层[X]，使…；[X]最多叠加…”也能明确回指。不将普通状态授予扩展到下一项。
      if (directGrant && (!limits.length || !/层\[/.test(text) || !/^使/.test(clauses[i + 1] ?? ''))) {
        pending = null
        continue
      }
      pending = {
        name, cue: text, timed, limits,
        grouped: Boolean(layer?.groups.amount && stackCount(layer.groups.amount) !== 1),
        seconds: uniqueValue(refs.flatMap((part) => part.durations)),
        target: uniqueValue(refs.flatMap((part) => part.targets)),
        teamAttack: /(?:目标|敌人)每/.test(text) && /(?:我方|队伍中任意角色)攻击/.test(clauses[i - 1] ?? ''),
      }
      if (!STACK_BENEFIT.test(text) || directGrant) {
        if (!directGrant) absorbed.add(i)
        continue
      }
    } else if (pending) {
      const boundary = /^(?:若|当|每|满|达到|此外|另外)|(?<!同)时|后|最多|最高|至多/.test(text)
      const newSubject = bindings.has(i - 1) && /^(?:使)?(?:自身|全队|装备者|其他角色|队伍)/.test(text)
      if (!STACK_BENEFIT.test(text) || boundary || newSubject) pending = null
    }
    if (!pending) continue
    const cap = STACK_TOTAL.exec(clauses[i + 1] ?? '')
    if (cap) absorbed.add(i + 1)
    for (let j = i + (cap ? 2 : 1); j < clauses.length; j++) {
      const limit = readStackInfo(clauses[j]).maxStacks
      const label = stackLimitName(clauses[j])
      if (limit && (!label || label === pending.name)) pending.limits.push(limit)
      else if (!/持续|刷新/.test(clauses[j]) && !STACK_RATE.test(clauses[j])) break
    }
    bindings.set(i, { ...pending, cap, inline: pending.cue === text })
    if (cap || timed || !pending.name) pending = null
  }
  return { bindings, absorbed }
}

function applyStackBinding(effects, binding) {
  const { limits, cap, seconds, target, teamAttack } = binding
  for (const effect of effects) {
    if (binding.external) {
      effect.slots.enabledDefault = '关闭'
      effect.reviewReasons.push('层数依据为' + binding.external.map(describeSource).join('、') + '，请核对后启用')
    }
    const value = Number(effect.slots.value)
    const count = cap && cap[2] === effect.slots.unit && value > 0 ? Number(cap[1]) / value : 0
    const inferred = Math.round(count) > 0 && Number.isSafeInteger(Math.round(count)) &&
      Math.abs(count - Math.round(count)) < 1e-8 ? Math.round(count) : null
    const candidates = [...limits, effect.stackMax, inferred].filter(Boolean)
    const max = binding.grouped || (cap && (!inferred || effects.length !== 1)) ? null : uniqueValue(candidates)
    effect.perStack = true
    effect.stackMax = max
    effect.slots.stacks = max ? formatStacks(max, 'literal') : UNABLE
    effect.sources.stacks = max ? (limits.length || !inferred ? 'literal' : 'inherited') : 'unable'
    if (binding.grouped) effect.reviewReasons.push('每多层触发一次，需核对每次增加的数值和实际生效次数')
    else if (!max) effect.reviewReasons.push('每层增益缺少唯一有效的层数上限，请核对')
    if (binding.timed) effect.reviewReasons.push('按时间累积，需手动选择层数')
    if (inferred && max && !limits.length) effect.reviewReasons.push('层数由增益上限与每层数值推算，请核对')
    if (seconds && !effect.durationSeconds) {
      effect.durationSeconds = seconds
      effect.slots.duration = formatDuration(seconds, 'literal')
      effect.sources.duration = 'inherited'
    }
    if (effect.slots.target === NONE && (target || teamAttack)) {
      effect.slots.target = target ?? '全队'
      effect.sources.target = 'inherited'
    }
    if (binding.cue !== effect.sentence) {
      const cue = LAYER.exec(binding.cue)?.[0] ?? binding.cue
      effect.sentence = binding.inline ? binding.cue : cue + '，' + effect.sentence
    }
  }
}

/** 连续效果共享后置说明。遇到下一段条件或已带说明的新效果时重新分组。 */
function attachEffectModifiers(clauses, byClause, bindings, previous) {
  let group = []
  let leading = []
  let closed = false
  for (const [index, clause] of clauses.entries()) {
    const effects = byClause.get(index)
    if (!effects && GAIN_EXTENSION.test(clause)) {
      group = []
      leading = []
      continue
    }
    // 同一次降抗并列有积蓄抗性时，末尾时长仍适用于前面的伤害抗性。
    if (!effects && group.length && group.every(e => e.slots.stat === '抗性穿透' && e.slots.action === '降低') &&
      SHARED_RESISTANCE_DROP.test(clause)) continue
    if (STACK_RATE.test(clause)) {
      for (const item of group) item.reviewReasons.push('获得层数的频率需手动模拟')
      continue
    }
    const layer = LAYER.exec(clause)
    const gate = STACK_GATE.test(clause)
    const grant = !effects && STACK_GRANT.test(clause)
    if (gate || grant || layer || PERIODIC_INCREMENT.test(clause)) {
      group = []
      // 命名状态只沿用同名的前置说明。无名的“最多叠加…，每层…”仍由临近说明限定。
      if (gate || grant || layer?.groups.name || !layer) leading = []
      if (!effects) continue
    }
    if (effects?.length) {
      const prior = group.at(-1)
      // 同一次触发下可以既给全队又给自身，只有没有共同触发的独立主语才断开。
      const sharedTrigger = /(?:每次|触发|发动|命中|释放).*(?:时|后)$/.test(clauses[index - 2] ?? '')
      const targetChanged = !sharedTrigger && prior && effects[0].slots.target !== prior.slots.target
      if (closed || targetChanged || !byClause.has(index - 1) || /^(?:当|若|拥有|达到|满\d+层)/.test(clause)) group = []
      group.push(...effects)
      closed = false
    }
    const stack = readStackInfo(clause)
    const limitName = !effects && stack.maxStacks && stackLimitName(clause)
    if (limitName) {
      // “消耗该效果…，[X]至多叠加…”需与邻句唯一的授予对应。其他命名上限按同名引用配对。
      const grants = (previous?.clauses ?? []).map((part) => STACK_GRANT.exec(part)?.[1]).filter(Boolean)
      const consumed = clauses.slice(0, index).some((part) => /消耗(?:该|此)效果/.test(part))
      if (!consumed || uniqueValue(grants) !== limitName || group.some((item) => item.perStack)) {
        group = []
        leading = []
        continue
      }
    }
    if (TRAILING_LIMIT_RE.test(clause) && /最多触发|冷却/.test(clause)) {
      for (const item of group) item.reviewReasons.push('触发次数或冷却需手动模拟')
    }
    const duration = readDurationInfo(clause)
    if (!effects && STACK_TOTAL.test(clause)) continue
    if (!stack.mentioned && !duration.mentioned && !effects?.length) {
      // 条件、未建模的增益或新主语终止前一组。刷新、持续时间说明仍归原组。
      if (!/刷新|持续时间|触发一次/.test(clause) && (CONDITION_TAIL_RE.test(clause) || BUFF_VERB_RE.test(clause))) {
        group = []
        leading = []
      }
      continue
    }
    if (!group.length || (!effects && LAYER.test(clauses[index + 1] ?? ''))) {
      if (!effects && /^(?:拥有|达到|叠加到|叠加至)\d+层/.test(clause)) leading = []
      else leading.push(clause)
      continue
    }
    const context = [...leading, clause].join('，')
    leading = []
    const { maxStacks, perStack, mentioned } = readStackInfo(context)
    const time = readDurationInfo(context)
    for (const effect of group) {
      if (mentioned && !effect.stackMax) {
        effect.stackMax = maxStacks
        effect.perStack ||= perStack
        effect.slots.stacks = maxStacks ? formatStacks(maxStacks, 'literal') : UNABLE
        effect.sources.stacks = maxStacks ? 'literal' : 'unable'
      }
      if (time.mentioned && !effect.durationSeconds) {
        effect.durationSeconds = time.seconds
        effect.slots.duration = time.seconds ? formatDuration(time.seconds, 'literal') : UNABLE
        effect.sources.duration = time.seconds ? 'literal' : 'unable'
      }
    }
    if (!effects) closed = true
  }
  for (const [index, binding] of bindings) {
    const effects = byClause.get(index)
    if (effects) applyStackBinding(effects, binding)
  }
  for (const effects of byClause.values()) {
    for (const effect of effects) {
      if (effect.convert && effect.slots.stacks !== NONE) {
        effect.convert.convertRatio = UNABLE
        effect.reviewReasons.push('同时涉及转模和叠层，当前效果无法同时结算，请核对比例和层数')
      }
    }
  }
}

/** “初始与额外总共”必须能唯一指回同一句中、同受益范围的固定项。 */
function resolveTotalCaps(effects) {
  for (const [index, effect] of effects.entries()) {
    const total = effect.convert?.totalCap
    if (total == null) continue
    const expectedAction = /无视/.test(effect.convert.targetText) ? '无视' : '提升'
    const matches = effects.slice(0, index).filter((candidate) => {
      if (candidate.convert || candidate.slots.action !== expectedAction || candidate.slots.stacks !== NONE) return false
      const fields = ['stat', 'unit', 'target', 'elements', 'scope', 'teammateProfessions', 'conditions']
      return fields.every((field) => JSON.stringify(candidate.slots[field]) === JSON.stringify(effect.slots[field])) &&
        JSON.stringify(candidate.anchors.skillTargets) === JSON.stringify(effect.anchors.skillTargets)
    })
    const fixed = Number(matches[0]?.slots.value)
    const remainder = Number((total - fixed).toPrecision(12))
    const maximum = effect.convert.maximumGain
    effect.convert.convertCap = matches.length === 1 && fixed >= 0 && total >= fixed &&
      (maximum == null || Math.abs(remainder - maximum) < 1e-8) ? remainder : UNABLE
  }
}

// “额外获得 X% 的提升，最多提升至 Y”中的 Y 是新总上限。要求相同状态、来源、
// 取值层、目标和门槛，且只存在一项有上限的转模。任一条件缺失时保留原文待核对。
function readRaisedCap({ clause, following, context, selfNames, agentId, skills }) {
  const match = /^\[核心被动(?:[：:][^\]]+)?\]提供的\[([^\]]+)\](?:效果|状态)?(?:将)?额外获得(.+%)的提升$/.exec(clause)
  const limit = /^(?:该|此)效果提供的(攻击力|防御力|生命值|异常精通|异常掌控|贯穿力)最多提升至(\d+(?:\.\d+)?)点$/.exec(following)
  const text = context.corePassiveText
  if (!match || !limit || !text) return []
  const [step] = planScalingClauses(['提供' + match[2] + '的' + limit[1] + '提升']).conversions.values()
  if (!step || !(step.convertRatio > 0)) return []
  const added = scalingParts(step)
  const units = splitUnits(text)
  const grants = units.filter((unit) => unit.clauses.some((c) => readStateGrant(c)?.names.includes(match[1])))
  if (grants.length !== 1) return []
  const { effects } = extractKeywordEffects({ text, selfNames, agentId, skills })
  const selected = effects.filter((item) => item.sentence.includes(limit[1]) && item.convert)
  if (selected.length !== 1) return []
  const [item] = selected
  const c = item.convert
  const ref = units.indexOf(grants[0])
  if (item.unitIndex !== ref + 1 || !/^(?:该|此)效果提供/.test(item.sentence) ||
      c.convertFrom !== added.convertFrom || c.convertPanelSource !== added.convertPanelSource ||
      c.convertInitialBase != null || c.totalCap != null || !Number.isFinite(c.convertCap) ||
      c.convertCap >= Number(limit[2]) || item.slots.unit !== '点' || !item.recorded ||
      !item.anchors.ok || item.anchors.skillTargets.length || !mapKeywordsToEffect(item).ok) return []
  item.convert = { ...added, convertCap: Number((Number(limit[2]) - c.convertCap).toPrecision(12)) }
  item.reviewReasons.push('仅增加新旧上限的差额，需与同名状态一起启用')
  return [item]
}

// “提升至原本的 X%”只增加差额。引用只读同一份采集中的原文，绝不读取历史增益。
// 每级最多回查一次：影画 → 额外能力 → 核心被动。核心被动不再向外查找。
function readPassiveIncrease({ clause, context, selfNames, agentId, skills }) {
  const match = /^(?:从)?\[(核心被动|额外能力)(?:[：:][^\]]+)?\](?:中)?(.+?)(?:提升|提高|增加)至原本的(\d+(?:\.\d+)?)%$/.exec(clause)
  if (!match) return null
  const [, slot, subject, percent] = match
  const extra = slot === '额外能力'
  const text = extra ? context.extraPassiveText : context.corePassiveText
  const delta = (Number(percent) - 100) / 100
  if (!text || !Number.isFinite(delta) || delta <= 0 || /每层|倍率|上限|持续时间/.test(subject)) return []
  const combined = /^属性异常伤害(?:和|与|及|、)\[?紊乱\]?伤害(?:增益)?效果$/.test(subject)
  const generic = /^(?:获得的)?增益效果$/.test(subject)
  const stat = detectStatKeyword(subject)
  if (!generic && !combined && (!stat || /[、和与及或\[\]]/.test(subject))) return []
  const base = extractKeywordEffects({
    text, selfNames, agentId, skills,
    emberMarkContext: extra ? { corePassiveText: context.corePassiveText } : {},
  })
  const candidates = base.effects.filter((item) => {
    if (generic) return true
    if (combined) return /^(?:属性异常|异放|乱流|耀变|紊乱)增伤$/.test(item.slots.stat)
    return item.slots.stat === stat
  })
  // 允许同一效果的固定项与转模项，以及同一合集拆出的独立属性。不同来源或多组同类值不合并。
  const scales = candidates.filter((item) => item.convert)
  const ref = scales[0]
  if (!ref) return []
  if (combined) {
    const targets = COLLECTION_FANOUT_RULES.find((rule) => rule.id === 'attribute-damage').targets
    const expected = new Set([...targets.map((target) => target.stat), '紊乱增伤'])
    if (scales.length !== expected.size || scales.some((item) => !expected.has(item.slots.stat))) return []
  } else if (scales.length !== 1) return []
  const distinctParts = new Set()
  for (const item of candidates) {
    const { slots, convert } = item
    // 没有数值的引导句（“根据生命值提高暴击率”）不产生第二份增量。
    if (!convert && slots.value === UNABLE && !/\d/.test(item.sentence)) continue
    const key = [slots.stat, slots.action].join('/')
    if (distinctParts.has(key) || item.unitIndex !== ref.unitIndex || item.stackMax || slots.stacks !== NONE ||
        !item.recorded || !item.anchors.ok || item.anchors.skillTargets.length || convert?.tier ||
        !mapKeywordsToEffect(item).ok || (!convert && (!Number.isFinite(slots.value) || slots.value <= 0)) ||
        (!combined && slots.stat !== ref.slots.stat)) return []
    if (['target', 'elements', 'conditions', 'scope', 'teammateProfessions', 'unit'].some((name) =>
      JSON.stringify(slots[name]) !== JSON.stringify(ref.slots[name]))) return []
    distinctParts.add(key)
  }
  const amount = (value) => Number((value * delta).toPrecision(12))
  return candidates.filter((item) => item.convert || Number.isFinite(item.slots.value)).map((item) => {
    const copy = structuredClone(item)
    if (copy.convert) {
      const c = copy.convert
      c.convertRatio = amount(c.convertRatio)
      if (c.convertCap != null) c.convertCap = amount(c.convertCap)
      // 原效果已拆分过合计上限，不能在影画里再次扣除固定部分。
      c.totalCap = c.maximumGain = null
    } else copy.slots.value = amount(copy.slots.value)
    copy.reviewReasons.push('仅计算' + slot + '原效果的新增部分，需与原效果一起启用并核对触发条件')
    return copy
  })
}

// “状态提供的效果及其上限额外提升 X%”可独立建增量，前提是同一技能的比例和上限等比变化。
// 只查同一批原文中已对齐技能等级的唯一授予句，不允许再回查第二层。
function growingStateIncrease(clause, context, selfNames, agentId, skills) {
  const ref = /^(?:则)?消耗\d+点\[[^\]]+\]使\[([^\]]+)\]状态下提供的(防御力|攻击力|异常精通|异常掌控|贯穿力|冲击力)提升效果及其上限额外提升(\d+(?:\.\d+)?)%$/.exec(clause)
  if (!ref || !context?.scaledGrants) return null
  const grants = context.scaledGrants(ref[1])
  const source = grants[0]
  if (grants.length !== 1 || !source.unit.step || source.unit.step.linkedParts || !(Number(ref[3]) > 0)) return []
  const { effects } = extractKeywordEffects({
    text: source.unit.text, selfNames, agentId, skills,
    sourceContext: { ...context, units: [source.unit], skillTitle: source.title, scaledGrants: undefined },
  })
  const [base] = effects
  if (effects.length !== 1 || !base.convert || base.slots.stat !== ref[2] || base.slots.target !== '全队' ||
    base.slots.unit !== '点' || base.slots.stacks !== NONE || base.convert.totalCap != null ||
    !base.recorded || base.anchors.skillTargets.length || !mapKeywordsToEffect(base).ok) return []
  const c = base.convert
  if (!(c.convertRatio > 0 && c.convertCap > 0)) return []
  for (const key of ['convertRatio', 'convertCap', 'ratioPercentPerLevel', 'capPerLevel']) {
    if (c[key] != null) c[key] = Number((c[key] * Number(ref[3]) / 100).toPrecision(12))
  }
  base.slots.enabledDefault = '关闭'
  base.reviewReasons = ['引用' + describeSource(source) + '，仅追加原比例、上限和等级成长的' + ref[3] + '%，原门槛不变，请核对资源消耗']
  return [base]
}

// 只有原值和新上限都明确翻倍时，额外一份原效果才等价于翻倍档。
// 先完成交接归属，再复用同一受益范围。增量单独开关，不能把条件档当成常驻。
function doubledGain(base, clauses) {
  const marker = /^(?:该|此)(?:项)?增益效果翻倍$/
  const index = clauses.findIndex(c => marker.test(c))
  if (index < 1 || !/时$/.test(clauses[index - 1]) || clauses.filter(c => marker.test(c)).length !== 1) return null
  const limit = /^(?:最高|最多)不超过([\d.]+)(点|%)$/.exec(clauses[index + 1])
  const c = base.convert
  if (!c || !limit || !base.recorded || !base.anchors.ok || base.slots.stacks !== NONE ||
    base.slots.unit !== limit[2] || base.slots.enabledDefault === '关闭' || c.totalCap != null || c.tier ||
    c.capPerLevel || !(c.convertCap > 0) || Number(limit[1]) !== c.convertCap * 2 ||
    !clauses.slice(0, index - 1).some(s => s === base.sentence) || !mapKeywordsToEffect(base).ok) return null
  const copy = structuredClone(base)
  copy.sentence = clauses[index]
  copy.convert.conditionalDouble = true
  copy.slots.enabledDefault = '关闭'
  copy.reviewReasons.push('仅在满足翻倍条件时与基础项一起启用，两个上限相加为' + limit[1] + limit[2])
  return copy
}

/** 机制句（**没有数值**时 → 废原文）：无敌 / 抗打断 / 段数衔接 / 状态与次数… */
const MECHANISM_PATTERNS = [
  /无敌/,
  /抗打断|霸体|韧性/,
  /不会战败|免于退场|致命伤害时不会/,
  /后撤动作|衔接|跳过|换入|换出|勘域模式/,
  /格挡|闪避反击|免疫该次伤害/,
  /视为\[?[^\]]*\]?伤害/,
]

/** 命中「机制句」？（无敌 / 抗打断 / 段数衔接…） */
export function isMechanismText(text) {
  return MECHANISM_PATTERNS.some((re) => re.test(String(text ?? '')))
}

/**
 * 阶段1：一段原文 → N 条「关键字效果」（N≥1；条件不是独立效果，只进槽位）。
 *
 * v3：不再有「不解析（仅存原文）」开关；判为无意义的句子进 `waste`（**废原文**）：
 * 带丢弃原因、不入库、阶段二确认写入后丢弃。
 *
 * @param {object} options
 * @param {string} options.text 原文（nanoka 原文或界面里编辑过的文字）
 * @param {string} [options.origin] 来源标记（写进关键字 `origin`）
 * @param {string[]} [options.selfNames] 自身名（判「自身」指代 / 剔名字里的数字）
 * @param {string} [options.agentId] 角色 id（招式按角色过滤）
 * @returns {{ effects:Array, waste:Array<{sentenceIndex:number, text:string, reason:string}>, sentences:Array }}
 *   `sentences` 是**按句配对**用的视图（用户 2026-10-16）：一句 → 该句抽出的关键字 + 该句的废原文，
 *   界面左侧只显示「产出过关键字」的句子（其余只在底部废原文区出现）；**入库口径不变**（见 `buildItem`）。
 */
export function extractKeywordEffects({
  text,
  origin = '',
  selfNames = [],
  agentId = '',
  skills = [],
  emberMarkContext = {},
  sourceContext,
} = {}) {
  const units = sourceContext?.units ?? splitUnits(text, String(origin).endsWith(':passive:extra'))
  const local = (Array.isArray(skills) ? skills : []).filter(s => agentId && s?.agentId === agentId)
  const knownStateNames = new Set(units.flatMap((unit) => unit.clauses.flatMap((clause) =>
    readStateGrant(clause)?.names ?? [],
  )))
  for (const name of sourceContext?.names ?? []) knownStateNames.add(name)
  const stateUses = units.map((unit) => unit.clauses.map((clause) => readStateUse(clause, knownStateNames)))
  const referencedStateNames = new Set(stateUses.flat().flatMap((use) => use?.names ?? []))
  const stateReferences = units.map(() => [])
  const stateGrants = []
  const effects = []
  const waste = []
  let prefix = '' // 当前句的抬头条件
  let pending = [] // 子句级条件（作用于紧随其后的那一条，用掉即清）
  let lastEffect = null // 指代继承的来源
  let currentSentence = 0 // 当前句下标（废原文按句归档）
  let anomalyContext = false // 本句是不是「异常语境」（见 ANOMALY_MARK_RE）

  const pushWaste = (clause, reason) => {
    const key = `${currentSentence}|${clause}|${reason}`
    if (!waste.some((item) => `${item.sentenceIndex}|${item.text}|${item.reason}` === key)) {
      waste.push({ sentenceIndex: currentSentence, text: clause, reason })
    }
  }

  units.forEach((unit, unitIndex) => {
    currentSentence = unitIndex
    for (const reason of unit.unresolved ?? []) pushWaste(unit.originalText, reason)
    anomalyContext = false // 异常语境**按句重置**
    // 普通抬头条件只管本句。额外能力的编队门槛按分号段在末尾单独处理
    // 这里不能把上一句的攻击、状态或其他触发条件带入当前句。
    prefix = ''
    pending = []
    const emberMark = extractEmberMarkKeywords({
      text: unit.text, unitIndex, index: effects.length, origin, selfNames, agentId, emberMarkContext,
    })
    if (emberMark.length) {
      effects.push(...emberMark)
      lastEffect = null
      return
    }
    const unitText = unit.clauses.join('，')
    // 计时窗口和延长时长不是属性值，避免把 0.5 秒、剩余时间 0 当作两条效果。
    if (/(?:延长|刷新|重置).{0,26}持续时间/.test(unitText) &&
        !unit.clauses.some(c => /提升|增加|提高|降低|无视|减少/.test(c) && detectStatKeyword(c))) {
      pushWaste(unit.text, '状态的延长或刷新条件，不单独产生数值增益')
      lastEffect = null
      return
    }
    const priorUnit = units[unitIndex - 1]?.text ?? ''
    let criticalGrant = false
    let assaultGrant = false
    const revisions = new Map()
    const recipients = new Map()
    const clauses = unit.clauses.map((raw, index) => {
      const clause = raw.replace(/【(强击|风化|感电|侵蚀|霜寒|灼烧)】/g, '[$1]').replace(/％/g, '%').replace(/(\d)\s+(?=[点%秒层])/g, '$1')
      // 同一个百分比或按顺序分别赋值，只保留伤害。数量不符时不取最后一个百分比。
      const pairedHit = /^([^%]*造成的伤害)[和与及、]失衡值(分别|均)?(提升|提高|增加)(.+)$/.exec(clause)
      if (pairedHit) {
        const values = pairedHit[4].split(/[和与及、]/)
        const ok = values.length === (pairedHit[2] === '分别' ? 2 : 1) && values.every(v => /^\d+(?:\.\d+)?%$/.test(v))
        pushWaste(raw, ok ? '仅保留伤害增益，失衡值不参与伤害计算' : '伤害与失衡值的数值无法一一对应，请核对')
        return ok ? pairedHit[1] + pairedHit[3] + values[0] : ''
      }
      const paired = isolateBuildupPair(clause)
      if (paired !== null) {
        pushWaste(raw, paired ? '仅保留配对的有效属性，异常积蓄项不参与伤害计算' : '异常积蓄与其他属性数值无法一一对应，请核对')
        return paired
      }
      const recipient = recipientRelation(clause, unit.clauses[index - 1], sourceContext, selfNames)
      if (recipient) recipients.set(index, recipient)
      if (recipient?.rewritten) return recipient.rewritten
      const holder = clause.includes('至原本的') && revisedHolderGain(clause, unit.clauses.slice(0, index), emberMarkContext)
      const revised = holder || revisedLayer(clause, unit.clauses[index - 1], emberMarkContext)
      if (revised) {
        if (!revised.text) pushWaste(raw, holder ? '同名状态的持有者加成不唯一或非固定数值，请核对原效果' :
          '每层原值不唯一或改写方式不明，不能作为新增数值')
        else revisions.set(index, revised)
        return revised.text ?? ''
      }
      return clause.replace(/(每(?:拥有|有|持有)?(?:一|1)?层)\[(?:核心被动|额外能力)[：:][^\]]+\]中的(?=\[)/, '$1')
    })
    const { groups: scalingGroups, absorbed, unresolved } = planScalingClauses(
      clauses, units[unitIndex + 1]?.text, units[unitIndex - 1]?.clauses,
    )
    const stacks = planStackClauses(clauses, units[unitIndex - 1]?.clauses, units[unitIndex + 1]?.clauses)
    // 充能通常只是资源。仅在紧邻的授予句有明确上限，且消耗全部后按每层提升招式伤害时建模。
    const charge = /获得\d+层充能[（(](?:上限|最多)(\d+)层[）)]$/.exec(priorUnit)
    if (charge && Number(charge[1]) > 0 && clauses.includes('消耗所有充能')) {
      const index = clauses.findIndex(c => /^每层充能使(?:当前|本次|该)(?:招式造成的伤害提升[\d.]+%|攻击额外造成[^，%]+%(?:攻击力|贯穿力)的伤害)$/.test(c))
      if (index > 0 && clauses[index - 1] === '消耗所有充能') {
        clauses[index] = clauses[index].replace('每层充能', '每层[充能]')
        stacks.bindings.set(index, { cue: clauses[index], limits: [Number(charge[1])], inline: true })
        revisions.set(index, { note: '按此前明确的充能上限推算，请选择实际消耗层数' })
      }
    }
    linkStackSources(stacks.bindings, sourceContext)
    const byClause = new Map()
    const unitEffects = []
    const firstGrantIndex = stateGrants.length
    let stateUseContext = null

    for (const [clauseIndex, rawClause] of clauses.entries()) {
      if (absorbed.has(clauseIndex) || stacks.absorbed.has(clauseIndex) || STACK_RATE.test(rawClause)) continue
      const before = clauses.slice(0, clauseIndex)
      const pairing = recipients.get(clauseIndex) ??
        (/^提升(?:效果|数值)(?:为|等同于)/.test(rawClause) ? recipients.get(clauseIndex - 1) : null)
      const mechanic = sourceContext && readMechanic({ clauses, index: clauseIndex, priorUnit, coreText: emberMarkContext.corePassiveText,
        context: sourceContext, selfNames, elements: STANDARD_ELEMENTS, anomalyElements: ANOMALY_ELEMENT })
      if (mechanic?.integrated) continue
      const hit = mechanic || (!scalingGroups.has(clauseIndex) && sourceContext
        ? readDamageClause({ clause: rawClause, before, selfNames, local }) : null)
      const growing = growingStateIncrease(rawClause, sourceContext, selfNames, agentId, skills)
      if ((growing || unresolved.has(clauseIndex)) && !hit) {
        const reference = { clause: rawClause, following: clauses[clauseIndex + 1], context: emberMarkContext, selfNames, agentId, skills }
        const increments = growing ?? readPassiveIncrease(reference) ?? (/额外获得/.test(rawClause) ? readRaisedCap(reference) : null)
        if (increments) {
          if (!increments.length) pushWaste(rawClause, '引用原效果不唯一或缺少可核对的转模原文，不能按固定百分比计算')
          for (const item of increments) {
            const single = sourceContext && singleRecipient({ group: rawClause, before, priorUnit, context: sourceContext, selfNames })
            if (single) tagSingleRecipient(item, single)
            Object.assign(item, { id: origin + '#' + effects.length, index: effects.length, origin,
              unitIndex, unitText, sentence: rawClause, inherited: null })
            effects.push(item)
            unitEffects.push(item)
            lastEffect = item
          }
          if (increments.length) byClause.set(clauseIndex, increments)
          pending = []
          continue
        }
        pushWaste(rawClause, '转模增量、单位或上限无法唯一配对，需人工核对')
        pending = []
        continue
      }
      if (hit?.skip) {
        pushWaste(rawClause, hit.skip)
        pending = []
        continue
      }
      if (hit?.count) {
        stacks.bindings.set(clauseIndex, { cue: rawClause, limits: [hit.count], inline: true })
      }
      const planned = hit ? (hit.variants ?? [hit]).map(damage => ({ text: rawClause, damage })) : scalingGroups.get(clauseIndex)
      const firstEffectIndex = unitEffects.length
      let clause = rawClause.trim()
      if (!clause) continue

      const critContext = /(属性异常伤害|\[强击\]伤害)(?:时)?(?:有概率|可以|能够)触发暴击/.exec(clause)
      if (critContext) {
        criticalGrant = true
        assaultGrant = critContext[1].startsWith('[')
      } else if (criticalGrant && /^(?:此外|另外|同时|若|当|进入|触发|发动|自身|全队)/.test(clause) &&
        !/大于|高于|超[过出]|该效果/.test(clause)) {
        criticalGrant = assaultGrant = anomalyContext = false
      }
      const stateGrant = readStateGrant(clause, referencedStateNames)
      if (stateGrant) {
        const triggerConditions = [prefix, ...pending, stateGrant.trigger].filter(Boolean)
        const trigger = triggerConditions.join('，')
        const { names, teamTarget, profession } = stateGrant
        // 编队门槛直接按分号段处理，不借同名状态把门槛带到下一段。
        const { requirements } = splitTeammateRequirements(triggerConditions.filter(c => c.trim() !== unit.teamGate))
        const duration = readDurationInfo(clauses[clauseIndex + 1]).seconds
        stateGrants.push({ names, sentenceIndex: unitIndex, clauseIndex, teamTarget, profession, requirements, duration })
        stateReferences[unitIndex].push({ kind: 'grant', names, text: rawClause, clauseIndex, trigger })
        prefix = ''
        pending = []
        criticalGrant = assaultGrant = anomalyContext = false
        stateUseContext = null
        continue
      }

      const stateUse = stateUses[unitIndex][clauseIndex]
      if (stateUse) {
        stateUseContext = resolveNamedState(sourceContext, resolveStateGrant(stateGrants, stateUse.names, unitIndex), stateUse.names)
        const { grant, resolution } = stateUseContext
        stateReferences[unitIndex].push({
          kind: 'reference',
          names: stateUse.names,
          text: rawClause,
          clauseIndex,
          resolution,
          grant: grant ? { sentenceIndex: grant.sentenceIndex, clauseIndex: grant.clauseIndex,
            ...(grant.slot ? { slot: grant.slot, title: grant.title, raw: grant.raw } : {}) } : null,
        })
        clause = stateUse.effectText
        if (!clause) continue
      }

      if (planned) clause = planned[0].text
      else if (stacks.bindings.has(clauseIndex)) {
        clause = clause.replace(PERIODIC_INCREMENT, '').replace(/每(?:拥有|持有|有|获得|叠加|累积|累计)?[一二两三四五六七八九十\d]+层/, '每层')
      }
      const gate = STACK_GATE.exec(clause)
      if (gate && gate.index + gate[0].length < clause.length && !planned) {
        pending.push(clause.slice(0, gate.index + gate[0].length))
        clause = clause.slice(gate.index + gate[0].length)
      }
      // 必暴只对明确点名的受益招式成立，不能把“本次攻击”泛化成常驻暴击率。
      if (!planned && /必定(?:触发)?暴击$/.test(clause) && !/无法|不会|不再|取消|概率|不一定/.test(clause)) {
        const effect = clause.replace(/(?:命中时)?必定(?:触发)?暴击$/, '暴击率提升100%')
        const current = /^(?:本次|此次)攻击/.test(effect) && unitEffects.at(-1)?.slots.stat === '直伤倍率提升'
        const limits = current ? unitEffects.at(-1).skillLimits : detectBenefitingSkills(effect, [])
        if (/^\[[^\]]+\]状态下$/.test(before.at(-1)) && selfNames.some(n => clause === n + '发动的攻击必定暴击')) {
          clause = '自身暴击率提升100%'
          revisions.set(clauseIndex, { note: '只限明确的自身状态期间，请核对后启用' })
        } else if (limits.length && (current || limits.length === detectSkillLimits(clause).length)) {
          clause = effect
          revisions.set(clauseIndex, { note: '由必定暴击折算，限于所列招式，请核对后启用' })
        }
      }
      const inlineTrigger = readInlineSkillTrigger(clause)
      if (inlineTrigger) {
        pending.push(inlineTrigger.trigger)
        clause = inlineTrigger.effect
      }

      // 异常语境：**先**在本句任何 continue 之前打开（后面的「该效果」指代要继承它）
      if (ANOMALY_MARK_RE.test(clause)) anomalyContext = true
      else if (/^(?:并|同时)?(?:为|使|令)全队(?:角色|代理人)?(?:施加|获得)?造成的伤害/.test(clause)) {
        // 独立授予全队的通用增伤不沿用上一项自身的异常伤害范围。
        anomalyContext = criticalGrant = assaultGrant = false
      }

      // 0) 触发上限 / 冷却尾巴：补进上一条的「条件」（条件槽位是唯一允许复数的）
      //    只补**同一句**里的上一条（跨句汇聚是 bug），且最终由末尾的分类兜底再过滤一遍。
      if (TRAILING_LIMIT_RE.test(clause) && !gainNumbers(clause).length) {
        if (lastEffect && unitEffects.includes(lastEffect) && lastEffect.unitIndex === unitIndex) {
          lastEffect.slots.conditions = conditionList([...lastEffect.slots.conditions, clause])
          continue
        }
      }

      // 1) 抬头条件（`…：`）作用于当前句后续子句
      if (/[：:]$/.test(clause) && !gainNumbers(numberSafeText(clause, selfNames)).length) {
        prefix = clause.replace(/[：:]$/, '')
        continue
      }

      // 2) 结构句（层数 / 时长 / 刷新）：不产效果
      if (STRUCTURAL_RE.test(clause) ||
        (readStackInfo(clause).maxStacks && !/(?:提升|增加|提高|降低|无视|触发|造成)/.test(clause))) continue

      // 3) 条件句（阈值 / `…时` / `若…`）：**不是独立效果**，进「条件」槽位
      if (!planned && isConditionOnly(clause, selfNames)) {
        pending.push(clause)
        continue
      }

      const excluded = !planned && outsideDamageStats(clause, before.at(-1))
      if (excluded) {
        pushWaste(rawClause, excluded)
        continue
      }

      // 4) 我方减伤 → 废原文（用户 2026-10-16：「减伤不存在」）。
      //    主语是**敌人**时不算：那是「敌方受到的伤害降低」= 易伤（取负号），归阶段2。
      if (
        SELF_DAMAGE_REDUCTION_RE.test(clause) &&
        !/(?:敌人|敌方|目标|对方)/.test(clause)
      ) {
        pushWaste(clause, '我方减伤不存在（dmgReduction 是目标减伤语义）')
        continue
      }

      // 5) 强负信号（资源 / 倍率 / 回血 / 周期伤害…）→ 废原文
      if (!planned && /^\[[^\]]+\](?:最多|至多|最高)使.+(?:提升|提高|增加)[\d.]+[%点]$/.test(clause) &&
          effects.some((e) => e.perStack && e.unitText.includes(clause.split(']')[0] + ']'))) {
        pushWaste(rawClause, '已叠层效果的合计上限，不能当作独立固定增益')
        continue
      }
      if (/(?:伤害和|伤害与)触发\[[^\]]+\]属性的(?:直接攻击)?伤害/.test(rawClause) ||
        /^\[(?:核心被动|额外能力)(?:[：:][^\]]+)?\]提供的.+加成额外提升[\d.]+%$/.test(rawClause)) {
        pushWaste(rawClause, '动态属性范围或被动加成修正未确定，不作为独立常驻增益')
        continue
      }
      if (!planned && /冲击力(?:额外)?(?:提升|增加|提高)[\d.]+点$/.test(clause)) {
        pushWaste(rawClause, '固定冲击力点数不能直接当成百分比冲击力')
        continue
      }
      // 被跳过的倍率或失衡值不能把下一句的比例、上限借给上一条面板增益。
      if (!planned && /(?:倍率|失衡值)(?:额外)?(?:提高|增加|提升)/.test(clauses[clauseIndex - 1]) &&
        /^(?:提升效果等同于|提升数值等同于|(?:最多|最高|至多)(?:额外)?提升[\d.]+[%点]$)/.test(clause)) {
        pushWaste(rawClause, '前项属于倍率或失衡值，后接的比例和上限不单独作为属性加成')
        continue
      }
      const releaseModifier = /(?:该次|本次|中)?\[异放\]的伤害(?:倍率|比例)额外提升[\d.]+%$/.test(clause) && stacks.bindings.has(clauseIndex)
      const sameRelease = /^该伤害倍率额外(?:提升|增加|提高)\d+(?:\.\d+)?%$/.test(clause) &&
        unitEffects.at(-1)?.convert?.releaseElements && clauseIndex > 0 &&
        /^倍率为每/.test(clauses[clauseIndex - 1] === pending.at(-1) ? clauses[clauseIndex - 2] : clauses[clauseIndex - 1])
      const hardSkip = !hit && !sameRelease && !releaseModifier && HARD_SKIP_RULES.find((rule) => rule.re.test(clause))
      if (hardSkip) {
        pushWaste(clause, hardSkip.reason)
        continue
      }

      // 6) 机制句（无敌 / 抗打断 / 段数衔接…）：没有数值时 → 废原文
      const clauseNumbers = gainNumbers(clause)
      if (!planned && !clauseNumbers.length && isMechanismText(clause)) {
        pushWaste(clause, '机制句（无敌 / 抗打断 / 段数衔接…）')
        continue
      }

      const durationType = durationElement(clause, clauses[clauseIndex - 1])
      const clauseAction = durationType ? { value: '提升', source: 'literal' } : detectAction(clause)
      const isConvert = Boolean(planned) || CONVERT_VERB_RE.test(clause)

      // 7) 与增益无关的描述句（没命中属性词典，也没转模，且没有数值 / 没有动作）
      if (
        !detectStatKeyword(clause) &&
        !isConvert &&
        (!clauseNumbers.length || clauseAction.value === UNABLE)
      ) {
        pushWaste(clause, '没命中属性词典（描述句 / 无可量数值）')
        continue
      }

      // 7.5) 不进动作表的动词（获得 / 视为 / 替代 / 进入…状态）：当条件用，或进废原文
      if (NON_ACTION_VERB_RE.test(clause) && clauseAction.value === UNABLE && !isConvert) {
        pushWaste(clause, '动词不在动作表（获得 / 视为 / 替代 / 进入状态）')
        continue
      }

      // 7.6) 动作不存在（没有动作动词，也没有数值）→ 废原文；
      //      有数值但没动作 → **保留**，动作槽位标 `无法提取`，进阶段二等用户补
      if (clauseAction.value === UNABLE && !clauseNumbers.length && !isConvert) {
        pushWaste(clause, '动作不存在（没有动作动词，也没有数值）')
        continue
      }

      // 7.7) 纯伤害描述（`造成火属性伤害` 这类没有增益动词的句子）
      if (DAMAGE_STATEMENT_RE.test(clause) && !BUFF_VERB_RE.test(clause) && !isConvert) {
        pushWaste(clause, '伤害描述（不是增益）')
        continue
      }

      // 8) 拆条：一条子句里出现多个「属性 + 数值」→ N 条效果（规格 §二硬规则 3）。
      //    转模只按已配对的目标拆分，绝不将门槛或上限当成独立增益。
      const groups = planned ?? (isConvert ? [clause] : splitClauseIntoGroups(clause)).map((text) => ({ text }))
      if (!planned && groups.some(g => /\d%?[/／]\d/.test(g.text))) {
        pushWaste(rawClause, '多档数值没有唯一对应的条件或招式，未取最后一档')
        pending = []
        continue
      }
      if (!groups.length) {
        pushWaste(rawClause, '并列属性的单位或数值数量不匹配，需人工配对')
        pending = []
        continue
      }
      const thresholds = extractThresholds(clause)
      const sameSentenceGrants = stateGrants.slice(firstGrantIndex)
      const stateContext = stateUseContext ?? (sameSentenceGrants.length
        ? resolveStateGrant(sameSentenceGrants, [], unitIndex)
        : null)
      // **条件只取本句**（用户 2026-10-16 修 1）：抬头条件（`…：`）已被合并进本句，
      // 招式限定并进「作用域」槽位，不再塞进条件。
      const { requirements, remaining } = splitTeammateRequirements(conditionList([
        prefix, ...pending, ...thresholds,
        ...(stateContext ? [UNABLE] : []),
      ]), stateContext?.grant?.requirements)
      const teammateProfessions = requirements.length > 1 ? [UNABLE] : requirements[0]
      let emittedInClause = false

      for (const { text: group, scale: scaling, damage, tier = scaling?.tier } of groups) {
        const release = scaling?.releaseElements
        const releaseFactor = releaseModifier || sameRelease || (Boolean(lastEffect?.convert?.releaseElements) &&
          lastEffect.unitIndex === unitIndex - 1 && /^该伤害比例额外(?:提升|增加|提高)\d+(?:\.\d+)?%$/.test(group))
        const namedDamage = scaling && /^\[([^\]]+)\]效果造成的伤害(?:额外)?(?:提升|增加|提高)/.exec(group)
        const combinedAnomaly = /属性异常伤害(?:和|与|及|、)\[?紊乱\]?伤害(?:额外)?(?:提升|增加|提高)/.test(group)
        const anomalyHit = /\[([^\]]+)\]伤害(?:和\[\1\]状态被结算的\[紊乱\]伤害)?(?:提升效果额外)?(?:提升|增加|提高)[\d.]+%$/.exec(group)
        const anomalyElement = anomalyHit && Object.hasOwn(ANOMALY_ELEMENT, anomalyHit[1]) ? ANOMALY_ELEMENT[anomalyHit[1]] : null
        const disorderElement = /(物理|冰|电|火|以太|风)(?:属性)?异常状态下的敌人被结算的\[紊乱\]伤害/.exec(group)?.[1]
        const relation = namedDamage || scaling?.namedMultiplier ? { limits: [] } : relatedSkills({
          group, before, pending, prior: byClause.get(clauseIndex - 1)?.at(-1), context: sourceContext, local, damage, selfNames,
        })
        if (!relation.limits.length && REFERENCE_RE.test(group) && BACKREF_RE.test(group) && lastEffect?.unitIndex === unitIndex && lastEffect.skillLimits?.length) {
          relation.limits = lastEffect.skillLimits
          relation.note = '指回同句前一项并沿用其招式范围，请核对'
        }
        const skillLimits = damage?.segment ? relation.limits : narrowHit(relation.limits, [...before.slice(-3), group].join('，'), local)
        if (damage && !damage.release && (!damage.mechanic || damage.owner || damage.aliases) && !skillLimits.length) {
          pushWaste(rawClause, '额外直伤缺少明确受益招式，不能作为全局倍率')
          continue
        }
        const contextText = [prefix, ...pending, group].join('，')
        const damageName = group.replace(BRACKETED_SKILL_TITLE_RE, '')
          .match(/(异放|耀变|紊乱|乱流|锐化)\]?(?:伤害|效果|倍率)/)?.[1]
        const literalElements = detectElements(group)
        const anchoredElements = !literalElements.length && lastEffect?.unitIndex === unitIndex && BACKREF_RE.test(group)
          ? lastEffect.slots.elements.filter(e => ELEMENTS.includes(e)) : literalElements
        let anchorInfo = resolveSkillAnchors({
          limits: skillLimits, agentId, skills, damageType: damage ? damage.damageType || '' : SCOPE_SLOT_TO_ID[damageName],
          elements: damage || release || damageName ? [] : anchoredElements,
        })
        if (damage?.release) {
          anchorInfo = releaseAnchors({ local, limits: skillLimits, anchor: anchorInfo })
          if (!anchorInfo) {
            pushWaste(rawClause, '固定异放未关联到唯一的本角色异放招式，请核对后录入')
            continue
          }
        }
        // 原招式正文只用于分段核对，不能作为招式条件传给编辑器。
        if (damage?.checkParts) for (const limit of skillLimits) delete limit.description
        const namedTarget = damage?.named ?? scaling?.namedMultiplier ?? namedDamage?.[1]
        if (namedTarget) {
          const names = skills.filter((item) => agentId && item.agentId === agentId &&
            normalizeSkillName(item.name) === normalizeSkillName(namedTarget) && item.damageType === 'normal')
          if (names.length === 1) {
            anchorInfo.labels.push(names[0].name)
            anchorInfo.skillTargets.push({ kind: 'skill', skillId: names[0].id })
          } else {
            anchorInfo.ok = false
            anchorInfo.pendingTargets.push({ name: namedTarget, candidateSkillIds: names.map((item) => item.id) })
            anchorInfo.reason = '效果对应的伤害招式不唯一，请核对'
          }
        }
        if (release) {
          // 原文明示一个唯一招式、且该角色同时存在唯一的异放条目时，保留触发招式和对应伤害。
          const named = detectSkillLimits(unitText).filter((item) => item.title)
          const triggers = named.length === 1 ? local.filter((s) =>
            normalizeSkillName(s.name) === normalizeSkillName(named[0].title) && skillTypesSatisfy(s.skillTypes, named[0].skillType)) : []
          const releases = local.filter((s) => s.damageType === 'anomalyRelease')
          if (triggers.length === 1 && releases.length === 1) {
            for (const skill of [...triggers, ...releases]) {
              anchorInfo.labels.push(skill.name)
              anchorInfo.skillTargets.push({ kind: 'skill', skillId: skill.id })
            }
          }
        }
        const groupIsConvert = planned ? Boolean(scaling) : isConvert
        const convertParts = scaling ? scalingParts(scaling) : groupIsConvert ? readConvertParts(contextText) : null
        const rawStatKeyword = damage ? damage.stat : durationType ? '异常持续时间'
          : anomalyElement ? '属性异常增伤'
          : release ? '异放倍率提升'
          : releaseFactor ? '异放倍率修正'
          : scaling?.namedMultiplier ? '直伤倍率提升'
          : namedDamage ? '招式增伤'
          : combinedAnomaly ? '属性异常增伤'
          : groupIsConvert
            ? detectStatKeyword(convertParts?.targetText ?? group) || detectStatKeyword(group) ||
              (scaling && /(?:提升|提高|增加).+伤害$/.test(group) ? '增伤' : '')
            : detectStatKeyword(group)
        // 「（失衡状态下）受到的伤害提升」：属失衡易伤家族 → 只有在**失衡**在作用域里时才这么判；
        // 否则按「游戏描述坑」当**增伤**（`增伤`）处理（用户 2026-10-16 纠正）。
        const damageTakenPhrase = /(?:受到的伤害|受到伤害)(?:提升|增加|提高|降低|减少|下降)/.test(group)
        const scopeText = stateContext ? contextText : `${prefix}，${pending.join('，')}，${unitText}`
        const imbalanceInScope = /失衡/.test(scopeText)
        const globalImbalance = /(?:均|全局|常驻|非失衡期|未进入失衡状态)[^，。；]{0,10}(?:生效|存在|计入)|均受到|都受到/.test(
          scopeText,
        )
        const statKeyword =
          (damageTakenPhrase || rawStatKeyword === '失衡易伤') &&
          imbalanceInScope &&
          rawStatKeyword !== '直伤易伤' &&
          rawStatKeyword !== '异常易伤'
            ? globalImbalance
              ? '失衡易伤（全局）'
              : '失衡易伤'
            : rawStatKeyword
        const action = damage ? { value: damage.action ?? '提升', source: 'implicit' } : groupIsConvert
          ? { value: '转化', source: 'implicit' }
          : durationType ? clauseAction : detectAction(group)
        const isReference = REFERENCE_RE.test(group)
        const inherited = lastEffect ?? null
        const inheritedSlots = inherited?.slots ?? null

        // 属性：本句认不出时按「指代 / 省略」继承（继承值写成具体词）
        let stat = { value: statKeyword || '', source: statKeyword ? 'literal' : 'default' }
        if (!statKeyword) {
          if (isReference && inheritedSlots) stat = { value: inheritedSlots.stat, source: 'inherited' }
          else {
            const fromContext = detectStatKeyword(contextText)
            if (fromContext) stat = { value: fromContext, source: 'inherited' }
          }
        }
        if (stat.value === NONE || !stat.value) stat = { value: UNABLE, source: 'unable' }

        // 异常语境（用户 2026-10-16）：**本句**出现过「（属性）异常伤害 / 异常暴击」（含同句前面的子句，
        // 以及后面用「该效果」指代的情况）→ 暴击率 / 暴击伤害 / 增伤落**异常区**
        // （attributeAnomalyCritRate / attributeAnomalyCritDmg / attributeAnomalyDmgBonus）。
        const anomalyInScope = anomalyContext || ANOMALY_MARK_RE.test(group) || criticalGrant
        if (!damage && anomalyInScope && ANOMALY_STAT_MAP[stat.value]) {
          stat = { value: ANOMALY_STAT_MAP[stat.value], source: stat.source }
        }

        // 指代来源提示（用户 2026-10-16）：这条关键字靠**前文语义**（「该效果」指代 / 主语省略）
        // 才成立时标出来，免得它看起来像凭空冒出来的。例：`依赖上一句 · 增伤`。
        const inheritedInfo =
          stat.source === 'inherited' && inherited
            ? {
                from:
                  Number(inherited.unitIndex ?? -1) === Number(unitIndex) ? '前文' : '上一句',
                fields: ['属性'],
                label: `依赖${
                  Number(inherited.unitIndex ?? -1) === Number(unitIndex) ? '前文' : '上一句'
                } · ${stat.value}`,
              }
            : null
        // 招式标题里的词不参与伤害类型判断。
        const referencedCrit = scaling && /该效果的暴击(?:率|伤害)/.test(group) &&
          !unitEffects.length && lastEffect?.unitIndex === unitIndex - 1 &&
          /触发\[异放\]时有概率触发暴击/.test(priorUnit) && /^异放暴击/.test(lastEffect.slots.stat)
        const dedicated = damage || release || releaseFactor || combinedAnomaly || scaling?.namedMultiplier || stat.value === '异化系数' ||
          durationType || anomalyElement || /^属性异常/.test(stat.value) && /属性异常伤害/.test(group)
        const linkedRelease = /^且无视目标/.test(group) && /^\[异放\]从.+收益提升至原本的[\d.]+%$/.test(before.at(-1))
        const windPen = stat.value === '抗性穿透' && /造成(?:的)?\[风化\]伤害时$/.test(before.at(-1)) &&
          /^(?:且|将|会)*无视(?:目标|敌人|其)?[\d.]+%的?风属性(?:伤害)?抗性$/.test(group)
        const anomalyDefense = stat.value === '减防' && /造成(?:的)?属性异常伤害时$/.test(before.at(-1)) &&
          /^(?:将|会|额外)*无视(?:敌人|目标|其)?[\d.]+%的?防御力$/.test(group)
        const scopeValue = damage?.scope ?? (stat.value === '锐化增伤' ? '锐化' : anomalyDefense ? '属性异常类伤害'
          : windPen ? '风化伤害' : linkedRelease ? '异放' : dedicated ? NONE
          : referencedCrit ? '异放'
          : stat.value === SHARPEN_CRIT_DMG_LABEL ? '锐化'
          : detectScope((skillLimits.length ? group : contextText).replace(BRACKETED_SKILL_TITLE_RE, '')))
        let scope = {
          value: scopeValue,
          source: scopeValue === NONE ? 'default' : 'literal',
        }

        // 数值 / 单位（**层数、时长不进数值**；阈值不进数值；`技能等级+2` 这类纯数写 `无`）
        // 转模数值由专用槽位计算，点数型目标仍要保留单位以便区分固定值和百分比。
        const valueTokens = damage ? [{ value: damage.value, unit: '%' }] : gainNumbers(group)
        const plusOnly = /[+＋]\s*\d/.test(group) && !/%/.test(group)
        const unit = groupIsConvert
          ? { value: convertParts.unit ?? NONE, source: convertParts.unit ? 'literal' : 'default' }
          : valueTokens.length
            ? {
                value: durationType ? '秒' : plusOnly ? NONE : valueTokens[valueTokens.length - 1].unit,
                source: plusOnly ? 'default' : 'literal',
              }
            : { value: NONE, source: 'default' }
        const value = groupIsConvert
          ? { value: NONE, source: 'default' }
          : valueTokens.length
            ? { value: valueTokens[valueTokens.length - 1].value, source: 'literal' }
            : { value: UNABLE, source: 'unable' }

        // 工具语义细化：攻击力按局内 / 局外 / 固定拆开（用户点名的语义名）
        const refinedStat = refineStatKeyword(stat.value, { text: group, unit: unit.value })
        if (refinedStat && refinedStat !== stat.value && stat.source !== 'unable') {
          stat = { value: refinedStat, source: stat.source }
        }

        // 只对明确由战斗中的状态、命中或招式触发的临时百分比增益推断局内。
        // 转模取值层由来源决定；永久加成和明确的初始面板用原有规则。
        const equipped = selfNames.includes('装备者')
        const timedPanel = (sourceContext || equipped) && !groupIsConvert && unit.value === '%' &&
          /^(攻击力（局外）|生命值)$/.test(stat.value) && !/初始|局外|基础/.test(unitText) &&
          /(?:发动|释放|命中|生效期间|状态(?:下|时|期间)|处于(?:任意)?\[[^\]]+\].{0,3}时|回复时|拥有护盾时|每消耗\d+点能量)/.test(unitText) &&
          /(?:持续[\d.]+秒|生效期间|状态(?:下|时|期间)|处于(?:任意)?\[[^\]]+\].{0,3}时|拥有护盾时)/.test(unitText) &&
          /(?:最大生命值|攻击力)(?:额外)?(?:提升|增加|提高)[\d.]+%|(?:提升|增加|提高)[\d.]+%(?:最大生命值|攻击力)/.test(group)
        if (timedPanel) stat = { value: stat.value.startsWith('攻击力') ? '攻击力（局内）' : '生命值（局内）', source: 'implicit' }

        // 元素**统一走元素槽**（用户 2026-10-16 二次确认）：单元素也写 `属性=增伤 / 元素=火`
        // → `elementFilter=['火']`；不再有「属性=火属性伤害」这第二种写法（旧字样仍能被识别，
        // 见 `STAT_TABLE` 里的别名与下面的 `ELEMENT_STAT_RE` 兜底）。多元素同样只出一条。
        const eventElement = durationType || anomalyElement || disorderElement
        let elements = damage ? (damage.elements ?? (damage.element ? [damage.element] : [])) : release ? [...release] : eventElement ? [eventElement] : literalElements
        if (!elements.length && stat.source === 'inherited' && BACKREF_RE.test(group)) {
          elements = inheritedSlots?.elements?.filter((element) => ELEMENTS.includes(element)) ?? []
        }
        if (anomalyInScope && !elements.length && (assaultGrant || /\[?强击\]?伤害/.test(contextText)) &&
          /^属性异常暴击/.test(stat.value)) {
          elements = ['物理']
        }
        const elementStatMatch = ELEMENT_STAT_RE.exec(String(stat.value))
        if (elementStatMatch) {
          stat = { value: '增伤', source: stat.source }
          if (!elements.length) elements = [baseElement(elementStatMatch[1])]
        } else if (String(stat.value) === '全属性伤害') {
          // 「全属性伤害」= 不限元素 → 元素槽留空，阶段2 elementFilter 保持 all
          stat = { value: '增伤', source: stat.source }
          elements = []
        }

        // 目标：按原文认（敌人削弱族没写明给谁 → 默认 `全队`，source=`default-team`，界面标「默认」）
        // **敌人状态条件**（「[X]状态下的敌人受到…」）常写在**整句抬头**（被 `，` 切成子句后丢了）
        // → 目标判定要看「本句全文」（抬头 + 已并入的句子），用户 2026-10-16。
        // `prevTarget`：同段**前一条**的目标（给「该增益效果…」这类指回前句的句子回落用）。
        const prevTarget = unitEffects.length ? String(unitEffects[unitEffects.length - 1].slots.target ?? '') : ''
        let target = detectTarget(
          group, selfNames, inherited?.unitIndex === unitIndex || isReference ? inheritedSlots?.target : '',
          stat.value, stateContext ? contextText : unitText, prevTarget,
        )
        // 本句已点明装备者获得增益时，「对异常状态下的敌人」描述的是目标条件，不能把效果发给全队。
        if (target.source === 'default-team-enemy-status' && !/受到|使目标|使敌人/.test(group) &&
          (/装备者[^，。；]*时获得(?:以下)?增益效果$/.test(prefix) && !/队伍|全队|队友|其他角色/.test(prefix) ||
           /^装备者攻击处于.+状态下的敌人时$/.test(before.at(-1)) && /^造成的伤害/.test(group) ||
           prevTarget === '自身' && /^装备者的(?:攻击力|暴击率|暴击伤害)(?:提升|提高|增加)[\d.]+%$/.test(before.at(-1)) &&
             /^对目标造成的伤害/.test(group))) {
          target = { value: '自身', source: 'inherited' }
        }
        // 异化系数在现有计算引擎中作用于全队的异常伤害乘区。
        if (stat.value === '异化系数' || durationType || disorderElement ||
          ((anomalyElement || combinedAnomaly) && /(?:目标|敌人|敌方).*受到/.test(contextText))) {
          target = { value: '全队', source: 'implicit' }
        }
        if (scaling?.grantedToTeam && target.source !== 'literal') target = { value: '全队', source: 'inherited' }
        if (scaling && /^受到的?\[/.test(group) && /(?:敌方|敌人).*(?:被施加|受到)/.test(unitText) &&
          target.source !== 'literal') target = { value: '全队', source: 'inherited' }
        const holderGrant = scaling?.holder && resolveHolderGrant(scaling.holder, stateGrants, emberMarkContext.corePassiveText, text, sourceContext)
        const inheritedGrant = holderGrant || stateContext?.grant
        const inheritsStateTarget = target.source !== 'literal' && inheritedGrant?.teamTarget
        if (inheritsStateTarget) target = { value: '全队', source: 'inherited' }
        if (inheritedGrant?.selfTarget && target.value === NONE) target = { value: '自身', source: 'inherited' }
        if (stateContext && stateContext.resolution !== 'linked' && target.value === NONE) {
          target = { value: UNABLE, source: 'unable' }
        }
        if (damage?.target) target = { value: damage.target, source: 'implicit' }
        const audience = !damage?.target && sourceContext && readRecipient({ group, raw: rawClause, before, context: sourceContext,
          selfNames, skillLimits, damage, professions: PROFESSIONS })
        if (audience && (target.source !== 'literal' || damage || PENETRATION_RE.test(group))) {
          target = { value: audience.value, source: 'inherited' }
        }
        const object = detectObject(group, action.value, inheritedSlots?.object)

        // 条件分类（按句 + 按属性）：同义反复丢弃 / 能表达的保留 / 落不到字段写「无法提取」
        const recipient = scaling?.recipient
        const beneficiary = recipient && !recipient.exclude ? recipient.profession : audience?.profession ?? /全队\[([^\]]+)\](?:角色|代理人)/.exec(group)?.[1]
        const conditionInfo = classifyConditions({
          conditions: conditionList([
            beneficiary && PROFESSIONS.includes(beneficiary) ? beneficiaryProfessionCondition(beneficiary) : '',
            recipient ? UNABLE : '',
            tier ? countCondition(tier) : '',
            inheritsStateTarget && inheritedGrant.profession
              ? beneficiaryProfessionCondition(inheritedGrant.profession)
              : '',
            ...remaining,
            damage?.phase || readExplicitStaggerCondition(group),
            (skillLimits.length || /^自身造成的伤害/.test(group)) && /命中处于(?:非)?失衡状态下的敌人时$/.test(before.at(-1))
              ? before.at(-1).includes('非失衡') ? '攻击非失衡敌人时' : '攻击失衡敌人时' : '',
          ]),
          statValue: stat.value,
          isConvert: groupIsConvert,
        })
        // **子类专用字段**（用户 2026-10-16）：阶段一就显示**最终落库**的词。
        // 例：`增伤 + 作用域=异放` → `属性=异放增伤` + `作用域=无`（有专用字段就不再用 scope 兜），
        // 避免"审阅面显示的和库里写的不一致"。
        const subkindSlotUpgrade = detectSubkindDedicatedField({
          statKeyword: stat.value,
          scopeText: String(scope.value ?? '').trim(),
        })
        if (subkindSlotUpgrade) {
          stat = { value: subkindSlotUpgrade.stat, source: stat.source === 'unable' ? 'literal' : stat.source }
          scope = { value: NONE, source: 'default' }
        }

        // 触发招式只进入条件。仅明确受益的招式使用招式增伤，专属伤害类型仍优先。
        if (stat.value === '增伤' && skillLimits.length && scope.value === NONE) {
          stat = { value: '招式增伤', source: 'literal' }
        }

        // **结构性硬校验**：任何槽位出现词表外的值（原文片段 / 长文本）→ 一律 `无法提取`
        const { slots: checkedSlots, violations: slotViolations } = enforceSlotWhitelist(
          createSlots({
            stat,
            elements,
            action,
            value,
            unit,
            target,
            conditions: { value: conditionInfo.value, source: 'literal' },
            teammateProfessions,
            scope,
            stacks: NONE,
            duration: NONE,
            object,
          }),
        )

        const prior = unitEffects.at(-1)
        // 逐级增长指回紧邻的固定项，不能丢失该项所属的触发条件。
        if ((scaling?.level || (scaling?.totalCap != null && /增伤效果额外|该(?:增益)?效果额外/.test(group))) &&
          prior && !prior.convert && checkedSlots.target === prior.slots.target &&
          prior.slots.stat === checkedSlots.stat && prior.slots.unit === checkedSlots.unit && !pending.length) {
          for (const key of ['target', 'elements', 'conditions', 'teammateProfessions']) checkedSlots[key] = prior.slots[key]
          target.source = 'inherited'
        }
        // 「额外无视」省略的受益者和元素，只从紧邻的同一无视效果继承。
        if (scaling && /^额外无视/.test(group) && prior?.slots.action === '无视' &&
          prior.slots.stat === checkedSlots.stat && prior.slots.unit === checkedSlots.unit &&
          !pending.length && !elements.length && prior.slots.scope === NONE && !prior.anchors.skillTargets.length) {
          for (const key of ['target', 'elements', 'conditions', 'teammateProfessions']) {
            checkedSlots[key] = prior.slots[key]
          }
          target.source = 'inherited'
        }
        // 可表达的条件已有对应字段。时长和刷新仅作说明，其余限制随原文交给管理员核对。
        const reviewReasons = []
        const phaseChoices = /失衡状态或属性异常状态|属性异常状态或失衡状态/.test(before.at(-1))
        const actorChoices = /^或(?:队伍中任意角色|其他角色|队友)/.test(before.at(-1)) &&
          selfNames.some(name => before.at(-2)?.includes(name)) && /无视/.test(group)
        if (actorChoices || phaseChoices) {
          checkedSlots.enabledDefault = '关闭'
          reviewReasons.push(actorChoices ? '本人攻击与其他角色触发的路径不同，需分别核对生效对象和重合情况' :
            '失衡或属性异常任一成立时触发，不能只限失衡，请按实际情况启用')
        }
        if (damage || relation.note || audience?.note) {
          if (audience?.note) reviewReasons.push(audience.note)
          checkedSlots.enabledDefault = '关闭'
          if (damage) reviewReasons.push(damage.note)
          if (damage?.count && !damage.mechanic) reviewReasons.push('按本次消耗或发射上限建模，请选择实际生效次数')
          if (relation.note) reviewReasons.push(relation.note)
        }
        if (anchorInfo.fromSegments) {
          checkedSlots.enabledDefault = '关闭'
          reviewReasons.push('按招式名称关联已导入的伤害段，请核对范围后启用')
        }
        if (durationType && (conditionInfo.value.includes(UNABLE) || /额外延长|延长至/.test(units[unitIndex + 1]?.text ?? ''))) {
          checkedSlots.enabledDefault = '关闭'
          reviewReasons.push('异常持续时间的触发条件或后续延长量需另行核对')
        }
        const revision = revisions.get(clauseIndex)
        const evidence = revision?.note ?? units[unitIndex].notes?.get(rawClause)
        if (evidence) {
          reviewReasons.push(evidence)
          checkedSlots.enabledDefault = '关闭'
        }
        if (stateContext && sourceContext && stateContext.resolution !== 'linked') checkedSlots.enabledDefault = '关闭'
        if (inheritedGrant?.slot) {
          checkedSlots.enabledDefault = '关闭'
          reviewReasons.push('状态来源为' + describeSource(inheritedGrant) + '，请核对后启用')
        }
        if (stateContext) {
          reviewReasons.push(stateContext.resolution === 'linked' ? '状态生效期间需手动模拟' : '状态来源不唯一，请核对受益者')
        } else if (conditionInfo.unable.length) {
          reviewReasons.push('触发条件未完全映射，需手动模拟')
        }
        if (pending.some((item) => STACK_GATE.test(item))) {
          reviewReasons.push('满层后单独启用此效果')
        }
        if (/攻击力（局外）/.test(stat.value) && !/局外|初始/.test(group)) {
          reviewReasons.push('百分比攻击力未注明局内外，请核对')
        }
        if (timedPanel) {
          checkedSlots.enabledDefault = '关闭'
          reviewReasons.push('战斗中触发的临时百分比加成按局内处理，请核对后启用')
        }
        if (recipient) {
          // 选定职业、排除职业及动态元素是不同条件。无法完整模拟的分支不能默认常驻。
          checkedSlots.enabledDefault = '关闭'
          reviewReasons.push((recipient.exclude ? '非' : '') + recipient.profession + '角色' + recipient.trigger +
            '生效，需确认职业和属性后手动启用')
        }
        if (scaling?.holder) reviewReasons.push(holderGrant
          ? '沿用同名状态的全队授予范围，请核对状态覆盖情况'
          : '原文指向状态持有者，缺少唯一的全队授予说明，请核对受益对象')
        if (scaling?.continuation) reviewReasons.push('与前项共用转模来源和步长，请核对作用范围')
        if (scaling && stat.value === '异化系数') reviewReasons.push('按全队异常伤害的独立系数计算，请核对适用范围')
        if (release || releaseModifier || sameRelease) {
          if (scaling?.absolute || releaseModifier || sameRelease) checkedSlots.enabledDefault = '关闭'
          reviewReasons.push(scaling?.absolute ? '按原文的固定异放倍率和元素顺序计算，请核对显示精度与招式' :
            release ? '按原文元素顺序和公共异常倍率折算，请核对触发招式及独立倍率修正' :
            '额外倍率作为独立异放倍率修正，请核对触发条件及适用招式')
        }
        if (tier) reviewReasons.push('仅队内' + tier.profession + '角色恰好' + tier.count + '人时生效')
        if (tier?.other && (!emberMarkContext.profession || emberMarkContext.profession === tier.profession)) {
          checkedSlots.enabledDefault = '关闭'
          reviewReasons.push('原文人数不含自身，请核对队伍职业计数')
        }
        if (/百分点|直接攻击伤害|每级(?:增加|提高|提升)/.test(rawClause) || /(?:最多|最高)提升/.test(group)) {
          checkedSlots.enabledDefault = '关闭'
          reviewReasons.push('请核对触发范围、上限和成长起点后启用')
        }
        if (groupIsConvert && convertParts.convertPanelSource === 'final' &&
          !/^skillLevel/.test(convertParts.convertFrom) && !/局内|最终/.test(scaling?.sourceText ?? contextText)) {
          reviewReasons.push('转模来源未注明取值层，默认读取局内转模前面板，请核对')
        }
        // 当前增益有自己的时长时，不能被另一招式授予的状态时长覆盖。
        const state = inheritedGrant?.names?.length === 1 && inheritedGrant.names[0]
        const changes = state && sourceContext?.lifeCycle?.(state)
        let inheritedDuration = inheritedGrant?.duration
        if (changes?.length) {
          const durations = [inheritedDuration, ...changes.map(f => f.duration)].filter(Boolean)
          const distinct = [...new Set(durations)]
          inheritedDuration = distinct.length === 1 ? distinct[0] : null
          const facts = [...new Set(changes.map(f => f.change + '（' + describeSource(f) + '）'))]
          reviewReasons.push('[' + state + '] ' + facts.join('、') + (distinct.length > 1 ? '，时长不唯一，请核对' : '，按实际生效期间启用'))
          checkedSlots.enabledDefault = '关闭'
        }
        if (inheritedGrant?.slot && readDurationInfo(unitText).mentioned) inheritedDuration = null
        if (inheritedDuration) checkedSlots.duration = formatDuration(inheritedDuration, 'literal')
        const recorded = anchorInfo.ok === true || (!skillLimits.length && !namedTarget)
        const effect = {
          id: `${origin}#${effects.length}`,
          origin,
          index: effects.length,
          unitIndex,
          unitText,
          sentence: planned ? rawClause : group,
          slots: checkedSlots,
          sources: createSources({
            stat,
            elements,
            action,
            value,
            unit,
            target,
            conditions: { source: 'literal' },
            scope,
            stacks: { source: 'default' },
            duration: { source: inheritedDuration ? 'inherited' : 'default' },
            object,
          }),
          convert: convertParts,
          stackMax: null,
          durationSeconds: inheritedDuration ?? null,
          reviewReasons,
          perStack: false,
          skillLimits,
          /** 指代来源提示（界面用，不入库）：`{ from, fields, label }`，如「依赖上一句 · 增伤」 */
          inherited: inheritedInfo,
          /** 同义反复被忽略的条件（界面用，不入库）：如暴伤族的「触发暴击时」 */
          tautologyDropped: conditionInfo.droppedTautology,
          /** 被硬校验改写成「无法提取」的槽位（界面用，不入库） */
          unmappableSlots: slotViolations,
          anchors: {
            ok: anchorInfo.ok,
            labels: anchorInfo.labels,
            skillTargets: anchorInfo.skillTargets,
            /** 零/多候选的原文与候选 Skill.id，等人工在同一行确认 */
            pendingTargets: anchorInfo.pendingTargets ?? [],
            reason: anchorInfo.reason,
          },
          recorded,
          dropReason: recorded ? '' : anchorInfo.reason || '招式目标关联不上 → 按 v3 规则这条不录',
        }
        const single = revision?.label ? revision : sourceContext && singleRecipient({
          group: scaling ? rawClause : group, before, priorUnit, context: sourceContext, selfNames,
        })
        if (pairing?.self || pairing?.both) {
          effect.slots.target = '自身'
          effect.sources.target = 'literal'
        } else if (pairing) tagSingleRecipient(effect, pairing)
        else if (single) tagSingleRecipient(effect, single)
        else if (isSingleRecipient(prior?.slots.target) && byClause.get(clauseIndex - 1)?.includes(prior) &&
          /^(?:且|同时|并)?(?:暴击率|暴击伤害|攻击力|贯穿力|造成的伤害|异常精通|防御力|穿透率|该增益效果)/.test(group)) {
          tagSingleRecipient(effect, { label: prior.singleGroup, teammateOnly: prior.singleTeammateOnly })
        }
        // —— v3：可映射性预检（动作 + 属性 → 阶段2 词表反查）。查不到字段的**整条**进废原文，
        //    阶段1 就结束（不进阶段2）：「生命回复」「立即回复 N 点能量」都走这条。
        const mappable = checkKeywordMappable({
          slots: effect.slots,
          text: `${unitText}，${group}`,
        })
        if (!mappable.ok) {
          pushWaste(group, mappable.reason)
          continue
        }

        // —— **合集扇出**（抽取层；用户 2026-10-16）：「属性伤害 / 属性暴击 / 属性暴击伤害」
        //    这类合集词 → 扇出成多条**独立**效果（每条可单独勾选/删除；徽章标来源）。
        //    合集信息只进抽取结果与界面，**写入库前剔除、不进结算**。
        const fanOut = planCollectionFanOut({
          effect,
          clauseText: criticalGrant && !assaultGrant && /^属性异常暴击/.test(stat.value) ? stat.value : group,
          statKeyword: stat.value,
          effectsLength: effects.length,
          namedAnomaly: Boolean(anomalyElement && stat.value === '属性异常增伤' ||
            /^属性异常暴击/.test(stat.value) && (assaultGrant || /\[强击\]伤害触发暴击时$/.test(before.at(-1)))),
        })
        if ((combinedAnomaly && fanOut.length > 1) || (anomalyElement && group.includes('状态被结算的[紊乱]伤害'))) {
          fanOut.push({
            ...effect, id: origin + '#' + (effects.length + fanOut.length), index: effects.length + fanOut.length,
            slots: { ...effect.slots, stat: '紊乱增伤', scope: NONE },
            sources: { ...effect.sources, stat: 'literal', scope: 'literal' },
          })
        }
        if (pairing) {
          if (pairing.both) {
            for (const item of fanOut.slice()) {
              const index = effects.length + fanOut.length
              const partner = { ...item, id: origin + '#' + index, index, slots: { ...item.slots },
                sources: { ...item.sources }, reviewReasons: [...item.reviewReasons] }
              tagSingleRecipient(partner, pairing)
              fanOut.push(partner)
            }
          }
          for (const item of fanOut) {
            item.slots.enabledDefault = '关闭'
            if (item.singleTeammateOnly && PROFESSIONS.includes(pairing.profession)) {
              item.slots.conditions = conditionList([...item.slots.conditions, beneficiaryProfessionCondition(pairing.profession)])
            }
            item.reviewReasons.push(item.singleTeammateOnly ? '只指定符合原文条件的一位队友，不含自身' : '仅给自身，队友部分单独指定')
          }
        }
        if (fanOut.length > 1) {
          let pushedInClause = false
          for (const item of fanOut) {
            if (item.convert) item.convert = { ...item.convert }
            item.reviewReasons = [...item.reviewReasons]
            const itemMappable = checkKeywordMappable({
              slots: item.slots,
              text: `${unitText}，${group}`,
            })
            if (!itemMappable.ok) {
              pushWaste(group, itemMappable.reason)
              continue
            }
            effects.push(item)
            unitEffects.push(item)
            pushedInClause = true
          }
          if (pushedInClause) {
            lastEffect = unitEffects[unitEffects.length - 1] ?? lastEffect
            emittedInClause = true
          }
          continue
        }

        effects.push(effect)
        unitEffects.push(effect)
        lastEffect = effect
        emittedInClause = true
      }

      if (emittedInClause) {
        byClause.set(clauseIndex, unitEffects.slice(firstEffectIndex))
        pending = []
      }
    }

    attachEffectModifiers(clauses, byClause, stacks.bindings, units[unitIndex - 1])
    if (sourceContext && unitEffects.length === 1 && unitEffects[0].slots.target === '自身' &&
      transfersToEntrant(units[unitIndex + 1]?.clauses.join('，') ?? '')) {
      tagSingleRecipient(unitEffects[0], {})
      unitEffects[0].reviewReasons.push('下句明确交接同一项增益，按当前持有人指定一人，不重复叠加')
    }
    if (sourceContext && unitEffects.length === 1 && unitText.includes('增益效果翻倍')) {
      const bonus = doubledGain(unitEffects[0], clauses)
      if (bonus) {
        bonus.index = effects.length
        bonus.id = origin + '#' + bonus.index
        effects.push(bonus)
        const matched = waste.findIndex(w => w.sentenceIndex === unitIndex && w.text === bonus.sentence)
        if (matched >= 0) waste.splice(matched, 1)
      }
    }
    if (unit.step) {
      const { ratio, cap, ratioLevelSource, ratioPercentPerLevel, capPerLevel } = unit.step
      const matches = unitEffects.filter(e => e.convert &&
        Math.abs(e.convert.convertRatio - ratio) < 1e-7 && e.convert.convertCap === cap &&
        (unit.step.threshold == null || e.convert.convertInitialBase === unit.step.threshold))
      const complete = !unit.step.linkedParts || (unitEffects.length === unit.step.linkedParts &&
        unitEffects.every(e => e.slots.stat === matches[0]?.slots.stat && e.slots.target === matches[0]?.slots.target &&
          e.slots.stacks === NONE && e.slots.unit === '点' && (e.convert || Number.isFinite(e.slots.value))))
      if (matches.length === 1 && complete) {
        for (const effect of (unit.step.linkedParts ? unitEffects : matches)) {
          effect.slots.enabledDefault = '关闭'
          effect.reviewReasons.push(unit.step.note)
        }
        if (ratioPercentPerLevel || capPerLevel) {
          Object.assign(matches[0].convert, { ratioLevelSource, ratioPercentPerLevel, capPerLevel })
        }
      } else {
        pushWaste(unit.originalText, '转模比例与参数不一致，无法确认成长数值')
        for (const effect of unitEffects) {
          if (effect.convert) effect.convert.convertRatio = UNABLE
          else effect.slots.value = UNABLE
        }
      }
    }
  })

  // —— 末尾兜底：所有条目的槽位再过一次「条件分类 + 白名单硬校验」
  //    （后置追加条件、以及任何漏网的原句片段都在这里被规范成 `无` / `无法提取`）
  for (const effect of effects) {
    applyTeamGate(effect, units[effect.unitIndex]?.teamGate)
    const info = classifyConditions({
      conditions: effect.slots.conditions,
      statValue: effect.slots.stat,
      isConvert: effect.slots.action === '转化',
    })
    effect.slots.conditions = info.value
    effect.reviewReasons = [...new Set(effect.reviewReasons)]
    effect.tautologyDropped = [
      ...new Set([...(effect.tautologyDropped ?? []), ...info.droppedTautology]),
    ]
    const checked = enforceSlotWhitelist(effect.slots)
    effect.slots = checked.slots
    effect.unmappableSlots = [...(effect.unmappableSlots ?? []), ...checked.violations]
  }

  // —— 按句配对视图（界面用；入库口径不变）
  const sentences = units.map((unit, index) => {
    const keywords = effects.filter((effect) => effect.unitIndex === index)
    // 刷新、触发次数等尾注规范化后，才能比较固定与额外增益的实际限制。
    resolveTotalCaps(keywords)
    return {
      sentenceIndex: index,
      rawSentence: unit.originalText ?? unit.text,
      ...(stateReferences[index].length ? { stateReferences: stateReferences[index] } : {}),
      keywords,
      waste: waste.filter((item) => item.sentenceIndex === index),
      hasKeywords: keywords.length > 0,
    }
  })

  return { effects, waste, sentences }
}

// ================================================================== 阶段2：纯查表映射

/**
 * 属性词表（**阶段2 唯一入口**；`单位 → stat`）。
 * 键 = 阶段1 的属性槽位取值；值 = `{ '%': stat, '点': stat }`。
 *
 * ⚠ **游戏描述坑（用户 2026-10-16 纠正，别按字面翻译）**：
 * 「目标 / 敌人**受到的伤害提升** X%」在游戏文案里读起来像易伤，**实际是【增伤】** →
 * 阶段1 故意**不**产出 `易伤`，这句话被「伤害加成」接住 → `dmgBonus`。
 * 证据：全库 `vulnerable` 只有 1 条（莱卡恩影画 6）且值为 0，槽位备注写着「不知道是不是易伤区，
 * 目前按易伤区算」——是**存疑占位**，不是有效用法；家族实际用量是
 * `staggerVulnerable` 13 / `staggerVulnerableOnly` 2 / `globalStaggerVulnerable` 2 / `vulnerable` 1。
 * 所以：**抽取器不主动产出 `vulnerable`**（下拉里保留该取值，只有用户手动改才用）。
 * 保留的易伤类落法：失衡态 → `staggerVulnerable`；失衡期与非失衡期**均**生效 / 常驻失衡易伤 →
 * `globalStaggerVulnerable`（扳机核心被动 35、影画 1 20 就是实例，目标=全队）。
 */
const STAT_TABLE = {
  // —— 工具语义（阶段1 写进 `属性` 的值）
  ...Object.fromEntries(
    Object.entries(INDEPENDENT_ZONE_PERCENT_STATS).map(([label, stat]) => [label, { '%': stat }]),
  ),
  增伤: { '%': 'dmgBonus', 点: 'dmgBonus' },
  全属性伤害: { '%': 'dmgBonus', 点: 'dmgBonus' },
  招式增伤: { '%': 'skillDmgBonus', 点: 'skillDmgBonus' },
  异常持续时间: { 秒: 'anomalyDuration' },
  属性异常增伤: { '%': 'attributeAnomalyDmgBonus', 点: 'attributeAnomalyDmgBonus' },
  异放增伤: { '%': 'anomalyReleaseDmgBonus', 点: 'anomalyReleaseDmgBonus' },
  异放倍率提升: { '%': 'anomalyReleaseMult' },
  异放倍率修正: { '%': 'anomalyReleaseMultFactor' },
  乱流增伤: { '%': 'turbulenceDmgBonus', 点: 'turbulenceDmgBonus' },
  耀变增伤: { '%': 'radianceDmgBonus', 点: 'radianceDmgBonus' },
  紊乱增伤: { '%': 'disorderDmgBonus', 点: 'disorderDmgBonus' },
  异放暴击率: { '%': 'anomalyReleaseCritRate', 点: 'anomalyReleaseCritRate' },
  异放暴击伤害: { '%': 'anomalyReleaseCritDmg', 点: 'anomalyReleaseCritDmg' },
  乱流暴击率: { '%': 'turbulenceCritRate', 点: 'turbulenceCritRate' },
  乱流暴击伤害: { '%': 'turbulenceCritDmg', 点: 'turbulenceCritDmg' },
  耀变暴击率: { '%': 'radianceCritRate', 点: 'radianceCritRate' },
  耀变暴击伤害: { '%': 'radianceCritDmg', 点: 'radianceCritDmg' },
  紊乱暴击率: { '%': 'disorderCritRate', 点: 'disorderCritRate' },
  紊乱暴击伤害: { '%': 'disorderCritDmg', 点: 'disorderCritDmg' },
  属性异常暴击率: { '%': 'attributeAnomalyCritRate', 点: 'attributeAnomalyCritRate' },
  属性异常暴击伤害: { '%': 'attributeAnomalyCritDmg', 点: 'attributeAnomalyCritDmg' },
  异常精通: { 点: 'mastery', '%': 'mastery' },
  异常掌控: { '%': 'anomalyControlPercent', 点: 'anomalyControl' },
  暴击率: { '%': 'critRate', 点: 'critRate' },
  暴击伤害: { '%': 'critDmg', 点: 'critDmg' },
  [SHARPEN_CRIT_DMG_LABEL]: { '%': 'sharpenCritDmgBonus' },
  '攻击力（局外）': { '%': 'externalAtkPercent', 点: 'atk' },
  '攻击力（局内）': { '%': 'inCombatAtkPercent', 点: 'atk' },
  '攻击力（固定）': { '%': 'externalAtkPercent', 点: 'atk' },
  生命值: { '%': 'externalHpPercent', 点: 'hp' },
  '生命值（局内）': { '%': 'inCombatHpPercent', 点: 'hp' },
  防御力: { '%': 'externalDefPercent', 点: 'def' },
  减防: { '%': 'reduceDefense', 点: 'reduceDefense' },
  抗性穿透: { '%': 'resPen', 点: 'resPen' },
  穿透率: { '%': 'penRate', 点: 'penRate' },
  穿透: { 点: 'pierce', '%': 'pierce' },
  贯穿力: { 点: 'pierce' },
  贯穿增伤: { '%': 'pierceDmgBonus' },
  易伤: { '%': 'vulnerable', 点: 'vulnerable' }, // **只供手动**（抽取器不主动产出，见上面的「游戏描述坑」）
  失衡易伤: { '%': 'staggerVulnerable', 点: 'staggerVulnerable' },
  '失衡易伤（全局）': { '%': 'globalStaggerVulnerable', 点: 'globalStaggerVulnerable' },
  直伤易伤: { '%': 'directVulnerable', 点: 'directVulnerable' },
  异常易伤: { '%': 'anomalyVulnerable', 点: 'anomalyVulnerable' },
  // 我方减伤在阶段1 已进废原文；这里保留取值只为**手动补词**（界面下拉里还在）
  受到伤害降低: { '%': 'dmgReduction', 点: 'dmgReduction' },
  冲击力: { '%': 'impactPercent' },
  能量自动回复: { '%': 'energyRegen', 点: 'energyRegenFlat' },
  // —— 旧取值别名（老关键字 / 手填内容仍能映射）
  伤害加成: { '%': 'dmgBonus', 点: 'dmgBonus' },
  招式伤害: { '%': 'skillDmgBonus', 点: 'skillDmgBonus' },
  异常伤害: { '%': 'attributeAnomalyDmgBonus', 点: 'attributeAnomalyDmgBonus' },
  攻击力: { '%': 'externalAtkPercent', 点: 'atk' },
  抗性: { '%': 'resPen', 点: 'resPen' },
  穿透值: { 点: 'pierce', '%': 'pierce' },
}

/** 易伤家族的字段（动作=`降低` 时取负号；失衡条件时优先走 `staggerVulnerable`） */
const VULNERABLE_STATS = new Set([
  'vulnerable',
  'directVulnerable',
  'anomalyVulnerable',
  'globalStaggerVulnerable',
  'staggerVulnerable',
  'staggerVulnerableOnly',
])

// `<元素>属性伤害` → 通用增伤 + elementFilter（阶段2 由 `mapKeywordsToEffect` 拆元素）
for (const element of ELEMENTS) {
  STAT_TABLE[`${element}属性伤害`] = { '%': 'dmgBonus', 点: 'dmgBonus' }
}

/**
 * 阶段2 的额外规则（**动作把属性改写**，用户 2026-10-16 最终口径「降低 / 无视 的落法」）：
 *   无视 + 抗性穿透 → `resPen`；无视 / 降低 + 减防 → `reduceDefense`；
 *   降低 + 易伤家族 → 取负号；失衡态 → `staggerVulnerable` 系列。
 * 注：`ignoreDefense` **不在 `BUFF_STAT_KEYS` 里**，这里绝不使用；`dmgReduction` 的语义是
 * 「**目标**减伤」（易伤区里的减项），我方「受到的伤害降低」在阶段1 已进废原文。
 */
const ACTION_STAT_OVERRIDES = {
  减防: { 无视: 'reduceDefense', 降低: 'reduceDefense' },
  抗性穿透: { 无视: 'resPen', 降低: 'resPen', 提升: 'resPen' },
  易伤: { 提升: 'vulnerable', 降低: 'vulnerable' },
  失衡易伤: { 提升: 'staggerVulnerable', 降低: 'staggerVulnerable' },
  '失衡易伤（全局）': {
    提升: 'globalStaggerVulnerable',
    降低: 'globalStaggerVulnerable',
  },
  直伤易伤: { 提升: 'directVulnerable', 降低: 'directVulnerable' },
  异常易伤: { 提升: 'anomalyVulnerable', 降低: 'anomalyVulnerable' },
  // 旧取值别名
  抗性: { 无视: 'resPen', 降低: 'resPen', 提升: 'resPen' },
}

/**
 * 动作 + 属性（+ 单位 / 条件 / 原文）→ 阶段2 的增益字段；查不到返回 `''`（**阶段1 预检与阶段2 同源**）。
 */
export function resolveStatField({ stat, action, unit = '%', conditions = [], text = '' } = {}) {
  const keyword = String(stat ?? '').trim()
  const act = String(action ?? '').trim()
  if (!keyword || !ACTION_OPTIONS.includes(act)) return ''
  if (keyword === '最终伤害' && (unit !== '%' || act !== '提升')) return ''
  if (unit === '秒' || keyword === '异常持续时间') {
    return unit === '秒' && keyword === '异常持续时间' && act === '提升' ? 'anomalyDuration' : ''
  }
  let field = ACTION_STAT_OVERRIDES[keyword]?.[act] ?? ''
  if (!field) {
    const table = STAT_TABLE[keyword]
    const key = String(unit ?? '').trim()
    if (table) {
      const percentStat = table['%']
      if (isCustomBuffStatKey(percentStat)) {
        return key === '%' && (act === '提升' || act === '降低') ? percentStat : ''
      }
      field = table[key] ?? table['%'] ?? Object.values(table)[0] ?? ''
    }
  }
  if (!field) return ''
  const joined = `${(Array.isArray(conditions) ? conditions : []).join('，')}，${String(text ?? '')}`
  // 失衡易伤家族：显式「失衡易伤」或条件里带失衡 → staggerVulnerable；
  // 「失衡期与非失衡期**均**生效 / 常驻」→ globalStaggerVulnerable（扳机式）
  if (field === 'staggerVulnerable' || (field === 'vulnerable' && keyword === '易伤')) {
    if (/失衡/.test(joined)) {
      if (/(?:均|全局|常驻|非失衡期)[^，。；]{0,10}(?:生效|存在|计入)|均受到|都受到/.test(joined)) {
        field = 'globalStaggerVulnerable'
      } else if (field === 'vulnerable') {
        field = 'staggerVulnerable'
      }
    }
  }
  return field
}

/**
 * **可映射性预检**（用户 2026-10-16 最终口径）：阶段1 抽完关键字后，
 * 拿「动作 + 属性」去阶段2 词表反查；查不到对应字段的**整条**在阶段1 结束时归入**废原文**
 * （写明原因），**不进阶段2**。
 *
 * ⚠ 关键区分（用户 2026-10-16 二次确认）：**`无法提取` 是槽位级标记、留给人补，不是丢弃** ——
 * `动作=无法提取` 或 `属性=无法提取` 的条目**留在阶段2**（标 `blocked / 待补`，阻断自动映射，
 * 等用户补完再解析）。只有这两种才进废原文：
 *   1. 动作**认得**（在动作表内）但属性在阶段2 词表里查不到对应字段；
 *   2. 命中明确的机制 / 舍弃模式（我方减伤、生命回复、瞬时回能、无敌·抗打断、改上限…）——
 *      那些在更早的步骤里已经被 `pushWaste` 掉了。
 *
 * 例：「生命回复」「立即回复 N 点能量」「技能等级+2」= 废原文；「能量自动回复 +X%」= 正常。
 */
export function checkKeywordMappable({ slots, text = '' } = {}) {
  const value = isPlainObject(slots) ? slots : {}
  const action = String(value.action ?? '').trim()
  const stat = String(value.stat ?? '').trim()
  // —— 槽位级 `无法提取` → 留在阶段2 等补（**不丢**）
  if (isUnable(action) || !action || action === NONE) {
    return { ok: true, field: '', pending: true, reason: '' }
  }
  if (isUnable(stat) || !stat || stat === NONE) {
    return { ok: true, field: '', pending: true, reason: '' }
  }
  if (!ACTION_OPTIONS.includes(action)) {
    return {
      ok: false,
      field: '',
      reason: `动作「${action}」不在动作表（${ACTION_OPTIONS.join(' / ')}）→ 阶段2 查不到对应字段`,
    }
  }
  const field = resolveStatField({
    stat,
    action,
    unit: String(value.unit ?? '%'),
    conditions: value.conditions,
    text,
  })
  if (!field) {
    return {
      ok: false,
      field: '',
      reason: `属性=${stat} + 动作=${action}：阶段2 词表里没有对应字段（需补词表）`,
    }
  }
  return { ok: true, field, reason: '' }
}

function isPercentUnit(unit) {
  return unit === '%'
}

/** 转模专用槽位里哪些被标了 `无法提取` */
function unableConvertSlots(convert) {
  const out = []
  for (const id of CONVERT_SLOT_IDS) {
    if (['convertInitialBase', 'convertCap'].includes(id) && convert?.[id] == null) continue
    if (isUnable(convert?.[id])) out.push(id)
  }
  return out
}

/**
 * 阶段2：**纯查表**把一条关键字映射成层C 增益效果（不做语义理解）。
 *
 * @param {object} keyword `{ slots, convert, stackMax, durationSeconds, anchors, id, origin, rawText }`
 * @returns {{ ok:boolean, blocked:boolean, unableSlots:string[], unmapped:string[], notices:string[],
 *   steps:string[], stat:string, statLabel:string, effect:object|null, reason:string }}
 */
/**
 * **`无法提取` 分两类**（用户 2026-10-16 定稿）：
 *   - **硬槽位**：`属性` / `动作` / `数值`（+ 转模的读取属性 / 折算比例）—— 没有它们就**没有增益可写**、
 *     也没法查表 → **仍然阻断**（标红待补、不进「写入（准备）」）。
 *   - **软槽位**：条件 / 作用域 / 元素 / 目标 / 层数 / 时长 / 对象 —— 缺了只是**少个限定**
 *     → **不阻断**，按 `无` 处理继续映射（条件 → 常驻生效、不写条件、不写进 note），界面上给
 *     红字提示 + 淡色「按无处理」。
 */
export const HARD_UNABLE_SLOTS = ['stat', 'action', 'value']
export const SOFT_UNABLE_SLOTS = SLOT_IDS.filter((id) => !HARD_UNABLE_SLOTS.includes(id))

/**
 * 阶段2 映射（纯函数，**不联网不写库**）。
 *
 * 关键词槽位 → 增益块字段；`无` = 该维度没出现（按默认值落），`无法提取` 按上面分硬 / 软两类处理。
 */
export function mapKeywordsToEffect(keyword = {}) {
  const sourceSlots = isPlainObject(keyword.slots) ? keyword.slots : {}
  const anchors = isPlainObject(keyword.anchors) ? keyword.anchors : null
  const skillTargets = Array.isArray(anchors?.skillTargets) ? anchors.skillTargets : []
  const sourceConditions = Array.isArray(sourceSlots.conditions) ? sourceSlots.conditions : []
  const legacyManualState = sourceConditions.includes(LEGACY_MANUAL_STATE_CONDITION)
  const { value: conditions } = classifyConditions({
    conditions: sourceConditions.filter((condition) => condition !== LEGACY_MANUAL_STATE_CONDITION),
    statValue: sourceSlots.stat,
    isConvert: sourceSlots.action === '转化',
  })
  const slots = { ...sourceSlots, conditions }
  if (legacyManualState && slots.enabledDefault == null) slots.enabledDefault = '关闭'
  if (slots.target && slots.target !== NONE && !TARGET_OPTIONS.includes(slots.target)) slots.target = UNABLE
  if (slots.scope === '招式') slots.scope = skillTargets.length ? NONE : UNABLE
  if (Array.isArray(slots.teammateProfessions) && slots.teammateProfessions.some(
    (value) => value && value !== NONE && !PROFESSIONS.includes(value),
  )) slots.teammateProfessions = [UNABLE]
  const steps = []
  const unmapped = []
  const notices = []
  const unableSlots = SLOT_IDS.filter((id) => isUnable(slots[id]))
  // 明说“每层”的数值不能回退成常驻固定值。普通缺失的软槽位仍按原有约定处理。
  const missingStackLimit = readStackInfo(keyword.rawText).perStack && !(Number(keyword.stackMax) > 0)
  const hardUnable = unableSlots.filter((id) => HARD_UNABLE_SLOTS.includes(id) || (id === 'stacks' && missingStackLimit))
  const softUnable = unableSlots.filter((id) => !hardUnable.includes(id))

  // 硬槽位标了「无法提取」→ 阻断该条自动映射（界面标红待补）
  if (hardUnable.length) {
    return {
      ok: false,
      blocked: true,
      unableSlots,
      hardUnable,
      softUnable,
      unmapped: [],
      notices,
      steps,
      stat: '',
      statLabel: '',
      effect: null,
      reason: `有 ${hardUnable.map((id) => SLOT_LABELS[id]).join(' / ')} 标了「${UNABLE}」，已阻断自动映射（补齐后重试）`,
    }
  }
  // 软槽位标了「无法提取」→ 只提示，按 `无` 继续映射（不算 blocked）
  for (const id of softUnable) {
    steps.push(`${SLOT_LABELS[id]}=${UNABLE} → 不阻断，按「${NONE}」处理（少一个限定，继续映射）`)
    notices.push(`${SLOT_LABELS[id]} 标了「${UNABLE}」→ 按「${NONE}」处理（要限定就补上再 [解析]）`)
  }
  const softUnableSet = new Set(softUnable)
  /** 取槽位值时把软槽位的 `无法提取` 当 `无` */
  const slotValue = (id) => {
    const value = slots[id]
    if (softUnableSet.has(id)) {
      if (Array.isArray(value)) return value.filter((item) => item !== UNABLE).length
        ? value.filter((item) => item !== UNABLE)
        : [NONE]
      return NONE
    }
    return value
  }

  // 无法唯一匹配的招式由管理员确认后才能写入。
  if (keyword.anchors?.ok === false || keyword.anchors?.pendingTargets?.length) {
    return {
      ok: false,
      blocked: true,
      unableSlots: [],
      unmapped: [],
      notices,
      steps,
      stat: '',
      statLabel: '',
      effect: null,
      reason: keyword.anchors.reason || '请先确认招式目标',
    }
  }

  const statKeyword = String(slots.stat ?? '').trim()
  const action = String(slots.action ?? '').trim()
  const unit = String(slots.unit ?? '').trim()
  // 软槽位读值：`无法提取` 一律当 `无`（用户 2026-10-16：不阻断，按各自默认走）
  const targetRaw = slotValue('target')
  const objectRaw = slotValue('object')
  const stacksRaw = slotValue('stacks')
  const durationRaw = slotValue('duration')
  const teammateProfessions = normalizeTeammateProfessions(
    (Array.isArray(slots.teammateProfessions) ? slots.teammateProfessions : [])
      .filter((profession) => PROFESSIONS.includes(profession)),
  )
  const target = String(targetRaw ?? '').trim()
  const object = String(objectRaw ?? '').trim()
  const stacks = String(stacksRaw ?? '').trim()
  const duration = String(durationRaw ?? '').trim()
  const value = Number(slots.value)
  const isConvert = action === '转化'

  // —— 数值（转模条不用「数值」：值由运行时折算，`effect.value ≡ 0`）
  if (!isConvert) {
    if (!Number.isFinite(value)) {
      unmapped.push(`数值「${slots.value}」不是数字，阶段2 无法映射`)
    }
    if (!unit || unit === NONE) {
      steps.push(`单位=${NONE}（纯数，按词表默认单位取键）`)
    }
  }

  // —— **子类专用字段**（用户 2026-10-16）：有专用字段就落专用字段，
  //    不要「共用字段 + scope」（「异放伤害」→ anomalyReleaseDmgBonus，而不是 dmgBonus + scope:['anomalyRelease']）。
  const subkindDedicated = detectSubkindDedicatedField({
    statKeyword,
    scopeText: String(slotValue('scope') ?? '').trim(),
  })
  const statKeywordForLookup = subkindDedicated ? subkindDedicated.stat : statKeyword
  if (subkindDedicated) {
    steps.push(
      `子类专用字段：属性=${statKeyword} + 子类（${subkindDedicated.label}）→ 属性=${subkindDedicated.stat}（有专用字段就不用 scope 兜）`,
    )
  }

  // —— 属性 + 动作 → stat（与阶段1 预检 `checkKeywordMappable` 同一个查表函数）
  const override = ACTION_STAT_OVERRIDES[statKeyword]?.[action]
  const stat = resolveStatField({
    stat: statKeywordForLookup,
    action,
    unit,
    conditions,
    text: String(keyword.rawText ?? ''),
  })
  if (!stat) {
    unmapped.push(
      `属性「${statKeyword || NONE}」+ 动作「${action || NONE}」在阶段2 词表里没有对应字段（需补词表）`,
    )
  } else if (override) {
    steps.push(`属性=${statKeyword} + 动作=${action} → stat=${stat}`)
  } else if (isConvert) {
    steps.push(`属性=${statKeyword}（转模目标属性）→ stat=${stat}`)
  } else {
    steps.push(
      `属性=${statKeyword} + 动作=${action} + 数值=${slots.value} + 单位=${unit || NONE} → stat=${stat}`,
    )
  }
  if (stat === 'staggerVulnerable' && statKeyword === '易伤') {
    steps.push('条件含失衡 → 走失衡易伤系列 staggerVulnerable')
  }
  if (stat && !isConvert && !isPercentUnit(unit) && unit === NONE && /Percent|Rate|Crit|Bonus|Pen/i.test(stat)) {
    steps.push(`单位=${NONE} 按百分比语义取值（${STAT_LABELS[stat] ?? stat}）`)
  }

  // —— 元素过滤：`元素` 槽位（**允许复数**）优先；没有该槽位时由属性里的 `<元素>属性伤害` 拆
  const elementSlotRaw = slotValue('elements')
  const elementSlot = Array.isArray(elementSlotRaw)
    ? elementSlotRaw.filter((item) => item && item !== NONE && item !== UNABLE)
    : []
  let elementFilter = 'all'
  if (elementSlot.length) {
    elementFilter = [...elementSlot]
    steps.push(`元素=${elementSlot.join(' + ')}（可多选）→ elementFilter=${JSON.stringify(elementFilter)}`)
  } else {
    const elementMatch = ELEMENT_STAT_RE.exec(statKeyword)
    if (elementMatch) {
      elementFilter = [baseElement(elementMatch[1])]
      steps.push(`属性=${statKeyword} → elementFilter=['${elementMatch[1]}']`)
    }
    if (statKeyword === '全属性伤害') {
      steps.push('属性=全属性伤害 → elementFilter 留 all（不限元素）')
    }
  }

  // —— 条件 → applySituation（失衡 / 非失衡是工具字段；其余能表达的保留文本，落不到字段的
  //    在阶段1 就已经写成 `无法提取` —— 见 `classifyConditions`）
  const conditionTexts = conditions.filter((item) => item && item !== NONE && item !== UNABLE)
  const beneficiaryProfessions = new Set(
    conditionTexts.map((text) => PROFESSION_CONDITION_RE.exec(text)?.[1]).filter(Boolean),
  )
  const [applyProfession = null] = beneficiaryProfessions
  if (beneficiaryProfessions.size > 1) unmapped.push('单条增益只能选择一个受益职业')
  if (applyProfession) steps.push(`受益职业=${applyProfession} → applyProfession=${applyProfession}`)
  if (teammateProfessions?.length) steps.push(`队友职业满足任一项 → ${teammateProfessions.join('或')}`)
  const situations = new Set(conditionTexts.map(readApplySituationCondition).filter(Boolean))
  const [applySituation = 'global'] = situations
  if (situations.size > 1) unmapped.push('单条增益只能选择一个作用情况')
  steps.push(`作用情况 → applySituation=${applySituation}`)
  const enabledDefault = slots.enabledDefault !== '关闭'
  if (!enabledDefault || slots.enabledDefault === '开启') steps.push(`默认启用 → ${enabledDefault}`)

  // —— 目标 → applyTarget
  const applyTarget = APPLY_TARGET_BY_LABEL[target] ?? 'self'
  if (applyTarget === 'team') {
    const targetSource = keyword.sources?.target
    steps.push(
      '目标=全队 → applyTarget=team' +
        (targetSource === 'default-team' ? '（原文没写明给谁，敌人削弱族默认全队）' : '') +
        (targetSource === 'default-team-enemy-status' ? '（敌人状态条件 + 暴击族、未限定施放者 → 默认全队）' : ''),
    )
  } else {
    steps.push(`目标=${target || NONE} → applyTarget=${applyTarget}`)
  }

  /** 目标默认兜底时写进 note 的**固定短语**（不粘原文；结构化短语白名单） */
  const targetDefaultNote =
    keyword.sources?.target === 'default-team-enemy-status' ? ENEMY_STATUS_TARGET_NOTE : ''

  // 伤害类型与招式目标分别映射，旧 scope 仍供归一化读取。
  const scopeSlot = subkindDedicated ? NONE : String(slotValue('scope') ?? NONE).trim()
  const scopeId = SCOPE_SLOT_TO_ID[scopeSlot] ?? ''
  const limitedTypes = requiredBuffDamageTypes(stat) ?? SCOPE_TYPES.get(scopeSlot)
  if (scopeSlot === '强击伤害' && (stat !== 'reduceDefense' || elementFilter.length !== 1 || elementFilter[0] !== '物理')) {
    unmapped.push('强击伤害范围仅用于物理属性的无视防御')
  }
  if (scopeSlot === '风化伤害') {
    if (stat !== 'resPen' || !Array.isArray(elementFilter) || elementFilter.length !== 1 || elementFilter[0] !== '风') {
      unmapped.push('风化伤害范围仅用于风属性抗性穿透')
    }
    steps.push('风化伤害限定风属性异常与风异放')
  }
  let scope = skillTargets.length ? 'skill' : 'general'
  if (limitedTypes) {
    steps.push('伤害类型 → conditions.damageTypes=[' + limitedTypes.join(',') + ']')
  } else if (scopeId) {
    scope = scopeId
    steps.push(`伤害类型=${scopeSlot} → scope=${scopeId}`)
  }

  if (skillTargets.length) {
    steps.push(`限定招式=${(anchors.labels ?? []).join(' + ')} → skillTargets=${JSON.stringify(skillTargets)}`)
  }

  // —— 转模专用槽位
  const convert = isConvert ? (isPlainObject(keyword.convert) ? keyword.convert : {}) : null
  const tiers = conditionTexts.map((text) => COUNT_CONDITION_RE.exec(text)).filter(Boolean)
  if (tiers.length > 1) unmapped.push('一条增益只能指定一个队内职业人数档，请拆分或核对')
  const [tier] = tiers
  if (tier) steps.push(tier[0] + ' → 仅启用对应人数档')
  const unableConvert = isConvert ? unableConvertSlots(convert) : []
  if (isConvert) {
    if (unableConvert.length) {
      unmapped.push(
        `转模槽位 ${unableConvert.map((id) => CONVERT_SLOT_LABELS[id]).join(' / ')} 标了「${UNABLE}」（补齐后重试）`,
      )
    }
    if (convert.convertBase != null && convert.convertInitialBase === undefined) {
      unmapped.push(`旧关键字基础值 ${convert.convertBase} 的用途不明确，请核对折算门槛和比例`)
    }
    if (!CONVERT_FROM_OPTIONS.includes(convert.convertFrom) && !isUnable(convert.convertFrom)) {
      unmapped.push('请确认转模读取属性')
    }
    if (convert.convertPanelSource != null && !CONVERT_PANEL_SOURCE_OPTIONS.includes(convert.convertPanelSource) &&
      !isUnable(convert.convertPanelSource)) unmapped.push('请确认转模取值层')
    if (convert.ratioLevelSource != null && (!CONVERT_FROM_OPTIONS.includes(convert.ratioLevelSource) ||
        !/^skillLevel/.test(convert.ratioLevelSource) ||
        !Number.isFinite(convert.ratioPercentPerLevel) || convert.ratioPercentPerLevel < 0 ||
        !Number.isFinite(convert.capPerLevel) || (convert.capPerLevel < 0 &&
          !(Number.isFinite(convert.convertCap) && convert.convertCap + 15 * convert.capPerLevel > 0)))) {
      unmapped.push('请核对转模比例和上限的技能等级成长')
    }
    const ratio = Number(convert.convertRatio)
    if (convert.convertRatio == null || String(convert.convertRatio).trim() === '' || !Number.isFinite(ratio)) {
      unmapped.push('转模「折算比例」不是数字')
    }
    for (const id of ['convertInitialBase', 'convertCap']) {
      if (convert[id] != null && !isUnable(convert[id]) && !Number.isFinite(convert[id])) {
        unmapped.push(`转模「${CONVERT_SLOT_LABELS[id]}」不是数字`)
      }
    }
    steps.push(
      `动作=转化（转模）→ kind=convert / value≡0 / 读取属性=${convert?.convertFrom ?? UNABLE}` +
        ` / 取哪一层=${convert?.convertPanelSource ?? 'external'} / 折算比例=${convert?.convertRatio ?? UNABLE}` +
        ` / 上限=${convert?.convertCap ?? '不限'} / 折算门槛=${convert?.convertInitialBase ?? '未填'}`,
    )
    if (Number.isFinite(Number(convert?.convertRatio))) {
      // 校验比例是数字（转模比例是「百分比」，如 150 = 150%）
      notices.push(`转模比例按百分数入库：${convert.convertRatio}`)
    }
  }

  // —— 加算乘区的「降低」按负值记录。
  const isNegativeZoneAdjustment =
    action === '降低' &&
    (VULNERABLE_STATS.has(stat) || stat === 'dmgBonus' || stat === 'sharpenCritDmgBonus' || isCustomBuffStatKey(stat))
  const effectValue = isNegativeZoneAdjustment && Number.isFinite(value) ? -Math.abs(value) : value
  if (isNegativeZoneAdjustment) {
    steps.push(`动作=降低 + ${STAT_LABELS[stat] ?? stat} → 取负号 ${effectValue}（加算区里的减项）`)
  }

  // —— 层数 → kind / valuePerStack / maxStacks（转模条恒为 `convert`，层数只进 note）
  const stackMax = Number(keyword.stackMax)
  let kind = isConvert ? 'convert' : 'fixed'
  let maxStacks = 1
  let valuePerStack = 0
  const stacked = !isConvert && stacks !== NONE && (Number.isFinite(stackMax) ? stackMax > 0 : /层/.test(stacks))
  if (stacked) {
    kind = 'stacked'
    maxStacks = Number.isFinite(stackMax) && stackMax > 0 ? stackMax : 1
    valuePerStack = effectValue
    steps.push(
      `数值=${slots.value} + 单位=${unit || NONE} + 层数=${stacks} → kind=stacked / valuePerStack=${valuePerStack} / maxStacks=${maxStacks} / defaultStacks=1`,
    )
    if (!(Number.isFinite(stackMax) && stackMax > 0)) {
      unmapped.push(`层数「${stacks}」读不出上限（maxStacks 暂按 1），请补齐`)
    }
  } else if (!isConvert) {
    steps.push(`层数=${NONE} → kind=fixed`)
  } else if (stacks !== NONE) {
    steps.push(`层数=${stacks} → 转模条只进 note（kind 恒为 convert）`)
  }

  // 原文时长作为备注保留。
  if (duration && duration !== NONE) {
    steps.push(`时长=${duration} → 增益备注`)
  }

  if (object === '当前招式') {
    steps.push('对象=当前招式 → 增益备注')
  }

  const convertNote = isConvert
    ? `转模：读取属性=${CONVERT_FROM_LABELS[convert?.convertFrom] ?? convert?.convertFrom ?? UNABLE} 折算比例=${convert?.convertRatio ?? UNABLE}`
    : ''
  // **note 只允许**（用户 2026-10-16）：用户手填的内容，或**枚举性 / 结构化**的固定短语
  // （时长、对象、转模说明、作用域、同义反复已忽略…）。**绝不自动粘原句 / 半句** ——
  // 原文照旧整块入库（`formatSourceBlock` 的 `原文：…`），不由 note 承担。
  const scopeSlotLabel = String(keyword?.slots?.scope ?? NONE).trim()
  const tautologyDropped = Array.isArray(keyword?.tautologyDropped) ? keyword.tautologyDropped : []
  const noteParts = [
    scopeSlotLabel && scopeSlotLabel !== NONE && scopeSlotLabel !== UNABLE
      ? `作用域：${scopeSlotLabel}`
      : '',
    duration && duration !== NONE ? `时长：${duration}` : '',
    object === '当前招式' ? '对象：当前招式' : '',
    tautologyDropped.length ? `同义反复已忽略：${tautologyDropped.join(' / ')}` : '',
    targetDefaultNote,
    isConvert && convert?.conditionalDouble === true ? '仅在满足翻倍条件时与基础项一起启用' : '',
    convertNote,
  ]
  const note = noteParts
    .filter(Boolean)
    .reduce((acc, part) => {
      if (!acc) return part
      if (acc.includes(part)) return acc
      return `${acc}，${part}`
    }, '')

  const ok = unmapped.length === 0 && Boolean(stat)
  const effect = ok
    ? {
        id: String(keyword.id ?? ''),
        origin: String(keyword.origin ?? ''),
        // 旧单项作用域继续兼容，明确的多种伤害与强制类型直接写入条件。
        scope: [scope],
        ...(limitedTypes ? { conditions: { damageTypes: [...limitedTypes] } } : {}),
        applyTarget,
        ...(applyTarget === 'single' && keyword.singleTeammateOnly === true ? { singleTeammateOnly: true } : {}),
        ...(applyTarget === 'single' && keyword.singleGroup ? { singleGroup: keyword.singleGroup } : {}),
        applySituation,
        applyProfession,
        teammateProfessions,
        teamProfession: tier?.[1] ?? null,
        teamProfessionValues: tier ? [1, 2, 3].map((n) => n === Number(tier[2]) ? (isConvert ? 0 : effectValue) : null) : null,
        teamProfessionMinCount: null,
        elementFilter,
        kind,
        stat,
        statLabel: STAT_LABELS[stat] ?? stat,
        value: isConvert ? 0 : effectValue,
        stackable: false,
        maxStacks,
        valuePerStack,
        defaultStacks: 1,
        enabledDefault,
        note,
        // 招式限定 = 条件（与预览、解析、应用共用同一组新目标）
        skillTargets: skillTargets.length ? skillTargets.map((item) => ({ ...item })) : undefined,
        // 转模（动作=转化）：字段对齐 `normalizeConvert`
        convert: isConvert
          ? {
              from: convert?.convertFrom,
              panelSource: convert?.convertPanelSource ?? 'external',
              ratioPercent: Number(convert?.convertRatio),
              ...(convert?.ratioLevelSource ? {
                ratioLevelSource: convert.ratioLevelSource,
                ratioPercentPerLevel: convert.ratioPercentPerLevel,
                capPerLevel: convert.capPerLevel,
              } : {}),
              cap: convert?.convertCap ?? null,
              initialBase: convert?.convertInitialBase ?? 0,
            }
          : undefined,
        keywords: {
          slots: { ...slots, conditions: [...conditions] },
          convert: isConvert ? { ...convert } : null,
          stackMax: Number.isFinite(stackMax) ? stackMax : null,
          durationSeconds: Number.isFinite(Number(keyword.durationSeconds))
            ? Number(keyword.durationSeconds)
            : null,
        },
      }
    : null

  return {
    ok,
    blocked: isConvert && !ok,
    unableSlots: [...unableSlots, ...unableConvert],
    unmapped,
    steps,
    stat,
    statLabel: STAT_LABELS[stat] ?? '',
    effect,
    reason: ok ? '' : unmapped.join('；'),
  }
}

// ================================================================== 原文项组装

/** 一条关键字效果 → 层C（阶段2 结果挂上去；`不录` 的条目照旧显示原因） */
function decorateEffect(effect, rawText) {
  const parsed = mapKeywordsToEffect({
    slots: effect.slots,
    singleGroup: effect.singleGroup,
    singleTeammateOnly: effect.singleTeammateOnly,
    convert: effect.convert,
    stackMax: effect.stackMax,
    durationSeconds: effect.durationSeconds,
    anchors: effect.anchors,
    // `sources` 要带过去：目标默认兜底的固定短语（note）靠它判断
    sources: effect.sources,
    id: effect.id,
    origin: effect.origin,
    rawText,
  })
  return {
    ...effect,
    unableSlots: parsed.unableSlots,
    blocked: parsed.blocked,
    layerC: parsed.effect,
    mapping: {
      ok: parsed.ok,
      blocked: parsed.blocked,
      steps: parsed.steps,
      unmapped: parsed.unmapped,
      reason: parsed.reason ?? '',
    },
  }
}

/**
 * 一段原文（阶段1 的公开入口）：原文 → 关键字效果（层B/C）+ 废原文。
 * `化简` 按钮、`buildItem`、单测都走这里，保证同源。
 */
export function simplifyText({ text, termNames, origin = '', selfNames = [], agentId = '', skills = [], emberMarkContext, sourceContext } = {}) {
  const rawText = sourceContext?.rawText ?? cleanNanokaText(text, termNames)
  if (!rawText) return { rawText: '', effects: [], waste: [], sentences: [] }
  const { effects, waste, sentences } = extractKeywordEffects({
    text: rawText,
    origin,
    selfNames,
    agentId,
    skills,
    emberMarkContext,
    sourceContext,
  })
  return {
    rawText,
    effects: effects.map((effect) => decorateEffect(effect, effect.sentence)),
    waste,
    sentences,
  }
}

export function buffSelfNames(kind, names) {
  const aliases = names.filter(name => typeof name === 'string').map(name => name.trim()).filter(Boolean)
  return [...new Set(kind === 'wengine' ? ['装备者', ...aliases] : aliases)]
}

/**
 * 组装一个「原文项」：落点 + 原文 + **关键字效果（层B→层C）** + **废原文**清单。
 *
 * ⚠ 两种「单位」别混（用户 2026-10-16 界面口径）：
 *   - `rawText` / `effects` / `waste` = **入库单位**（整个来源块）：原文**完整入库**（含机制句）、
 *     `[关键字]` 行照旧；
 *   - `sentences` = **显示单位**（一句一个）：`{ sourceKey, sourceLabel, sentenceIndex, rawSentence,
 *     keywords, waste, hasKeywords }`；界面左侧**只显示 `hasKeywords === true` 的句子**，
 *     其余句子只进底部废原文区（**只改显示，不改入库**）。
 */
function buildItem({
  slot,
  slotLabel,
  containerIndex,
  source,
  title,
  text,
  termNames,
  origin,
  selfNames,
  landing,
  agentId,
  skills = [],
  emberMarkContext,
  skillDesc,
  skillData,
  sourceContext,
}) {
  const simplified = simplifyText({ text, termNames, origin, selfNames, agentId, skills, emberMarkContext, sourceContext })
  const rawText = simplified.rawText
  if (!rawText) return null
  const decorated = simplified.effects
  const waste = simplified.waste
  const recordable = decorated.filter((effect) => effect.recorded)
  const keywordsById = new Map(decorated.map((effect) => [effect.id, effect]))
  const sentences = simplified.sentences.map((sentence) => ({
    ...sentence,
    sourceKey: slot,
    sourceLabel: slotLabel,
    keywords: sentence.keywords
      .map((effect) => keywordsById.get(effect.id))
      .filter(Boolean),
  }))
  return {
    slot,
    slotLabel,
    containerIndex,
    source,
    title: title ? cleanNanokaText(title, termNames) : '',
    selfNames,
    rawText,
    numbers: extractNumbers(rawText.replace(/\{(?:CAL|Skill):[^{}]*\}/g, '')).map((item) => item.value),
    effects: decorated,
    /** 按句配对视图（界面用；左侧只显示 hasKeywords 的句子） */
    sentences,
    /** 废原文：不入库；阶段二确认写入后丢弃 */
    waste,
    landing: landing ?? null,
    /** 招式文本专用：原文 + 关键字还要写进该技能的「描述」字段（`calculator_skills.note`） */
    skillDesc: skillDesc ?? null,
    ...(skillData ? { skillData } : {}),
    verdict: recordable.length ? 'buff' : 'waste',
    verdictReason: recordable.length
      ? ''
      : decorated.length
        ? decorated[0]?.dropReason || '招式目标关联不上'
        : waste[0]?.reason ?? '没抓到可量的增益（机制句）',
  }
}

/** 取满级那条核心被动 / 额外能力（数值随被动等级爬） */
function pickMaxPassiveLevel(passive) {
  const level = passive?.level
  const list = Array.isArray(level) ? level : Object.values(level ?? {})
  const entries = list.filter(isPlainObject)
  if (!entries.length) return null
  return entries.reduce((best, item) =>
    Number(item.level ?? 0) >= Number(best.level ?? 0) ? item : best,
  )
}

/**
 * 角色详情 → 原文项（层A）+ 关键字效果（层B/C）（**纯函数，不联网**）。
 *
 * 落点（v3）：
 *   - 核心被动 / 额外能力 → `mindscapeBuffs[0]`（**复用该槽位已有的块**，不管块名）
 *   - 影画 1–6            → `mindscapeBuffs[i]`
 *   - 招式文本            → **角色增益块**（槽位 0，与核心被动同槽）+ **该技能的「描述」字段**；
 *     文本里限定的招式只进「条件」（`skillTargets`）。
 *
 * @param {object} options
 * @param {object} options.detail nanoka 角色详情 JSON
 * @param {string|number} [options.nanokaId]
 * @param {object|null} [options.agent] 本地角色，提供职业
 * @param {Array<object>} [options.skills] 本地招式库，用于核对烬痕适用招式
 */
export function extractAgentBuffItems({ detail, nanokaId, termNames, agent = null, skills = [] } = {}) {
  if (!isPlainObject(detail)) throw new Error('缺少角色详情 JSON')
  const id = nanokaId === null || nanokaId === undefined ? '' : String(nanokaId)
  const agentId = String(agent?.id || id)
  const name = cleanNanokaText(detail.name)
  const selfNames = buffSelfNames('agent', [name, cleanNanokaText(detail.code_name)])
  const items = []
  const slot0Landing = {
    container: 'mindscapeBuffs',
    index: 0,
    label: 'mindscapeBuffs[0]（核心被动 / 额外能力 / 招式）',
  }

  // 来源 2：核心被动 + 额外能力（取满级）→ mindscapeBuffs[0]（复用该槽位已有的块）
  const passive = pickMaxPassiveLevel(detail.passive)
  const emberMarkContext = {
    corePassiveText: cleanNanokaText(passive?.desc?.[0], termNames),
    extraPassiveText: cleanNanokaText(passive?.desc?.[1], termNames),
    profession: agent?.profession,
    skills,
  }
  if (passive) {
    const names = Array.isArray(passive.name) ? passive.name : []
    const descs = Array.isArray(passive.desc) ? passive.desc : []
    items.push({
      slot: 'core',
      slotLabel: '核心被动',
      containerIndex: 0,
      source: 'passive.core',
      title: names[0] ?? '核心被动',
      text: descs[0] ?? '',
      termNames,
      origin: `nanoka:${id}:passive:core`,
      selfNames,
      agentId,
      skills,
      emberMarkContext,
      landing: { ...slot0Landing, blockHint: '核心被动' },
    })

    items.push({
      slot: 'extra',
      slotLabel: '额外能力',
      containerIndex: 0,
      source: 'passive.extra',
      title: names[1] ?? '额外能力',
      text: descs[1] ?? '',
      termNames,
      origin: `nanoka:${id}:passive:extra`,
      selfNames,
      agentId,
      skills,
      emberMarkContext,
      landing: { ...slot0Landing, blockHint: '额外能力' },
    })
  }

  // 来源 3：影画 1–6 → mindscapeBuffs[i]
  const talents = Array.isArray(detail.talent)
    ? detail.talent
    : Object.keys(isPlainObject(detail.talent) ? detail.talent : {})
        .sort((a, b) => Number(a) - Number(b))
        .map((key) => detail.talent[key])
  talents.forEach((talent, index) => {
    if (!isPlainObject(talent)) return
    const rank = index + 1
    items.push({
      slot: `talent-${rank}`,
      slotLabel: `影画 ${rank}`,
      containerIndex: rank,
      source: `talent.${rank}`,
      title: talent.name ?? '',
      text: talent.desc ?? '',
      termNames,
      origin: `nanoka:${id}:talent:${rank}`,
      selfNames,
      agentId,
      skills,
      emberMarkContext,
      landing: {
        container: 'mindscapeBuffs',
        index: rank,
        label: `mindscapeBuffs[${rank}]（影画 ${rank}）`,
      },
    })
  })

  // 来源 1：招式文本 → 角色增益块（槽位 0）+ 该技能「描述」字段
  const skill = isPlainObject(detail.skill) ? detail.skill : {}
  for (const [key, label] of Object.entries(SKILL_SLOT_LABELS)) {
    const block = skill[key]
    if (!isPlainObject(block)) continue
    const descriptions = Array.isArray(block.description) ? block.description : []
    descriptions.forEach((entry, index) => {
      if (!isPlainObject(entry)) return
      const skillData = skillEvidence(descriptions, entry, value => cleanNanokaText(value, termNames))
      if (!skillData) return
      const text = skillData.parameterOnly
        ? skillData.parameters.map(p => p.name + ' ' + p.desc).join('\n')
        : entry.desc ?? entry.description ?? ''
      const skillName = cleanNanokaText(entry.name ?? label)
      items.push({
        slot: `skill-${key}-${index}`,
        slotLabel: `招式文本（${label}）`,
        containerIndex: 0,
        source: `skill.${key}.${index}`,
        title: skillName,
        text,
        termNames,
        origin: `nanoka:${id}:skill:${key}.${index}`,
        selfNames,
        agentId,
        skills,
        emberMarkContext,
        landing: { ...slot0Landing, blockHint: '核心被动' },
        skillDesc: { agentId, skillName, category: key },
        skillData,
      })
    })
  }

  return { kind: 'agent', nanokaId: id, name,
    items: prepareAgentSources(items.filter(item => item.text), termNames).map(buildItem).filter(Boolean) }
}

/**
 * 音擎详情 → 原文项 + 关键字效果（**纯函数，不联网**）。
 *
 * 落点：基础效果（`talents[0]`）→ `fixedBuffs`；精炼 j（`j>=1`）→ `refinementBuffs[j-1]`。
 */
export function extractWengineBuffItems({ detail, nanokaId, termNames } = {}) {
  if (!isPlainObject(detail)) throw new Error('缺少音擎详情 JSON')
  const id = nanokaId === null || nanokaId === undefined ? '' : String(nanokaId)
  const name = cleanNanokaText(detail.name)
  const selfNames = buffSelfNames('wengine', [name])
  const talents = isPlainObject(detail.talents) ? detail.talents : {}
  const items = []

  // 基础说明（不随精炼变）：`talents[0]`；没有该键时退回顶层 `desc2`
  const baseText = talents['0']?.desc ?? detail.desc2 ?? ''
  const baseItem = buildItem({
    slot: 'fixed',
    slotLabel: '基础效果',
    containerIndex: null,
    source: 'fixed',
    title: talents['0']?.name ?? '基础效果',
    text: baseText,
    termNames,
    origin: `nanoka:${id}:fixed`,
    selfNames,
    agentId: '',
    landing: { container: 'fixedBuffs', index: null, label: 'fixedBuffs（基础效果）' },
  })
  if (baseItem && (baseItem.effects.length || talents['0']?.desc)) items.push(baseItem)

  // 精炼 1–5 → refinementBuffs[0..4]
  for (let level = 1; level <= 5; level += 1) {
    const talent = talents[String(level)]
    if (!isPlainObject(talent)) continue
    const item = buildItem({
      slot: `refinement-${level}`,
      slotLabel: `精炼 ${level}`,
      containerIndex: level - 1,
      source: `weapons.talents.${level}`,
      title: talent.name ?? '',
      text: talent.desc ?? '',
      termNames,
      origin: `nanoka:${id}:refinement:${level}`,
      selfNames,
      agentId: '',
      landing: {
        container: 'refinementBuffs',
        index: level - 1,
        label: `refinementBuffs[${level - 1}]（精炼 ${level}）`,
      },
    })
    if (item) items.push(item)
  }

  return { kind: 'wengine', nanokaId: id, name, items }
}

/**
 * 阶段2 的「解析」入口（纯函数）：把（界面里编辑过的）关键字重跑阶段2，拿到层C。
 * **不联网、不写库、不重新理解人话**（v2 规格 §六：不做「改人话→再理解一次」）。
 */
export function mapEditedKeywords({ effects, kind, nanokaId, origin, anchors } = {}) {
  const list = Array.isArray(effects) ? effects : []
  const id = nanokaId === null || nanokaId === undefined ? '' : String(nanokaId)
  const useOrigin = String(origin ?? '').trim() || `nanoka:${id || 'manual'}:manual`
  void kind
  return list.map((raw, index) => {
    const slots = isPlainObject(raw?.slots) ? raw.slots : {}
    const anchorsPayload = isPlainObject(raw?.anchors)
      ? raw.anchors
      : isPlainObject(anchors)
        ? anchors
        : null
    const mapped = mapKeywordsToEffect({
      slots,
      convert: raw?.convert,
      stackMax: raw?.stackMax,
      durationSeconds: raw?.durationSeconds,
      anchors: anchorsPayload,
      id: String(raw?.id ?? `${useOrigin}#${index}`),
      origin: String(raw?.origin ?? useOrigin),
      rawText: String(raw?.rawText ?? raw?.sentence ?? ''),
    })
    return {
      id: String(raw?.id ?? `${useOrigin}#${index}`),
      origin: String(raw?.origin ?? useOrigin),
      slots,
      convert: isPlainObject(raw?.convert) ? raw.convert : null,
      stackMax: raw?.stackMax ?? null,
      durationSeconds: raw?.durationSeconds ?? null,
      anchors: anchorsPayload,
      unableSlots: mapped.unableSlots,
      blocked: mapped.blocked,
      layerC: mapped.effect,
      mapping: {
        ok: mapped.ok,
        blocked: mapped.blocked,
        steps: mapped.steps,
        unmapped: mapped.unmapped,
        reason: mapped.reason ?? '',
      },
    }
  })
}

// ================================================================== 界面用的槽位视图（v3 显示规则）

/**
 * 关键字行要显示的槽位（v3 变更 1）：**只显示有值的槽位**；
 * `无` 默认隐藏，`详情` 展开全部 9 槽位；`无法提取` 用 ⚠X 表示（不铺开）。
 *
 * @returns {{ visible:Array<{id:string,label:string,value:any,source:string,unable:boolean}>,
 *   hidden:Array<{id:string,label:string,value:any}>, unable:Array<{id:string,label:string}> }}
 */
export function slotView(slots = {}, { expandAll = false } = {}) {
  const visible = []
  const hidden = []
  const unable = []
  for (const id of SLOT_IDS) {
    const value = slots?.[id]
    const entry = { id, label: SLOT_LABELS[id], value, source: '' }
    if (isUnable(value)) {
      unable.push({ id, label: SLOT_LABELS[id] })
      continue
    }
    if (isEmptySlot(value)) {
      hidden.push(entry)
      continue
    }
    visible.push(entry)
  }
  return { visible, hidden, unable, expandAll: Boolean(expandAll) }
}
