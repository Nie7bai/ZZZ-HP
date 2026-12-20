import { isDirectSkillType } from '../../shared/skillDefinition.js'
import { skillTypesSatisfy } from '../../shared/skillTargets.js'
import { normalizeSkillName } from './nanokaSkillMapper.js'
import { baseElement, elementName, readMultiplierName } from './nanokaSkillElement.js'

const spentAttack = /^(?:则)?(?:会|将|将会)?消耗(?:全部|所有|[1-9]\d*[点层枚个发])\[([^\]]+)\]$/
const resultingDamage = new RegExp('^造成(?:大量|少量)?' + elementName + '(?:属性)?伤害$')

// 只关联同一招式正文中相邻的「消耗资源 → 造成某元素伤害」。获得资源、资源持有上限均不是证据。
export function consumedVariant(clauses, index, heading) {
  const resource = spentAttack.exec(clauses[index])?.[1]
  if (!resource) return null
  const element = resultingDamage.exec(clauses[index + 1])?.[1]
  const mode = /^\[([^\]]+)\]$/.exec(heading)?.[1]
  return { resource, element: baseElement(element), mode }
}

export function consumedLimits(group, before, context, detectLimits) {
  if (!context?.consumedAttacks || !/^(?:当前|本次)?招式造成的伤害/.test(group)) return null
  const resource = /^消耗\[([^\]]+)\](?:进行)?攻击时$/.exec(before.at(-1))?.[1]
  if (!resource) return null
  const mode = /\[([^\]]+)\]下$/.exec(before.at(-2))?.[1]
  const facts = context.consumedAttacks(resource).filter(s => !mode || s.mode === mode)
  const variants = new Map()
  for (const { title, element } of facts) {
    if (!element || variants.has(title) && variants.get(title) !== element) {
      return { limits: [{ name: resource }], note: '消耗资源后的伤害元素不唯一，需核对招式' }
    }
    variants.set(title, element)
  }
  const limits = Array.from(variants, ([title, variantElement]) =>
    detectLimits('[' + title + ']').filter(s => s.title).map(s => ({ ...s, variantElement }))).flat()
  return limits.length && limits.length === variants.size
    ? { limits, note: '以招式说明中消耗[' + resource + ']后造成的伤害匹配倍率分段，请核对后启用' }
    : { limits: [{ name: resource }], note: '无法确定消耗该资源的受益招式' }
}

// 只在「触发某效果时，当前招式……」中，将泛称缩小到同名的招式系列。命中后持续的增益仍按明示范围。
export function triggeredVariants(limits, event, local) {
  if (!limits.length || limits.some(s => s.title || !s.skillType)) return null
  const groups = limits.map(limit => {
    const title = normalizeSkillName(limit.name + '：' + event)
    return local.filter(s => {
      if (!skillTypesSatisfy(s.skillTypes, limit.skillType)) return false
      const name = normalizeSkillName(s.name)
      return name === title || name.startsWith(title + '·')
    })
  })
  const all = groups.flat()
  if (!all.length) return null
  if (groups.some(g => !g.length) || all.some(s => s.creationSource !== 'nanoka' || !isDirectSkillType(s.damageType)) ||
    new Set(all.map(s => normalizeSkillName(s.name))).size !== all.length) {
    return { limits: [{ name: event }], note: '同名触发招式对应不完整，请核对各段' }
  }
  return { limits: all.map(s => ({ name: s.name, title: s.name, eventType: s.damageType })),
    note: '仅关联触发[' + event + ']的同名招式及分段，请核对后启用' }
}

const numbered = '(?:第?[一二三四五六七八九十\\d]+段)?'
const multiplier = new RegExp('^' + numbered + '(?:伤害倍率\\(' + elementName +
  '(?:属性)?(?:伤害)?\\)|' + elementName + '(?:属性)?(?:单次攻击)?伤害倍率)$')

// null 表示继续用普通整招/段号逻辑。空数组表示有明确限制但无可靠对应，必须待核对。
export function selectVariants(segments, wanted, limit, elements) {
  const parts = segments.map(s => normalizeSkillName(s.name).slice(wanted.length).replace(/^·/, ''))
  if (limit.enhanced) {
    const enhanced = segments.filter((_, i) => /^强化(?:蓄力)?攻击(?:伤害倍率\(协同\))?$/.test(parts[i]))
    if (limit.segment || enhanced.some(s => !isDirectSkillType(s.damageType) || s.creationSource !== 'nanoka') ||
        new Set(enhanced.map(s => normalizeSkillName(s.name))).size !== enhanced.length) return []
    return enhanced
  }
  const labels = parts.map(name => readMultiplierName(name).labels)
  if (!limit.variantElement && !labels.some(types => types.length)) return null
  // 不能拿角色属性去填未标注段，也不能按「开火」「风暴」等名称猜测。
  if (new Set(parts).size !== parts.length || segments.some((s, i) =>
    s.creationSource !== 'nanoka' || !isDirectSkillType(s.damageType) || s.damageType !== segments[0].damageType ||
    !multiplier.test(parts[i]) || labels[i].length !== 1 || (s.element && baseElement(s.element) !== labels[i][0]))) return []
  return segments.filter((_, i) => {
    const [element] = labels[i]
    if (limit.variantElement && element !== limit.variantElement || elements.length && !elements.includes(element)) return false
    if (!limit.segment) return true
    const stage = /^第?([一二三四五六七八九十\d]+段)/.exec(parts[i])?.[1]
    return stage && '第' + stage === limit.segment
  })
}
