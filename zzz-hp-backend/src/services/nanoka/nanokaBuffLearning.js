import { STAT_LABELS, CONVERT_FROM_OPTIONS, CONVERT_PANEL_SOURCE_OPTIONS, STACK_GATE, planStackClauses, readStackInfo } from './nanokaBuffExtractor.js'
import { fields as damageFields } from '../../shared/damageZoneFields.js'
import { planScalingClauses } from './nanokaBuffScaling.js'
import { digest, objectKey, snapshotBlocks, sourceDocument } from './nanokaBuffSamples.js'

export const RULE_VERSION = 'relations-1'
export const FIELDS = {
  stat: '属性', applyTarget: '受益者', kind: '类型', value: '固定值',
  valuePerStack: '每层数值', maxStacks: '最大层数', activation: '触发条件',
  'convert.from': '来源属性', 'convert.panelSource': '取值层', 'convert.initialBase': '折算门槛',
  'convert.ratioPercent': '折算比例', 'convert.cap': '增量上限',
}
const domains = {
  stat: [...Object.keys(STAT_LABELS), ...damageFields.map((f) => f.key)], applyTarget: ['self', 'team', 'teammates', 'single'],
  kind: ['fixed', 'stacked', 'convert'], activation: ['full', 'perStack', 'trigger'],
  'convert.from': CONVERT_FROM_OPTIONS, 'convert.panelSource': CONVERT_PANEL_SOURCE_OPTIONS,
}
export const readField = (effect, field) => field.split('.').reduce((value, key) => value?.[key], effect)
export const validField = (field, value) => Object.hasOwn(FIELDS, field) &&
  (domains[field] ? domains[field].includes(value) : Number.isFinite(value) &&
    (field !== 'maxStacks' || (Number.isInteger(value) && value > 0)))

const uniq = (values) => [...new Set(values)]
const literal = {
  抗性穿透: 'resPen', 降低抗性: 'resPen', 降低防御: 'reduceDefense', 失衡易伤倍率: 'staggerVulnerable',
  暴击率: 'critRate', 暴击伤害: 'critDmg', 异常掌控: 'anomalyControl', 异常精通: 'mastery',
  穿透率: 'penRate', 贯穿力: 'pierce', 无视防御: 'reduceDefense', 冲击力: 'impact',
  伤害: 'dmgBonus', 贯穿伤害: 'pierceDmgBonus', 防御力: 'def', 攻击力: 'atk', 生命值: 'hp',
}
const words = Object.keys(literal).sort((a, b) => b.length - a.length).join('|')
const action = /(?:提升|提高|增加|增长|上升|增强|增幅|加成|获得|强化|增加了|[+＋])(?:了)?(?=\d)/
const attributeList = new RegExp('((?:' + words + ')(?:(?:以及|[、和与及])(?:' + words + '))*)(分别|均|同时)?(?:额外)?$')
const unknownWord = /([一-龥]{2,6}(?:率|伤|强度|效率|能力|精通|增幅|加成|力))$/
const forbidden = /倍率|失衡值|护盾|积蓄|消耗|回复生命|单次伤害|每秒|伤害比例|(?:提升|提高|增加)至|转化为.*伤害倍率/
// 降低敌人的属性和自身无视属性必须分开。只识别明确的百分数表达，不泛化普通倍率。
const resistance = /无视(?:敌人|目标|其)?(\d+(?:\.\d+)?)%的?(全|物理|以太|火|冰|电|风)(?:属性)?(?:伤害)?抗性$/
const defense = /无视(?:敌人|目标|其)?(\d+(?:\.\d+)?)%的?防御力$/
const weakened = /(?:目标|敌人)的?(?:(全|物理|以太|火|冰|电|风)(?:属性)?(?:伤害)?抗性|防御力)(降低|下降)(\d+(?:\.\d+)?)%$/
const full = new RegExp(STACK_GATE.source + '|满层|叠满')
const special = /强击|贯穿伤害|异放|紊乱|异常伤害|耀变|锐化|乱流|烬痕/
const targetOf = (text) => /(?:队伍中|全队)的?其他|仅队友/.test(text) ? 'teammates'
  : /全队|我方所有|所有友方|队伍中所有|队伍全体/.test(text) ? 'team'
    : /自身|自己|装备者|主体/.test(text) ? 'self' : null
const mask = (s, name) => s.split(name).join('主体').replace(/\[[^\]]*\]|「[^」]*」/g, '[变量]')
const pattern = (s, name) => mask(s, name).replace(/\d+(?:\.\d+)?/g, '#')

// 只构造有限的、可复算的关系。来源名、命名招式与状态只参与定位，不能成为模板常量。
export function observe(doc) {
  const output = []
  for (const [fragmentIndex, fragment] of doc.fragments.entries()) {
    const pieces = [...fragment.text.matchAll(/[^，]+/g)]
    const clauses = pieces.map((m) => m[0])
    const { conversions, groups, absorbed, unresolved } = planScalingClauses(
      clauses, doc.fragments[fragmentIndex + 1]?.text, doc.fragments[fragmentIndex - 1]?.text.split('，'),
    )
    const stacks = planStackClauses(clauses, doc.fragments[fragmentIndex - 1]?.text.split('，'),
      doc.fragments[fragmentIndex + 1]?.text.split('，'))
    let trigger = ''
    let pending = ''
    const offset = doc.offsets.indexOf(fragment.start)
    for (const [index, part] of pieces.entries()) {
      const text = part[0]
      if (absorbed.has(index) || unresolved.has(index) || stacks.absorbed.has(index)) continue
      if (/(时|后|期间|状态下|触发)$/.test(text)) {
        trigger = full.test(text) ? 'full' : /发动|释放|命中/.test(text) ? 'trigger' : 'state'
        pending = text
        continue
      }
      // 一段原文对应多条结果时暂不从拆解后的单条反推规则，以免比例、上限或固定值串项。
      if (groups.get(index)?.length > 1) continue
      const scale = conversions.get(index)
      // 这些转换依赖授予关系、角色职业或招式上下文，不能用局部短语当成独立的学习证据。
      if (scale?.holder || scale?.recipient || scale?.releaseElements || scale?.namedMultiplier ||
          scale?.tier || scale?.grantedToTeam || /至原本的|异化系数/.test(text)) continue
      const clause = scale?.targetText ?? text
      const ignore = resistance.exec(clause) ?? defense.exec(clause)
      const debuff = weakened.exec(clause)
      const verb = ignore || debuff ? null : action.exec(clause)
      const effectName = ignore ? (ignore[2] ? '抗性穿透' : '无视防御') : debuff ? (debuff[1] ? '降低抗性' : '降低防御') : ''
      if ((!verb && !effectName) || forbidden.test(clause.replace('失衡易伤倍率', '失衡易伤')) || /(?:最多|至多|上限|最高|每隔|冷却|每\d+秒)/.test(clause)) continue
      const prefix = mask(clause.slice(0, verb?.index ?? ignore?.index ?? debuff.index), doc.name)
      const list = attributeList.exec(prefix)
      const alias = !list && prefix.split(/的|自身|装备者|主体|全队(?:角色)?|友方角色/).at(-1).match(unknownWord)?.[1]
      const labels = effectName ? [effectName] : list ? list[1].split(/以及|[、和与及]/) : alias ? [alias] : []
      if (!labels.length || labels.some((label) => label.includes('变量')) || (!list && !effectName && /职业|阵营|团队|队伍|角色|代理人|主体|友方|队友/.test(alias))) continue
      const tail = ignore ? ignore[1] + '%' : debuff ? debuff[3] + '%' : clause.slice(verb.index + verb[0].length)
      const amounts = tail.split(/以及|[、和与及/／]/)
      if (!amounts.every((v) => /^\d+(?:\.\d+)?(?:点|%)(?:\/秒)?$/.test(v))) continue
      if (amounts.length !== labels.length && (amounts.length !== 1 || list?.[2] === '分别')) continue
      const next = clauses.slice(index + 1, index + 5)
      const tailLimit = next.findIndex((s) => full.test(s) || action.test(s) || /(?:时|后)$/.test(s))
      const shared = trigger === 'trigger' && tailLimit === 0 && action.test(next[0]) &&
        !full.test(next[0]) && readStackInfo(next[1]).maxStacks
      const stack = readStackInfo([text, ...next.slice(0, shared ? 2 : tailLimit < 0 ? next.length : tailLimit)].join('，'))
      const binding = stacks.bindings.get(index)
      if (binding) {
        const limits = new Set([...binding.limits, stack.maxStacks].filter(Boolean))
        stack.mentioned = true
        stack.maxStacks = limits.size === 1 ? [...limits][0] : null
      }
      const activation = trigger === 'full' || full.test(text) ? 'full' : stack.mentioned ? 'perStack' : trigger
      const triggerRole = trigger === 'trigger' ? '招式触发' : ''
      const layout = scale?.continuation ? 'shared-step' : labels.length === 1 ? 'single' : amounts.length === 1 ? 'shared' : 'paired'
      const target = debuff ? null : targetOf(prefix)
      const start = doc.offsets[offset + part.index]
      const end = doc.offsets[offset + part.index + text.length - 1] + 1
      const risks = []
      if (binding && (!stack.maxStacks || binding.cap || binding.grouped || scale)) risks.push('层数、数值上限或叠层转模需核对')
      if (scale && [scale.convertCap, scale.convertInitialBase].includes('无法提取')) risks.push('上限或门槛无法确定')
      if (/该招式|本次招式|当前招式|限定招式|专属/.test(clause)) risks.push('受益招式需核对')
      if (target === 'teammates') risks.push('仅队友与全队补偿')
      if (/强击/.test(pending + clause)) risks.push('强击限定')
      if (special.test(pending + clause) || /\[变量\]/.test(prefix)) risks.push('特殊伤害或招式限制')
      if (!scale && /每(?:满|超过|拥有|\d+点)/.test(text)) risks.push('步长无法确定')
      if (scale && /取整|每满|分段/.test(text)) risks.push('非连续转化')
      for (const [position, label] of labels.entries()) {
        const amount = amounts[position] ?? amounts[0]
        const unit = amount.includes('%') ? '%' : '点'
        const estimated = literal[label]
        const issues = [...risks]
        if (/攻击力|生命值|防御力/.test(label) && unit === '%') issues.push('局内外面板')
        if (scale && !Number.isFinite(scale.convertRatio)) issues.push('步长或折算方式不确定')
        if (label === '失衡易伤倍率' &&
            /未进入失衡|非失衡|全局|常驻|均(?:生效|受到)|都受到|(?:仅|处于|处在)失衡|失衡状态下/.test(fragment.text)) {
          issues.push('失衡生效阶段需核对')
        }
        if (label === '伤害' && (!target || /招式|属性|技能/.test(prefix))) issues.push('伤害范围不明')
        const kind = scale ? 'convert' : activation === 'perStack' ? 'stacked' : 'fixed'
        const cue = debuff ? '敌方属性降低' : target ?? (/友方|同伴|队员|队友/.exec(prefix)?.[0] || '未说明')
        const source = scale ? scale.convertFrom : ''
        const panel = scale && /初始|局外/.test(scale.sourceText) ? 'external'
          : scale && /最终|局内/.test(scale.sourceText) ? 'final' : null
        const observed = { kind, applyTarget: target, activation, maxStacks: stack.maxStacks }
        if (scale) Object.assign(observed, {
          'convert.from': source, 'convert.panelSource': panel, 'convert.initialBase': scale.convertInitialBase,
          'convert.ratioPercent': scale.convertRatio, 'convert.cap': scale.convertCap,
        })
        else observed[kind === 'stacked' ? 'valuePerStack' : 'value'] = parseFloat(amount)
        const element = ignore?.[2] ?? debuff?.[1] ?? /(?:物理|以太|冰|火|电|风)属性/.exec(clause)?.[0] ?? ''
        const step = !scale ? '' : scale.convertInitialBase == null ? '每步' : '超过门槛后每步'
        const structure = [doc.kind, label, verb?.[0] ?? debuff?.[2] ?? '无视', unit, layout, cue, activation,
          element, source, panel, step, list?.[2] ?? '', position, triggerRole]
        output.push({ fragment, start, end, label, estimated, unit, observed, layout, structure,
          text: doc.raw.slice(start, end), issues, value: parseFloat(amount), target, activation,
          explicit: !estimated && Boolean(alias), pattern: pattern(text, doc.name) })
      }
      pending = ''
    }
  }
  return output
}

const evidence = (block, point, effect, status, reason, fields, selected = {}) => ({
  source: block.object, name: block.doc.name, group: block.group, slot: block.doc.slot,
  blockId: block.blockId, version: block.doc.version, start: point?.start, end: point?.end,
  context: point ? block.doc.raw.slice(point.fragment.start, point.fragment.end) : block.doc.raw.slice(0, 320),
  text: point?.text, effectId: effect?.id, status, reason, fields, selected, point,
})

function align(block) {
  const points = observe(block.doc)
  if (!block.effects.length) return [evidence(block, null, null, '未标注', '空块不投票', [])]
  return block.effects.map((effect, index) => {
    const column = block.columns?.[index]
    const value = effect.kind === 'stacked' ? effect.valuePerStack : effect.value
    const hits = points.filter((p) => {
      if (effect.kind === 'convert') return p.observed['convert.from'] === effect.convert?.from &&
        p.observed['convert.ratioPercent'] === effect.convert?.ratioPercent
      return p.value === value && (column?.start == null || (p.start <= column.start && column.start < p.end))
    })
    const precise = hits.filter((p) => p.estimated === effect.stat)
    const point = precise.length === 1 ? precise[0] : hits.length === 1 ? hits[0] : null
    const record = (status, reason, fields = []) => ({
      historical: { stat: effect.stat, kind: effect.kind, value, applyTarget: effect.applyTarget,
        maxStacks: effect.maxStacks, elementFilter: effect.elementFilter },
      ...evidence(block, point, effect, status, reason, fields,
        Object.fromEntries(fields.map((field) => [field, readField(effect, field)]))),
      column, alternatives: hits.map((p) => [p.start, p.end, p.label]),
    })
    if (block.marked || block.higher) return record('未标注', block.marked ? '旧采集结果' : '高精炼只用于列对照')
    if (block.compensation.has(index)) return record('特殊处理', '仅队友与全队补偿')
    if (!block.primary) return record('待核', '原文缺失或使用备注')
    if (column?.reason) return record('待核', column.reason)
    if (!point) return record('待核', hits.length ? '同值多解' : '尚未对齐')
    if (point.issues.length) return record('待核', point.issues.join('、'))
    if (point.estimated && point.estimated !== effect.stat) return record('待核', '属性与历史记录冲突')
    if (effect.kind !== point.observed.kind || (point.target && point.target !== effect.applyTarget)) {
      return record('待核', '类型或受益者冲突')
    }
    const filters = effect.elementFilter
    const matchesFilter = effect.stat === 'resPen' && filters?.length === 1 && filters[0] === point.structure[7]
    if (effect.stat === 'resPen' && !matchesFilter && !['全', ''].includes(point.structure[7])) {
      return record('待核', '抗性属性限制冲突')
    }
    if (effect.skillTargets?.length || effect.applyProfession || effect.teamProfession ||
      effect.teammateProfessions?.length || effect.applySituation && effect.applySituation !== 'global' ||
      Array.isArray(filters) && filters.length && !matchesFilter ||
      effect.conditions?.damageTypes?.length || effect.scope?.some?.((v) => v !== 'general')) {
      return record('待核', '限制条件须逐项核实')
    }
    const fields = Object.keys(point.observed).filter((field) => validField(field, point.observed[field]) &&
      readField(effect, field) === point.observed[field])
    if (validField('stat', effect.stat)) fields.push('stat')
    return record('可对齐', '原文与录入可对齐，未经独立核实', fields)
  })
}

export function scanSnapshot(snapshot) {
  const { blocks, grouping, groups } = snapshotBlocks(snapshot)
  const samples = blocks.flatMap(align)
  return { samples, grouping, groups, blocks, snapshot: digest(snapshot) }
}

// 每次从事件重建有效证据。替换后的旧版本只保留审计用途，撤销新版本不复活旧版本。
export function activeFeedback(events) {
  const active = new Map()
  const versions = new Map()
  for (const e of events) {
    if (e.archived || ['review', 'validate', 'release'].includes(e.action)) continue
    if (e.action === 'revoke') { active.delete(e.target); continue }
    const source = [objectKey(e.doc), e.doc.slot].join('/')
    const version = digest(e.doc.raw)
    if (versions.get(source) !== version) {
      for (const [id, item] of active) if (item.source === source) active.delete(id)
      versions.set(source, version)
    }
    for (const [id, item] of active) {
      if (item.source !== source || item.child !== e.child || item.start !== e.start || item.end !== e.end) continue
      const fields = item.fields.filter((f) => !e.fields.includes(f))
      if (fields.length && ['correct', 'miss'].includes(e.action) && ['correct', 'miss'].includes(item.action)) {
        active.set(id, { ...item, fields })
      } else active.delete(id)
    }
    active.set(e.id, { ...e, source })
  }
  return [...active.values()]
}

function feedbackSample(e, group) {
  const doc = sourceDocument(e.doc)
  const after = e.action === 'false' ? undefined : e.after.find((r) => r.id === e.focus)
  const before = e.before.find((r) => r.id === e.child)
  const selected = Object.fromEntries(e.fields.map((field) => [field,
    field === 'activation' ? e.activation : readField(e.action === 'false' ? before : after, field)]))
  const points = observe(doc).filter((p) => p.start >= e.start && p.end <= e.end)
  const same = points.filter((p) => p.estimated && p.estimated === (after ?? before)?.stat)
  const point = same.length === 1 ? same[0] : points.length === 1 ? points[0] : null
  const effect = after ?? before
  const restricted = effect && (effect.skillTargets?.length || effect.skillTargetsPendingReview ||
    effect.conditions?.damageTypes?.length || effect.teamProfession || effect.applyProfession ||
    effect.teammateProfessions?.length || effect.applySituation && effect.applySituation !== 'global' ||
    Array.isArray(effect.elementFilter) && effect.elementFilter.length &&
      (effect.elementFilter.length !== 1 || effect.elementFilter[0] !== point?.structure[7]))
  const status = e.action === 'special' ? '特殊处理' : restricted || point?.issues.length || !point ? '待核' : '已核实'
  const block = { doc, group, object: objectKey(doc), blockId: e.child }
  const record = evidence(block, point, after ?? before, status, e.reason, e.fields, selected)
  return { ...record, start: e.start, end: e.end, text: doc.raw.slice(e.start, e.end),
    feedback: e.id, related: e.after, negative: e.action === 'false', previous: before, action: e.action }
}

const proof = (s) => ({
  source: s.source, name: s.name, slot: s.slot, group: s.group, version: s.version,
  blockId: s.blockId, start: s.start, end: s.end, status: s.status, reason: s.reason,
  text: s.text, context: s.context, fields: s.fields, selected: s.selected, feedback: s.feedback,
  previous: s.previous, related: s.related, historical: s.historical, action: s.action,
})
const numeric = new Set(['value', 'maxStacks', 'valuePerStack', 'convert.initialBase', 'convert.ratioPercent', 'convert.cap'])
// 门槛及折算比例属于来源属性。只允许目标属性不同，来源、单位、面板层和折算方式均需一致。
function scopeFor(point, field) {
  const scope = [...point.structure]
  if (point.observed.kind === 'convert' && ['convert.initialBase', 'convert.ratioPercent'].includes(field)) {
    scope[1] = '同单位转模'
  }
  return scope
}
const ruleKey = (point, field) => digest([RULE_VERSION, field, scopeFor(point, field)])
const sourceCount = (items) => uniq(items.map((s) => s.group)).length

function proposal(sample, field) {
  const { point, selected } = sample
  if (!point || !validField(field, selected[field])) return null
  if (numeric.has(field)) return selected[field] === point.observed[field] ? '原文取值' : null
  if (field === 'stat' && point.estimated && point.estimated !== selected.stat) return null
  if (field === 'applyTarget' && point.structure[5] === '敌方属性降低' && selected.applyTarget !== 'team') return null
  if (field === 'applyTarget' && (point.target ? point.target !== selected.applyTarget : point.structure[5] === '未说明')) return null
  if (field === 'activation' && point.activation !== selected.activation) return null
  if (field === 'kind' && selected.kind !== point.observed.kind) return null
  if (field.startsWith('convert.') && point.observed[field] !== selected[field]) return null
  return selected[field]
}

function assembleRule(key, field, point, evidence) {
  const opposing = evidence.filter((s) => s.negative || proposal(s, field) == null)
  const support = evidence.filter((s) => !opposing.includes(s))
  const outputs = uniq(support.map((s) => proposal(s, field)))
  const sources = sourceCount(support)
  const conflicts = outputs.length > 1 || opposing.length > 0
  const alternatives = uniq([...outputs, ...opposing.map((s) => s.selected[field])])
  const version = digest([key, evidence.map((s) => [s.source, s.group, s.version, s.feedback, s.selected[field], s.negative])])
  return { key, field, version, sources, verified: sourceCount(support.filter((s) => s.status === '已核实')),
    output: outputs[0], alternatives, conflicts, support, opposing,
    eligible: sources >= 2 && !conflicts, scope: scopeFor(point, field) }
}

const ruleDetails = (rule) => ({
  key: rule.key, field: rule.field, version: rule.version, sources: rule.sources, verified: rule.verified,
  output: rule.output, alternatives: rule.alternatives, conflicts: rule.conflicts, eligible: rule.eligible,
  scope: rule.scope, examples: rule.support.slice(0, 4).map(proof), counterexamples: rule.opposing.slice(0, 4).map(proof),
})

// 只放宽当前数值及专名。按字段与语义约束聚合，数值字段只学取数位置和固定运算。
export function buildLearningIndex(scan, events = []) {
  const active = activeFeedback(events)
  const groups = new Map(scan.groups)
  const copies = new Map()
  for (const block of scan.blocks) {
    if (block.primary) copies.set(digest(mask(normalizeRaw(block.doc.raw), block.doc.name)), block.object)
  }
  const sourceGroup = (key) => groups.get(key) ?? key
  for (const e of active) {
    const object = objectKey(e.doc)
    const normalized = mask(normalizeRaw(e.doc.raw), e.doc.name)
    const copy = digest(normalized)
    if (!copies.has(copy)) copies.set(copy, object)
    const group = sourceGroup(copies.get(copy))
    const old = sourceGroup(object)
    if (group !== old) {
      for (const [key, value] of groups) if (value === old) groups.set(key, group)
      groups.set(old, group)
      groups.set(object, group)
    }
  }
  const feedback = active.map((e) => feedbackSample(e, sourceGroup(objectKey(e.doc))))
  // 同一来源有新版本的明确反馈时，旧稿留作检索，不能在其他关系中继续投票。
  const versions = new Map(feedback.map((s) => [JSON.stringify([s.source, s.slot]), s.version]))
  const samples = [...feedback, ...scan.samples.map((s) => {
    const current = versions.get(JSON.stringify([s.source, s.slot]))
    const retired = current && current !== s.version
    return { ...s, group: sourceGroup(s.source), ...(retired && s.status === '可对齐'
      ? { status: '待核', reason: '旧版原文，仅供对照' } : {}) }
  })]
  const buckets = new Map()
  for (const s of samples) {
    if (!s.point || !['已核实', '可对齐'].includes(s.status)) continue
    for (const field of s.fields) {
      const key = ruleKey(s.point, field)
      if (!buckets.has(key)) buckets.set(key, { point: s.point, field, evidence: [] })
      const evidence = buckets.get(key).evidence
      if (!s.feedback && evidence.some((other) => other.feedback && other.group === s.group)) continue
      evidence.push(s)
    }
  }
  const rules = new Map()
  for (const [key, { field, point, evidence }] of buckets) {
    const rule = assembleRule(key, field, point, evidence)
    rule.review = decisionFor(rule, events)
    if (rule.review && rule.review.verdict !== '通过') rule.eligible = false
    rules.set(key, rule)
  }
  const version = digest([RULE_VERSION, scan.snapshot, active.map((e) => [e.id, e.fields])])
  return { scan, samples, rules, version, active, groups, events, feedback }
}

function decisionFor(item, events) {
  const e = events.findLast((event) => !event.archived && event.action === 'review' && event.target === item.key &&
    event.ruleVersion === item.version)
  if (e) return { verdict: e.verdict, reason: e.reason, time: e.time }
}

function normalizeRaw(text) {
  return text.replace(/[\s，。；;,]/g, '')
}

function matchPoints(doc, index, excluded) {
  const observed = observe(doc)
  const suggestions = []
  for (const point of observed) {
    if (point.issues.length) continue
    for (const field of Object.keys(FIELDS)) {
      const key = ruleKey(point, field)
      const saved = index.rules.get(key)
      if (!saved || (saved.review && !saved.eligible)) continue
      const rule = excluded ? assembleRule(key, field, point,
        [...saved.support, ...saved.opposing].filter((s) => s.group !== excluded)) : saved
      if (rule.sources < 2 && !rule.conflicts) continue
      const proposed = numeric.has(field) ? point.observed[field] : rule.output
      if (!rule.conflicts && !validField(field, proposed)) continue
      suggestions.push({ point, rule, field, proposed })
    }
  }
  return { observed, suggestions }
}

function rankExamples(index, doc, observed, excluded) {
  const tokens = (text) => new Set([...text].slice(1).map((_, i) => text.slice(i, i + 2)))
  const ref = tokens(pattern(doc.fragments.map((f) => f.text).join(''), doc.name))
  const seen = new Set()
  const ranked = []
  for (const s of index.samples) {
    if (s.group === excluded || s.status === '未标注' || !(s.text || s.context)) continue
    const match = observed.some((p) => p.label === s.point?.label && p.unit === s.point?.unit)
    const other = tokens(pattern(normalizeRaw(s.text || s.context), s.name))
    const score = [...other].filter((part) => ref.has(part)).length / Math.max(1, other.size, ref.size)
    if (!match && score < 0.4) continue
    ranked.push({ s, score: score + Number(match) + Number(Boolean(s.feedback)) })
  }
  return ranked.sort((a, b) => b.score - a.score).filter(({ s }) => {
    if (seen.has(s.group)) return false
    seen.add(s.group)
    return true
  }).slice(0, 5).map(({ s }) => proof(s))
}

export function suggest(index, doc, current = [], excluded, withExamples = true) {
  const { observed, suggestions } = matchPoints(doc, index, excluded)
  const differences = []
  for (const { rule, point, proposed, field } of suggestions) {
    const local = current.filter((e) => e.sourceStart == null || e.sourceStart === point.fragment.start)
    const compatible = local.filter((e) => e.stat === point.estimated)
    const inSentence = observed.filter((p) => p.fragment.start === point.fragment.start)
    const sameAttribute = inSentence.filter((p) => p.label === point.label)
    const base = compatible.length === 1 && sameAttribute.length === 1 ? compatible[0]
      : local.length === 1 && inSentence.length === 1 ? local[0] : null
    const ambiguous = !base && (local.length > 0 || current.some((e) => e.sourceStart === -1))
    const old = readField(base, field) ?? null
    differences.push({
      ...ruleDetails(rule), start: point.start, end: point.end, text: point.text,
      old, proposed: rule.conflicts || ambiguous ? null : proposed,
      state: rule.conflicts ? '证据冲突' : ambiguous ? '对应不唯一' : old === proposed ? '与基础解析一致' : '待人工核对',
      target: base?.id, reason: rule.scope[1] === '同单位转模'
        ? '仅复用同一来源属性、取值层与输出单位的门槛和步长算法，当前数值由本段原文重算。'
        : '仅限同来源类型、属性、单位、并列与触发语境。未验证完整作用范围和结算。',
    })
  }
  return { version: index.version, sourceVersion: doc.version, ruleVersion: RULE_VERSION, automatic: false,
    differences, examples: withExamples ? rankExamples(index, doc, observed, excluded) : [],
    warnings: uniq(observed.flatMap((p) => p.issues)), numbers: doc.fragments.flatMap((f) => f.numbers) }
}

export function reviewBatch(index) {
  const entries = []
  for (const rule of index.rules.values()) {
    if (rule.sources < 2 && !rule.conflicts) continue
    const rank = rule.conflicts ? 0 : ['applyTarget', 'stat', 'kind'].includes(rule.field) ? 1 : 2
    entries.push({ ...ruleDetails(rule), rank, reason: rule.conflicts ? '核实证据冲突' : '候选关系待复核',
      impact: FIELDS[rule.field], affected: uniq([...rule.support, ...rule.opposing].map((s) => s.source)).length })
  }
  const issues = index.samples.filter((s) => ['特殊处理', '待核'].includes(s.status))
  for (const [reason, items] of Object.entries(Object.groupBy(issues, (s) => s.reason))) {
    const rank = /补偿|强击|局内外|冲突|倍率|限制/.test(reason) ? 0 : 3
    const key = digest(['issue', reason])
    entries.push({ key, rank, reason, version: digest([key, items.map((s) => [s.version, s.feedback])]),
      affected: uniq(items.map((s) => s.source)).length, sources: sourceCount(items),
      examples: items.slice(0, 5).map(proof), counterexamples: [], eligible: false })
  }
  for (const item of entries) {
    item.review = decisionFor(item, index.events)
  }
  return entries.sort((a, b) => a.rank - b.rank || b.affected - a.affected || a.key.localeCompare(b.key))
}
