import { parameterFields, parameterSignature } from '../../shared/skillParameters.js'
import { identifySkillElements } from './nanokaSkillElement.js'
import { defaultDirectSkillType, isDirectSkillType } from '../../shared/skillDefinition.js'

// 采集身份只区分直伤大类，避免复扫覆盖管理员确认过的公式。
const collectionKind = type => isDirectSkillType(type) ? 'direct' : type
/**
 * nanoka 招式（技能倍率）映射（**纯函数，不联网、不读库、不写库**）。
 *
 * 本文件把命令行参照实现 `scripts/import-nanoka-skills.mjs` 的口径**原样搬进仓库**，
 * 供管理端「③ 招式」一键录入复用（浏览器抓详情 → 后端算 plan → 按 plan 写库）。
 * 数值口径**不许另行发挥**：改动公式前先回去核对那份 CLI。
 *
 * 倍率换算（技能等级 L，默认 12）：
 *   baseMult = (damage_percentage + damage_percentage_growth * (L - 1)) / 100
 * 例：克拉蕾「锻星·一段」L12：
 *   (10770 + 980 * 11) / 100 = 215.5
 *
 * 采集伤害倍率与失衡、回复参数。多组参数只标记，不合并、不更新原值。
 * 保留已有 skillTypes / element / note / settlementMult / 倍率修正 / 极性等。
 * 按伤害段匹配招式，从同一参数读取失衡与回复，避免重复录入。
 *
 * 与 CLI 的差别（有意为之，见任务口径）：
 *   - 不搬 CLI 里那张硬编码 `AGENT_NANOKA_LOOKUP`（只钉了 claret）；`nanokaId` 由调用方传入；
 *   - 不读取旧小类目录，也不再按名称回落到旧锚点；只用 stable ID 与归一化名称匹配。
 */

import { assertCurrentSkillTargetDocument } from '../../utils/calculatorSkillConditionValidation.js'
import {
  computeSkillGrowthBaseMultPercent,
  resolveSkillMultiplierDefinition,
  resolveSkillMultiplierSettings,
  resolveSkillTalentLevelKey,
  supportsSkillGrowth,
} from '../../shared/skillDefinition.js'
import { canUpdateNanokaSkill, nanokaSkillProtectionReason, snapshotSkillMultipliers } from '../../utils/nanokaSkillReview.js'

const NANOKA_CATEGORY_TO_SKILL_TYPES = {
  basic: ['basic'],
  dodge: ['dodge'],
  special: ['special'],
  chain: ['chain'],
  assist: ['assist'],
}

/** 名字归一化：NFKC、去空白、全角括号/冒号统一（匹配既有招式用） */
export function normalizeSkillName(name) {
  return String(name ?? '')
    .normalize('NFKC')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/[：:]/g, '：')
    .trim()
}

/** 去掉「普通攻击：」这类技能标题前缀（锚点候选用） */
export function stripSkillTitlePrefix(skillName) {
  return String(skillName ?? '').replace(
    /^(普通攻击|闪避|冲刺攻击|支援技|特殊技|强化特殊技|连携技|终结技)[:：]/,
    '',
  )
}

/** 「一段伤害倍率」→「一段」；纯「伤害倍率」→ '' */
export function shortParamLabel(paramName) {
  const raw = String(paramName ?? '').trim()
  if (raw === '伤害倍率') return ''
  return raw.replace(/伤害倍率$/, '').trim()
}

export function buildDisplayName(skillName, paramName) {
  const short = shortParamLabel(paramName)
  if (!short) return skillName
  return `${skillName}·${short}`
}

/** 稳定 id，便于反复导入：sk-{agent}-nk-{nanokaSkillId}-{slug} */
export function stableSkillId(agentId, nanokaSkillId, paramName) {
  const slug = shortParamLabel(paramName) || 'main'
  const safeSlug = slug
    .replace(/[^\w\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
  const id = `sk-${agentId}-nk-${nanokaSkillId}-${safeSlug || 'main'}`
  return id.slice(0, 64)
}

/** 独立招式可能共用 Nanoka 倍率编号，保留首个可用 ID 并为其余招式加序号。 */
export function reserveNanokaSkillId(baseId, usedIds) {
  let id = baseId
  for (let index = 2; usedIds.has(id); index += 1) {
    const suffix = `-${index}`
    id = `${baseId.slice(0, 64 - suffix.length)}${suffix}`
  }
  usedIds.add(id)
  return id
}

/**
 * 大类 + 小类一并写入（管理端勾选要看得见）。
 * nanoka 把终结技挂在 chain 下，按名称纠正为 ultimate。
 */
export function mapSkillTypes(category, skillName) {
  const name = String(skillName ?? '')
  if (/终结技/.test(name)) return ['ultimate']
  if (/连携技/.test(name)) return ['chain']
  if (/强化特殊技/.test(name) || (category === 'special' && /强化/.test(name))) {
    return ['special', 'specialEnhanced']
  }
  if (category === 'special' || /^特殊技/.test(name)) {
    return ['special', 'specialBasic']
  }
  if (/闪避反击/.test(name) || (category === 'dodge' && /反击/.test(name))) {
    return ['dodge', 'dodgeCounter']
  }
  if (/冲刺攻击/.test(name)) return ['dodge', 'dash']
  if (category === 'basic' || /普通攻击/.test(name)) return ['basic']
  if (category === 'assist') return ['assist']
  if (category === 'dodge') return ['dodge']
  if (category === 'chain') return ['chain']
  return [...(NANOKA_CATEGORY_TO_SKILL_TYPES[category] ?? ['basic'])]
}

/** 大类 → 技能等级表键（异放/耀变的等级转模按本招所属大类取） */
const CATEGORY_TO_TALENT_KEY = {
  basic: 'basic',
  dodge: 'dodge',
  assist: 'assist',
  special: 'special',
  chain: 'chainUltimate',
}

/** 异常类倍率参数名 → 本库 damageType（值可能不在 param 里，而在 desc 的 `{CAL:...}` 模板） */
const ANOMALY_PARAM_DAMAGE_TYPES = [
  { pattern: /异放.*倍率/, damageType: 'anomalyRelease' },
  { pattern: /耀变.*倍率/, damageType: 'radiance' },
  { pattern: /紊乱.*倍率/, damageType: 'disorder' },
  { pattern: /乱流.*倍率/, damageType: 'turbulence' },
]

/**
 * 参数名 → damageType：
 * - `xx伤害倍率`（非失衡）→ `direct`
 * - `异放/耀变/紊乱/乱流倍率` → 对应异常类
 * - 其它（能量消耗等）→ `null`（不采集）
 */
export function resolveParamDamageType(paramName) {
  const name = String(paramName ?? '').trim()
  if (!name) return null
  for (const rule of ANOMALY_PARAM_DAMAGE_TYPES) {
    if (rule.pattern.test(name)) return rule.damageType
  }
  if (name.includes('伤害倍率') && !name.includes('失衡')) {
    // 未识别的异常类参数不能当直伤导入（否则异常数值会被挂到直伤行）
    if (name.includes('异常')) return null
    return 'direct'
  }
  return null
}

const CAL_EXPRESSION_PATTERN = /\{CAL:([^{}]+)\}/

/**
 * 解析 nanoka 的运行时模板 `{CAL:225+20*(AvatarSkillLevel(0)-1),1,2}%`。
 * 返回 `{ expression, evaluate(level) }`；不是 CAL 或含非法字符时返回 null。
 *
 * 等级占位（`AvatarSkillLevel(n)`）统一按**本招所属大类**的等级代入——各招式段的
 * CAL 角标与所在大类一致，用大类取等级比猜 n 的含义更稳。
 */
export function parseCalFormula(desc) {
  const text = String(desc ?? '')
  const match = text.match(CAL_EXPRESSION_PATTERN)
  if (!match) return null
  // `{CAL:<expr>,<精度>,<模式>}`：只取第一段算式，后面是格式化参数
  const expression = match[1].split(',')[0].trim()
  if (!expression) return null
  const staticExpression = expression.replace(/AvatarSkillLevel\(\s*\d+\s*\)/g, '0')
  // 只允许数字、小数点、四则运算与括号；远程数据不接受其它写法
  if (!/^[\d.\s+\-*/()]+$/.test(staticExpression)) return null
  return {
    expression,
    evaluate(level) {
      const filled = expression.replace(
        /AvatarSkillLevel\(\s*\d+\s*\)/g,
        String(Math.max(0, Number(level) || 0)),
      )
      return evaluateArithmeticExpression(filled)
    },
  }
}

/** 安全的四则运算求值（递归下降；不 eval） */
function evaluateArithmeticExpression(expression) {
  const source = String(expression ?? '').replace(/\s+/g, '')
  let index = 0
  const peek = () => source[index]
  const parseNumber = () => {
    const start = index
    while (index < source.length && /[0-9.]/.test(source[index])) index += 1
    if (start === index) return null
    const value = Number(source.slice(start, index))
    return Number.isFinite(value) ? value : null
  }
  const parseFactor = () => {
    if (peek() === '+') {
      index += 1
      return parseFactor()
    }
    if (peek() === '-') {
      index += 1
      const value = parseFactor()
      return value == null ? null : -value
    }
    if (peek() === '(') {
      index += 1
      const value = parseSum()
      if (value == null || peek() !== ')') return null
      index += 1
      return value
    }
    return parseNumber()
  }
  const parseProduct = () => {
    let value = parseFactor()
    if (value == null) return null
    while (peek() === '*' || peek() === '/') {
      const operator = source[index]
      index += 1
      const right = parseFactor()
      if (right == null) return null
      value = operator === '*' ? value * right : value / right
    }
    return value
  }
  const parseSum = () => {
    let value = parseProduct()
    if (value == null) return null
    while (peek() === '+' || peek() === '-') {
      const operator = source[index]
      index += 1
      const right = parseProduct()
      if (right == null) return null
      value = operator === '+' ? value + right : value - right
    }
    return value
  }
  const result = parseSum()
  if (result == null || index !== source.length || !Number.isFinite(result)) return null
  return result
}

/**
 * 同一 `Skill:<id>` 的多档参数在 nanoka 里共用一组数值，档位差别写在 `desc` 的除法上：
 * 例如叶瞬光「明心境·飞光·消耗1点青溟剑势」的 desc 是
 * `{{Skill:1431018, Prop:1001}/6}`（总倍率 ÷6），而 6 点档是 `{Skill:1431018, Prop:1001}`（不除）。
 *
 * 只认「整段只有一个模板 + 一个 `/N`」的写法；带乘号、多个模板、夹其它文字等一律按 1 处理，
 * 避免把远程数据的未知格式误当成缩放。
 */
export function parseDescDamageDivisor(desc) {
  const text = String(desc ?? '').replace(/\s+/g, '')
  const match = text.match(/^\{?\{Skill:[^{}]+\}(?:\/(\d+(?:\.\d+)?))?\}?%?$/)
  if (!match?.[1]) return 1
  const divisor = Number(match[1])
  return Number.isFinite(divisor) && divisor > 0 ? divisor : 1
}

/**
 * 技能等级 L 时的伤害倍率%（本库 baseMult）。
 * nanoka 存万分比整数：3120 → 31.20% at L1；每级 +growth。
 */
export const computeBaseMultPercent = computeSkillGrowthBaseMultPercent

/**
 * 从角色详情拆出倍率候选段（同名同类型去重，保留首条）。
 *
 * - 直伤：`xx伤害倍率`（非失衡），数值取 `param` 里的 `damage_percentage` / `growth`；
 *   `desc` 若对该参数带 `/N`（同 id 多档共用数值，如叶瞬光 1 点/6 点青溟剑势），先按 N 缩放
 * - 异常类（异放 / 耀变 / 紊乱 / 乱流）：参数名命中后，数值优先取 `param`；
 *   没有 `param` 时解析 `desc` 里的 `{CAL:...}` 模板（nanoka 的异放/耀变只写在 desc）
 *
 * 异常类段的 `displayName` 直接沿用直伤招式名（用户口径：命名可以一致），
 * 由 `damageType` 区分；`talentKey` 用于按等级缩放（写入 `radianceTalentKey`）。
 *
 * @param {Record<string, any>} detail `zh/character/<id>.json` 原文
 * @param {{ level?: number }} [options] 技能等级，默认 12
 */
export function extractDamageSegments(detail, { level = 12 } = {}) {
  const skillRoot = detail?.skill ?? {}
  const segments = []
  const seenNorm = new Set()
  for (const [category, block] of Object.entries(skillRoot)) {
    const descriptions = Array.isArray(block?.description) ? block.description : []
    for (const entry of descriptions) {
      const skillName = String(entry?.name ?? '').trim()
      if (!skillName) continue
      const params = Array.isArray(entry?.param) ? entry.param : []
      let parentParamId = null
      for (const p of params) {
        const paramMap = p?.param && typeof p.param === 'object' ? p.param : {}
        const paramId = Object.keys(paramMap)[0]
        if (paramId) {
          parentParamId = paramId
          break
        }
      }
      for (const p of params) {
        const paramName = String(p?.name ?? '').trim()
        const damageType = resolveParamDamageType(paramName)
        if (!damageType) continue

        const paramMap = p?.param && typeof p.param === 'object' ? p.param : {}
        const nanokaSkillId = Object.keys(paramMap)[0]
        const multiple = Object.keys(paramMap).length > 1 ||
          new Set(Array.from(String(p?.desc ?? '').matchAll(/Skill:\s*(\d+)/g), match => match[1])).size > 1
        const raw = multiple ? null : paramMap[nanokaSkillId]
        const values = Object.entries(parameterFields).map(([key, source]) =>
          [key, Number.isFinite(raw?.[source]) ? raw[source] : null])
        const skillParameters = {
          status: multiple ? 'multiple' : values.some(([, value]) => value == null) ? 'missing' : 'collected',
          ...Object.fromEntries(values),
        }
        let damagePercentage
        let damagePercentageGrowth
        let baseMult
        let calExpression = null
        // 旧的固定倍率条目只有一级值；显式提供却无效的增量不能拿 0 覆盖。
        const missingDamage = raw && (Object.hasOwn(raw, 'damage_percentage_growth') || Object.hasOwn(raw, 'growth')) &&
          !Number.isFinite(raw.damage_percentage_growth ?? raw.growth)
        const unavailableDamage = multiple || missingDamage ||
          (nanokaSkillId && !Number.isFinite(raw?.damage_percentage ?? raw?.main))
        if (unavailableDamage) {
          if (!multiple) skillParameters.status = 'missing'
          damagePercentage = damagePercentageGrowth = baseMult = null
        } else if (nanokaSkillId) {
          const stats = paramMap[nanokaSkillId] ?? {}
          // 同 id 的多档参数共用数值，档位缩放写在 desc 的 `/N`（见 parseDescDamageDivisor）
          const divisor = parseDescDamageDivisor(p?.desc)
          const rawPercentage = Number(stats.damage_percentage ?? stats.main) || 0
          const rawGrowth = Number(stats.damage_percentage_growth ?? stats.growth) || 0
          damagePercentage = Math.round((rawPercentage / divisor) * 1000) / 1000
          damagePercentageGrowth = Math.round((rawGrowth / divisor) * 1000) / 1000
          baseMult = computeBaseMultPercent(rawPercentage / divisor, rawGrowth / divisor, level)
        } else {
          // 异常类倍率（异放 / 耀变等）只写在 desc 的 CAL 模板里，没有 param 数值
          const cal = parseCalFormula(p?.desc)
          if (!cal) continue
          const valueAt1 = cal.evaluate(1)
          const valueAt12 = cal.evaluate(12)
          const valueAtLevel = cal.evaluate(level)
          if (![valueAt1, valueAt12, valueAtLevel].every((v) => Number.isFinite(v))) continue
          damagePercentage = Math.round(valueAt1 * 100 * 1000) / 1000
          damagePercentageGrowth =
            Math.round(((valueAt12 - valueAt1) / 11) * 100 * 1000) / 1000
          baseMult = Math.round(valueAtLevel * 1000) / 1000
          calExpression = cal.expression
        }

        const displayName =
          damageType === 'direct' ? buildDisplayName(skillName, paramName) : skillName
        const norm = `${damageType}|${normalizeSkillName(displayName)}`
        if (seenNorm.has(norm)) continue
        seenNorm.add(norm)
        const talentKey = CATEGORY_TO_TALENT_KEY[category] ?? null
        const skillTypes = damageType === 'direct' ? mapSkillTypes(category, skillName) : []
        if (damageType === 'direct' && shortParamLabel(paramName) === '毁伤') {
          skillTypes.push('destruction')
        }
        segments.push({
          category,
          skillName,
          paramName,
          nanokaSkillId: String(nanokaSkillId ?? parentParamId ?? `cal-${category}-${skillName}`),
          displayName,
          skillParameters,
          baseMult,
          damagePercentage,
          damagePercentageGrowth,
          skillTypes,
          titleCore: stripSkillTitlePrefix(skillName),
          damageType,
          talentKey: damageType === 'direct' ? null : talentKey,
          calExpression,
        })
      }
    }
  }
  return segments
}

/** 去掉本库备注括号，便于对 nanoka 中文名（本地角色匹配用） */
export function stripAgentNameNoise(name) {
  return String(name ?? '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .trim()
}


export function sameSkillTypes(a, b) {
  const left = [...(a ?? [])].map(String).sort()
  const right = [...(b ?? [])].map(String).sort()
  if (left.length !== right.length) return false
  return left.every((v, i) => v === right[i])
}

export function sameOptionalNumber(a, b, eps = 1e-6) {
  const left = a == null || a === '' ? null : Number(a)
  const right = b == null || b === '' ? null : Number(b)
  if (left == null && right == null) return true
  if (left == null || right == null) return false
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false
  return Math.abs(left - right) < eps
}

function collectedMultiplierSettings(segment, existing) {
  let key
  if (existing?.multiplierMode != null) {
    key = resolveSkillMultiplierSettings(existing).multiplierTalentLevelKey
  } else if (existing) {
    key = existing.radianceTalentKey ?? resolveSkillTalentLevelKey(existing.skillTypes)
  } else {
    key = segment.talentKey ?? CATEGORY_TO_TALENT_KEY[segment.category] ?? resolveSkillTalentLevelKey(segment.skillTypes)
  }
  const percentage = Number(segment.damagePercentage)
  const percentageGrowth = Number(segment.damagePercentageGrowth)
  // 显式 0 且没有任何成长参数（一级 0、每级 0）按非成长采集处理。
  const hasGrowthDefinition = Number.isFinite(percentage) && Number.isFinite(percentageGrowth)
    && !(percentage === 0 && percentageGrowth === 0)
  const growth = supportsSkillGrowth(existing?.damageType ?? (segment.damageType === 'direct' ? 'normal' : segment.damageType)) && Boolean(key) && hasGrowthDefinition
  const baseMult = Number(segment.baseMult)
  const multiplierMode = growth ? 'growth' : (Number.isFinite(baseMult) && baseMult === 0 ? 'event' : 'fixed')
  const prior = existing ? resolveSkillMultiplierDefinition(existing) : null
  return {
    baseMult: multiplierMode === 'event' ? 0 : segment.baseMult,
    damagePercentage: growth ? segment.damagePercentage : null,
    damagePercentageGrowth: growth ? segment.damagePercentageGrowth : null,
    multiplierMode,
    multiplierTalentLevelKey: growth ? key : null,
    multiplierCorrectionPercent: prior?.multiplierCorrectionPercent ?? 100,
    isPolarDisorder: prior?.isPolarDisorder ?? false,
  }
}

/** 把候选招式压成预览需要的身份信息（不含完整 doc，避免把人工字段带到待确认区）。 */
function summarizeSkillCandidate(skill, segment) {
  const prior = resolveSkillMultiplierSettings(skill)
  return {
    id: String(skill?.id ?? ''),
    agentId: String(skill?.agentId ?? ''),
    name: String(skill?.name ?? ''),
    damageType: String(skill?.damageType ?? 'direct'),
    creationSource: skill?.creationSource ?? null,
    baseMult: skill?.baseMult ?? null,
    expect: snapshotSkillMultipliers(skill),
    previousMultiplierMode: prior.multiplierMode,
    previousMultiplierTalentLevelKey: prior.multiplierTalentLevelKey,
    incoming: collectedMultiplierSettings(segment, skill),
  }
}

/** 待确认段的稳定键：同一份详情重新采集时保持不变。 */
function buildPendingKey(segment, usedKeys) {
  const base = [
    String(segment?.damageType ?? 'direct'),
    String(segment?.nanokaSkillId ?? ''),
    normalizeSkillName(segment?.displayName),
    normalizeSkillName(segment?.paramName),
  ].join('|')
  let key = base
  for (let index = 2; usedKeys.has(key); index += 1) key = `${base}#${index}`
  usedKeys.add(key)
  return key
}

/**
 * 生成一个角色的招式录入计划（**不写库**）。
 *
 * 匹配顺序（同一角色、同一伤害类型内）：
 *   1. 本批唯一生成的 stableSkillId，且库内该 ID 的归属（角色 + 伤害类型）一致；
 *   2. 归一化名称恰好命中一条；
 *   3. 名称命中多条、生成 ID 被其他归属占用 → 进入 `pending` 待人工确认；
 *   4. 其余零命中按原流程新建，不再读取旧小类目录或按名称回落到旧锚点。
 *
 * `resolutions` 是预览确认后回传的选择：`{ [pending.key]: targetSkillId }`。
 * 选定目标仍必须属于当前角色和伤害类型，随后走原来的覆盖审批与旧值校验。
 *
 * @param {object} params
 * @param {{ id: string, name?: string, element?: string }} params.agent 本地角色
 * @param {Record<string, any>} params.detail nanoka 角色详情原文
 * @param {Array<Record<string, any>>} [params.existingSkills] 本库全部招式（`listSkills()`）
 * @param {number} [params.level] 技能等级，默认 12
 * @param {Record<string, string>} [params.resolutions] 待确认段 → 人工选定的目标招式 ID
 * @returns {{ create: object[], overwrite: object[], skipSame: object[], existingManual: object[], unmatchedLocal: object[], pending: object[], unavailable: object[], elementReviews: object[] }}
 *   - `create`：可直接交给 `upsertSkill` 的完整招式文档（不含旧锚点字段）
 *   - `overwrite`：只改倍率字段；`doc` 是「保留其余字段」的写库载荷（策略 B）
 *   - `skipSame`：倍率与来源都一致，无需动作
 *   - `existingManual`：命中不可覆盖的招式——只提示，不覆盖
 *   - `unmatchedLocal`：本库有、nanoka 没有的招式（只提示，不删）
 *   - `pending`：多候选 / 生成 ID 归属冲突，列出候选和原采集段，等待人工选择
 *   - `elementReviews`：属性说明有歧义或与已有招式冲突的段，独立于倍率更新清单
 */
export function planAgentSkillImport({
  agent,
  detail,
  existingSkills = [],
  level = 12,
  resolutions = {},
} = {}) {
  const agentId = String(agent?.id ?? '').trim()
  if (!agentId) throw new Error('缺少角色 id，无法生成招式录入计划')
  const agentElement = String(agent?.element ?? '').trim()
  const segments = extractDamageSegments(detail, { level })
  const elements = identifySkillElements(detail, segments, agentElement, normalizeSkillName)
  const elementReviews = []

  const librarySkills = Array.isArray(existingSkills) ? existingSkills : []
  const agentSkills = librarySkills.filter((skill) => String(skill.agentId ?? '') === agentId)
  assertCurrentSkillTargetDocument(agentSkills, 'Nanoka 招式库')
  const usedIds = new Set(librarySkills.map((skill) => String(skill.id)))

  const create = []
  const overwrite = []
  const skipSame = []
  const existingManual = []
  const pending = []
  const unavailable = []
  const matchedIds = new Set()

  const skillsById = new Map(librarySkills.map((skill) => [String(skill.id), skill]))
  const agentSkillsByName = new Map()
  for (const skill of agentSkills) {
    const type = collectionKind(skill.damageType)
    const nameKey = `${type}|${normalizeSkillName(skill.name)}`
    if (!agentSkillsByName.has(nameKey)) agentSkillsByName.set(nameKey, [])
    agentSkillsByName.get(nameKey).push(skill)
  }

  const stableIdCounts = new Map()
  for (const seg of segments) {
    const stableId = stableSkillId(agentId, seg.nanokaSkillId, seg.paramName)
    stableIdCounts.set(stableId, (stableIdCounts.get(stableId) ?? 0) + 1)
  }
  const pendingKeys = new Set()
  const resolutionMap = resolutions && typeof resolutions === 'object' ? resolutions : {}
  const resolvedKeys = new Set()

  for (const seg of segments) {
    const type = String(seg.damageType ?? 'direct')
    const norm = normalizeSkillName(seg.displayName)
    const stableId = stableSkillId(agentId, seg.nanokaSkillId, seg.paramName)
    const stableInBatch = (stableIdCounts.get(stableId) ?? 0) === 1
    const recognition = elements.get(seg)
    if (recognition?.reason) {
      elementReviews.push({ name: seg.displayName, reason: recognition.reason,
        described: recognition.described, indexed: recognition.indexed })
    }
    const stableSkill = skillsById.get(stableId)
    const stableOwned =
      stableSkill &&
      String(stableSkill.agentId ?? '') === agentId &&
      collectionKind(stableSkill.damageType) === type
    const nameMatches = agentSkillsByName.get(`${type}|${norm}`) ?? []
    const protectedId = stableInBatch && stableOwned && stableSkill.nanokaProtected
    const eligibleNames = protectedId ? [] : nameMatches.filter(canUpdateNanokaSkill)
    const protectedMatches = [
      ...(stableInBatch && stableOwned && !canUpdateNanokaSkill(stableSkill) ? [stableSkill] : []),
      ...nameMatches.filter(skill => !canUpdateNanokaSkill(skill)),
    ]
    const pendingKey = buildPendingKey(seg, pendingKeys)
    let existing = null
    let pendingReason = ''
    let candidates = []

    const selectedId = String(resolutionMap[pendingKey] ?? '').trim()
    if (stableInBatch && stableOwned && canUpdateNanokaSkill(stableSkill)) {
      existing = stableSkill
    } else if (eligibleNames.length === 1) {
      existing = eligibleNames[0]
    } else if (eligibleNames.length > 1) {
      pendingReason = 'ambiguousName'
      candidates = eligibleNames
    } else if (protectedMatches.length) {
      for (const skill of new Map(protectedMatches.map(item => [item.id, item])).values()) {
        matchedIds.add(skill.id)
        existingManual.push({
          id: skill.id, name: skill.name, damageType: type,
          localBaseMult: skill.baseMult, importedBaseMult: seg.baseMult,
          creationSource: skill.creationSource ?? null,
          reason: nanokaSkillProtectionReason(skill),
        })
      }
      continue
    } else if (stableSkill && !stableOwned) {
      pendingReason = 'stableIdOccupied'
      candidates = agentSkills.filter((skill) => collectionKind(skill.damageType) === type && canUpdateNanokaSkill(skill))
    }

    if (seg.baseMult === null && !existing) {
      unavailable.push({ name: seg.displayName, reason: seg.skillParameters.status })
      continue
    }
    if (selectedId) {
      existing = pendingReason ? candidates.find((candidate) => String(candidate.id) === selectedId) : null
      if (!existing) throw new Error(`招式 ${selectedId} 已不属于该采集段的候选，请重新预览`)
      resolvedKeys.add(pendingKey)
    } else if (pendingReason) {
      pending.push({
        key: pendingKey,
        reason: pendingReason,
        id: stableId,
        name: seg.displayName,
        damageType: type,
        candidates: candidates.map(candidate => summarizeSkillCandidate(candidate, seg)),
        segment: { ...seg },
      })
      continue
    }

    const id = existing?.id ?? reserveNanokaSkillId(stableId, usedIds)
    const resolvedSegment = selectedId ? { segmentKey: pendingKey } : {}
    if (existing) {
      matchedIds.add(existing.id)
      // 采集覆盖不改已有元素。明确分段与库值不符时，连同倍率未变的条目一起提示。
      if (recognition && !recognition.reason && recognition.element !== (existing.element || agentElement)) {
        elementReviews.push({ name: seg.displayName, reason: '与已有招式元素不一致，保留库值',
          described: [recognition.element], indexed: recognition.indexed, existing: existing.element || agentElement })
      }
    }
    const skillTypes = seg.skillTypes
    const priorParams = existing?.skillParameters
    const mergedParams = {
      ...seg.skillParameters,
      ...Object.fromEntries(Object.keys(parameterFields).map(key =>
        [key, seg.skillParameters[key] ?? priorParams?.[key] ?? null])),
    }
    const multFields = seg.baseMult === null ? existing : collectedMultiplierSettings(seg, existing)
    // 没有采到任何新值时，保留原有的手动修改记录。
    const skillParameters = priorParams?.status === 'manual' && seg.baseMult === null &&
      Object.keys(parameterFields).every(key => mergedParams[key] === priorParams[key])
      ? priorParams : mergedParams
    const sameParams = parameterSignature(priorParams) === parameterSignature(skillParameters)
    if (seg.baseMult === null) unavailable.push({ name: seg.displayName, reason: seg.skillParameters.status })


    if (existing) {
      const sameMult = sameOptionalNumber(existing.baseMult, multFields.baseMult)
      const samePercentage = sameOptionalNumber(existing.damagePercentage, multFields.damagePercentage)
      const sameGrowth = sameOptionalNumber(
        existing.damagePercentageGrowth,
        multFields.damagePercentageGrowth,
      )
      const prior = resolveSkillMultiplierSettings(existing)
      const sameMode = prior.multiplierMode === multFields.multiplierMode
      const sameKey = prior.multiplierTalentLevelKey === multFields.multiplierTalentLevelKey
      if (sameParams && (seg.baseMult === null || (sameMult && samePercentage && sameGrowth && sameMode && sameKey))) {
        skipSame.push({ id: existing.id, name: existing.name, baseMult: existing.baseMult, ...resolvedSegment })
      } else {
        overwrite.push({
          id: existing.id,
          name: existing.name,
          from: existing.baseMult,
          to: multFields.baseMult,
          expect: snapshotSkillMultipliers(existing),
          previousMultiplierMode: prior.multiplierMode,
          previousMultiplierTalentLevelKey: prior.multiplierTalentLevelKey,
          ...resolvedSegment,
          changed: {
            skillParameters: !sameParams,
            baseMult: !sameMult,
            damagePercentage: !samePercentage,
            damagePercentageGrowth: !sameGrowth,
            multiplierMode: !sameMode,
            multiplierTalentLevelKey: !sameKey,
          },
          // 原有招式只更新采集字段，保留人工维护的类型、备注等。
          doc: { ...existing, ...multFields, skillParameters },
        })
      }
    } else {
      const doc = {
        id,
        agentId,
        name: seg.displayName,
        damageType: type === 'direct' ? defaultDirectSkillType(agent.profession) : type,
        skillTypes,
        ...multFields,
        skillParameters,
        settlementMult: 0,
        multSource: 'nanoka',
        creationSource: 'nanoka',
        element: recognition?.element ?? agentElement,
        ownerGroupId: null,
        note: '',
      }
      if (seg.talentKey) doc.radianceTalentKey = seg.talentKey
      create.push(doc)
    }
  }

  if (Object.keys(resolutionMap).length !== resolvedKeys.size) {
    throw new Error('待确认的采集段已变化，请重新预览')
  }

  const unmatchedLocal = []
  for (const skill of agentSkills) {
    if (matchedIds.has(skill.id)) continue
    unmatchedLocal.push({ id: skill.id, name: skill.name, baseMult: skill.baseMult })
  }

  return { create, overwrite, skipSame, existingManual, unmatchedLocal, pending, unavailable, elementReviews }
}
