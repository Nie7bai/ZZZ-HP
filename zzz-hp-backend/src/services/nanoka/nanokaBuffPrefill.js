import { randomUUID } from 'node:crypto'
import { digest, sourceDocument } from './nanokaBuffSamples.js'
import { LearningError } from './nanokaBuffLearningStore.js'
import { predictMissing, sourceAddress, unrestricted } from './nanokaBuffValidation.js'

function stale(reason, rows) {
  const error = new LearningError(reason + '，请保留手工修改并重新预览', 409)
  error.affected = rows.map((row) => ({ slot: row.slot, key: row.key, fields: ['stat', 'value', 'kind', 'applyTarget'] }))
  throw error
}

const keyOf = (doc) => doc.slot.split('-')[0]
function predict(catalog, doc) {
  const matches = []
  for (const grant of catalog.active.values()) {
    if (grant.slot !== keyOf(doc) || grant.rule.scope[0] !== doc.kind) continue
    const keyword = predictMissing(grant.rule, doc)
    if (keyword) {
      const { epoch, validation, basis, rule } = grant
      matches.push({ slot: doc.slot, keyword, proof: {
        epoch, validation, basis, rule: rule.key, version: rule.version,
        source: doc.version, name: doc.name, terms: [rule.scope[1], keyword.slots.stat],
      } })
    }
  }
  return matches.length === 1 ? matches[0] : undefined
}

export function prefillBatch(catalog, input) {
  const { kind, objectId, name, items } = input
  const string = (s) => typeof s === 'string' && s.length > 0 && s.length <= 180
  if (!['agent', 'wengine'].includes(kind) || !string(objectId) || !string(name) ||
    !Array.isArray(items) || items.length > 100 || new Set(items.map((i) => i?.slot)).size !== items.length) {
    throw new LearningError('预填来源无效或重复')
  }
  const predictions = []
  for (const item of items) {
    if (!string(item?.slot) || !string(item.raw)) continue
    const doc = sourceDocument({ kind, objectId, name, slot: item.slot, raw: item.raw })
    const candidate = predict(catalog, doc)
    if (candidate) predictions.push(candidate)
  }
  return predictions
}

function checkRows(catalog, input) {
  const { kind, id: objectId, rows } = input
  if (!Array.isArray(rows)) throw new LearningError('缺少待复核效果')
  const learned = rows.filter((row) => row?.learning !== undefined)
  if (!learned.length) stale('缺少学习依据', learned)
  for (const row of learned) {
    const { slot, learning, rawText: raw, effect } = row
    if (!learning || typeof learning.name !== 'string' || typeof slot !== 'string' ||
      typeof raw !== 'string' || raw.length > 180) stale('原文或依据缺失', [row])
    const doc = sourceDocument({ kind, objectId, slot, name: learning.name, raw })
    const current = predict(catalog, doc)
    const address = sourceAddress(doc)
    if (!current || digest(learning) !== digest(current.proof)) stale('来源或规则已失效', [row])
    const expected = current.keyword.layerC
    if (!address || row.containerIndex !== address.containerIndex || row.source !== address.source ||
      row.kind && row.kind !== kind || row.skillDesc || !row.block?.id || row.block.note !== raw ||
      rows.filter((item) => item.slot === slot).length !== 1 ||
      rows.some((item) => item !== row && item.effect?.id === effect?.id) ||
      !unrestricted(effect) || !['kind', 'stat', 'applyTarget', 'value'].every((k) => expected[k] === effect[k])) {
      stale('预填字段、作用范围或组合已变化，请先转为手动核对', [row])
    }
  }
  return learned
}

/** 单进程短期凭据。预览不写文件。重启、过期、确认一次后必须重新预览。 */
export function createPreviewGuard() {
  const previews = new Map()
  const usage = []
  const lifetime = 30 * 60 * 1000
  function prune() {
    for (const [id, item] of previews) if (Date.now() >= item.expires) previews.delete(id)
  }
  function impacts(catalog) {
    prune()
    const current = new Set([...catalog.active.values()].map((v) => v.epoch + '/' + v.validation))
    return [...previews.values(), ...usage].flatMap((entry) =>
      entry.sources.map((source) => ({ ...source, time: entry.time, confirmed: !!entry.confirmed,
        invalid: !current.has(source.epoch + '/' + source.validation) })))
  }
  async function apply(catalog, input, run) {
    prune()
    const learned = checkRows(catalog, input)
    const body = digest([input.kind, input.id, input.rows])
    const preview = previews.get(input.learningPreview)
    const dry = input.dryRun === true
    if (!dry && (!preview || preview.body !== body)) stale('预览已过期、已使用或内容不一致', learned)
    let snapshot
    const checkPlan = (local, plan) => {
      if (plan.failed || learned.some((row) => row.learning.name !== local.name ||
        !plan.groups.some((group) => group.ok && group.effects.some((e) =>
          e.id === row.effect.id && e.stat === row.effect.stat && e.applyTarget === row.effect.applyTarget &&
          e.kind === row.effect.kind && e.value === row.effect.value)))) {
        stale('正式预览无法唯一对应学习效果', learned)
      }
      snapshot = digest([local, plan.groups, plan.skills])
      if (!dry) {
        if (snapshot !== preview.snapshot || preview.expires <= Date.now()) stale('本地资料或结算预览已变化', learned)
        previews.delete(input.learningPreview)
      }
    }
    const result = await run(checkPlan)
    if (!snapshot) stale('缺少正式预览核对', learned)
    if (dry) {
      const token = randomUUID()
      if (previews.size >= 200) previews.delete(previews.keys().next().value)
      previews.set(token, { body, snapshot, time: new Date().toISOString(), expires: Date.now() + lifetime,
        sources: learned.map((row) => ({ object: input.kind + '/' + input.id, slot: row.slot,
          epoch: row.learning.epoch, validation: row.learning.validation, stat: row.effect.stat })) })
      return { ...result, learningPreview: token }
    }
    if (!result.writeError) {
      usage.push({ ...preview, time: new Date().toISOString(), confirmed: true })
      if (usage.length > 200) usage.shift()
    }
    return result
  }
  return { apply, impacts }
}
