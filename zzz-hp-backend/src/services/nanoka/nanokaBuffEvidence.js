// 相似案例只给复核者看。属性、数值等字段能否建议，仍由独立的逐字段证据规则判断。
const measures = [
  ['抗性穿透', /无视[^，]*抗性|抗性穿透/], ['降抗', /抗性(?:降低|下降|减少)/],
  ['无视防御', /无视[^，]*防御/], ['减防', /防御力(?:降低|下降|减少)/],
  ['异常精通', /异常精通/], ['异常掌控', /异常掌控/], ['暴击率', /暴击(?:几)?率|必定暴击/],
  ['暴击伤害', /暴击伤害|暴伤/], ['失衡易伤', /失衡易伤/], ['穿透率', /穿透率/],
  ['攻击力', /攻击力/], ['防御力', /防御力/], ['生命值', /生命值/], ['贯穿力', /贯穿力/],
  ['伤害倍率', /伤害倍率|\d+%(?:攻击力|贯穿力)的/], ['增伤', /伤害(?:额外)?(?:提升|提高|增加)|增伤/],
]
const mechanics = [
  ['全队', /全队|队伍中任意/], ['仅队友', /队伍中其他|其他队友/],
  ['持有人', /持有者|持盾人|持盾者/], ['入场者', /(?:下一位|下一个|入场)角色/],
  ['命中触发', /命中[^，；]*(时|后)/], ['指定招式', /\[[^\]]+[：:][^\]]+\]/],
  ['状态生效', /状态下|存在期间|状态期间/], ['状态授予', /(?:获得|进入|施加)\[[^\]]+\]/],
  ['持续', /持续\d/], ['刷新', /刷新|重置/], ['交接', /传递|转移给|转交/],
  ['结束', /失效|结束|移除|消失/], ['消耗', /消耗/], ['剩余时间', /剩余.*秒|剩余时间/],
  ['叠层', /叠加|叠至|每层|每\d+层/], ['门槛', /高于|超过|大于|达到/],
  ['上限', /最多|最高|不超过|上限/], ['面板取值', /初始|等同于|每点|每\d+点/],
  ['失衡期间', /(?<!非|未处于)失衡状态/], ['非失衡', /非失衡|未处于失衡/],
]
const tags = (rules, text) => rules.filter(([, re]) => re.test(text)).map(([key]) => key)
const unique = values => [...new Set(values)]
const intersect = (a, b) => a.filter(v => b.includes(v))
const fixedEvents = /紊乱|乱流|耀变|异放|决算|锐化|属性异常伤害|强击|侵蚀|灼烧|感电|霜寒|风化/g

function describe(text, name) {
  const body = text.split(name || '\0').join('自身').replace(/\s+/g, '').replace(/％/g, '%')
  const generic = body.replace(/\[[^\]]+\]/g, '[]')
  const events = unique(body.replace(/\[[^\]]+[：:][^\]]+\]/g, '').match(fixedEvents) ?? [])
  const op = /(?:提升|提高)至原本/.test(body) ? '相对倍率'
    : /(?:提升|提高)至|视为\d/.test(body) ? '替换'
      : /每(?:点|\d+(?:\.\d+)?点)|等同于.+?的[\d.]+%/.test(body) ? '按量折算'
        : /额外造成|伤害倍率/.test(body) ? '倍率' : '加成'
  const tokens = generic.replace(/[\d.]+/g, '#').replace(/[，。；;,]/g, '')
  return { events, op, labels: tags(measures, generic), roles: tags(mechanics, body),
    grams: unique([...tokens].slice(1).map((_, i) => tokens.slice(i, i + 2))),
    identity: body.replace(/[，。；;,]/g, ''), pattern: tokens }
}

export function buildCaseIndex(samples) {
  const result = []
  for (const sample of samples) {
    if (sample.status === '未标注' || sample.status === '特殊处理' || !sample.context ||
        sample.reason === '旧版原文，仅供对照' || sample.negative) continue
    const context = sample.context
    const info = describe(context, sample.name)
    result.push({ sample, info, kind: sample.source.split('/')[0],
      usable: sample.status === '已核实' || sample.status === '可对齐' })
  }
  return result
}

function compare(ref, info, pointMatch) {
  if (ref.op !== info.op) return null
  const labels = intersect(ref.labels, info.labels)
  const roles = intersect(ref.roles, info.roles)
  const events = intersect(ref.events, info.events)
  if ((ref.events.length || info.events.length) && !events.length) return null
  if (['降抗', '抗性穿透', '无视防御', '减防', '伤害倍率'].some(label =>
    ref.labels.includes(label) !== info.labels.includes(label))) return null
  if (['失衡期间', '非失衡'].some(role => ref.roles.includes(role) !== info.roles.includes(role))) return null
  const similarity = intersect(info.grams, ref.grams).length / Math.max(1, info.grams.length, ref.grams.length)
  if (!(pointMatch || labels.length) && similarity < 0.45) return null
  const matched = [...events, ...labels, ...roles]
  const close = labels.length && (roles.length || events.length || ref.op !== '加成')
  if (!close && !pointMatch && similarity < 0.45) return null
  const score = Number(pointMatch) + 3 * events.length + 2 * labels.length + roles.length + similarity
  return { score, matched, close: !!close }
}

// 每个来源组最多展示一次。待核材料允许回查原文，不得计票或发出带有结论的提示。
export function relatedCases(index, doc, observed, excluded) {
  const refs = doc.fragments.map(f => describe(f.text, doc.name))
  const ranked = new Map()
  const evidence = new Map()
  for (const { sample, info, kind, usable } of index.cases) {
    if (kind !== doc.kind || sample.group === excluded || sample.source === doc.kind + '/' + doc.objectId) continue
    if (refs.some(ref => ref.identity === info.identity)) continue
    if (sample.status === '待核' && !sample.point && !info.labels.length) continue
    for (const [i, ref] of refs.entries()) {
      const match = observed.some(p => p.fragment.start === doc.fragments[i].start &&
        p.label === sample.point?.label && p.unit === sample.point?.unit)
      const comparison = compare(ref, info, match)
      if (!comparison) continue
      const score = comparison.score + Number(usable) + Number(!!sample.feedback && usable)
      if (!ranked.has(sample.group) || ranked.get(sample.group).score < score) {
        ranked.set(sample.group, { sample, ...comparison, score })
      }
      if (!usable || !match || !sample.point || ref.pattern !== info.pattern) continue
      for (const field of ['stat', 'kind', 'applyTarget', 'convert.from', 'convert.panelSource']) {
        if (!sample.fields.includes(field) || sample.selected[field] == null) continue
        const key = JSON.stringify([i, sample.point.label, sample.point.unit, field])
        if (!evidence.has(key)) evidence.set(key, { field, label: sample.point.label, values: new Set(), groups: new Set() })
        const entry = evidence.get(key)
        entry.values.add(sample.selected[field])
        entry.groups.add(sample.group)
      }
    }
  }
  const conflicts = [...evidence.values()].filter(e => e.values.size > 1 && e.groups.size > 1)
  const cases = [...ranked.values()].sort((a, b) => b.score - a.score).slice(0, 5)
  return { cases, conflicts }
}
