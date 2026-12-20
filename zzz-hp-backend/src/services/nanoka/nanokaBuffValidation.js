import { readFileSync } from 'node:fs'
import { digest, sourceDocument, objectKey } from './nanokaBuffSamples.js'
import { observe, RULE_VERSION } from './nanokaBuffLearning.js'
import { simplifyText } from './nanokaBuffExtractor.js'
import { LearningError } from './nanokaBuffLearningStore.js'

// 验证依据与部署的解析、字段和确认逻辑一起冻结。算法变更时旧许可只能查阅。
let version
export function algorithmVersion() {
  return version ??= digest([RULE_VERSION, ...[
    'nanokaBuffExtractor.js', 'nanokaBuffSkillContext.js', 'nanokaBuffDamageContext.js', 'nanokaBuffMechanics.js', 'nanokaBuffEvidence.js', 'nanokaSkillMapper.js', 'nanokaBuffScaling.js', 'nanokaBasicsMapper.js', 'nanokaBuffSamples.js', 'nanokaBuffLearning.js',
    'nanokaBuffValidation.js', 'nanokaBuffPrefill.js', '../nanokaBuffService.js', '../calculatorBuffService.js',
    '../../utils/buffEffectConditions.js', '../../shared/damageZoneFields.js',
  ].map((file) => readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n'))])
}

// 首版预填只能补整句漏提。归纳词义后仍须走正式关键字映射，不能直接把历史值塞给计算器。
const supported = new Map([
  ['critRate', ['暴击率', '%']], ['critDmg', ['暴击伤害', '%']], ['penRate', ['穿透率', '%']],
  ['mastery', ['异常精通', '点']], ['anomalyControl', ['异常掌控', '点']], ['pierce', ['贯穿力', '点']],
])
const fields = ['stat', 'kind', 'applyTarget', 'value']
const isText = (s, size = 160) => typeof s === 'string' && !!s.trim() && s.length <= size
const check = (ok, reason) => { if (!ok) throw new LearningError(reason) }
const families = {
  agent: /^(core|extra|talent-[1-6])$/,
  wengine: /^(fixed|refinement-[1-5])$/,
}
function family(doc) {
  if (!Object.hasOwn(families, doc.kind) || !families[doc.kind].test(doc.slot)) return ''
  return doc.slot.split('-')[0]
}

export function sourceAddress(doc) {
  const group = family(doc)
  if (group === 'fixed') return { source: 'fixed', containerIndex: null }
  if (group === 'refinement') {
    const level = Number(doc.slot.split('-')[1])
    return { source: 'weapons.talents.' + level, containerIndex: level - 1 }
  }
  if (group === 'talent') {
    const rank = Number(doc.slot.split('-')[1])
    return { source: 'talent.' + rank, containerIndex: rank }
  }
  if (group) return { source: 'passive.' + group, containerIndex: 0 }
  return null
}

function supportedRelation(rule) {
  const [kind, , , unit, layout, target, activation, element, scale] = rule.scope
  return rule.field === 'stat' && Object.hasOwn(families, kind) && supported.get(rule.output)?.[1] === unit &&
    layout === 'single' && ['self', 'team'].includes(target) && !activation && !element && !scale
}

export function unrestricted(effect) {
  return effect?.kind === 'fixed' && Number.isFinite(effect.value) && !effect.convert &&
    !effect.stackable && !(effect.maxStacks > 1) && !effect.valuePerStack &&
    (!effect.applySituation || effect.applySituation === 'global') && !effect.applyProfession &&
    !effect.teamProfession && !effect.teamProfessionValues?.some((v) => v != null) &&
    !effect.teammateProfessions?.length && !effect.conditions?.damageTypes?.length &&
    !effect.scope?.some((s) => s !== 'general') && (!effect.elementFilter || effect.elementFilter === 'all' ||
      Array.isArray(effect.elementFilter) && !effect.elementFilter.length) &&
    !effect.skillTargets?.length && !effect.skillTargetsPendingReview
}

function exactPoint(rule, doc) {
  if (!supportedRelation(rule) || !family(doc) || /[\r\n;；!！?？]/.test(doc.raw)) return
  const points = observe(doc)
  if (points.length !== 1 || doc.fragments.length !== 1) return
  const [point] = points
  if (point.issues.length || point.observed.kind !== 'fixed' || point.value <= 0 ||
    JSON.stringify(point.structure) !== JSON.stringify(rule.scope)) return
  // 原句只能包含明确受益者、属性、动作与单个数值。不能把未识别的限制当成无条件。
  const body = doc.raw.normalize('NFKC').replace(/\s/g, '').replace(/。$/, '')
  const subject = point.target === 'self' ? /^(?:自身|装备者)(?:的)?/ : /^全队(?:角色)?(?:的)?/
  const prefix = subject.exec(body)?.[0]
  const head = prefix + point.label + point.structure[2]
  if (!prefix || !body.startsWith(head) || !/^\d+(?:\.\d+)?(?:%|点)$/.test(body.slice(head.length))) return
  if (/招式|技能|层|失衡|强击|伤害倍率|敌人|队友|异常伤害|属性伤害|状态|冷却|上限|触发/.test(point.label)) return
  return point
}

export function basicPrediction(doc) {
  return simplifyText({ text: doc.raw, selfNames: doc.kind === 'wengine' ? ['装备者', doc.name] : [doc.name] })
}

export function predictMissing(rule, doc, base) {
  const point = exactPoint(rule, doc)
  if (!point || (base ?? basicPrediction(doc)).effects.length) return
  const [label, unit] = supported.get(rule.output)
  const text = (point.target === 'self' ? '自身' : '全队角色') + label + '提升' + point.value + unit
  const result = simplifyText({ text })
  const [keyword] = result.effects
  const effect = keyword?.layerC
  if (result.effects.length !== 1 || !keyword.recorded || !keyword.anchors.ok || !keyword.mapping.ok ||
      !unrestricted(effect) || effect.stat !== rule.output || effect.applyTarget !== point.target ||
      effect.value !== point.value || keyword.slots.unit !== unit) return
  return { ...keyword, sentence: doc.raw, unitIndex: 0, origin: 'nanoka:verified:' + doc.slot }
}

function copyKey(doc) {
  return digest(doc.raw.normalize('NFKC').split(doc.name).join('主体').replace(/[\s。；;！!?？]/g, ''))
}

function proofFor(index, rule) {
  const proofs = new Map()
  if (!supportedRelation(rule)) return proofs
  const records = new Map(index.active.map((e) => [e.id, e]))
  for (const sample of rule.support) {
    const event = records.get(sample.feedback)
    if (!event || !fields.every((f) => event.fields.includes(f)) || event.after.length !== 1) continue
    const doc = sourceDocument(event.doc)
    const point = exactPoint(rule, doc)
    const effect = event.after[0]
    if (!point || !unrestricted(effect) || effect.stat !== rule.output || effect.value !== point.value ||
      effect.applyTarget !== point.target || !['miss', 'correct'].includes(event.action)) continue
    const slot = family(doc)
    if (!proofs.has(slot)) proofs.set(slot, new Map())
    proofs.get(slot).set(sample.group, event.id)
  }
  return proofs
}

function signatures(index, rule) {
  // 数值、受益者或类型已有反证时，即使属性词本身一致也不准放行。
  const other = [...index.rules.values()].filter((candidate) =>
    JSON.stringify(candidate.scope) === JSON.stringify(rule.scope) && fields.includes(candidate.field))
  return { blocked: other.some((r) => r.conflicts || (r.review && r.review.verdict !== '通过')),
    dependencies: other.map((r) => [r.key, r.version]).sort(([a], [b]) => a.localeCompare(b)) }
}

function frozen(index, rule, scope, votes, dependencies) {
  return digest([algorithmVersion(), index.scan.snapshot, rule.key, rule.version, scope, votes, dependencies])
}

function sourceIdentities(index, includePrevious) {
  const ids = new Set()
  const copies = new Set()
  const provenance = new Set()
  function add(doc) {
    ids.add(objectKey(doc))
    copies.add(copyKey(doc))
  }
  for (const b of index.scan.blocks) add(b.doc)
  for (const e of index.events) {
    if (e.doc) add(e.doc)
    if (includePrevious && e.action === 'validate') {
      for (const c of e.cases) { add(c.doc); provenance.add(c.origin) }
    }
  }
  return { ids, copies, provenance }
}

function normalizeCases(index, rule, slot, input) {
  check(input.blind === true, '必须使用独立核实、未参与归纳的新资料')
  check(Array.isArray(input.cases) && input.cases.length >= 3 && input.cases.length <= 30, '需要两份独立正例及至少一份反例')
  const { ids, copies, provenance } = sourceIdentities(index, true)
  const cases = input.cases.map((row) => {
    const { objectId, name, raw, slot: source, origin, expected, reason } = row ?? {}
    check([objectId, name, source, origin].every((s) => isText(s) && s === s.trim()) && isText(reason, 500) &&
      isText(raw, 1500), '请提供来源编号、名称、槽位、出处、整段原文及判断依据')
    const doc = { kind: rule.scope[0], objectId, slot: source, name, raw }
    check(family(doc) === slot, '验收样本必须属于本次范围')
    check(!ids.has(objectKey(doc)) && !copies.has(copyKey(doc)) && !provenance.has(origin),
      '验收来源与历史、学习、已看答案或本批其他样本重复')
    ids.add(objectKey(doc))
    copies.add(copyKey(doc))
    provenance.add(origin)
    if (expected === null) {
      check(raw.includes(rule.scope[1]) && /\d/.test(raw), '反例必须包含待验证属性词和易混淆的数值')
    } else {
      check(unrestricted(expected) && supported.has(expected.stat) && expected.value > 0 &&
        expected.unit === supported.get(expected.stat)[1] && ['team', 'self'].includes(expected.applyTarget) &&
        Object.keys(expected).every((key) => [...fields, 'unit'].includes(key)), '正例必须独立标明完整固定效果、单位及对象')
    }
    return { doc, origin, reason, expected }
  })
  check(cases.filter((c) => c.expected).length >= 2 && cases.some((c) => !c.expected), '正例和反例不能相互抵充')
  return cases
}

// 多出来的项不能和同一条标签反复配对。无标签的反例单独看预填是否越界。
const rate = (n, d) => d ? n / d : null
const columns = [...fields, 'unit']
export function scoreFixed(rows) {
  let expected = 0, produced = 0, correct = 0, blocks = 0, exact = 0, pending = 0
  let hits = 0, edits = 0, unlabelled = 0, net = 0
  for (const row of rows) {
    if (!row.expected) { unlabelled++; continue }
    const truth = row.expected
    const actual = row.actual
    const pool = [...actual]
    blocks++
    expected += truth.length
    produced += actual.length
    pending += Number(!!row.pending)
    let matches = 0
    for (const label of truth) {
      const ranked = pool.map((effect, i) => ({
        i, count: columns.filter((f) => effect[f] === label[f]).length,
        complete: unrestricted(effect) && columns.every((f) => effect[f] === label[f]),
      })).sort((a, b) => Number(b.complete) - Number(a.complete) || b.count - a.count)
      const best = ranked[0]
      if (!best) { edits += columns.length; continue }
      hits += best.count
      edits += columns.length - best.count
      pool.splice(best.i, 1)
      if (best.complete) matches++
    }
    correct += matches
    edits += pool.length * columns.length
    const totals = (effects) => {
      const result = new Map()
      for (const e of effects) {
        if (!unrestricted(e)) return
        for (const role of e.applyTarget === 'team' ? ['self', 'other'] : ['self']) {
          const key = [role, e.stat, e.unit].join('/')
          result.set(key, (result.get(key) ?? 0) + e.value)
        }
      }
      return JSON.stringify([...result].filter(([, v]) => v !== 0).sort())
    }
    const same = totals(actual) === totals(truth)
    net += Number(same)
    if (matches === truth.length && actual.length === truth.length && same && !row.pending) exact++
  }
  return { expected, produced, correct, wrong: produced - correct, missing: expected - correct,
    precision: rate(correct, produced), recall: rate(correct, expected), fieldRate: rate(hits, expected * columns.length),
    blocks, exact, blockRate: rate(exact, blocks), net, pending, unlabelled, edits }
}

function risks(rule, first) {
  const { raw } = first.doc
  const body = raw.replace(/[。.\s]+$/, '')
  const probes = {
    目标反转: body.replace(/^(全队角色|全队|装备者|自身)/, rule.scope[5] === 'self' ? '全队' : '自身'),
    仅队友: '仅队友' + body,
    伤害倍率: body + '攻击力的伤害',
    招式限制: '[普通攻击]命中时，' + body,
    失衡阶段: '仅在失衡时，' + body,
    伤害限制: '强击时，' + body,
    层数: body + '，最多叠加3层',
    满层: '叠满后，' + body,
    时间: body + '，持续10秒',
    次数: body + '，最多触发2次',
    转模: '每超过100点攻击力，' + body,
    重复: body + '。' + body,
    单位: body.replace(/[%％点]$/, rule.scope[3] === '%' ? '点' : '%'),
    数值上限: body + '，最多提升40%',
    资源: '每消耗10点能量，' + body,
  }
  return Object.entries(probes).map(([risk, text]) => ({
    risk, passed: text !== body && !predictMissing(rule, sourceDocument({ ...first.doc, raw: text })),
  }))
}

function evaluateCase(rule, sample, roundTrip) {
  const doc = sourceDocument(sample.doc)
  const base = basicPrediction(doc)
  const before = base.effects.filter((e) => e.layerC && e.recorded)
    .map((e) => ({ ...e.layerC, unit: e.slots.unit }))
  const keyword = predictMissing(rule, doc, base)
  const candidate = keyword ? { ...keyword.layerC, unit: keyword.slots.unit } : null
  const after = candidate ? [...before, candidate] : before
  const expected = sample.expected && [sample.expected]
  const baseScore = scoreFixed([{ expected, actual: before }])
  const score = scoreFixed([{ expected, actual: after }])
  const through = !candidate || roundTrip(doc, keyword)
  // 基础解析本来就对、或者根本没触发被测关系，均不能冒充通过的未见正例。
  const passed = expected ? !!candidate && score.exact === 1 && through : !keyword
  const change = !expected ? (passed ? '范围外未变' : '范围外误填')
    : baseScore.exact ? (passed ? '原有正确' : '原有退步')
      : passed ? (before.length ? '纠正旧错' : '补齐漏提') : '仍未通过'
  return { object: objectKey(doc), version: doc.version, expected, before, after,
    candidate, through, passed, change, pending: !!expected && !passed }
}

export function validateCandidate(index, input, roundTrip) {
  const { target, ruleVersion, slot } = input
  const rule = index.rules.get(target)
  check(rule && rule.version === ruleVersion && supportedRelation(rule), '关系版本已变或超出预填范围')
  const { blocked, dependencies } = signatures(index, rule)
  check(!blocked && rule.eligible, '存在反例、字段冲突或暂缓结论')
  const votes = [...(proofFor(index, rule).get(slot)?.values() ?? [])].sort()
  check(votes.length >= 3, '同一来源类型须有三个独立且整条已核实的学习来源')
  const cases = normalizeCases(index, rule, slot, input)
  const results = cases.map((c) => evaluateCase(rule, c, roundTrip))
  const boundary = risks(rule, cases.find((c) => c.expected))
  const before = scoreFixed(results.map((r) => ({ expected: r.expected, actual: r.before })))
  const after = scoreFixed(results.map((r) => ({ expected: r.expected, actual: r.after, pending: r.pending })))
  const changed = []
  // 旧快照仅作回归。未核实的变化不能凭历史记录算成改善。
  for (const block of index.scan.blocks) {
    if (block.doc.kind !== rule.scope[0] || family(block.doc) !== slot) continue
    if (predictMissing(rule, block.doc)) changed.push(block.id)
  }
  // 已揭晓的正反例只能用于回归。在新证据上重试也必须先修正这个范围内的旧错。
  const regressions = []
  for (const prior of index.events) {
    if (prior.action !== 'validate' || prior.target !== target || prior.slot !== slot) continue
    for (const example of prior.cases) {
      const tested = evaluateCase(rule, example, roundTrip)
      if (!tested.passed) regressions.push(tested.object)
    }
  }
  const passed = !regressions.length && results.every((r) => r.passed) && after.correct > before.correct &&
    !after.wrong && !after.missing && boundary.every((r) => r.passed) && !changed.length
  const report = { passed, source: rule.scope[0], kind: 'fixed', before, after, boundary, changed, regressions,
    changes: results.map(({ object, version, change, through, passed, candidate }) =>
      ({ object, version, change, through, passed, candidate: candidate && Object.fromEntries(columns.map((k) => [k, candidate[k]])) })),
    positives: after.blocks, negatives: cases.length - after.blocks, independent: true, syntheticVotes: 0 }
  return { action: 'validate', target, ruleVersion, slot, cases, votes, dependencies, report,
    algorithm: algorithmVersion(), basis: frozen(index, rule, slot, votes, dependencies) }
}

const selectionKey = (e) => e.target + '/' + e.slot
const available = '可启用'
const limited = '超出表达能力'
const conflict = '有冲突'
const missing = '缺少证据'

/** 所有状态由当前证据和版本历史重建。停用、重启和恢复均不会重新授予已失效的许可。 */
export function validationCatalog(index) {
  const selected = new Map()
  const enabledBefore = new Set()
  const checks = []
  for (const event of index.events) {
    if (event.archived) continue
    for (const [key, epoch] of event.invalidates ?? []) {
      const selection = selected.get(key)
      if (selection?.epoch === epoch) selection.suspended = true
    }
    if (event.action === 'validate') checks.push(event)
    if (event.action !== 'release') continue
    if (event.mode === 'close') selected.clear()
    for (const choice of event.choices) {
      const key = selectionKey(choice)
      if (event.mode === 'disable') selected.delete(key)
      else {
        selected.set(key, { validation: choice.validation, epoch: event.id })
        enabledBefore.add(choice.validation)
      }
    }
  }
  const active = new Map()
  const cards = []
  const versions = []
  const seen = checks.length ? sourceIdentities(index, false) : null
  for (const rule of index.rules.values()) {
    if (rule.sources < 2 && !rule.conflicts) continue
    const supportedNow = supportedRelation(rule)
    const { blocked, dependencies } = signatures(index, rule)
    const groups = proofFor(index, rule)
    const prior = checks.filter((e) => e.target === rule.key)
    const scopes = new Set([...groups.keys(), ...prior.map((e) => e.slot)])
    if (!scopes.size) scopes.add('')
    for (const slot of scopes) {
      const votes = [...(groups.get(slot)?.values() ?? [])].sort()
      const key = selectionKey({ target: rule.key, slot })
      const selection = selected.get(key)
      const basis = frozen(index, rule, slot, votes, dependencies)
      let status = blocked ? conflict : !supportedNow ? limited : missing
      const evaluations = prior.filter((e) => e.slot === slot)
      const failed = evaluations.some((e) => e.basis === basis && !e.report.passed)
      if (failed) status = conflict
      const ready = !failed && !blocked && supportedNow && votes.length >= 3
      const history = []
      for (const event of evaluations) {
        const independent = event.cases.every((c) => !seen.ids.has(objectKey(c.doc)) && !seen.copies.has(copyKey(c.doc)))
        const eligible = ready && event.basis === basis && independent && event.report.passed &&
          rule.review?.verdict === '通过'
        const enabled = eligible && !selection?.suspended && selection?.validation === event.id
        if (eligible) status = available
        if (enabled) active.set(key, { rule, slot, epoch: selection.epoch, validation: event.id, basis })
        const record = { id: event.id, target: event.target, slot, eligible, enabled,
          rollback: eligible && !enabled && enabledBefore.has(event.id), stale: event.basis !== basis || !independent,
          report: event.report, time: event.time }
        history.push(record)
        versions.push(record)
      }
      cards.push({ key: rule.key, field: rule.field, version: rule.version, slot, scope: rule.scope,
        sources: rule.sources, verified: votes.length, status, ready, history, approved: rule.review?.verdict === '通过' })
    }
  }
  const suspended = [...selected.entries()].filter(([key]) => !active.has(key)).map(([, item]) => item.validation)
  return { cards, active, versions, suspended }
}

export function releaseChange(index, input) {
  const { mode, ids, reason } = input
  check(['enable', 'disable', 'rollback', 'close'].includes(mode) && isText(reason, 500), '请明确启停动作和依据')
  check(Array.isArray(ids) && ids.length <= 100 && ids.length === new Set(ids).size &&
    (mode === 'close' ? !ids.length : mode === 'rollback' ? ids.length === 1 : ids.length > 0), '请选择有效版本')
  const { versions } = validationCatalog(index)
  const choices = ids.map((id) => {
    const row = versions.find((v) => v.id === id)
    check(row && (mode === 'disable' ? row.enabled : mode === 'rollback' ? row.rollback : row.eligible && !row.enabled),
      '版本已经变化，缺少有效验收、复核结论或回退依据')
    return { target: row.target, slot: row.slot, validation: row.id }
  })
  check(new Set(choices.map(selectionKey)).size === choices.length, '同一范围一次只能选择一个版本')
  return { action: 'release', mode, choices, reason }
}
