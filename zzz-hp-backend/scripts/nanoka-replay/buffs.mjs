import assert from 'node:assert/strict'
import { isDeepStrictEqual as equal } from 'node:util'
import { extractAgentBuffItems, extractWengineBuffItems } from '../../src/services/nanoka/nanokaBuffExtractor.js'

// 以原始文本为准，不能从待检查的解析结果反推期望值。
function sources(detail) {
  const texts = new Map()
  if (detail.talents) {
    for (const [level, talent] of Object.entries(detail.talents)) texts.set(`refinement-${level}`, talent.desc)
  } else {
    const passive = Object.values(detail.passive.level).sort((a, b) => b.level - a.level)[0]
    texts.set('core', passive.desc[0])
    texts.set('extra', passive.desc[1])
    for (const [level, talent] of Object.entries(detail.talent)) texts.set(`talent-${level}`, talent.desc)
    for (const [key, block] of Object.entries(detail.skill)) {
      // 同一招式的倍率表也在 description 数组中，仅带 param、没有文案。
      block.description.forEach((entry, i) => {
        if (entry.desc != null) texts.set(`skill-${key}-${i}`, entry.desc)
      })
    }
  }
  return texts
}

function tokens(text) {
  const values = []
  const template = text.replace(/<\/?color[^>]*>/g, '').replace(/(\d+(?:\.\d+)?)(%|点)/g, (_, value, unit) => {
    values.push({ value: Number(value), unit })
    return '#' + unit
  })
  return { template, values }
}

function signature(effect) {
  const { value, ...slots } = effect.slots
  const layer = effect.layerC
  return { slots, recorded: effect.recorded, blocked: effect.blocked, stat: layer?.stat,
    kind: layer?.kind, targets: layer?.skillTargets, scope: layer?.scope, element: layer?.elementFilter,
    situation: layer?.applySituation, stacks: layer?.maxStacks, convert: layer?.convert }
}

export function checkBuffs(id, base, detail, { verified, review }) {
  const extract = base.talents ? extractWengineBuffItems : extractAgentBuffItems
  const items = data => new Map(extract({ nanokaId: id, detail: data }).items.map(item => [item.slot, item]))
  const original = sources(base), target = sources(detail)
  const previous = items(base), current = items(detail)
  for (const slot of target.keys()) if (!original.has(slot)) review(`${slot} 新增增益原文`)
  for (const slot of current.keys()) if (!previous.has(slot)) review(`${slot} 新增解析条目`)
  for (const [slot, text] of original) {
    const raw = target.get(slot)
    assert.ok(typeof raw === 'string' && raw.trim(), `${slot} 缺少增益原文`)
    const old = previous.get(slot), next = current.get(slot)
    const before = tokens(text), after = tokens(raw)
    if (before.template !== after.template) {
      review(`${slot} 文案或机制改变，提取条数 ${old?.effects.length ?? 0} → ${next?.effects.length ?? 0}`)
      continue
    }
    if (!old && !next) {
      if (text !== raw) review(`${slot} 未提取的文案有变化`)
      continue
    }
    assert.ok(old && next, `${slot} 增益条目与原文不符`)
    assert.deepEqual(next.landing, old.landing, `${slot} 增益落点改变`)
    assert.equal(next.effects.length, old.effects.length, `${slot} 增益提取条数异常`)
    const unknown = new Set(before.values.flatMap((v, i) => v.value === after.values[i].value ? [] : [i]))
    for (const [i, effect] of old.effects.entries()) {
      const actual = next.effects[i]
      const label = `${old.slotLabel} ${effect.slots.stat}`
      const matches = before.values.flatMap(({ value, unit }, j) =>
        value === effect.slots.value && unit === effect.slots.unit ? [j] : [])
      // 只确认能唯一定位、同单位的数值。转模阈值、层数和歧义位置交给人工。
      if (matches.length === 1 && effect.layerC?.value === effect.slots.value) {
        const j = matches[0], value = after.values[j].value
        unknown.delete(j)
        assert.equal(actual.slots.value, value, `${label} 原文 ${value}，提取为 ${actual.slots.value}`)
        verified(label, effect.layerC.value, value, actual.layerC?.value)
      } else if (!unknown.size && actual.layerC?.value !== effect.layerC?.value) {
        assert.fail(`${label} 解析值异常`)
      }
      if (!equal(signature(effect), signature(actual))) {
        if (unknown.size) review(`${label} 需确认转化或作用范围`)
        else assert.fail(`${label} 增益属性或作用范围异常`)
      }
    }
    if (unknown.size) review(`${slot} 存在无法唯一对应的数值变化`)
  }
}
