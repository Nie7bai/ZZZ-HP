import { normalizeSkillName } from './nanokaSkillMapper.js'
import { baseElement, elementName } from './nanokaSkillElement.js'

// 只读明确的额外伤害和固定结算。普通攻击描述、既有倍率、逐级成长和转模由各自的解析器处理。
const DIRECT_HIT = new RegExp(String.raw`^(?<prefix>.*)额外(?:对(?:目标|敌人))?(?:造成|附加)(?:等同于|等于|相当于)?(?<owner>[^\d%]{0,24}?)(?<percent>\d+(?:\.\d+)?)%的?(?<basis>攻击力|贯穿力)的(?:(?<element>${elementName})(?:属性)?)?伤害$`)
const DIRECT_RATE = /^(?<prefix>.+?)(?:的)?伤害倍率(?:固定|额外)?(?:提升|提高|增加)(?<relative>至原本的)?(?<percent>\d+(?:\.\d+)?)%$/
const RELEASE_RATE = /^(?:固定结算|结算(?:一|1)次)(?<percent>\d+(?:\.\d+)?)%倍率的(?:(?<element>物理|火|冰|以太|电|风)属性异常|对应属性的属性异常)伤害$/
const RELEASE_EVENT = /(?:触发|造成)(?:一|1)次(?:特殊的)?\[异放\](?:效果|伤害)/
const DIFFERENT_EVENT = /不再|不能|不会|无法|不(?:会)?触发|替代|改为|转化|最多|至多|至高|最高|每秒|每[\d.]+秒|周期|概率|有几率|分别|[/／]/

// 按单次消耗或发射次数计，既不能拿持有上限替代消耗上限，也不能把每枚伤害当作一次固定增益。
function damageCount(before, clause) {
  const spent = /^每消耗(?:一|1)层\[([^\]]+)\]$/.exec(before.at(-1) ?? '')
  if (spent) {
    const limit = /^(?:至多|最多)消耗(\d+)层\[([^\]]+)\]$/.exec(before.at(-2) ?? '')
    return { count: limit?.[2] === spent[1] ? Number(limit[1]) : 0 }
  }
  const projectile = /^每([枚发道颗])(?:额外发射的)?(.{1,12}?)(?:将)?造成(.+伤害)$/.exec(clause)
  if (!projectile) return null
  const launch = /^额外发射(?:总计)?(\d+)([枚发道颗])(.+)$/.exec(before.at(-1) ?? '')
  if (!launch || launch[2] !== projectile[1] || launch[3] !== projectile[2]) return { count: 0 }
  return { count: Number(launch[1]), hit: '额外造成' + projectile[3] }
}

// 并列异放只有在同句中能按顺序、同名事件和已有倍率三重核对时才拆。任何一对冲突都整组待核对。
function releasePairs(clause, before, local) {
  const rate = /^固定结算(\d+(?:\.\d+)?)%(?:和|与|、)(\d+(?:\.\d+)?)%倍率的(物理|火|冰|以太|电|风)属性异常伤害$/.exec(clause)
  if (!rate || before.at(-1) !== '额外结算一次属性异常伤害' || !RELEASE_EVENT.test(before.at(-2) ?? '')) return null
  const pair = /^\[([^\]]+)\](?:和|与|、)\[([^\]]+)\](?:会|同时|均)/.exec(before.at(-4) ?? '')
  if (!pair || pair[1] === pair[2] || !/命中/.test(before.at(-3))) return null
  const variants = []
  for (const index of [1, 2]) {
    const label = pair[index]
    const value = Number(rate[index])
    const events = local.filter(s => s.damageType === 'anomalyRelease' && s.name === label + '-异放')
    const moves = local.filter(s => s.damageType === 'normal' && (s.name === label ||
      s.name === label + '·[' + label + ']' + rate[3] + '属性单次攻击'))
    if (events.length !== 1 || moves.length !== 1 || Number(events[0].baseMult) !== value) return null
    variants.push({ release: true, value, element: rate[3], stat: '异放倍率提升',
      pair: { name: label, title: moves[0].name, untyped: true },
      note: '按同句先后顺序与同名异放倍率核对，限[' + label + ']，请检查事件面板后启用' })
  }
  return { variants }
}

export function readDamageClause({ clause, before, selfNames, local }) {
  if (!clause.includes('%') || !/伤害|倍率/.test(clause)) return null
  const release = RELEASE_RATE.exec(clause)
  if (release) {
    const event = before.at(before.at(-1) === '额外结算一次属性异常伤害' ? -2 : -1) ?? ''
    if (!RELEASE_EVENT.test(event) || DIFFERENT_EVENT.test(event) || /特殊的\[异放\]|额外触发/.test(event)) {
      return { skip: '未确认唯一异放事件或属于额外独立结算，请核对倍率与对应招式' }
    }
    const { percent, element } = release.groups
    return { release: true, stat: '异放倍率提升', value: Number(percent), element,
      note: '固定结算取原文倍率，不按基础异常倍率折算。请核对事件面板与异放招式，避免重复计入' }
  }
  if (/结算.*%倍率.*异常伤害/.test(clause)) {
    return releasePairs(clause, before, local) ?? { skip: '多档或非固定结算倍率，未按末项兜底，请核对各次异放' }
  }
  const count = damageCount(before, clause)
  const normalized = (count?.hit ?? clause).replace(/(攻击力|贯穿力)(\d+(?:\.\d+)?)%的/, '$2%$1的')
  const hit = DIRECT_HIT.exec(normalized)
  const rate = !hit && DIRECT_RATE.exec(clause)
  if (!hit && !rate) return null
  if (count && !count.count) return { skip: '逐层或每枚伤害缺少同名、同单位的消耗或发射上限' }
  if (before.some(c => /(?:队伍中其他|任意队友|当前操作的|入场的下一位)/.test(c))) {
    return { skip: '施放者与伤害来源可能分属不同角色，需核对归属' }
  }
  const { prefix, percent, relative, element, owner, basis } = (hit || rate).groups
  if (DIFFERENT_EVENT.test(clause.replace(/\[[^\]]+\]/g, '')) || /异放|异常|紊乱|耀变|乱流|失衡易伤|伤害比例|毁伤|锐化|每剩余|每超过/.test(prefix)) return null
  if (hit && owner && owner !== '自身' && !selfNames.includes(owner.replace(/^[「『]|[」』]$/g, '')) &&
    !selfNames.includes(owner)) return { skip: '额外伤害的面板来源不明确，需核对施放者' }
  if (rate && /\[决算\]|剩余.*失衡时间/.test(before.join('，'))) return { skip: '决算使用专属倍率，不能计入直伤倍率' }
  if (rate && !/\]$|招式(?:的(?:终结|最后)一击)?$/.test(prefix)) return null
  const value = relative ? Number((Number(percent) - 100).toFixed(8)) : Number(percent)
  if (!(value > 0) || (relative && value === 1)) return { skip: '倍率变化无法按现有修正字段安全表达' }
  return { count: count?.count, damageType: basis === '贯穿力' ? 'pierce' : basis ? 'normal' : '', stat: relative ? '直伤倍率修正' : '直伤倍率提升', value, element: baseElement(element), prefix,
    note: relative ? '相对于原倍率的增幅，已扣除原有的100%，请核对招式' :
      basis ? '额外伤害按' + basis + '比例提取，请核对面板来源、命中次数及招式是否已包含此段' :
        '按原文增加直伤倍率，请核对命中段和触发条件' }
}

// 关联异放时按本角色与招式名确定事件，禁止靠倍率反查招式。
export function releaseAnchors({ local, limits, anchor }) {
  const entries = local.filter(s => s.id && s.damageType === 'anomalyRelease')
  const label = limits[0]?.title ?? limits[0]?.name
  const prefixes = !label ? [] : [label, limits[0].name].filter(Boolean).map(normalizeSkillName)
  const named = entries.filter(s => prefixes.some(p => normalizeSkillName(s.name) === p + '-异放'))
  const generic = entries.filter(s => normalizeSkillName(s.name) === '异放')
  const events = named.length ? named : generic
  if (!anchor.ok || limits.length > 1 || events.length !== 1 || (!label && entries.length > 1)) return null
  const event = events[0]
  return { ...anchor, labels: [...anchor.labels, event.name],
    skillTargets: [...anchor.skillTargets, { kind: 'skill', skillId: String(event.id) }] }
}

// 单角色增益只描述作用范围，同名状态共享选择，具体人选只属于计算方案。
const SINGLE_RECIPIENT = '单角色增益'
const NEXT_GRANT = /下(?:一|1)(?:位|名|个)(?:入场|出场)?的?(?:角色|代理人)(?:将|会|可|立即)*(?:获得|进入|获取)\[([^\]]+)\]/
const ONE_ACTOR = /^(?:使|令|为|给)?(?:(?:该)?(?:护盾)?持有者|持盾[人者]|(?:当前操作中?|当前场上|(?:当前)?前场|下(?:一|1)(?:位|名|个)(?:入场|出场)?|通过(?:\[[^\]]+\](?:或|、)?)+入场)的?(?:角色|代理人)|该队友)的?(?:将|会|额外)*(?=获得|提供|提高|提升|增加|攻击力|暴击率|暴击伤害|防御力|穿透|贯穿力|异常精通|异常掌控|能量自动回复|所?造成的|无视|增伤)/
const HELD_STATE = /^(?:拥有|持有)?\[([^\]]+)\](?:状态|效果)?(?:存在期间|持续期间|期间|时)$/

// 仅识别明确交接给入场者的同一项增益。没有另建第二份增益。
export function transfersToEntrant(text) {
  return /入场时，(?:该|此)(?:项)?增益(?:效果)?(?:将|会)*(?:传递|转移)给(?:对应的|该|入场的)(?:角色|代理人|队友)(?:，|$)/.test(text)
}
export const isSingleRecipient = target => target === SINGLE_RECIPIENT

// 只接受受益主语或具名授予的证据。“持有者附近的敌人”“下一位为某属性”均不能据此指定受益人。
export function singleRecipient({ group, before, priorUnit, context, selfNames = [] }) {
  if (/全队|其他角色|其他代理人|仅队友/.test(group)) return null
  const previous = before.at(-1) ?? ''
  if (ONE_ACTOR.test(group)) {
    const label = HELD_STATE.exec(previous)?.[1] ?? NEXT_GRANT.exec(group)?.[1]
    const back = /^(?:当)?(.+?)(?:位于|处于)后场时$/.exec(previous)
    if (back && own(back[1], selfNames) && /^(?:使|令|为|给)?(?:当前)?前场/.test(group)) {
      return { label, teammateOnly: true }
    }
    return { label }
  }
  if (/施加的护盾时$/.test(previous) && /^(?:角色|代理人)的/.test(group)) {
    return {}
  }
  if (/^(?:该|此)(?:效果|状态)(?:将|会)?提供/.test(group) ||
    NEXT_GRANT.test(previous) && /^(?:攻击力|暴击率|暴击伤害|防御力|造成的伤害)/.test(group)) {
    const grants = (previous || priorUnit || '').split('，').filter(s => NEXT_GRANT.test(s))
    const grant = grants.length === 1 ? NEXT_GRANT.exec(grants[0]) : null
    if (grant) return { label: grant[1] }
  }
  const ref = /(?:提供的|拥有|持有|处于)\[([^\]]+)\](?:状态|效果)?(?:的(?:角色|代理人)|将额外获得)/.exec(group)?.[1]
  if (ref) {
    const grants = context.holderGrants?.(ref) ?? []
    if (grants.length === 1 && NEXT_GRANT.exec(grants[0].raw)?.[1] === ref) {
      return { label: ref }
    }
  }
  return null
}

// 角色称谓和状态可以跨句、跨影画回指。只接受正文明确指定的一个队友，不用触发者代替受益者。
export function collectRecipientFacts(clause, from, add) {
  const role = /将(?:初始)?[^，\[\]]{1,12}最[高低]的(?:\[([^\]]+)\])?队友视为\[([^\]]+)\]$/.exec(clause)
  if (role && !/不会|不能|不再/.test(clause)) add(role[2], { ...from, profession: role[1] })
  const pair = /^([^，\[\]]+)[和与]\[([^\]]+)\]同时获得\[([^\]]+)\]状态$/.exec(clause)
  if (pair) add(pair[3], { ...from, actor: pair[1], role: pair[2] })
}

function own(text, names) {
  return ['自己', '自身', ...names].includes(text) || names.includes(text.replace(/^「|」$/g, ''))
}

export function recipientRelation(clause, previous, context, names) {
  if (!context?.recipientFacts) return null
  const role = label => {
    const entries = context.recipientFacts(label)
    if (!entries.length || entries.some(f => f.actor || f.profession !== entries[0].profession)) return null
    return { label, teammateOnly: true, profession: entries[0].profession }
  }
  const both = /^(?:使|令|为)?(.+?)[与和及](入场角色|入场的代理人|下一位入场角色|一名队友|一位队友|\[[^\]]+\])的?(?:同时)?(?:获得|提升|攻击力|暴击率|暴击伤害|穿透率|防御力|造成的伤害|异常精通)/.exec(clause)
  if (both && own(both[1], names)) {
    const partner = both[2].startsWith('[') ? role(both[2].slice(1, -1)) : { teammateOnly: true }
    if (partner) return { ...partner, both: true }
  }
  const addressed = /^提升(\[[^\]]+\]|[^\d]+?)(?=\d+(?:\.\d+)?[%点])/.exec(clause)
  if (addressed && previous?.includes('使' + addressed[1] + '获得[')) {
    const who = addressed[1]
    const recipient = own(who, names) ? { self: true } : who.startsWith('[') && role(who.slice(1, -1))
    if (recipient) return { ...recipient, rewritten: clause.replace('提升' + who, '提升') }
  }
  const shared = /[与和]\[[^\]]+\]同时获得\[([^\]]+)\]状态$/.exec(previous)?.[1] ??
    /^(?:角色|代理人)\[([^\]]+)\]状态的增益效果生效时$/.exec(previous)?.[1]
  if (shared && /^(?:该代理人|该角色)?(?:造成的伤害|暴击率|暴击伤害|攻击力|防御力)/.test(clause)) {
    const grants = context.recipientFacts(shared)
    if (grants.length !== 1 || !grants[0].actor || !own(grants[0].actor, names)) return null
    const partner = role(grants[0].role)
    if (partner) return { ...partner, both: true }
  }
  return null
}

export function tagSingleRecipient(effect, recipient) {
  effect.slots.target = SINGLE_RECIPIENT
  effect.sources.target = 'inherited'
  if (recipient.label) effect.singleGroup = recipient.label
  if (recipient.teammateOnly) effect.singleTeammateOnly = true
  effect.reviewReasons.push('单角色增益，受益角色在计算页指定，未选时不生效')
}

// 主语只在当前受益短语和紧邻的攻击条件间传递。把“队伍中存在…”当作编队条件，不能据此改受益方。
const ATTACKING_GROUP = /^(?:当|若)?(?<who>全队|队伍中其他|队伍中|所有(?:友方)?单位)(?:\[(?<job>[^\]]+)\])?(?:角色|代理人)?(?:对[^，；]*?)?造成[^，；]*?伤害时$/
const HOLDER = /(?:拥有|持有|处于|在)?\[([^\]]+)\](?:状态|效果)?(?:下|中)?的(?:代理人|角色|友方单位)/
const OUR_ATTACK = /^(?:且|将会|将|同时|并|额外)*(?:无视|造成的|本次攻击|该次攻击|额外获得|暴击率|暴击伤害|穿透率)/
const SELF_GAIN = /(?:自身|自己|装备者|本角色)(?:的|所|造成|无视|获得|提高|提升)/

export function readRecipient({ group, raw, before, context, selfNames, skillLimits, damage, professions }) {
  const previous = before.at(-1) ?? ''
  if (SELF_GAIN.test(group) || /(?:全队|其他角色|其他代理人|仅队友)/.test(group)) return null
  const attack = ATTACKING_GROUP.exec(previous)?.groups
  if (attack && OUR_ATTACK.test(group) && (attack.who !== '队伍中' || attack.job) &&
    (!attack.job || professions.includes(attack.job))) {
    return { value: attack.who === '队伍中其他' ? '仅队友' : '全队', profession: attack.job,
      note: '按紧邻的攻击主语限定受益人，请核对触发伤害范围' }
  }
  if (/(?:友方单位|友方角色|友方代理人)$/.test(previous) && OUR_ATTACK.test(group)) {
    return { value: '全队', note: '仅处于所述状态的友方单位受益，请核对状态覆盖情况' }
  }
  const holder = HOLDER.exec(raw) ?? (OUR_ATTACK.test(group) && HOLDER.exec(previous))
  if (holder && context?.holderGrants && !/敌人|敌方/.test(holder[1])) {
    const grants = context.holderGrants(holder[1])
    if (grants.length && grants.every(g => g.teamTarget && !g.profession)) {
      return { value: '全队', note: '按[' + holder[1] + ']的全队授予范围识别，只有状态持有者受益' }
    }
  }
  if (/全队(?:代理人|角色)?每次获得\[[^\]]+\]时进入\[[^\]]+\]状态$/.test(previous) && OUR_ATTACK.test(group)) {
    return { value: '全队', note: '按进入状态的全队角色识别，请核对触发条件' }
  }
  if (/^(?:本次|此次)攻击的/.test(group) && /^处于\[[^\]]+\](?:状态|效果)下的敌人受到攻击时$/.test(previous)) {
    return { value: '全队', note: '未限定攻击者，只影响命中该状态敌人的这次攻击' }
  }
  if (/^(?:当|若)?(?:目标|敌人)陷入失衡状态后$/.test(previous) && /^\[[^\]]+\]对其造成的伤害/.test(group)) {
    return { value: '全队', note: '未限定攻击者，只影响对该失衡目标施放的招式' }
  }
  if (damage || skillLimits.some(s => s.title) && /^(?:造成的|伤害提升|本次攻击|该招式|招式造成)/.test(group) ||
    /^(?:招式|本次攻击)/.test(group) && before.some(c => selfNames.some(name => name && c.startsWith(name + '在')))) {
    return { value: '自身' }
  }
  return null
}
