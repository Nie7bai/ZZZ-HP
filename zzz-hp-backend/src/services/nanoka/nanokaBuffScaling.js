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
  const sourceText = [consumePrevious ? previous : '', text.slice(0, text.length - tail.length)].join('，')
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
  if (pair) {
    target = previous.replace(/(?:额外)?(?:提升|增加|提高)$/, '')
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
  let maximum = null
  if (!multiple) {
    if (cap && !inline) absorbed.add(index + 1)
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
    convertFrom: SOURCES[step.source],
    convertInitialBase: step.missingBase ? '无法提取' : step.threshold,
    convertDefaultBase: null,
    convertRatio: !Number.isFinite(ratio) || step.interval <= 0 || nonLinear || step.percentMismatch ||
      step.relative || unsupported ? '无法提取' : ratio,
    convertCap: total || invalid ? '无法提取' : cap?.value ?? null,
    totalCap: total && !invalid ? cap.value : null,
    maximumGain: maximum?.value ?? null,
    targetText: target,
    unit: gain.unit,
    sourceText,
  }
}

/** 以原始子句位置为键，保留多目标次序和原文位置，避免改写原文后再猜条件归属。 */
export function planScalingClauses(clauses, nextSentence = '') {
  const conversions = new Map()
  const groups = new Map()
  const absorbed = new Set()
  const unresolved = new Set()
  const compact = clauses.map((clause) => clause.replace(/\s/g, '').replace(/％/g, '%'))
  for (const [i, text] of compact.entries()) {
    if (absorbed.has(i) || conversions.has(i) || unresolved.has(i)) continue
    const previous = compact[i - 1] ?? ''
    const step = readStep(text, previous) ?? readFraction(text, previous) ?? readLevel(text, previous, compact[i - 2])
    if (!step) {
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
    if (!benefit) continue
    const entries = readSeries(compact, index, step)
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
