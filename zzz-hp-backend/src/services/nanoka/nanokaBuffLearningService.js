import { readFile } from 'node:fs/promises'
import { normalizeNewBuffSkillTarget } from '../../shared/skillTargets.js'
import { digest, sourceDocument } from './nanokaBuffSamples.js'
import { FIELDS, RULE_VERSION, buildLearningIndex, readField, reviewBatch, scanSnapshot, suggest, validField } from './nanokaBuffLearning.js'
import { createLearningStore, LearningError } from './nanokaBuffLearningStore.js'

const checked = (condition, message = '请核对学习资料格式') => {
  if (!condition) throw new LearningError(message)
}
const string = (value, size = 180) => typeof value === 'string' && value.trim().length > 0 && value.length <= size
const actions = ['correct', 'miss', 'false', 'special']
const verdicts = ['通过', '缩小范围', '旧标签疑点', '特殊处理', '暂缓']
const isId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{8,96}$/.test(id)

function parseSource(input) {
  const { kind, objectId, name, slot, raw } = input.doc ?? {}
  checked(['agent', 'wengine'].includes(kind) && string(objectId) && string(name) && string(slot) && string(raw, 40000))
  const doc = sourceDocument({ kind, objectId, name, slot, raw })
  const { start, end } = input
  checked(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end <= raw.length && end > start &&
    raw.slice(start, end) === input.fragment, '片段位置与原文不符，请重新选择')
  return doc
}

// 只记录学习需要的可计算字段，排除登录信息、备注、开关和任意扩展对象。
function effectsOf(rows) {
  checked(Array.isArray(rows) && rows.length <= 100 && new Set(rows.map((r) => r?.id)).size === rows.length)
  return rows.map((row) => {
    checked(string(row?.id, 4000))
    const out = { id: row.id }
    for (const field of Object.keys(FIELDS)) {
      const value = readField(row, field)
      if (value == null) continue
      checked(validField(field, value), '字段取值不受支持 ' + FIELDS[field])
      if (field.startsWith('convert.')) (out.convert ??= {})[field.split('.')[1]] = value
      else out[field] = value
    }
    for (const key of ['elementFilter', 'scope', 'teammateProfessions']) {
      const value = row[key]
      if (value == null || (key === 'elementFilter' && value === 'all')) continue
      checked(Array.isArray(value) && value.length <= 24 && value.every((item) => string(item, 48)))
      out[key] = value
    }
    // 缺省输入只保留原值以供回查，不允许当作门槛或参与投票。
    if (out.convert && Number.isFinite(row.convert?.defaultBase)) out.convert.defaultBase = row.convert.defaultBase
    if (row.elementFilter === 'all') out.elementFilter = 'all'
    if (row.skillTargetsPendingReview) out.skillTargetsPendingReview = true
    if (row.conditions?.damageTypes?.length) {
      const types = row.conditions.damageTypes
      checked(Array.isArray(types) && types.length <= 80 && types.every((t) => string(t, 80)))
      out.conditions = { damageTypes: types }
    }
    if (string(row.teamProfession, 40)) {
      out.teamProfession = row.teamProfession
      if (Array.isArray(row.teamProfessionValues) && row.teamProfessionValues.length === 3 &&
        row.teamProfessionValues.every((v) => v === null || Number.isFinite(v))) out.teamProfessionValues = row.teamProfessionValues
    }
    if (string(row.applySituation, 40)) out.applySituation = row.applySituation
    if (string(row.applyProfession, 40)) out.applyProfession = row.applyProfession
    if (Array.isArray(row.skillTargets)) {
      checked(row.skillTargets.length <= 60)
      out.skillTargets = row.skillTargets.map(normalizeNewBuffSkillTarget)
      checked(out.skillTargets.every((t) => t && (t.kind !== 'skill' || string(t.skillId))))
    }
    return out
  })
}

function feedback(input) {
  const doc = parseSource(input)
  const { action, child, focus, fields, reason, activation, start, end, fragment } = input
  checked(actions.includes(action) && string(reason, 500), '请填写本次纠正的依据')
  checked(string(child, 4000) && Array.isArray(fields) && fields.length <= Object.keys(FIELDS).length &&
    new Set(fields).size === fields.length && fields.every((field) => Object.hasOwn(FIELDS, field)))
  checked(action === 'special' || fields.length, '请明确勾选核实字段')
  const before = effectsOf(input.before)
  const after = effectsOf(input.after)
  const original = before.find((r) => r.id === child)
  const corrected = after.find((r) => r.id === focus)
  checked(action === 'miss' || action === 'special' || original, '缺少原预测，请重新选择片段')
  checked(action === 'false' || action === 'special' || corrected, '请关联对应的草稿效果')
  if (action === 'special') checked(!fields.length && (after.length || before.length), '特殊处理只能记录组合效果')
  if (action !== 'special') {
    for (const field of fields) {
      const value = field === 'activation' ? activation : readField(action === 'false' ? original : corrected, field)
      checked(validField(field, value), '请核对 ' + FIELDS[field])
    }
  }
  const { kind, objectId, name, slot, raw } = doc
  return { action, doc: { kind, objectId, name, slot, raw }, start, end, fragment, child,
    focus: corrected?.id, before, after, fields, activation: fields.includes('activation') ? activation : undefined, reason }
}

function validEvent(e) {
  if (!isId(e?.id) || !string(e.model) || !string(e.hash) || !string(e.time) || e.actor !== 'admin') return false
  if (e.action === 'revoke') return isId(e.target)
  if (e.action === 'review') return string(e.target) && string(e.ruleVersion) && verdicts.includes(e.verdict) && string(e.reason, 500)
  feedback(e)
  return true
}

const snapshotUrl = new URL('../../../scripts/data/zzz-hp-calculator-buffs.json', import.meta.url)
async function loadSnapshot() {
  return JSON.parse(await readFile(snapshotUrl, 'utf8'))
}

export function createLearningService({ directory, singleWriter, snapshot = loadSnapshot, beforeReplace } = {}) {
  const store = createLearningStore({ directory, singleWriter, beforeReplace, validate: validEvent })
  let scan
  let cached

  async function catalog() {
    if (!scan) scan = scanSnapshot(await snapshot())
    return scan
  }

  async function read() {
    const state = await store.load()
    const data = await catalog()
    if (cached?.revision !== state.revision) {
      cached = { revision: state.revision, index: buildLearningIndex(data, state.events) }
    }
    const index = cached.index
    const { writable, message, revision, degraded, recovery } = state
    const meta = { writable, message, revision, degraded, recovery, version: index.version, source: data.snapshot,
      groups: data.grouping.groups, ruleVersion: RULE_VERSION, automatic: false, fields: FIELDS }
    return { index, meta }
  }

  async function query(input) {
    const doc = parseSource(input)
    const current = effectsOf(input.before ?? [])
    const { index, meta } = await read()
    // 保留前后条件和原始偏移，只展示被选片段内的字段。
    const scoped = { ...doc, fragments: doc.fragments.filter((part) => part.start >= input.start && part.end <= input.end) }
    const result = suggest(index, scoped, current)
    const within = (s) => s.start >= input.start && s.end <= input.end
    result.differences = result.differences.filter(within)
    result.numbers = result.numbers.filter(within)
    return { ...meta, ...result }
  }

  async function batch() {
    const { index, meta } = await read()
    const active = new Set(index.active.map((e) => e.id))
    const history = index.events.map((e) => ({
      id: e.id, time: e.time, action: e.action, target: e.target, fields: e.fields,
      name: e.doc?.name, slot: e.doc?.slot, fragment: e.fragment, reason: e.reason, verdict: e.verdict,
      active: active.has(e.id), archived: Boolean(e.archived), model: e.model, ruleVersion: e.ruleVersion,
    })).reverse()
    return { ...meta, history, entries: reviewBatch(index) }
  }

  async function change(type, input) {
    checked(isId(input.id) && string(input.revision) && string(input.version), '请求编号或版本缺失')
    const data = await catalog()
    const hash = digest([type, input])
    return store.commit({ id: input.id, revision: input.revision, hash }, (events) => {
      const index = buildLearningIndex(data, events)
      if (index.version !== input.version) throw new LearningError('候选版本已变化，请重新核对', 409)
      const common = { model: index.version, snapshot: data.snapshot, parser: RULE_VERSION }
      if (type === 'review') {
        const item = reviewBatch(index).find((r) => r.key === input.target)
        if (!item || item.version !== input.ruleVersion) throw new LearningError('复核对象已变化', 409)
        checked(verdicts.includes(input.verdict) && string(input.reason, 500), '需要复核结论和依据')
        return { ...common, action: 'review', target: item.key, ruleVersion: item.version,
          verdict: input.verdict, reason: input.reason }
      }
      if (type === 'revoke') {
        checked(index.active.some((e) => e.id === input.target), '证据已撤销或被替换')
        return { ...common, action: 'revoke', target: input.target }
      }
      checked(type === 'feedback')
      const result = feedback(input)
      checked(sourceDocument(result.doc).version === input.sourceVersion, '原文版本变化，请重新核对')
      return { ...common, ...result }
    })
  }
  return { query, batch, change, recover: store.recover, status: async () => (await read()).meta }
}

let instance
export function learningService() {
  return instance ??= createLearningService({
    directory: process.env.NANOKA_BUFF_LEARNING_DIR,
    singleWriter: process.env.NANOKA_BUFF_LEARNING_SINGLE_WRITER === '1' &&
      !process.env.NODE_UNIQUE_ID && !process.env.NODE_APP_INSTANCE &&
      Number(process.env.WEB_CONCURRENCY ?? 1) === 1,
  })
}
