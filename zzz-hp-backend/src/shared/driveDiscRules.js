import { AGENT_ELEMENTS } from './agentElements.js'

export const AFFIX_DRIVE_DISC_SLOT_1_HP = 2200
export const AFFIX_DRIVE_DISC_SLOT_2_ATK = 316
/** S 级满级 3 号位固定防御力 */
export const AFFIX_DRIVE_DISC_SLOT_3_DEF = 184

export const DRIVE_DISC_SLOT_4_OPTIONS = /** @type {const} */ ([
  { id: 'critDmg', label: '爆伤 48%', value: 48 },
  { id: 'critRate', label: '暴击 24%', value: 24 },
  { id: 'externalAtkPercent', label: '局外攻击力 30%', value: 30 },
  { id: 'externalHpPercent', label: '局外生命值 30%', value: 30 },
  { id: 'mastery', label: '精通 92', value: 92 },
  { id: 'externalDefPercent', label: '局外防御力 48%', value: 48 },
])

export const DRIVE_DISC_SLOT_5_OPTIONS = /** @type {const} */ ([
  { id: 'externalAtkPercent', label: '局外攻击力 30%', value: 30 },
  { id: 'externalHpPercent', label: '局外生命值 30%', value: 30 },
  { id: 'externalDefPercent', label: '局外防御力 48%', value: 48 },
  { id: 'penRate', label: '穿透率 24%', value: 24 },
  { id: 'dmgBonus', label: '增伤 30%', value: 30 },
])

export const DRIVE_DISC_SLOT_6_OPTIONS = /** @type {const} */ ([
  { id: 'externalAtkPercent', label: '局外攻击力 30%', value: 30 },
  { id: 'externalHpPercent', label: '局外生命值 30%', value: 30 },
  { id: 'externalDefPercent', label: '局外防御力 48%', value: 48 },
  { id: 'anomalyControl', label: '异常掌控 30%', value: 30 },
  { id: 'impact', label: '冲击力 18%', value: 18 },
  { id: 'energyRegen', label: '能量恢复 60%', value: 60 },
])

export const AFFIX_VALUE_PER_COUNT = {
  hpFlat: 112,
  hpPercent: 3,
  atkFlat: 19,
  atkPercent: 3,
  defFlat: 15,
  defPercent: 4.8,
  pen: 9,
  critRate: 2.4,
  critDmg: 4.8,
  mastery: 9,
}

export const rankLevels = { S: 15, A: 12, B: 9 }
export const discRollValues = {
  S: AFFIX_VALUE_PER_COUNT,
  A: {
    hpFlat: 79,
    atkFlat: 15,
    defFlat: 10,
    hpPercent: 2,
    atkPercent: 2,
    defPercent: 3.2,
    pen: 6,
    critRate: 1.6,
    critDmg: 3.2,
    mastery: 6,
  },
  B: {
    hpFlat: 39,
    atkFlat: 7,
    defFlat: 5,
    hpPercent: 1,
    atkPercent: 1,
    defPercent: 1.6,
    pen: 3,
    critRate: 0.8,
    critDmg: 1.6,
    mastery: 3,
  },
}
const lowerMain = {
  hpFlat: [1468, 734],
  atkFlat: [212, 104],
  defFlat: [124, 60],
  externalHpPercent: [20, 10],
  externalAtkPercent: [20, 10],
  externalDefPercent: [32, 16],
  critDmg: [32, 16],
  critRate: [16, 8],
  mastery: [60, 32],
  penRate: [16, 8],
  dmgBonus: [20, 10],
  anomalyControl: [20, 10],
  impact: [12, 6],
  energyRegen: [40, 20],
}
const options = [
  [{ id: 'hpFlat', label: '生命值', value: AFFIX_DRIVE_DISC_SLOT_1_HP }],
  [{ id: 'atkFlat', label: '攻击力', value: AFFIX_DRIVE_DISC_SLOT_2_ATK }],
  [{ id: 'defFlat', label: '防御力', value: AFFIX_DRIVE_DISC_SLOT_3_DEF }],
  DRIVE_DISC_SLOT_4_OPTIONS,
  DRIVE_DISC_SLOT_5_OPTIONS,
  DRIVE_DISC_SLOT_6_OPTIONS,
]

export function discOptions(slot, rank) {
  return (options[slot - 1] ?? []).map((o) => ({
    id: o.id,
    label: o.label.split(' ')[0],
    value: rank === 'S' ? o.value : lowerMain[o.id][rank === 'A' ? 0 : 1],
  }))
}

export function discSelection(pieces) {
  const counts = new Map()
  for (const p of pieces) counts.set(p.setId, (counts.get(p.setId) ?? 0) + 1)
  const fourPieceDriveDiscId = [...counts].find(([, n]) => n >= 4)?.[0] ?? 'none'
  const pairs = [...counts]
    .filter(([id, n]) => n >= 2 && id !== fourPieceDriveDiscId)
    .map(([id]) => id)
    .sort()
  return { fourPieceDriveDiscId, twoPieceDriveDiscId: pairs[0] ?? 'none', extraPairs: pairs.slice(1) }
}

const idValid = (value) => typeof value === 'string' && value.trim() !== '' && value !== 'none'
export function discBuildError(build) {
  if (
    !build ||
    typeof build.individual !== 'boolean' ||
    !Array.isArray(build.pieces) ||
    !Array.isArray(build.extraPairs) ||
    build.extraPairs.length > 2 ||
    !build.extraPairs.every(idValid) ||
    new Set(build.extraPairs).size !== build.extraPairs.length ||
    (build.element !== undefined && !AGENT_ELEMENTS.includes(build.element))
  )
    return '套装或元素无效'
  if (
    (!build.individual && build.pieces.length) ||
    (build.individual && (build.extraPairs.length || build.element))
  )
    return '两种录入方式不能叠加'
  const ids = new Set(),
    slots = new Set()
  for (const p of build.pieces) {
    if (
      !p ||
      (p.inventory !== undefined && p.inventory !== true) ||
      !idValid(p.id) ||
      ids.has(p.id) ||
      !Number.isInteger(p.slot) ||
      p.slot < 1 ||
      p.slot > 6 ||
      slots.has(p.slot)
    )
      return '单盘编号或位置无效、重复'
    ids.add(p.id)
    slots.add(p.slot)
    const prefix = p.slot + ' 号位 · '
    if (!idValid(p.setId)) return prefix + '请选择套装'
    if (
      typeof p.rank !== 'string' ||
      !Object.hasOwn(rankLevels, p.rank) ||
      !Number.isInteger(p.level) ||
      p.level < 0 ||
      p.level > rankLevels[p.rank]
    )
      return prefix + '请核对品质和等级'
    const main = discOptions(p.slot, p.rank).find((o) => o.id === p.main)
    if (
      !main ||
      (p.main === 'dmgBonus'
        ? !p.element || !AGENT_ELEMENTS.includes(p.element)
        : p.element !== undefined)
    )
      return prefix + '请核对主属性和元素'
    if (p.level === rankLevels[p.rank] && p.mainValue !== undefined)
      return prefix + '满级主属性应按品质计算'
    if (
      p.level < rankLevels[p.rank] &&
      !(typeof p.mainValue === 'number' && p.mainValue > 0 && p.mainValue <= main.value)
    )
      return prefix + '请填写当前主属性数值'
    if (
      !Array.isArray(p.subs) ||
      p.subs.length > 4 ||
      p.subs.some(
        (s) =>
          !s ||
          typeof s.key !== 'string' ||
          !Object.hasOwn(discRollValues.S, s.key) ||
          !Number.isInteger(s.upgrades) ||
          s.upgrades < 0 ||
          s.upgrades > Math.floor(p.level / 3),
      )
    )
      return prefix + '请核对副属性强化次数'
    const mainKey = p.main.replace(/^external([A-Z])/, (_, letter) => letter.toLowerCase())
    if (new Set([mainKey, ...p.subs.map((s) => s.key)]).size !== p.subs.length + 1)
      return prefix + '主副属性不可重复'
    const total = p.subs.reduce((n, s) => n + s.upgrades + 1, 0)
    const min = rankLevels[p.rank] / 3 - 2 + Math.floor(p.level / 3)
    if (total < min || total > min + 1 || p.subs.length !== Math.min(total, 4))
      return prefix + '副属性合计应为 ' + min + ' 或 ' + (min + 1) + ' 档，每条初始计 1 档'
  }
  return ''
}

export function validSlotDiscs(slot) {
  const b = slot?.discBuild
  if (b === undefined) return true
  if (discBuildError(b)) return false
  if (!b.individual)
    return (
      !b.extraPairs.length ||
      (slot.fourPieceDriveDiscId === 'none' &&
        !b.extraPairs.includes(slot.twoPieceDriveDiscId ?? 'none'))
    )
  const sets = discSelection(b.pieces)
  return (
    sets.fourPieceDriveDiscId === slot.fourPieceDriveDiscId &&
    sets.twoPieceDriveDiscId === slot.twoPieceDriveDiscId
  )
}

export function occupiedBy(team, active, id) {
  return team.findIndex(
    (slot, index) => index !== active && slot?.discBuild?.pieces.some((p) => p.id === id),
  )
}
export function uniqueEquippedDiscs(team) {
  return team.every(
    (slot, index) =>
      !slot?.discBuild?.pieces.some((p) => p.inventory && occupiedBy(team, index, p.id) >= 0),
  )
}
