/**
 * 只使用本批招式原文和同一版本的参数。分析用文字与界面/存档原文分开。
 * 伤害段倍率、失衡与资源字段由招式导入器处理，不能当作效果数值。
 */
import { parseCalFormula } from './nanokaSkillMapper.js'
import { baseElement, elementName } from './nanokaSkillElement.js'
import { SKILL_LEVELS } from './nanokaBuffScaling.js'

export const SKILL_SLOT_LABELS = { basic: '普通攻击', dodge: '闪避', special: '特殊技', chain: '连携技', assist: '支援技' }
const statPattern = new RegExp('暴击伤害|暴击率|攻击力|防御力|生命值|穿透率|贯穿力|异常精通|异常掌控|冲击力|能量自动回复|' +
  elementName + '属性伤害|锐化伤害|伤害加成|造成的伤害|增伤', 'g')
const ignored = /倍率|消耗|冷却|间隔|次数|失衡值|回复量|恢复量|持续|减伤|受到的伤害|削韧|积蓄|伤害值/
const tokenPattern = /\{(?:CAL|Skill):[^{}]*\}/g
const skillRef = /^\{Skill:\s*(\d+)\s*,\s*Prop:\s*(\d+)\s*\}([%点]?)$/
const label = value => String(value ?? '').replace(/\s+/g, '').replace(/:/g, '：')
const variant = value => Array.isArray(value) ? [...new Set(value.map(String))].sort().join(',') : String(value ?? '')
const round = n => Number(n.toFixed(8))
const isCap = name => /上限|最高|最大增益/.test(name)

function statName(value) {
  const text = String(value ?? '').replace('生命值上限', '生命值')
  if (ignored.test(text)) return ''
  const matches = text.match(statPattern) ?? []
  if (matches.length !== 1) return ''
  return matches[0].replace(/^(.+)属性伤害$/, (_, element) => baseElement(element) + '属性伤害')
}

// 留下可重新化简的最小输入，不把完整伤害段表或计算过的增益回传给解析器。
export function skillEvidence(entries, entry, clean) {
  const title = label(clean(entry.name))
  const potential = variant(entry.potential)
  const group = title ? entries.filter(row => label(clean(row?.name)) === title && variant(row?.potential) === potential) : [entry]
  const texts = group.filter(row => row?.desc || row?.description)
  const parameters = []
  for (const other of group) {
    if (!Array.isArray(other?.param)) continue
    for (const p of other.param) {
      const name = clean(p?.name)
      if (!statName(name) || (p?.potential?.length && variant(p.potential) !== potential)) continue
      const desc = String(p.desc ?? '').replace(/<[^>]*>|\s+/g, '').replace(/％/g, '%')
      const ref = skillRef.exec(desc)
      const data = ref && p.param?.[ref[1]]
      parameters.push({ name, desc, ...(data ? { main: data.main, growth: data.growth, format: data.format } : {}) })
    }
  }
  if (!texts.length && entry !== group.find(row => row?.param?.length)) return null
  if (texts.length && !texts.includes(entry)) return null
  return { potential, parameters, ...(texts.length > 1 && parameters.length ? { ambiguous: true } : {}),
    ...(!texts.length && parameters.length ? { parameterOnly: true } : {}) }
}

// 占位公式中的冒号、逗号、等级编号不能参与普通分句或增益数值提取。
function maskTemplates(text, clean) {
  const formulas = []
  const masked = clean(String(text ?? '').replace(/\uE000/g, '').replace(tokenPattern, token => {
    formulas.push(token)
    return '\uE000'
  }))
  let cursor = 0
  const rawText = masked.replace(/\uE000/g, () => formulas[cursor++] ?? '')
  cursor = 0
  return { masked, rawText, restore: part => part.replace(/\uE000/g, () => formulas[cursor++] ?? '') }
}

function quantity(p, suffix = '') {
  const desc = String(p.desc ?? '').replace(/\s+/g, '').replace(/％/g, '%')
  const fixed = /^(\d+(?:\.\d+)?)([%点]?)$/.exec(desc)
  const ref = skillRef.exec(desc)
  const cal = /^\{CAL:[^{}]{1,200}\}([%点]?)$/.exec(desc)
  const unit = fixed?.[2] || ref?.[3] || cal?.[1] || p.format || suffix
  if (!['%', '点'].includes(unit) || (suffix && suffix !== unit)) return null
  let initial, growth
  if (fixed) {
    initial = Number(fixed[1])
    growth = 0
  } else if (ref && p.format === '%' && unit === '%' && Number.isFinite(p.main) && Number.isFinite(p.growth)) {
    initial = p.main / 100
    growth = p.growth / 100
  } else if (cal) {
    const formula = parseCalFormula(desc)
    if (!formula || new Set(formula.expression.match(/AvatarSkillLevel\(\d+\)/g)).size > 1) return null
    // CAL 的第二项是显示倍率，同为 % 的招式既有 8,1 也有 0.08,100。
    const format = /^\{CAL:[^,{}]+,(1|100),\d+\}/.exec(desc)
    if (!format || (format[1] === '100' && unit !== '%')) return null
    const atLevel = level => round(formula.evaluate(level) * Number(format[1]))
    initial = atLevel(1)
    if (!Number.isFinite(initial)) return null
    const second = atLevel(2)
    if (!Number.isFinite(second)) return null
    growth = round(second - initial)
    for (let level = 2; level <= 16; level++) {
      const value = atLevel(level)
      if (!Number.isFinite(value) || round(value - initial - growth * (level - 1)) !== 0) return null
    }
  } else return null
  // 现有引擎能准确表达非负固定值 + 等级 × 系数。其他曲线只保留原文。
  const flat = round(initial - growth)
  if (![initial, flat, growth].every(n => Number.isFinite(n) && n >= 0 && n < 1e7) || initial === 0) return null
  return { flat, growth, unit }
}

const stepPattern = /(?<basis>每(?:多拥有|拥有|多出|增加)?(?<interval>\d+(?:\.\d+)?)点(?:生命值|攻击力|防御力|异常精通|冲击力|异常掌控|贯穿力))(?:额外)?(?:获得|增加)(?<value>\uE000|\d+(?:\.\d+)?)?点(?<stat>防御力?|攻击力?|异常精通|异常掌控|贯穿力|冲击力)[，,](?:最高不超过|至多提升|最多提升|上限为)(?<cap>\uE000|\d+(?:\.\d+)?)?点/

function resolvePoint(token, template, rows) {
  if (token && token !== '\uE000') return quantity({ desc: token }, '点')
  if (template?.startsWith('{CAL:')) return quantity({ desc: template }, '点')
  const candidates = template ? rows.filter(p => p.desc?.replace(/\s+/g, '') === template.replace(/\s+/g, '')) : rows
  return candidates.length === 1 ? quantity(candidates[0], '点') : null
}

// 每 N 点来源属性获得 M 点目标属性。收益和上限独立取证，二者都可随技能等级变化。
function resolveStep(text, templates, parameters, category, ambiguous) {
  const match = stepPattern.exec(text)
  if (!match || !Object.hasOwn(SKILL_SLOT_LABELS, category)) return null
  const { basis, interval, value, stat, cap } = match.groups
  if (!(Number(interval) > 0) || (value && cap && !match[0].includes('\uE000'))) return null
  const before = text.slice(0, match.index)
  const after = text.slice(match.index + match[0].length)
  const title = /^(?:防御|攻击)$/.test(stat) ? stat + '力' : stat
  const rows = parameters.filter(p => statName(p.name) === title && !/降低|减少|下降|百分比/.test(p.name))
  const unresolved = { reason: title + '的每档数值和上限无法分别核定，未推算转模' }
  if (ambiguous || /每层|每次|每\d+秒/.test(before) || stepPattern.test(after) ||
      before.includes('\uE000') || after.includes('\uE000')) return unresolved
  const amount = resolvePoint(value, value === '\uE000' ? templates[0] : null, rows.filter(p => !isCap(p.name)))
  const maximum = resolvePoint(cap, cap === '\uE000' ? templates.at(-1) : null, rows.filter(p => isCap(p.name)))
  if (!amount || !maximum) return unresolved
  const first = round(amount.flat + amount.growth)
  const limit = round(maximum.flat + maximum.growth)
  if (first > limit) return unresolved
  const threshold = /(?:大于(?:等于)?|高于|超过)(\d+(?:\.\d+)?)点(?:时|的部分)?[，,]$/.exec(before)
  if (threshold && !/每多|超出|超过.+的部分/.test(before + basis)) return unresolved
  const team = /全队(?:角色|代理人)?(?:获得|获取|的?[^，,]*提升)/.test(before)
  const head = before.replace('期间' + title + '提升，', '')
  const normalized = basis + (team ? '使全队角色' : '') + title + '提升' + first + '点，最多提升' + limit + '点'
  return {
    text: head + normalized + after, threshold: threshold ? Number(threshold[1]) : null,
    ratio: round(first * 100 / Number(interval)), cap: limit,
    ratioLevelSource: SKILL_LEVELS[SKILL_SLOT_LABELS[category]],
    ratioPercentPerLevel: round(amount.growth * 100 / Number(interval)), capPerLevel: maximum.growth,
    note: (amount.growth || maximum.growth ? SKILL_SLOT_LABELS[category] + '等级 1 时' : '招式参数') +
      '每' + interval + '点提供' + first + '点' + title + '，上限' + limit + '点' +
      (amount.growth || maximum.growth ? '。每级分别增加' + amount.growth + '点和' + maximum.growth + '点' : ''),
  }
}

// 比例和点数均随技能等级成长。保留固定、每级加点和面板折算三个独立来源。
// 总上限要逐级扣除点数部分，不能在折算项上再次使用完整上限。
function growingGrant(text, templates, category) {
  if (templates.length !== 2 || !Object.hasOwn(SKILL_SLOT_LABELS, category)) return null
  const level = SKILL_SLOT_LABELS[category]
  const levelIds = new Set(templates.flatMap(t => t.match(/AvatarSkillLevel\(\d+\)/g) ?? []))
  if (levelIds.size > 1 && /(?:等同于|相当于|等于).*?\uE000%.*?[+＋]\uE000点|每.*?\uE000点.*?最多.*?\uE000点/.test(text)) {
    return { reason: '同一转模的两项引用不同的技能等级，未合并' }
  }
  const parts = /^(?<head>.*?[，,])?(?<beneficiary>[^，,\uE000]*?(?:攻击力|防御力|贯穿力|生命值|异常精通|异常掌控))(?:提升|提高|增加)[，,](?:提升|增加|提高)(?:数值|效果|量)?(?:等同于|相当于|等于)(?<owner>[^，,%\uE000]*)\uE000%(?<from>(?:初始|局内|局外)?(?:最大)?(?:攻击力|防御力|生命值|贯穿力|异常精通|异常掌控))[+＋]\uE000点[，,](?:最高不超过|最多提升|至多提升|合计不超过)(?<total>\d+(?:\.\d+)?)点(?<rest>(?:[，,]持续[\d.]+秒)?)$/.exec(text)
  if (parts) {
    const { head = '', beneficiary, owner, from, total, rest } = parts.groups
    const ratio = quantity({ desc: templates[0] }, '%')
    const points = quantity({ desc: templates[1] }, '点')
    const reason = '比例和固定点数共用上限，来源或逐级余量不明确，保留原文'
    if (!ratio || !points || /每层|每次|每\d|护盾|敌方|敌人|目标|其他角色|队友|已损|剩余/.test(head + beneficiary + owner) ||
      Number(total) <= points.flat + points.growth * 16) return { reason }
    const first = round(ratio.flat + ratio.growth)
    const cap = round(Number(total) - points.flat - points.growth)
    const flat = beneficiary + '提升'
    const pieces = []
    if (points.flat) pieces.push(flat + points.flat + '点')
    if (points.growth) pieces.push(flat + points.growth + '点×' + level + '技能等级')
    pieces.push(flat, '提升数值等同于' + owner + first + '%' + from, '最高不超过' + cap + '点')
    return {
      text: head + pieces.join('，') + rest, ratio: first, cap,
      ratioLevelSource: SKILL_LEVELS[level], ratioPercentPerLevel: ratio.growth, capPerLevel: -points.growth,
      linkedParts: pieces.length - 2,
      note: level + '等级 1 时比例为' + first + '%，每级增加' + ratio.growth + '个百分点。总上限' + total +
        '点已扣除固定和逐级加点，请同时核对各项',
    }
  }

  // 已有固定增量 + 每档增量。只有同一状态、同一目标且满额点与两个等级公式都相符才扣除固定项。
  const step = /^(?<state>\[[^\]]+\]状态)(?:下|期间)[，,](?<stat>贯穿力|攻击力|防御力|异常精通|异常掌控)提升(?<fixed>[\d.]+)点[，,](?<owner>[^，,\d]*)每(?:拥有|有)?(?<interval>[\d.]+)点(?<from>(?:初始|局外|局内)?(?:最大)?(?:生命值|攻击力|防御力|贯穿力|异常精通|异常掌控))[，,](?:可|将|会)?使\k<stat>额外提升\uE000点[，,]\k<state>(?:最多|至多)可?提升\uE000点\k<stat>(?<tail>.*?)[，,]当\k<owner>的?\k<from>达到(?<full>[\d.]+)点时[，,]上述增益效果达到最大值$/.exec(text)
  if (!step) return null
  const { state, stat, fixed, interval, from, owner, tail, full } = step.groups
  const amount = quantity({ desc: templates[0] }, '点')
  const maximum = quantity({ desc: templates[1] }, '点')
  const count = Number(full) / Number(interval)
  if (!amount || !maximum || !Number.isInteger(count) || !(count > 0) ||
    /敌人|敌方|其他角色|队友/.test(owner) || /提升|降低|增加|每层|每次/.test(tail) ||
    round(Number(fixed) + count * amount.flat) !== maximum.flat || round(count * amount.growth) !== maximum.growth) {
    return { reason: '状态内的固定值、逐级增量与满额点无法相互验证，保留原文' }
  }
  const first = round(amount.flat + amount.growth)
  const cap = round(count * first)
  return {
    text: state + '下，' + stat + '提升' + fixed + '点，每' + interval + '点' + from + '使' + stat +
      '额外提升' + first + '点，最多提升' + cap + '点' + tail,
    ratio: round(first * 100 / Number(interval)), cap, ratioLevelSource: SKILL_LEVELS[level],
    ratioPercentPerLevel: round(amount.growth * 100 / Number(interval)), capPerLevel: maximum.growth,
    linkedParts: 2,
    note: '固定' + fixed + '点，' + level + '等级 1 时每' + interval + '点' + from + '增加' + first +
      '点，每级增加' + amount.growth + '点。上限已扣除固定项，满额点为' + full + '，请同时核对各项',
  }
}

function fillClause(clause, parameters, category, evidence) {
  const pattern = /^(.*?)(提升|提高|增加)(\uE000|(?:见|详见|根据)?(?:技能|招式)?参数(?:表)?)?([%％点]?)$/
  const match = pattern.exec(clause.trim())
  if (!match || match[1].includes('\uE000')) return clause
  const [, subject, verb, gap, suffix] = match
  const stat = statName(subject)
  if (!stat || /每层|上限|每增加|最高|最多|至多|达到|转化|相当于|等同于|[和与、]|(?:根据|基于|随).+/.test(subject)) return clause
  const template = gap === '\uE000' ? evidence.template : ''
  if (!template && evidence.explained) return clause
  const reference = template && skillRef.exec(template.replace(/\s+/g, ''))
  const candidates = template.startsWith('{CAL:') ? [{ name: stat, desc: template }] : parameters.filter(p => {
    if (statName(p.name) !== stat || isCap(p.name) || /降低|减少|下降/.test(p.name)) return false
    if (!template) return true
    const key = skillRef.exec(String(p.desc).replace(/\s+/g, ''))
    return reference && key && key[1] === reference[1] && key[2] === reference[2]
  })
  if (!template && !candidates.length) return clause
  if (!template && (evidence.ambiguous || evidence.mentions.get(stat) > 1)) {
    evidence.unresolved.push(stat + '在多段文案中出现，不能唯一对应参数')
    return clause
  }
  const p = candidates[0]
  const value = candidates.length === 1 && quantity(p, suffix.replace('％', '%'))
  // 百分比、点数不可跨量纲猜测。技能等级只使用来源招式的大类。
  if (!value || (value.unit === '点' && !/生命值|攻击力|防御力|贯穿力|异常精通|异常掌控|冲击力/.test(stat)) ||
      (value.unit === '%' && /异常精通|贯穿力/.test(stat)) ||
      (value.growth && !Object.hasOwn(SKILL_SLOT_LABELS, category))) {
    evidence.unresolved.push(stat + (candidates.length > 1 ? '有多条同名参数' : '参数、单位或成长公式无法唯一核定'))
    return clause
  }
  const { flat, growth, unit } = value
  const prefix = subject + verb
  const pieces = []
  if (flat) pieces.push(prefix + flat + unit)
  if (growth) pieces.push(prefix + growth + unit + '×' + SKILL_SLOT_LABELS[category] + '技能等级')
  const resolved = pieces.join('，')
  const note = '招式参数「' + p.name + '」' + p.desc + ' → ' + resolved
  for (const piece of pieces) evidence.notes.set(piece, note)
  return resolved
}

export function prepareSkillText(source, clean, split) {
  const raw = source.text ?? source.rawText
  const { masked, rawText, restore } = maskTemplates(raw, clean)
  if (source.skillData?.parameterOnly) {
    const rawText = String(raw ?? '')
    return { rawText, units: [{ originalText: rawText, text: '', clauses: [],
      unresolved: ['只有参数表，没有同名、同潜能版本的招式说明，暂不生成增益'] }] }
  }
  const parameters = Array.isArray(source.skillData?.parameters) ? source.skillData.parameters.filter(p => typeof p?.name === 'string') : []
  if (!masked.includes('\uE000') && !parameters.length && !stepPattern.test(masked)) {
    // 普通文案照常分句。
    return { rawText: masked, units: split(masked) }
  }
  const mentions = new Map()
  for (const value of masked.split(/[，,。；;\n]/)) {
    const stat = statName(value)
    if (stat && /提升|增加|提高/.test(value)) mentions.set(stat, (mentions.get(stat) ?? 0) + 1)
  }
  const originalUnits = split(masked)
  const units = originalUnits.map(unit => {
    const originalText = restore(unit.text)
    const notes = new Map(), unresolved = []
    const templates = originalText.match(tokenPattern) ?? []
    const category = source.skillDesc?.category
    const grant = growingGrant(unit.text, templates, category)
    if (grant?.reason) return { text: '', clauses: [], originalText, unresolved: [grant.reason] }
    if (grant) return { ...split(grant.text)[0], originalText, step: grant }
    const step = resolveStep(unit.text, templates, parameters, category, source.skillData?.ambiguous)
    if (step?.reason) {
      // 脱离上下文的空值不能继续交给数值词典，但保留同一句其余明确增益。
      const rest = unit.text.replace(stepPattern, '').replace(/\uE000[%％点]?/g, '')
      const parsed = split(rest)[0] ?? { text: '', clauses: [] }
      parsed.clauses = parsed.clauses.filter(c => !/^期间.+(?:提升|增加|提高)$/.test(c))
      return { ...parsed, originalText, unresolved: [step.reason] }
    }
    if (step) return { ...split(step.text)[0], originalText, step }
    let cursor = 0
    const text = unit.text.replace(/(?:\[[^\]]*\]|[^，,\[])+/g, (clause, offset) => {
      const template = templates[cursor] ?? ''
      cursor += clause.match(/\uE000/g)?.length ?? 0
      const following = unit.text.slice(offset + clause.length)
      // “攻击力提升，提升数值等同于…”已有原文公式，不能重复填成固定增益。
      const explained = /^[，,](?:该)?(?:提升|增加|提高)(?:数值|效果|量)?(?:为|等同于|相当于)/.test(following)
      // 常量上限也可能以 CAL 表达。只展开有单位且不含等级变量的单个数值。
      if (template.startsWith('{CAL:') && !template.includes('AvatarSkillLevel') &&
        clause.match(/\uE000/g)?.length === 1 && /(?:不超过|最多|最高|至多)|失衡易伤倍率(?:不高于|视为)\uE000%$/.test(clause)) {
        const suffix = /\uE000([%点])/.exec(clause)?.[1]
        const amount = suffix && quantity({ desc: template }, suffix)
        if (amount && !amount.growth) return clause.replace('\uE000', String(amount.flat))
      }
      const result = fillClause(clause, parameters, category, {
        template, notes, unresolved, mentions, explained, ambiguous: source.skillData?.ambiguous,
      })
      return result.replace(/\uE000[%％点]?/g, '')
    })
    const parsed = split(text)[0] ?? { text, clauses: [] }
    return { ...parsed, originalText, notes, unresolved }
  })
  // 公式展开会重新切分单句，段首门槛以原文分号边界为准。
  originalUnits.forEach((unit, i) => {
    if (unit.teamGate) units[i].teamGate = unit.teamGate
  })
  return { rawText, units }
}
