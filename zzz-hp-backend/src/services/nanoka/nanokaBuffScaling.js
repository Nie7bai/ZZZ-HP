/** 用分句下标关联来源、增量、上限，保留原句供人工逐句核对。 */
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
  `每(?<excess>超过|超出|多拥有|拥有|有)?(?<step>${NUMBER}|一)?(?<unit>点|%)?` +
  `(?:超过的|超出的|的)?${PANEL}(?<name>${ATTR})?(?<tail>.*)$`,
)
const GAIN = new RegExp(`(?<value>${NUMBER})(?<unit>%|点)`, 'g')
const MAXIMUM = new RegExp(`(?<name>${ATTR})达到(?<value>${NUMBER})(?<unit>点|%)?(?:时)?，?(?<subject>[^，]*)达到最大值`)

// 能量自动回复在局外面板中以百分数存储，原文 1.2 点对应面板的 120。
function panelValue(name, number, unit) {
  return Number(number) * (SOURCES[name] === 'energyRegen' && unit !== '%' ? 100 : 1)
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
  if (!name && !(base && step && /超过|超出/.test(excess))) return null
  if ((!unit && !step) || /^(?:层|秒|次|名|个|枚|套)/.test(tail)) return null
  const source = name ?? base.name
  if (base && SOURCES[base.name] !== SOURCES[source]) return null
  const interval = panelValue(source, !step || step === '一' ? 1 : step, unit)
  if (!Number.isFinite(interval) || interval <= 0) return null
  const threshold = base ? precise(panelValue(source, base.value, base.unit)) : null
  return { source, interval, threshold, tail }
}

function readBenefit(text) {
  if (!/(?:提升|提高|增加|无视|转化|换算|转为|转换|[+＋])/.test(text)) return null
  if (/倍率|上限提升|消耗|回复生命|护盾|失衡值|积蓄效率|获取效率|每层|\/\d|最多|至多|最高/.test(text)) return null
  const amounts = [...text.matchAll(GAIN)]
  return amounts.length === 1 ? amounts[0].groups : null
}

const CAP = /(?:最多|至多|最高|上限|不超过|总共)[^\d，]{0,15}(\d+(?:\.\d+)?)(点|%)/
const INLINE_CAP = /[（(](?:上限|最高|最多|至多)[^）)]+[）)]$/
const BENEFIT_NAME = /暴击伤害|暴击率|攻击力|防御力|贯穿力|生命值|异常精通|异常掌控|冲击力|伤害|增伤/

function targetName(text) {
  return BENEFIT_NAME.exec(text)?.[0].replace('增伤', '伤害')
}

function capFromText(text, target, gain, step, ratio) {
  const cap = CAP.exec(text)
  if (!cap) return null
  if (text.includes('最多计入') && text.includes(step.source)) {
    return precise((panelValue(step.source, cap[1], cap[2]) - (step.threshold ?? 0)) * ratio / 100)
  }
  const stat = targetName(target)
  const capStat = targetName(text)
  if (capStat && capStat !== stat) return null
  // 「1.5点暴击率（上限60%）」中的点指百分点。攻击力、生命值等仍须匹配单位。
  if (stat === '暴击率' && gain.unit === '点' && cap[2] === '%') return Number(cap[1])
  return cap[2] === gain.unit ? Number(cap[1]) : null
}

/** 仅认紧邻的「同一来源达到 X 时，目标达到最大值」。不跨无关句搜索。 */
function capFromMaximum(text, target, step, ratio) {
  const maximum = MAXIMUM.exec(text)
  if (!maximum || SOURCES[maximum.groups.name] !== SOURCES[step.source]) return null
  const { subject } = maximum.groups
  if (!/该效果|上述增益效果/.test(subject) && (!targetName(target) || targetName(subject) !== targetName(target))) return null
  const end = panelValue(step.source, maximum.groups.value, maximum.groups.unit)
  return end > (step.threshold ?? 0) ? precise((end - (step.threshold ?? 0)) * ratio / 100) : null
}

/**
 * 以每步增量换算现有线性转模。来源和目标可以在同一子句，也可以紧邻。
 * 只有确定了目标才消费前提和上限，防止未识别的条件被吞掉。
 */
export function planScalingClauses(clauses, nextSentence = '') {
  const conversions = new Map()
  const absorbed = new Set()
  const compact = clauses.map((clause) => clause.replace(/\s/g, ''))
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
    if (!gain) continue
    const ratio = precise(Number(gain.value) * 100 / step.interval)
    const following = compact[index + 1] ?? ''
    const inlineCap = benefit.match(INLINE_CAP)?.[0]
    let cap = capFromText(inlineCap ?? following, target, gain, step, ratio)
    if (cap != null && !inlineCap) absorbed.add(index + 1)
    if (cap == null && index === compact.length - 1) {
      cap = capFromMaximum(nextSentence.replace(/\s/g, ''), target, step, ratio)
    }
    if (step.threshold != null) absorbed.add(i - 1)
    if (index !== i) absorbed.add(i)
    conversions.set(index, {
      convertFrom: SOURCES[step.source],
      convertBase: step.threshold,
      convertRatio: ratio,
      convertCap: cap,
      targetText: target,
      unit: gain.unit,
      sourceText: [step.threshold != null ? previous : '', text].join('，'),
    })
  }
  return { conversions, absorbed }
}
