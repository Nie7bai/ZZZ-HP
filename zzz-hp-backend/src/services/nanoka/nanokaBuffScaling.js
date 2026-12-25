import { ELEMENT_CONSTANTS, PROFESSION_ID_LABELS } from './nanokaBasicsMapper.js'

/** 按子句定位来源、每步增量及上限。这里只识别现有连续线性转模可以表达的关系。 */
const SOURCES = {
  暴击率: 'critRate', 暴击伤害: 'critDmg', 异常精通: 'mastery', 异常掌控: 'anomalyControl',
  能量自动回复: 'energyRegen', 能量回复: 'energyRegen', 回能: 'energyRegen',
  穿透率: 'penRate', 贯穿力: 'pierce', 穿透值: 'pierce', 冲击力: 'impact',
  攻击力: 'atk', 生命值: 'hp', 生命上限: 'hp', 防御力: 'def', 等级: 'level',
}
const ATTR = Object.keys(SOURCES).join('|')
const SOURCE_RE = new RegExp(ATTR, 'g')
const NUMBER = String.raw`\d+(?:\.\d+)?`
const PANEL = '(?:初始|最大|局外|局内|最终|面板)*'
const BASE = new RegExp(`(?<name>${ATTR})(?:的值)?(?:大于等于|大于|超过|高于|超出|多于)(?<value>${NUMBER})(?<unit>点|%)?(?<part>的?部分)?(?:时|后)?$`)
const STEP = new RegExp(
  `每(?![一1]?层)(?<excess>超过|超出|多拥有|拥有|有|满|提升|增加)?(?<step>${NUMBER}|一)?(?<unit>点|%)?` +
  `(?:超过的|超出的|的)?${PANEL}(?<name>${ATTR})?(?<tail>.*)$`,
)
const BEFORE_STEP = new RegExp(`(?<name>${ATTR})$`)
const GAIN = new RegExp(`(?<value>${NUMBER})(?<unit>%|点)`, 'g')
const MAXIMUM = new RegExp(`(?<name>${ATTR})达到(?<value>${NUMBER})(?<unit>点|%)?(?:时)?，?(?<subject>[^，]*)达到最大值`)

// 能量自动回复用面板内部单位，原文 1.6 点对应 160，步长 0.1 点对应 10。
function panelValue(name, number, unit) {
  return precise(Number(number) * (SOURCES[name] === 'energyRegen' && unit !== '%' ? 100 : 1))
}

function precise(number) {
  return Number(number.toPrecision(12))
}

export function readScalingSource(text) {
  return SOURCES[text.match(SOURCE_RE)?.at(-1)]
}

function readStep(text, previous) {
  const match = STEP.exec(text)
  if (!match) return null
  const { name, step, unit, tail, excess } = match.groups
  const prefix = text.slice(0, match.index)
  const inlineBase = BASE.exec(prefix)?.groups
  const base = inlineBase ?? BASE.exec(previous)?.groups
  const before = BEFORE_STEP.exec(prefix)?.groups.name
  const requiresBase = Boolean(base?.part) || /超[过出]|多拥有/.test(text.slice(0, text.length - tail.length))
  if (!name && !before && !(base && step && requiresBase)) return null
  if ((!unit && !step) || /^(?:层|秒|次|名|个|枚|套)/.test(tail)) return null
  const source = name ?? before ?? base.name
  const interval = panelValue(source, !step || step === '一' ? 1 : step, unit)
  const sameSource = base && SOURCES[base.name] === SOURCES[source]
  // 「大于 X 时，每 Y」可能是触发条件。只有明确说明超出部分才扣减门槛。
  const threshold = requiresBase && sameSource ? panelValue(source, base.value, base.unit) : null
  const consumePrevious = threshold != null && !inlineBase
  // 条件里明示的面板仍然有效。只有明确写“超过部分”时才把条件数值当作扣减门槛。
  const head = text.slice(0, text.length - tail.length)
  const inheritPanel = sameSource && !inlineBase && !/初始|局外|局内|最终|手动/.test(head)
  const sourceText = [consumePrevious || inheritPanel ? previous : '', head].join('，')
  const percentMismatch = (unit === '%' || (threshold != null && base.unit === '%')) && !RATE_STAT.test(source)
  const relative = excess === '提升' || excess === '增加'
  return { source, sourceText, interval, threshold, tail, consumePrevious, percentMismatch, relative, missingBase: requiresBase && threshold == null }
}

function readBenefit(text) {
  if (!/(?:提升|提高|增加|无视|转化|换算|转为|转换|[+＋])/.test(text)) return null
  if (/倍率|上限提升|消耗|回复生命|护盾|失衡值|积蓄效率|获取效率|每层|\/\d|最多|至多|最高/.test(text)) return null
  const amounts = [...text.matchAll(GAIN)]
  return amounts.length === 1 && !/\d+层/.test(text) ? amounts[0].groups : null
}

const CAP = /(?:最多|至多|最高|上限|不超过|总共|合计)[^\d，]{0,15}(\d+(?:\.\d+)?)(点|%)/
const INLINE_CAP = /[（(](?:上限|最高|最多|至多|不超过|总共|合计)[^）)]+[）)]$/
const BENEFIT_NAME = /暴击伤害|暴击率|穿透率|攻击力|防御力|贯穿力|生命值|异常精通|异常掌控|冲击力|伤害|增伤/g

function targetName(text) {
  // 「受到属性异常伤害的暴击率」的目标是暴击率。
  return text.match(BENEFIT_NAME)?.at(-1)?.replace('增伤', '伤害')
}

function capFromText(text, { target, gain, step, ratio }) {
  const cap = CAP.exec(text)
  if (!cap) return null
  if (text.includes('最多计入') && text.includes(step.source)) {
    const range = panelValue(step.source, cap[1], cap[2]) - (step.threshold ?? 0)
    return range > 0 ? { value: precise(range * ratio / 100) } : { uncertain: true }
  }
  const name = targetName(target)
  if (targetName(text) && targetName(text) !== name) return null
  const percentagePoints = /^(?:暴击率|暴击伤害|穿透率)$/.test(name)
  if (cap[2] !== gain.unit && !percentagePoints) return { uncertain: true }
  // 「至多无视敌人 X 防御力」说的是同一无视效果的合计，另有“额外/通过这种方式”则仅限增量。
  const combined = /无视/.test(target) && /(?:最多|至多|最高)无视/.test(text) && !/额外|通过这种方式/.test(text)
  return { value: Number(cap[1]), total: /总共|合计|总计|总和|初始提升与额外提升/.test(text), combined }
}

/** 只查相邻的同一来源、同一目标的满额点，不跨过其他句子。 */
function capFromMaximum(text, target, step, ratio) {
  const maximum = MAXIMUM.exec(text)
  if (!maximum || SOURCES[maximum.groups.name] !== SOURCES[step.source]) return null
  // 正则能在第二个子句命中。前方只允许说明持续、刷新，绝不能消费另一条增益。
  const prefix = text.slice(0, maximum.index).split('，')
  if (prefix.slice(0, -1).some((clause) => !/^(?:状态|效果)?持续|刷新持续时间/.test(clause))) return null
  if (/提升|增加|伤害|转换|转化/.test(prefix.at(-1))) return null
  const { subject } = maximum.groups
  const name = targetName(subject)
  if (name ? name !== targetName(target) : !/该效果|上述增益效果/.test(subject)) return null
  const end = panelValue(step.source, maximum.groups.value, maximum.groups.unit)
  const range = end - (step.threshold ?? 0)
  return range > 0 ? { value: precise(range * ratio / 100) } : { uncertain: true }
}

// 只拆有明确共同谓语的属性列表。招式列表、元素列表仍是同一项的多个限制。
const PARALLEL_STAT = '异常掌控|异常精通|暴击率|暴击伤害|攻击力|防御力|冲击力|穿透率|贯穿力|最大生命值|生命值|能量自动回复'
const STAT_LIST = new RegExp(
  `^(.*?)(?<!属性异常伤害的)((?:${PARALLEL_STAT})(?:(?:以及|[、和与及])(?:${PARALLEL_STAT}))+)(分别|均|同时)?(额外)?(提升|提高|增加)(.+)$`,
)

export function splitParallelStats(clause) {
  const match = STAT_LIST.exec(clause)
  if (!match) return null
  const [, subject, list, qualifier, extra, action, tail] = match
  const stats = list.split(/以及|[、和与及]/)
  const values = tail.split(/以及|[、和与及/／]/)
  if (values.some((value) => !/^\d+(?:\.\d+)?(?:点|%)?$/.test(value))) return []
  if (values.length !== stats.length && (values.length !== 1 || qualifier === '分别')) return []
  if (values.length === 1 && (/%$/.test(tail) && stats.some((s) => /异常精通|贯穿力/.test(s)) ||
    /点$/.test(tail) && stats.some((s) => /暴击|穿透率/.test(s)))) return []
  const unit = /[点%]$/.exec(tail)?.[0] ?? ''
  return stats.map((stat, i) => {
    const value = values[i] ?? values[0]
    return `${subject}${stat}${extra ?? ''}${action}${value}${/[点%]$/.test(value) ? '' : unit}`
  })
}

// 「等同于面板的 X%」与「每 N 点 +Y」共用折算、封顶和取值层检查。
// 只接受一个明确的来源属性和一个可量化的目标，排除招式倍率、回血、护盾等相似句式。
const RATE_STAT = /^(?:暴击率|暴击伤害|穿透率)$/
const DIRECT_TARGET = /(?:攻击力|防御力|生命值|贯穿力|异常精通|异常掌控|暴击率|暴击伤害|穿透率)$/
const SHARE = new RegExp(
  '^(?<owner>[^%+＋/／，]{0,24}?)(?:' +
  '(?<before>' + NUMBER + ')%' + PANEL + '(?<right>' + ATTR + ')|' +
  PANEL + '(?<left>' + ATTR + ')的?(?<after>' + NUMBER + ')%)' +
  '(?:[+＋](?<fixed>' + NUMBER + ')(?<unit>点|%))?$',
)

function readFraction(text, previous) {
  let target
  let expression
  const pair = /^(?:提升|增加|提高)(?:的)?(?:数值|效果|幅度|量)?(?:等同于|相当于|等于)(.+)$/.exec(text)
    ?? (/提升效果$/.test(previous) ? /^额外(?:提升|增加|提高)(.+%)$/.exec(text) : null)
  if (pair) {
    target = previous.replace(/(?:额外)?(?:提升|增加|提高)(?:效果)?$/, '')
    if (target === previous) return null
    expression = pair[1]
    // 「穿透率随自身穿透率提升」中，“随”后面的是来源描述。
    target = target.replace(/随[^，]*$/, '')
  } else {
    const based = /^(.*?)(?:根据|基于|按照)(.+?%)(?:额外)?(?:提升|增加|提高)(.+)$/.exec(text)
    const grant = /^(.*?)(?:提供|提升|增加|提高)(?:等同于|相当于|等于)?(.+)的([^的]+?)(?:加成|提升|增益)?$/.exec(text)
    const convert = /^(?:将|把)?(.+?%)(?:转化|转换|换算|转)为(.+)$/.exec(text)
    const match = based ?? (convert ? [text, '', convert[1], convert[2]] : grant)
    if (!match) return null
    target = match[1] + match[3]
    expression = match[2]
  }
  if (!DIRECT_TARGET.test(target) || /伤害倍率|护盾|回复生命|造成等同|根据.*根据|每层|取整|[/%／]/.test(target) ||
      (target.match(BENEFIT_NAME)?.length ?? 0) > 1) return null
  const base = BASE.exec(previous)?.groups
  const excess = /^(?:(?:超出|超过)的?部分的?|(?:按|以)?)(\d+(?:\.\d+)?)%$/.exec(expression)
  const fromBase = base && excess && (base.part || /部分/.test(expression))
  const share = SHARE.exec(fromBase ? base.name + excess[1] + '%' : expression)
  if (!share || /敌人|敌方|目标|队友|其他角色|上限|超过|损失|已损|剩余|每|[点层秒]|取整/.test(share.groups.owner) ||
      readScalingSource(share.groups.owner)) return null
  const { before, after, left, right, fixed, unit } = share.groups
  const source = left ?? right
  if (!['atk', 'hp', 'def', 'pierce', 'impact', 'mastery', 'anomalyControl', 'critRate', 'critDmg', 'penRate'].includes(SOURCES[source])) return null
  const output = RATE_STAT.test(targetName(target)) ? '%' : '点'
  if (fixed && unit !== output) return null
  // 来源和结果使用各自的面板单位。攻击力 0.03% → 暴击伤害，3000 点对应 90 个百分点。
  const factor = (output === '%' ? 100 : 1) / (RATE_STAT.test(source) ? 100 : 1)
  return {
    source, sourceText: fromBase ? previous + '，' + expression : expression,
    threshold: fromBase ? panelValue(source, base.value, base.unit) : null, interval: 100,
    percentMismatch: fromBase && base.unit === '%' && !RATE_STAT.test(source),
    tail: target + '提升', gain: { value: precise(Number(before ?? after) * factor), unit: output },
    fixedText: fixed ? target + '提升' + fixed + unit : null,
    consumePrevious: Boolean(pair || fromBase),
  }
}

// 只回指紧邻且带具体数值的固定项，等级上限为“固定项 + 逐级项”的总量。
function readLevel(text, previous, fixed) {
  if (!/^该(?:增益)?效果随[^，]{1,20}等级(?:提高|提升|增加)$/.test(previous) ||
      /技能|招式|核心|影画|精炼/.test(previous)) return null
  const gain = /^每(?:提升|提高|增加)?(?:1|一)?级(?:额外)?(?:提升|增加|提高)(\d+(?:\.\d+)?)(点|%)$/.exec(text)
  if (!gain || !fixed || !readBenefit(fixed) || !targetName(fixed) || !fixed.endsWith(gain[2])) return null
  return {
    source: '等级', sourceText: previous, threshold: null, interval: 1,
    tail: fixed.replace(/\d+(?:\.\d+)?[点%]$/, gain[1] + gain[2]), consumePrevious: true, level: true,
  }
}

// 能明确配对的分档直接生成独立效果。所有数字必须来自当前文本，倍率常量沿用面板映射。
const PERCENT_LIST = /\d+(?:\.\d+)?%(?:[/／、]\d+(?:\.\d+)?%)+/g
const TEAM_COUNT = /^(?:若|当)?(?:队伍中|队伍内|队内)\[?([^\]]{2})\]?(?:角色|代理人)(?:数量|人数)(?:为|是)([123](?:[/／、][123])+)(?:人|名)?时$/
export const SKILL_LEVELS = {
  普通攻击: 'skillLevelBasic', 特殊技: 'skillLevelSpecial', 闪避: 'skillLevelDodge',
  支援技: 'skillLevelAssist', 连携技: 'skillLevelChainUltimate', 终结技: 'skillLevelChainUltimate',
}

// “队伍中存在 1/2 名[职业]角色时，攻击力提升 300/900 点”。按顺序绑定，不取末档。
function fixedTiers(text, previous) {
  const counts = /^(?:当|若)?队伍中(?:存在|有)(其他)?([123](?:[/／、][123])+)(?:名|位)\[([^\]]+)\](?:角色|代理人)时$/.exec(previous)
  if (!counts) return null
  const [, other, list, profession] = counts
  const gain = /^([^%，/／\d]*(?:攻击力|防御力|生命值|暴击率|暴击伤害|穿透率|贯穿力|异常精通|异常掌控|伤害)(?:分别)?(?:提升|提高|增加))((?:\d+(?:\.\d+)?[%点]?[/／、])+\d+(?:\.\d+)?)(点|%)$/.exec(text)
  if (!gain || !Object.values(PROFESSION_ID_LABELS).includes(profession)) return []
  const people = list.split(/[/／、]/).map(Number)
  const values = gain[2].split(/[/／、]/)
  const unit = gain[3]
  if (values.length !== people.length || new Set(people).size !== people.length ||
    values.some(v => /[%点]$/.test(v) && !v.endsWith(unit)) ||
    (unit === '点' && /暴击|穿透率|伤害/.test(gain[1])) ||
    (unit === '%' && /异常精通|异常掌控|贯穿力/.test(gain[1]))) return []
  return values.map((v, i) => ({
    text: gain[1] + v.replace(/[%点]$/, '') + unit,
    tier: { profession, count: people[i], other: Boolean(other) },
  }))
}

function readTieredGrants(text, previous, capText) {
  const counts = TEAM_COUNT.exec(previous)
  const rates = text.match(PERCENT_LIST)
  if (!counts) return null
  if (!rates || !Object.values(PROFESSION_ID_LABELS).includes(counts[1])) return []
  const people = counts[2].split(/[/／、]/).map(Number)
  const fractions = rates[0].split(/[/／、]/)
  if (rates.length !== 1 || people.length !== fractions.length || new Set(people).size !== people.length) return []
  const steps = fractions.map((fraction) => readFraction(text.replace(rates[0], fraction), ''))
  if (steps.some((step) => !step || step.fixedText || !Number.isFinite(step.gain.value))) return []
  if (/上限|不超过|最多|至多|最高/.test(capText) && !CAP.test(capText)) return []
  const cap = CAP.exec(capText)
  if (cap && ((capText.match(GAIN) ?? []).length !== 1 || cap[2] !== steps[0].gain.unit ||
      (targetName(capText) && targetName(capText) !== targetName(steps[0].tail)))) return []
  return steps.map((step, i) => ({
    sourceText: step.sourceText, targetText: step.tail, unit: step.gain.unit,
    convertFrom: SOURCES[step.source], convertRatio: step.gain.value,
    convertInitialBase: null, convertCap: cap ? Number(cap[1]) : null,
    tier: { profession: counts[1], count: people[i] },
  }))
}

// “每 N 点精通，结算原异常的 R%”→ 每 N 点增加 R/100 × 该元素异常倍率 个百分点。
// 原文按什么顺序列元素就按什么顺序配值，同一比例的不同元素可以合成一个过滤器。
function readReleaseTable(clauses, index) {
  const text = clauses[index]
  const absolute = /^倍率为每/.test(text)
  if (!absolute && !/相对(?:于)?原属性异常伤害的比例为每/.test(text)) return null
  const lead = clauses.slice(0, index).join('，')
  if (absolute && !/\[异放\]效果[：:]，?按照固定倍率额外结算一次(?:对应属性的)?属性异常伤害$/.test(lead)) return null
  const rule = /^(?:相对(?:于)?原属性异常伤害的比例|倍率)为每(\d+(?:\.\d+)?)点((?:初始|局内|局外|最终面板)?(异常掌控|异常精通))(.+)$/.exec(text)
  if (!rule || !/触发(?:一次|1次)?\[异放\]/.test(lead) || !(Number(rule[1]) > 0)) return []
  const names = [...lead.matchAll(/(以太|物理|电|火|冰|风)(?:属性)?异常状态/g)].map((m) => m[1])
  const rates = rule[4].split(/[/／、]/)
  // 固定倍率给的是百分点，不再乘以原异常倍率。一个数值对全部明确列举的元素生效。
  const values = absolute && rates.length === 1 ? names.map(() => rates[0]) : rates
  if (!names.length || names.length !== values.length || names.length !== lead.match(/异常状态/g)?.length ||
      new Set(names).size !== names.length ||
      !values.every((v) => /^\d+(?:\.\d+)?%$/.test(v))) return []
  const groups = new Map()
  for (const [i, name] of names.entries()) {
    const base = absolute ? 100 : ELEMENT_CONSTANTS[name]?.attributeAnomalyMult
    if (!(base > 0)) return []
    const ratio = precise(base * parseFloat(values[i]) / Number(rule[1]))
    if (!Number.isFinite(ratio)) return []
    if (!groups.has(ratio)) groups.set(ratio, {
      sourceText: rule[2], targetText: '异放比例提升', unit: '%', releaseElements: [], absolute,
      convertFrom: SOURCES[rule[3]], convertRatio: ratio,
      convertInitialBase: null, convertCap: null,
    })
    groups.get(ratio).releaseElements.push(name)
  }
  return [...groups.values()]
}

// 独立系数与属性加成共用面板单位。仅识别明示的来源和目标，不能从其他招式推断伤害类型。
function readCoefficient(text) {
  const match = /^(?:[^%[\]，]{1,18}的)?\[?异化系数\]?(?:为|等于|等同于)(?:自身|装备者)的?((?:初始|局外|局内|最终面板)?(异常精通|异常掌控|攻击力|生命值|防御力|贯穿力))的?(\d+(?:\.\d+)?)%$/.exec(text)
  if (!match || /敌人|敌方|目标|队友|其他角色/.test(text)) return null
  return {
    source: match[2], sourceText: match[1], threshold: null, interval: 1,
    tail: '异化系数提升', gain: { value: Number(match[3]), unit: '%' },
  }
}

function readSkillLevel(text) {
  const match = /^(.*?(?:提升|提高|增加))(\d+(?:\.\d+)?)(%|点)[*×](普通攻击|特殊技|闪避|支援技|连携技|终结技)(?:的)?技能等级$/.exec(text)
  if (!match || !targetName(match[1]) || /倍率|上限|每层|护盾|回复生命/.test(text)) return null
  return {
    source: '等级', from: SKILL_LEVELS[match[4]], sourceText: match[4] + '技能等级', threshold: null, interval: 1,
    tail: match[1] + match[2] + match[3], gain: { value: Number(match[2]), unit: match[3] },
  }
}

// 后续子句也需要独立的并列证据。仅仅相邻的「暴击率提升1%，暴击伤害提升20%」不足以共享来源。
function readSeries(clauses, index, step) {
  const benefit = step.tail || clauses[index]
  const body = benefit.replace(INLINE_CAP, '')
  const names = splitParallelStats(body)
  // “提升 X，并提升 Y”的不分句写法也要求每半边都有独立属性和增量。
  const parts = body.split(/(?:并且|并|同时|以及|且)(?:使得|使)?/)
  const repeated = !step.gain && parts.length > 1 && parts.every((part) => targetName(part) && readBenefit(part))
  const entries = (names ?? (repeated ? parts : [body])).map((target) => ({
    index, target, gain: step.gain ?? readBenefit(target),
  }))
  if (!entries.length || entries.some((entry) => !entry.gain)) return null
  if (step.gain || step.level || names || repeated || benefit !== body) return entries

  let last = entries[0]
  for (;;) {
    const cap = clauses[last.index + 1] ?? ''
    const afterCap = CAP.test(cap) && !cap.includes('每')
    const next = last.index + (afterCap ? 2 : 1)
    const target = clauses[next] ?? ''
    if (!targetName(target) || /每|当|若|持续|期间|(?<!同)时|后|获得|进入|触发|达到|转化|根据|等同|^(?:此外|另外)/.test(target)) break
    const gain = readBenefit(target)
    if (!gain || splitParallelStats(target)) break
    const a = targetName(last.target)
    const b = targetName(target)
    if (!a || a === b) break
    const following = clauses[next + 1] ?? ''
    const secondCap = CAP.test(following) && !following.includes('每')
    const pairedCaps = secondCap && (afterCap || /分别/.test(following) || (CAP.test(clauses[next + 2] ?? '') &&
      [targetName(following), targetName(clauses[next + 2])].sort().join() === [a, b].sort().join()))
    const sameVerb = /^(?:会)?(?:提升|增加|提高)/.test(last.target) && /^(?:提升|增加|提高)/.test(target)
    const joined = /^(?:并且|并|且|同时|还会|以及)/.test(target)
    if (!pairedCaps && !joined && !sameVerb) break
    last = { index: next, target, gain }
    entries.push(last)
  }
  return entries
}

// 多目标先按明确属性配上限。无属性名时仅接受“分别”列出的等长列表或逐项紧跟的上限。
function assignCaps(entries, clauses, absorbed, source) {
  const first = entries[0]
  const end = entries.at(-1).index
  const parts = []
  for (let i = first.index + 1; i <= end + entries.length; i++) {
    if (entries.some((entry) => entry.index === i)) continue
    const clause = clauses[i] ?? ''
    if (!CAP.test(clause) || clause.includes('每')) break
    absorbed.add(i)
    parts.push({ clause, i })
  }
  const inline = clauses[first.index].match(INLINE_CAP)?.[0]
  if (inline) parts.push({ clause: inline, i: first.index })
  if (parts.length === 1 && parts[0].clause.includes('最多计入') && parts[0].clause.includes(source)) {
    for (const entry of entries) entry.capText = parts[0].clause
    return
  }
  for (const { clause, i } of parts) {
    // “暴击伤害和暴击率最多分别提升20%和10%”对应两个独立的列表。
    const marker = clause.search(/最多|至多|最高|上限|不超过/)
    const labels = marker > 0 ? clause.slice(0, marker).match(BENEFIT_NAME) : null
    const labelled = labels?.length > 1 && /分别/.test(clause)
    const values = (labelled ? clause.slice(marker) : clause).split(/以及|[、和与及/／]/)
    const byOrder = /分别/.test(clause) && values.length === entries.length
    for (const [pos, value] of values.entries()) {
      const part = pos ? '最多提升' + value : value
      const name = labelled ? labels[pos] : targetName(part)
      const matches = name ? entries.filter((e) => targetName(e.target) === name)
        : byOrder ? [entries[pos]]
        : parts.length === entries.length ? entries.filter((e) => e.index + 1 === i) : []
      if ((labelled && (!byOrder || labels.length !== values.length)) || matches.length !== 1 ||
        !CAP.test(part) || matches[0].capText || /合计|总共|总和|总计/.test(clause)) {
        for (const entry of entries) entry.ambiguous = true
        return
      }
      matches[0].capText = part
    }
  }
}

function makeConversion(step, entry, compact, nextSentence, absorbed, unresolved, multiple) {
  const { index, target, gain } = entry
  const ratio = precise(Number(gain.value) * 100 / step.interval)
  const following = compact[index + 1] ?? ''
  const inline = compact[index].match(INLINE_CAP)?.[0]
  const capText = multiple ? entry.capText : inline ?? following
  let cap = capFromText(capText ?? '', { target, gain, step, ratio })
  // 省略“值”的生命上限写法。满额点与显式封顶必须由同一个门槛和步长推出。
  const endpoint = !multiple && !cap && /^当(?:初始|局外|局内)?(?:最大)?(生命值?|攻击力|防御力|异常精通|异常掌控)达到([\d.]+)点?时(?:该)?效果达(?:到)?最大可提升([\d.]+)(%|点)$/.exec(following)
  if (endpoint) {
    const [, name, full, limit, unit] = endpoint
    const expected = precise((Number(full) - (step.threshold ?? 0)) * ratio / 100)
    const consistent = SOURCES[name === '生命' ? '生命值' : name] === SOURCES[step.source] &&
      expected > 0 && unit === gain.unit && expected === Number(limit)
    cap = consistent ? { value: expected } : { uncertain: true }
  }
  let maximum = null
  let grantedToTeam = false
  if (!multiple) {
    const adjacent = nextSentence.replace(/\s/g, '').replace(/％/g, '%')
    const trailingTime = compact.slice(index + 1).every((part) => /^(?:效果)?持续[\d.]+秒$|刷新持续时间/.test(part))
    if (!cap && trailingTime && /^(?:该|此)效果提供的/.test(adjacent) &&
      !/[，,]/.test(adjacent) && targetName(adjacent) === targetName(target)) {
      cap = capFromText(adjacent, { target, gain, step, ratio })
    }
    if (cap && index + 2 === compact.length && /为全队(?:角色|代理人)?提供/.test(adjacent)) {
      const end = capFromMaximum(adjacent, target, step, ratio)
      grantedToTeam = end?.value === cap.value && targetName(target) === targetName(adjacent)
    }
    if (cap && !inline && !trailingTime) absorbed.add(index + 1)
    if (!cap && !inline && CAP.test(following) && !following.includes('每')) unresolved.add(index + 1)
    if (!cap) {
      const rest = index === compact.length - 1
        ? nextSentence.replace(/\s/g, '').replace(/％/g, '%')
        : compact.slice(index + 1, index + 3).join('，')
      cap = capFromMaximum(rest, target, step, ratio)
      if (cap && following) {
        absorbed.add(index + 1)
        if (!following.includes('达到最大值')) absorbed.add(index + 2)
      }
    } else if (cap.value != null && !inline) {
      maximum = capFromMaximum(compact.slice(index + 2).join('，'), target, step, ratio)
    }
  }
  const { sourceText } = step
  const nonLinear = /取整|向[上下]取|每满|不足.*不计|分段/.test(sourceText + target + following)
  const combined = cap?.combined && /额外/.test(target)
  const total = cap?.value != null && (cap.total || combined || step.fixedText || step.level ||
    (maximum?.value != null && maximum.value !== cap.value))
  const invalid = entry.ambiguous || cap?.uncertain || ((inline || entry.capText) && !cap)
  // 当前词表只支持百分比冲击力，点数不能套用百分比。
  const unsupported = (targetName(target) === '冲击力' && gain.unit === '点') ||
    (/^(?:异常掌控|异常精通|贯穿力)$/.test(targetName(target)) && gain.unit === '%')
  return {
    convertFrom: step.from ?? SOURCES[step.source],
    convertInitialBase: step.missingBase ? '无法提取' : step.threshold,
    convertRatio: !Number.isFinite(ratio) || step.interval <= 0 || nonLinear || step.percentMismatch ||
      step.relative || unsupported ? '无法提取' : ratio,
    convertCap: total || invalid ? '无法提取' : cap?.value ?? null,
    totalCap: total && !invalid ? cap.value : null,
    maximumGain: maximum?.value ?? null,
    targetText: target,
    ...(grantedToTeam ? { grantedToTeam } : {}),
    ...(entry.holder ? { holder: entry.holder } : {}),
    ...(step.namedMultiplier ? { namedMultiplier: step.namedMultiplier } : {}),
    unit: gain.unit,
    sourceText,
  }
}

// “每 N 点…，非[职业]角色…时，…；[职业]角色…时，…”。
// 只有互补职业、相同触发条件、两边各自给出数值及上限时，后者才能省略来源和步长。
const RECIPIENT = /^(非?)\[([^\]]+)\](?:角色|代理人)(造成[^，\d]+伤害时)$/
function professionBranch(compact, index, prior) {
  const current = RECIPIENT.exec(compact[index])
  if (!current || !Object.values(PROFESSION_ID_LABELS).includes(current[2])) return null
  const target = compact[index + 1] ?? ''
  const gain = readBenefit(target)
  if (!gain || !targetName(target) || !CAP.test(compact[index + 2] ?? '')) return null
  if (!index) {
    const preceding = RECIPIENT.exec(prior.at(-3) ?? '')
    if (!preceding || preceding[1] === current[1] || preceding[2] !== current[2] || preceding[3] !== current[3] ||
      !readBenefit(prior.at(-2)) || !CAP.test(prior.at(-1))) return null
  }
  const header = index ? compact[index - 1] : prior.at(-4) ?? ''
  if (!/为全队(?:角色|代理人)?提供增益效果[：:]/.test(header)) return null
  const step = readStep(header, '')
  if (!step || step.tail || step.missingBase) return null
  return { step, target, gain, profession: current[2], exclude: !!current[1], trigger: current[3] }
}

/** 以原始子句位置为键，保留多目标次序和原文位置，避免改写原文后再猜条件归属。 */
export function planScalingClauses(clauses, nextSentence = '', priorClauses = []) {
  const conversions = new Map()
  const groups = new Map()
  const absorbed = new Set()
  const unresolved = new Set()
  const compact = clauses.map(clause => clause.replace(/\s/g, '').replace(/％/g, '%')
    .replace(/^(?:超出|超过)(?:的)?部分每([\d.]+)个?百分点/, '每超过$1%')
    .replace(/每(超过|超出)?([\d.]+)个?百分点/, '每$1$2%'))
  for (const [i, text] of compact.entries()) {
    if (absorbed.has(i) || conversions.has(i) || unresolved.has(i)) continue
    if (TEAM_COUNT.test(text)) continue
    const previous = compact[i - 1] ?? ''
    const following = compact[i + 1] ?? ''
    if (/^\[(?:核心被动|额外能力)(?:[：:][^\]]+)?\]/.test(text) && /额外(?:获得|提升|提高|增加).+%/.test(text) &&
        /(?:上限额外|最多提升至)/.test(following)) {
      // 增量与改写后的上限必须回查原效果。不能把二者拆成独立的固定加成。
      unresolved.add(i)
      absorbed.add(i + 1)
      continue
    }
    const branch = professionBranch(compact, i, priorClauses)
    if (branch) {
      const entry = { index: i + 1, target: branch.target, gain: branch.gain }
      const scale = makeConversion(branch.step, entry, compact, nextSentence, absorbed, unresolved, false)
      scale.grantedToTeam = true
      scale.recipient = { profession: branch.profession, exclude: branch.exclude, trigger: branch.trigger }
      if (!i) scale.continuation = true
      if (i) absorbed.add(i - 1)
      absorbed.add(i)
      conversions.set(i + 1, scale)
      groups.set(i + 1, [{ text: branch.target, scale }])
      continue
    }
    const fixed = fixedTiers(text, previous)
    if (fixed) {
      absorbed.add(i - 1)
      if (fixed.length) groups.set(i, fixed)
      else unresolved.add(i)
      continue
    }
    const tiers = readTieredGrants(text, previous, following)
    const split = tiers ?? readReleaseTable(compact, i)
    if (split) {
      if (tiers) absorbed.add(i - 1)
      if (tiers && /上限|不超过|最多|至多|最高/.test(following)) absorbed.add(i + 1)
      if (split.length) {
        conversions.set(i, split[0])
        groups.set(i, split.map((scale) => ({ text: scale.targetText, scale })))
      } else {
        unresolved.add(i)
      }
      continue
    }
    const step = readStep(text, previous) ?? readFraction(text, previous) ?? readLevel(text, previous, compact[i - 2]) ??
      readSkillLevel(text) ?? readCoefficient(text)
    if (!step) {
      if (/(?:提升|增加|提高).+[*×].*等级|(?:提升|提高|增加)至原本的/.test(text)) {
        unresolved.add(i)
        continue
      }
      // 分档、已损生命/敌方面板等不属于单一连续输入。不能把最后一档或所用比例当成固定增益。
      if (/(?:根据|基于|按照|等同于|相当于).+%/.test(text) &&
        /提升|提高|增加|加成/.test(text) && /[/／]|已损|损失|剩余|敌人|敌方|其他角色|取整|分段/.test(text) &&
        !/造成.*伤害|护盾|回复生命/.test(text)) {
        unresolved.add(i)
        if (CAP.test(compact[i + 1] ?? '')) unresolved.add(i + 1)
      }
      continue
    }
    if (step.consumePrevious && (absorbed.has(i - 1) || conversions.has(i - 1))) continue
    const index = step.tail ? i : i + 1
    const benefit = step.tail || compact[index]
    const multiplier = /^(?:会使|使)?\[([^\]]+)\]的倍率(?:额外)?(?:提升|提高|增加)(\d+(?:\.\d+)?)%$/.exec(benefit ?? '')
    if (multiplier) {
      step.namedMultiplier = multiplier[1]
      step.gain = { value: Number(multiplier[2]), unit: '%' }
      step.tail = '直伤比例提升' + multiplier[2] + '%'
    }
    if (!benefit) continue
    let entries = readSeries(compact, index, step)
    // 前一个目标（例如积蓄效率）没有计算字段时，只有明确接续词、同一步长和成对上限才继续。
    if (!entries && /积蓄效率|获取效率/.test(benefit) && CAP.test(compact[index + 1] ?? '') &&
        /^(?:还会|同时|并且)使其/.test(compact[index + 2] ?? '') && CAP.test(compact[index + 3] ?? '')) {
      const holder = /(?:持有|拥有)\[([^\]]+)\](?:效果|状态)的(?:角色|代理人)/.exec(benefit)?.[1]
      entries = readSeries(compact, index + 2, { ...step, tail: '' })
      if (holder && entries) for (const entry of entries) entry.holder = holder
      unresolved.add(index)
      unresolved.add(index + 1)
    }
    if (!entries) {
      if (/提升|提高|增加|无视|转化|转换|转为/.test(benefit) && /\d/.test(benefit)) {
        unresolved.add(index)
        if (CAP.test(compact[index + 1] ?? '') && !compact[index + 1].includes('每')) unresolved.add(index + 1)
        if (i !== index) absorbed.add(i)
      }
      continue
    }
    if (step.consumePrevious) absorbed.add(i - 1)
    if (index !== i) absorbed.add(i)
    const multiple = entries.length > 1
    if (multiple) assignCaps(entries, compact, absorbed, step.source)
    for (const entry of entries) {
      const scale = makeConversion(step, entry, compact, nextSentence, absorbed, unresolved, multiple)
      if (entry.index !== index) scale.continuation = true
      if (step.level) scale.level = true
      if (!conversions.has(entry.index)) conversions.set(entry.index, scale)
      if (!groups.has(entry.index)) groups.set(entry.index, [])
      const group = groups.get(entry.index)
      if (step.fixedText) group.push({ text: step.fixedText, scale: null })
      group.push({ text: entry.target, scale })
    }
  }
  return { conversions, groups, absorbed, unresolved }
}
