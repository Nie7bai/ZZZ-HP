// skill_list 的键是操作条目编号，与倍率参数编号不一一对应。只用同名条目佐证整招属性。
const elements = new Map([
  [200, '物理'], [201, '火'], [202, '冰'], [203, '电'], [204, '风'], [205, '以太'], [300, '流明'],
])
const equivalent = new Map([['烈霜', '冰'], ['燎源', '火'], ['凛刃', '物理'], ['玄墨', '以太']])
const baseElement = value => equivalent.get(value) ?? value
const numbers = '零一二三四五六七八九十'
const ordinal = value => value === '两' ? 2 : /^\d+$/.test(value) ? Number(value) : numbers.indexOf(value)
const stageOf = segment => {
  const match = /^第?([一二三四五六七八九十]|\d+)段伤害倍率$/.exec(segment.paramName)
  return match ? ordinal(match[1]) : 0
}
const damage = '(物理|火|电|冰|风|以太|流明|烈霜|燎源|凛刃|玄墨)(?:属性)?伤害'
const splitPattern = new RegExp(
  '(?:前([一两二三四五六七八九十]|\\d+)|第(一|1))段造成' + damage +
  '[，,](?:后([一两二三四五六七八九十]|\\d+)|((?:第[一二三四五六七八九十])+|第\\d+))段造成' + damage,
)

// 仅接收能完整覆盖连续段号的两段式说明。不同形态、多段合并倍率和缺段都留待核对。
function splitStages(text, segments) {
  const match = splitPattern.exec(text)
  if (!match || new RegExp(damage).test(text.replace(match[0], ''))) return null
  const [, first, one, firstType, last, explicit, lastType] = match
  const count = ordinal(first ?? one)
  const stages = segments.map(stageOf).sort((a, b) => a - b)
  if (count < 1 || count >= stages.length || !stages.every((n, i) => n === i + 1)) return null
  if (last) {
    if (count + ordinal(last) !== stages.length) return null
  } else {
    const tail = explicit.slice(1).split('第').map(ordinal)
    if (count + tail.length !== stages.length || !tail.every((n, i) => n === count + i + 1)) return null
  }
  return segment => baseElement(stageOf(segment) <= count ? firstType : lastType)
}

export function identifySkillElements(detail, segments, agentElement, normalizeName) {
  const groups = new Map()
  const result = new Map()
  for (const segment of segments) {
    if (segment.damageType !== 'direct') continue
    const key = JSON.stringify([segment.category, normalizeName(segment.skillName)])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(segment)
  }
  const list = Object.values(detail?.skill_list ?? {})
  for (const group of groups.values()) {
    const { category, skillName } = group[0]
    const sameTitle = entry => normalizeName(entry?.name) === normalizeName(skillName)
    const descriptions = detail.skill[category].description.filter(sameTitle)
      .map(entry => String(entry.desc ?? '').replace(/<[^>]*>|\s+/g, '')).filter(Boolean)
    const text = [...new Set(descriptions)].join('\n')
    const types = new Set(Array.from(text.matchAll(new RegExp(damage, 'g')), m => baseElement(m[1])))
    if (!types.size) continue
    const split = types.size > 1 && splitStages(text, group)
    const [type] = types
    const indexed = new Set(list.filter(sameTitle).map(entry => elements.get(Number(entry.element_type))).filter(Boolean))
    let reason
    if (!split) {
      if (types.size > 1) reason = '多种伤害属性，无法唯一对应各段'
      else if (indexed.size && (indexed.size > 1 || !indexed.has(type))) reason = '说明与同名技能索引的属性不一致'
      else if (type !== agentElement && (!indexed.size || !new RegExp('造成(?:大量|额外|少量)?' + damage).test(text))) {
        reason = '缺少同名索引或明确的异属性伤害说明'
      }
    }
    for (const segment of group) {
      result.set(segment, {
        element: reason ? agentElement : split ? split(segment) : type,
        reason, described: [...types], indexed: [...indexed],
      })
    }
  }
  return result
}
