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
const BASE = new RegExp(`(?<name>${ATTR})(?:的值)?(?:大于等于|大于|超过|高于|超出|多于)(?<value>${NUMBER})(?<unit>点|%)?(?:时|后)?$`)
const STEP = new RegExp(
  `每(?<excess>超过|超出|多拥有|拥有|有|满|提升|增加)?(?<step>${NUMBER}|一)?(?<unit>点|%)?` +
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
  const base = BASE.exec(previous)?.groups
  const prefix = text.slice(0, match.index)
  const before = BEFORE_STEP.exec(prefix)?.groups.name
  if (!name && !before && !(base && step && /超过|超出/.test(excess))) return null
  if ((!unit && !step) || /^(?:层|秒|次|名|个|枚|套)/.test(tail)) return null
  const source = name ?? before ?? base.name
  const interval = panelValue(source, !step || step === '一' ? 1 : step, unit)
  const requiresBase = /超[过出]|多拥有/.test(text.slice(0, text.length - tail.length))
  const sameSource = base && SOURCES[base.name] === SOURCES[source]
  // 「大于 X 时，每 Y」可能是触发条件。只有明确说明超出部分才扣减门槛。
  const threshold = requiresBase && sameSource ? panelValue(source, base.value, base.unit) : null
  const sourceText = [requiresBase && sameSource ? previous : '', text.slice(0, text.length - tail.length)].join('，')
  const percentMismatch = unit === '%' && !/^(?:暴击率|暴击伤害|穿透率)$/.test(source)
  const relative = excess === '提升' || excess === '增加'
  return { source, sourceText, interval, threshold, tail, percentMismatch, relative, missingBase: requiresBase && threshold == null }
}

function readBenefit(text) {
  if (!/(?:提升|提高|增加|无视|转化|换算|转为|转换|[+＋])/.test(text)) return null
  if (/倍率|上限提升|消耗|回复生命|护盾|失衡值|积蓄效率|获取效率|每层|\/\d|最多|至多|最高/.test(text)) return null
  const amounts = [...text.matchAll(GAIN)]
  return amounts.length === 1 ? amounts[0].groups : null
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

/** 相邻的「每…」和增益可分在两句逗号子句中。只消费已配对的片段。 */
export function planScalingClauses(clauses, nextSentence = '') {
  const conversions = new Map()
  const absorbed = new Set()
  const unresolved = new Set()
  const compact = clauses.map((clause) => clause.replace(/\s/g, '').replace(/％/g, '%'))
  for (const [i, text] of compact.entries()) {
    if (absorbed.has(i) || conversions.has(i)) continue
    const previous = compact[i - 1] ?? ''
    const step = readStep(text, previous)
    if (!step) continue
    const index = step.tail ? i : i + 1
    const benefit = step.tail || compact[index]
    if (!benefit) continue
    const target = benefit.replace(INLINE_CAP, '')
    const gain = readBenefit(target)
    if (!gain) {
      // 已发现按步长换算的来源，多个增量或不支持的单位不能退化成无条件固定值。
      if (/提升|提高|增加|无视|转化|转换|转为/.test(target) && /\d/.test(target)) {
        unresolved.add(index)
        if (i !== index) absorbed.add(i)
      }
      continue
    }
    const ratio = precise(Number(gain.value) * 100 / step.interval)
    const following = compact[index + 1] ?? ''
    const inline = benefit.match(INLINE_CAP)?.[0]
    let cap = capFromText(inline ?? following, { target, gain, step, ratio })
    if (cap && !inline) absorbed.add(index + 1)
    // 相邻上限指向另一属性时，它既不能封顶当前转模，也不能作为独立的固定加成。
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
    }
    if (step.threshold != null) absorbed.add(i - 1)
    if (index !== i) absorbed.add(i)
    const { sourceText } = step
    const nonLinear = /取整|向[上下]取|每满|不足.*不计|分段/.test(sourceText + target + following)
    // 同一句内若同时给出状态上限和来源满额点，两个结果必须经固定值核对。
    const maximum = cap?.value != null && !inline
      ? capFromMaximum(compact.slice(index + 2).join('，'), target, step, ratio) : null
    const combined = cap?.combined && /额外/.test(target)
    const total = cap?.total || combined || (maximum?.value != null && maximum.value !== cap.value)
    conversions.set(index, {
      convertFrom: SOURCES[step.source],
      convertInitialBase: step.missingBase ? '无法提取' : step.threshold,
      convertDefaultBase: null,
      convertRatio: !Number.isFinite(ratio) || step.interval <= 0 || nonLinear || step.percentMismatch || step.relative ? '无法提取' : ratio,
      convertCap: total || cap?.uncertain || (inline && !cap) ? '无法提取' : cap?.value ?? null,
      totalCap: total ? cap.value : null,
      maximumGain: maximum?.value ?? null,
      targetText: target,
      unit: gain.unit,
      sourceText,
    })
  }
  return { conversions, absorbed, unresolved }
}
