// 同一事件的数值先做单位和上限校验。owner 只存受益招式，触发动作不自动成为限定。
// 状态的持续时间、重置和消耗分别记录。只关联具名状态，避免把冷却或触发次数当作叠层。
export function stateTransition(clause) {
  if (/不再|不会|无法|不能|不会被|无需消耗/.test(clause)) return null
  const m = /^(?:当|若)?\[([^\]]+)\](?:的)?(?:效果|状态)?(持续(?:时间)?(?:为)?(\d+(?:\.\d+)?)秒|持续时间延长[\d.]+秒|被消耗|被清除|被移除|结束|消失|失效|耗尽)(?:时|后)?$/.exec(clause)
  if (m) return { name: m[1], change: m[2], duration: m[3] && Number(m[3]) }
  const spend = /^(?:会|将)?消耗(?:所有|全部|\d+[点层枚个])\[([^\]]+)\]$/.exec(clause)
  if (spend) return { name: spend[1], change: clause }
  const reset = /^(?:重复触发|再次获得|重新获得)(?:时)?(?:刷新|重置)\[([^\]]+)\](?:的)?持续时间$/.exec(clause)
  return reset ? { name: reset[1], change: '刷新持续时间' } : null
}

const SELF = '自身'
const TEAM = '全队'
const uncertain = skip => ({ skip })
const gain = (stat, value, target, note, extra = {}) => ({
  mechanic: true, stat, value: Number(value), target, note, ...extra,
})

function exactSteps(total, step) {
  const n = Number(total) / Number(step)
  return Number.isSafeInteger(Math.round(n)) && n >= 1 && Math.abs(n - Math.round(n)) < 1e-8
    ? Math.round(n) : null
}

const BASE = /^(?:使得?)?(?:该)?招式(?:的终结一击)?伤害倍率(?:固定)?提升(\d+(?:\.\d+)?)%$/
const BAND = /^(?:(\d+)秒(?:到|至))?(\d+)秒的部分$/
const TOTAL = /^总共最多(?:可以)?提升(\d+(?:\.\d+)?)%的招式伤害倍率$/

// 每个时间区间用独立层数表达。先验证连续性、步长、合计，再一起返回，避免留下半条公式。
function settlementBands(clauses, baseIndex) {
  const bands = new Map()
  let end = 0
  let sum = Number(BASE.exec(clauses[baseIndex])[1])
  let i = baseIndex + 1
  if (!clauses.slice(i).some(c => /剩余|秒的部分|总共最多/.test(c))) return bands
  while (i < clauses.length && !clauses[i].includes('秒的部分')) {
    if (!/剩余的?失衡时间|倍率进一步提升/.test(clauses[i])) return null
    i++
  }
  for (; i < clauses.length; i += 3) {
    const total = TOTAL.exec(clauses[i])
    if (total) return bands.size && i === clauses.length - 1 && Math.abs(sum - Number(total[1])) < 1e-7 ? bands : null
    const range = !end ? /失衡时间小于等于(\d+)秒的部分$/.exec(clauses[i]) : BAND.exec(clauses[i])
    const seconds = /^每剩余(\d+(?:\.\d+)?)秒$/.exec(clauses[i + 1])
    const step = BASE.exec(clauses[i + 2])
    if (!range || !seconds || !step || (end && Number(range[1]) !== end)) return null
    const next = Number(range.at(-1))
    const count = exactSteps(next - end, seconds[1])
    if (!count) return null
    bands.set(i + 2, { count, interval: end + '～' + next + '秒，每剩余' + seconds[1] + '秒计一层' })
    sum += count * Number(step[1])
    end = next
  }
  return null
}

function settlement(clauses, index, context) {
  const clause = clauses[index]
  const prev = clauses[index - 1]
  const bonus = /^此次伤害额外提升(\d+(?:\.\d+)?)%$/.exec(clause)
  if (bonus && /^任意招式触发\[决算\]效果时$/.test(prev)) {
    const owners = new Set(context.hitOwners('决算').map(x => x.owner))
    return owners.size === 1 ? gain('招式增伤', bonus[1], SELF, '仅触发决算的该次伤害生效，请核对触发招式', { owner: [...owners][0] })
      : uncertain('决算对应的招式列表不唯一，不能扩大为常驻增伤')
  }
  const base = BASE.exec(clause)
  const extra = /^额外造成等同于(\d+(?:\.\d+)?)%攻击力的伤害$/.exec(clause)
  if (!base && !extra) return null
  const event = clauses.findIndex(c => /触发\[决算\]效果$/.test(c))
  if (event < 0 || index <= event) return null
  const before = clauses.slice(0, event + 1).join('，')
  const moves = clauses.slice(0, event + 1).filter(c => /命中/.test(c) && /\[[^\]]+[：:]/.test(c))
  const owner = moves[0]?.split('命中')[0]
  const non = /非失衡状态/.test(before)
  if (moves.length !== 1 || !/(?:处于|命中)(?:非)?失衡/.test(before) || /不会|不能|不再|无法|概率|未处于|未命中/.test(before)) {
    return uncertain('决算的招式或失衡条件不唯一')
  }
  const bands = base && BASE.test(clauses[event + 1]) ? settlementBands(clauses, event + 1) : new Map()
  if (!bands || (index !== event + 1 && !bands.has(index))) {
    return uncertain('决算区间、步长或合计上限不一致，保留原文核对')
  }
  const band = bands.get(index)
  const info = band?.interval ?? (bands.size ? '基础值，与各段总和已核对' : '固定倍率')
  return gain('决算倍率提升', (base ?? extra)[1], SELF, '决算' + info + '。仅在对应的一击启用', {
    owner, count: band?.count, phase: non ? '攻击非失衡敌人时' : '攻击失衡敌人时',
  })
}

function anomalyRate(clauses, index, names) {
  const c = clauses[index]
  const prev = clauses[index - 1]
  const next = clauses[index + 1]
  const rate = /^(会使全队角色|(?:会)?消耗\d+点\[[^\]]+\]使此时)?\[(紊乱|乱流)\](?:效果)?的伤害倍率提升(\d+(?:\.\d+)?)%$/.exec(c)
  if (rate) {
    const [, prefix, event, value] = rate
    const stat = event + '倍率提升'
    if (prefix === '会使全队角色' || prev === '队伍中任意角色对敌人施加[' + event + ']效果时') {
      return gain(stat, value, TEAM, '只提高对应事件的基础倍率，发动招式为触发条件', { scope: event })
    }
    if (prefix && names.some(name => prev === name + '下一次触发[' + event + ']时')) {
      return gain(stat, value, SELF, '仅消耗资源的该次' + event + '生效', { scope: event })
    }
    const seconds = /^每有(\d+(?:\.\d+)?)秒(物理|冰|火|电|以太|风)异常状态剩余时间$/.exec(prev)
    if (!seconds) return uncertain('事件倍率的受益范围或增量条件不明')
    const [, step, element] = seconds
    const cap = /^最多提升(\d+(?:\.\d+)?)%$/.exec(next)
    const count = cap && exactSteps(cap[1], value)
    if (!count || !clauses[index - 2]?.endsWith(element + '异常状态下的敌人被触发[' + event + ']效果时')) {
      return uncertain('剩余时间的倍率上限不能整除或异常来源不符')
    }
    return gain(stat, value, TEAM, '按' + element + '异常剩余时间每' + step + '秒计一层，按上限反推层数', { element, count, scope: event })
  }
  const floor = /^此次\[紊乱\]伤害的失衡易伤倍率视为(\d+(?:\.\d+)?)%$/.exec(c)
  const threshold = /^若目标已处于失衡状态且此时失衡易伤倍率不高于(\d+(?:\.\d+)?)%$/.exec(prev)
  if (floor && threshold && Number(threshold[1]) === Number(floor[1])) {
    return { floor: Number(floor[1]) }
  }
  return null
}

function namedHit(clauses, index, selfNames) {
  const c = clauses[index]
  const prev = clauses[index - 1]
  const revised = /^\[([^\]]+)\]效果的伤害倍率提升$/.exec(prev)
  const value = /^提升效果等同于(.+?)攻击力的(\d+(?:\.\d+)?)%$/.exec(c)
  if (revised && value && selfNames.includes(value[1])) {
    return gain('直伤倍率提升', value[2], SELF, '只给被点名的同名伤害追加攻击倍率', { named: revised[1] })
  }
  const hit = /^(?:额外|对目标|并对目标)?造成(?:一[次段])?(?:等同于)?([^\d%]{0,24}?)(\d+(?:\.\d+)?)%攻击力的(?:(物理|火|冰|以太|电|风)(?:属性)?)?伤害(?:并累积(?:物理|火|冰|以太|电|风)属性异常积蓄值)?$/.exec(c)
  if (!hit) return null
  const trigger = /^消耗\d+点\[[^\]]+\]$/.test(prev) ? clauses[index - 2] : prev
  const event = /触发(特殊的)?\[([^\]]+)\]效果$/.exec(trigger)
  if (!event || /决算|紊乱|乱流|耀变|异放/.test(event[2])) return null
  const owner = hit[1].replace(/^[「『]|[」』]$/g, '')
  if (/不会|无法|不再|不能|未触发|概率/.test(trigger) || (owner && owner !== '自身' && !selfNames.includes(owner) && !selfNames.includes(hit[1])) ||
    !owner && clauses.slice(0, index).some(part => /队友|其他角色|友方/.test(part))) {
    return uncertain('触发事件的施放者或伤害面板不明确')
  }
  const named = event[2] + (event[1] ? '-特殊' : '')
  return gain('直伤倍率提升', hit[2], SELF, '仅关联同名伤害，请核对招式本身是否已包含该段', { named, element: hit[3] })
}

function linkedAttack(clause, context) {
  const label = /^(?:且|[^，]*?内时)?\[([^\]]+)\](?:造成的伤害(?:提升|增加|提高)(\d+(?:\.\d+)?)%|必定(?:触发)?暴击|造成暴击时暴击伤害提升(\d+(?:\.\d+)?)%)$/.exec(clause)
  if (!label) return null
  const aliases = context.attackOwners?.(label[1])
  if (!aliases?.length) return null
  if (aliases.some(s => !!s.projectile !== !!aliases[0].projectile)) return uncertain('同名攻击的伤害段与整招存在歧义')
  const stat = label[2] ? '招式增伤' : label[3] ? '暴击伤害' : '暴击率'
  return gain(stat, label[2] || label[3] || 100, SELF, '按正文中明确的招式别名或发射物对应伤害段，请核对范围', {
    aliases, alias: label[1],
  })
}

function releaseByResource(clause, prev, eventClause, context, names) {
  const bonus = /^消耗\[([^\]]+)\]造成的\[异放\]效果的倍率提升(\d+(?:\.\d+)?)%$/.exec(clause)
  const extra = /^固定结算(\d+(?:\.\d+)?)%倍率的对应属性的属性异常伤害$/.exec(clause)
  const event = extra && prev === '额外触发一次特殊的[异放]效果' &&
    /^(.+?)消耗\[([^\]]+)\]触发\[异放\]效果时$/.exec(eventClause)
  if (!bonus && !(event && names.includes(event[1]))) return null
  const owners = context.releaseOwners?.(bonus?.[1] || event[2])
  if (owners?.length !== 1) return uncertain('未能唯一关联同一资源消耗和异放触发招式')
  return gain('异放倍率提升', bonus?.[2] || extra[1], SELF, bonus
    ? '只增补消耗该资源的异放倍率，核对原招式后启用'
    : '额外独立异放，请按触发间隔单次模拟，避免与原招式重复', { release: true, owner: owners[0].owner })
}

// 上句给出蓄能时间，本句给出步长和同名弹体。每个名称和单位都必须对上。
function projectileSteps(clauses, i, prior, names) {
  const single = /^每([个枚发道颗])(.{1,12}?)造成(.{1,15}?)攻击力(\d+(?:\.\d+)?)%的伤害$/.exec(clauses[i])
  if (single) {
    const shot = /^(?:将|会|额外)?发射(\d+)([个枚发道颗])(.+)$/.exec(clauses[i - 1])
    const category = /^且造成的伤害视为(\[[^\]]+\])伤害$/.exec(clauses[i + 1])
    const actor = single[3]
    const caster = actor === '自身' || names.includes(actor) || names.some(name => name.endsWith(actor) &&
      actor.length >= 2 && clauses[0].startsWith(name + '在') && !/队友|友方|其他角色/.test(clauses.join('')))
    if (!category || !caster || !shot || shot[2] !== single[1] || shot[3] !== single[2] || !(Number(shot[1]) > 0)) {
      return uncertain('发射物的名称、数量、施放者或归类不足，请核对')
    }
    return gain('直伤倍率提升', single[4], SELF, '按同名发射物逐枚计数，使用原文视为的招式类型，请核对施放者', {
      count: Number(shot[1]), owner: category[1], damageType: 'normal',
    })
  }
  const hit = /^每(?:颗|枚|个)追加(.+?)攻击造成(.+?)(\d+(?:\.\d+)?)%攻击力的(物理|火|冰|风|电|以太)(?:属性)?伤害$/.exec(clauses[i])
  if (!hit) return null
  const firing = /^(.+?)都会消耗\d+点\[[^\]]+\]追加发射(?:一|1)枚(.+)$/.exec(clauses[i - 1])
  const step = /^每蓄能(\d+(?:\.\d+)?)秒$/.exec(clauses[i - 2])
  const caps = [...prior.matchAll(/发动(\[[^\]]+[：:][^\]]+\])时(?:可以)?长按进行蓄能，最多持续(\d+(?:\.\d+)?)秒/g)]
  const count = caps.length === 1 && step && exactSteps(caps[0][2], step[1])
  if (!count || !firing || firing[1] !== hit[2] || firing[2] !== hit[1] || !names.includes(hit[2]) ||
    !prior.includes('发射' + hit[1])) return uncertain('追加弹体、施放者或蓄能时间无法唯一对应')
  return gain('直伤倍率提升', hit[3], SELF, '按最长蓄能时间除以每枚用时，仅计算实际追加的弹体', {
    owner: caps[0][1], count, element: hit[4], damageType: 'normal',
  })
}

function segmentHits(clause, prev) {
  const hit = /^额外造成(\d+(?:\.\d+)?%(?:\/\d+(?:\.\d+)?%)+)攻击力的(物理|火|冰|风|电|以太)属性伤害$/.exec(clause)
  const list = /^(\[[^\]]+[：:][^\]]+\])第([一二三四五六七八九十](?:\/[一二三四五六七八九十])+)段的最后一击命中敌人时$/.exec(prev)
  if (!hit || !list) return null
  const parts = list[2].split('/')
  const amounts = hit[1].split('/')
  if (parts.length !== amounts.length || new Set(parts).size !== parts.length) return uncertain('段数与额外倍率无法逐一配对')
  const variants = parts.map((part, i) => gain('直伤倍率提升', amounts[i].slice(0, -1), SELF,
    '仅第' + part + '段最后一击，按原始顺序逐段配对，请单独启用', {
      owner: list[1], segment: '第' + part + '段', element: hit[2], damageType: 'normal',
    }))
  return { variants }
}

function energySteps(clause, priorUnit) {
  const energy = /^(\[[^\]]+[：:][^\]]+\])每消耗(\d+)点能量会使本次衔接的(\[[^\]]+[：:][^\]]+\])造成的伤害提升(\d+(?:\.\d+)?)%$/.exec(clause)
  if (!energy) return null
  const cap = /直到松开按键或累计消耗(\d+)点能量$/.exec(priorUnit)
  const count = cap && exactSteps(cap[1], energy[2])
  if (!count || !priorUnit.startsWith('发动' + energy[1] + '时，') || /不再|不能|取消/.test(priorUnit)) {
    return uncertain('消耗步长与前句同一招式的能量上限无法配对')
  }
  return gain('招式增伤', energy[4], SELF, '每消耗' + energy[2] + '点能量一层，只作用于衔接招式', { count, owner: energy[3] })
}

function passiveGain(c, prev, selfNames, coreText, context) {
  const mult = /^\[异放\]从(?:异常)?精通中获得的收益提升至原本的(\d+(?:\.\d+)?)%$/.exec(c)
  if (mult && Number(mult[1]) > 100) {
    const anchors = (coreText || '').split(/[。；;]/).filter(s => /触发(?:一|1)次\[异放\]效果/.test(s) && /倍率为每[\d.]+点(?:初始)?异常精通/.test(s))
    if (anchors.length !== 1 || !anchors[0].includes('命中')) return uncertain('缺少唯一的精通异放原文，无法确定修正范围')
    return gain('异放倍率修正', (Number(mult[1]) - 100).toFixed(8), SELF, '仅提高精通部分，已扣除原本的100%', {
      owner: anchors[0].split('命中')[0], release: true,
    })
  }
  const pierce = /^(.+?)会对周身敌人造成等同于自身(\d+(?:\.\d+)?)%(攻击力|贯穿力)的(物理|火|电|风|冰|以太)属性伤害$/.exec(c)
  const move = /^发动(\[[^\]]+[：:][^\]]+\])时$/.exec(prev)
  if (pierce && move && selfNames.includes(pierce[1])) {
    return gain('直伤倍率提升', pierce[2], SELF, '发动时的额外范围伤害，核对招式是否已含该段', {
      owner: move[1], element: pierce[4], damageType: pierce[3] === '贯穿力' ? 'pierce' : 'normal',
    })
  }
  const only = /^(对目标造成伤害的)?失衡易伤倍率提升(\d+(?:\.\d+)?)%$/.exec(c)
  if (only && /^(?:目标|敌人)处于失衡状态下时$/.test(prev) && !only[1]) {
    return gain('仅失衡易伤', only[2], TEAM, '仅失衡期间生效，前句命中是触发条件')
  }
  if (only?.[1] && selfNames.some(n => prev === n + '攻击命中处于失衡状态下的敌人时')) {
    return gain('仅失衡易伤', only[2], SELF, '只生效于自身攻击失衡敌人的伤害', { phase: '攻击失衡敌人时' })
  }
  const global = /^通过\[核心被动[：:][^\]]+\]施加的失衡易伤倍率额外提升(\d+(?:\.\d+)?)%$/.exec(c)
  if (global) {
    if ((coreText?.match(/目标的失衡易伤倍率提升[\d.]+%/g) ?? []).length !== 1 ||
      !/通过这种途径施加的失衡易伤倍率提升效果，在目标未进入失衡状态时亦可生效/.test(coreText)) {
      return uncertain('核心被动的生效阶段不唯一，不能按常驻易伤追加')
    }
    return gain('失衡易伤（全局）', global[1], TEAM, '沿用核心被动对非失衡也生效的限制，只取追加值')
  }
  const grant = /^\[([^\]]+)\]状态额外附加造成伤害时无视敌人(\d+(?:\.\d+)?)%全属性伤害抗性和喧响值获取效率提升[\d.]+%效果$/.exec(c)
  if (grant) {
    const owners = context.namedGrants?.(grant[1])
    if (owners?.length !== 1 || !owners[0].teamTarget || owners[0].profession) return uncertain('同名状态的全队授予不唯一')
    return gain('抗性穿透', grant[2], TEAM, '仅同名状态有效时生效，未将喧响值当作伤害')
  }
  return null
}

// 只能由另一笔结算结果确定的数值，给出可复核的关系，禁止进入普通增伤、面板或倍率。
function priorResult(clauses, index) {
  const c = clauses[index]
  const previous = clauses[index - 1] ?? ''
  const accumulated = /^(?:附加量|积攒量|积累量)(?:等同于|相当于|等于)(?:此次|本次|上一次|上次)(\[[^\]]+\])(?:为目标)?(?:积攒|积累|累积)的(\[[^\]]+\])量的(\d+(?:\.\d+)?)%$/.exec(c)
  if (accumulated) {
    const [, source, state, ratio] = accumulated
    if (previous.includes('附加[') && !previous.endsWith(state)) return uncertain('前后附加的状态不同，需要核对来源')
    return uncertain('需要先结算' + source + '的' + state + '实际积攒量，再取其中的' + ratio + '%，不能作为独立比例')
  }
  const decay = /^造成较(?:前一次|上一次)伤害衰减(\d+(?:\.\d+)?)%的(?:\[[^\]]+\])?伤害$/.exec(c)
  if (!decay) return null
  const count = /^(?:并)?(?:向周围敌人)?弹射最多(\d+)次$/.exec(clauses[index - 2])?.[1]
  const remaining = 1 - Number(decay[1]) / 100
  if (previous !== '每次弹射时' || !(count > 0 && count <= 12 && remaining > 0 && remaining < 1) ||
      !/^(?:会|将)?记录本次伤害$/.test(clauses[index - 3])) {
    return uncertain('逐次衰减依赖前一次实际伤害，需要核对记录起点、次数和衰减比例')
  }
  const ratios = Array.from({ length: Number(count) }, (_, n) => Number((100 * remaining ** (n + 1)).toFixed(6)) + '%')
  return uncertain('弹射最多' + count + '次，各次相对记录伤害的比例依次约为' + ratios.join('、') + '，需逐次结算')
}

const REMAINING_TIME_BASE = /^(?:会)?根据上一次\[([^\]]+)\]的剩余持续时间提升此次\[\1\]的伤害$/
const REMAINING_TIME_STEP = /^每(\d+(?:\.\d+)?)秒剩余持续时间会使伤害提升(\d+(?:\.\d+)?)%$/
const REMAINING_TIME_CAP = /^最多提升(\d+(?:\.\d+)?)%$/
function previousDuration(clauses, index, selfNames, anomalyElements) {
  const step = REMAINING_TIME_STEP.exec(clauses[index])
  if (!step) return null
  const event = REMAINING_TIME_BASE.exec(clauses[index - 1])?.[1]
  const cap = REMAINING_TIME_CAP.exec(clauses[index + 1])
  const count = cap && exactSteps(cap[1], step[2])
  const trigger = /^(?:当)?(.+?)对处于\[([^\]]+)\]状态的敌人再次施加\[\2\]时$/.exec(clauses[index - 2])
  if (!count || !(Number(step[1]) > 0) || !Object.hasOwn(anomalyElements, event) ||
      !trigger || trigger[2] !== event || ![...selfNames, '自身', '自己'].includes(trigger[1])) {
    return uncertain('剩余时间缺少同名异常的再次施加、明确施加者、有效步长或可整除的上限')
  }
  const seconds = Number((count * Number(step[1])).toFixed(6))
  return gain('属性异常增伤', step[2], SELF, '按上次异常剩余时间每' + step[1] + '秒一层，' + seconds + '秒达到上限，只结算此次异常', {
    count, element: anomalyElements[event],
  })
}

// 无视防御只限定原文明确列出的受益事件。状态名、本人和队伍路径必须能独立对齐。
function defenseBranches(clause, previous, first, selfNames) {
  const pair = /^(.*?)攻击[和与及]触发\[异放\]时(?:额外)?无视(?:目标|敌人)(\d+(?:\.\d+)?)%的?防御力$/.exec(clause)
  if (pair && (!pair[1] || selfNames.includes(pair[1]) || pair[1] === SELF)) {
    return gain('减防', pair[2], SELF, '仅本人直接攻击与异放享受无视防御', { scope: '直接攻击和异放', action: '无视' })
  }
  const ignore = /^(?:将会|会|将)?无视(?:其|目标|敌人)(\d+(?:\.\d+)?)%的?防御力$/.exec(clause)
  if (!ignore) return null
  const hit = /^(.+?)攻击命中处于\[([^\]]+)\]状态下的敌人$/.exec(first)
  const assault = /^或队伍中任意角色对处于\[([^\]]+)\]状态下的敌人触发\[强击\]时$/.exec(previous)
  if (!hit || !assault || hit[2] !== assault[1] || !(selfNames.includes(hit[1]) || hit[1] === SELF)) return null
  const condition = '仅对处于[' + hit[2] + ']的目标生效，'
  return { variants: [
    gain('减防', ignore[1], SELF, condition + '本人直接攻击', { scope: '直接攻击', action: '无视' }),
    gain('减防', ignore[1], TEAM, condition + '全队强击及对应异放、乱流', { scope: '强击伤害', action: '无视', element: '物理' }),
  ] }
}

export function readMechanic({ clauses, index, priorUnit, context, selfNames, elements, anomalyElements, coreText }) {
  const c = clauses[index]
  const alias = linkedAttack(c, context)
  if (alias) return alias
  if (REMAINING_TIME_BASE.test(c) && REMAINING_TIME_STEP.test(clauses[index + 1]) ||
      REMAINING_TIME_CAP.test(c) && REMAINING_TIME_STEP.test(clauses[index - 1])) return { integrated: true }
  if (!c.includes('%')) return null
  const prev = clauses[index - 1]
  const defense = defenseBranches(c, prev, clauses[index - 2], selfNames)
  if (defense) return defense
  const repeated = priorResult(clauses, index) || previousDuration(clauses, index, selfNames, anomalyElements)
  if (repeated) return repeated
  const linked = releaseByResource(c, prev, clauses[index - 2], context, selfNames) || energySteps(c, priorUnit) ||
    passiveGain(c, prev, selfNames, coreText, context) || projectileSteps(clauses, index, priorUnit, selfNames) || segmentHits(c, prev)
  if (linked) return linked
  if (clauses.some(part => part.includes('[决算]'))) {
    const hit = settlement(clauses, index, context)
    if (hit) return hit
  }
  const rate = anomalyRate(clauses, index, selfNames)
  if (rate?.floor != null) {
    if (!/^全队角色造成\[紊乱\]伤害时，若目标未处于失衡状态，此次\[紊乱\]伤害额外计算[\d.]+%的特殊失衡易伤倍率加成$/.test(priorUnit)) {
      return uncertain('未找到前句的全队紊乱适用范围')
    }
    return gain('紊乱失衡易伤下限', rate.floor, TEAM, '失衡时的最低倍率，不能再叠加同一数值', { scope: '紊乱' })
  }
  if (rate) return rate
  const other = /^受到的其他属性伤害提升(\d+(?:\.\d+)?)%$/.exec(c)
  if (other) {
    const excluded = /^(?:目标|敌人)的(物理|冰|火|电|以太|风)属性伤害抗性降低[\d.]+%$/.exec(prev)?.[1]
    if (!excluded) return uncertain('其他属性缺少紧邻的排除元素')
    return gain('增伤', other[1], TEAM, '承接同一目标，排除刚降低抗性的' + excluded + '属性', { elements: elements.filter(e => e !== excluded) })
  }
  const mixed = /^(\[[^\]]+[：:][^\]]+\])、(特殊的)?\[([^\]]+)\]效果、\[([^\]]+)\]伤害将无视目标(\d+(?:\.\d+)?)%(物理|冰|火|电|以太|风)属性伤害抗性$/.exec(c)
  if (mixed) {
    const [, owner, special, event, anomaly, value, element] = mixed
    if (anomalyElements[anomaly] !== element) return uncertain('并列受益项目与抗性元素不一致')
    return { variants: [
      gain('抗性穿透', value, SELF, '只限列出的招式及同名事件，请核对实际命中段', {
        owner, named: event + (special ? '-特殊' : ''), element, damageType: 'normal', checkParts: true,
      }),
      gain('抗性穿透', value, SELF, '仅限明确列出的异常伤害，按抗性元素限定', { scope: '属性异常', element }),
    ] }
  }
  const parallel = /^(.+?)造成的属性异常伤害[、和与及]\[紊乱\]伤害无视(?:目标|敌人)(\d+(?:\.\d+)?)%全属性伤害抗性$/.exec(c)
  if (parallel && selfNames.includes(parallel[1])) {
    return { variants: ['属性异常类伤害', '紊乱'].map(scope =>
      gain('抗性穿透', parallel[2], SELF, '按原文并列的伤害类型分别保留，请核对范围', { scope })) }
  }
  const pen = /^无视目标(\d+(?:\.\d+)?)%的全属性伤害抗性$/.exec(c)
  if (pen && selfNames.some(n => prev === n + '触发[耀变]效果造成伤害时')) {
    return gain('耀变抗性穿透', pen[1], SELF, '只作用于本次耀变')
  }
  const sharpen = /^全队拥有\[[^\]]+\]效果的角色造成的锐化伤害提升(\d+(?:\.\d+)?)%$/.exec(c)
  if (sharpen) return gain('锐化增伤', sharpen[1], TEAM, '仅拥有该效果的角色生效，请按实际持有情况启用')
  const branch = /分支[-－](\[[^\]]+[：:][^\]]+\])[：:]重击命中\[[^\]]+\]状态下的敌人时$/.exec(prev)
  const extra = /^额外造成等同于(\d+(?:\.\d+)?)%攻击力的伤害$/.exec(c)
  if (branch && extra) return gain('直伤倍率提升', extra[1], SELF, '只限该分支的重击命中指定状态', { owner: branch[1], damageType: 'normal' })
  return namedHit(clauses, index, selfNames)
}
