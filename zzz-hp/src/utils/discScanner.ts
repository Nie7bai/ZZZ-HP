import { AGENT_ELEMENTS } from '@/constants/agentElements'
import {
  discBuildError,
  discOptions,
  discRollValues,
  rankLevels,
  type DriveDiscPiece,
} from './driveDiscBuild'
import { discSignature, type InventoryItem } from './discInventory'
import { newLocalId } from './resolvedHit'

// ZZZ-Scanner.Next/Scanning/DriveDiscExport.cs uses numbers for flat values
// and percentage strings for ratios, including the two forms of 攻击力.
const stats = new Map<string, string>([
  ['生命值', 'hpFlat'],
  ['生命值%', 'hpPercent'],
  ['攻击力', 'atkFlat'],
  ['攻击力%', 'atkPercent'],
  ['防御力', 'defFlat'],
  ['防御力%', 'defPercent'],
  ['异常精通', 'mastery'],
  ['穿透值', 'pen'],
  ['暴击率%', 'critRate'],
  ['暴击伤害%', 'critDmg'],
  ['穿透率%', 'penRate'],
  ['能量自动回复%', 'energyRegen'],
  ['冲击力%', 'impact'],
  ['异常掌控%', 'anomalyControl'],
])
function record(raw: unknown): raw is Record<string, unknown> {
  return !!raw && typeof raw === 'object' && !Array.isArray(raw)
}
function attribute(raw: unknown) {
  if (!record(raw) || Object.keys(raw).length !== 1) throw Error('属性格式错误')
  const [name, rawValue] = Object.entries(raw)[0]!
  const percent = typeof rawValue === 'string' && /^\d+(\.\d+)?%$/.test(rawValue)
  const value = percent ? Number(rawValue.slice(0, -1)) : rawValue
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
    throw Error(name + ' 数值无效')
  const element = percent
    ? AGENT_ELEMENTS.find((e) => name === e + '属性伤害加成' || name === e + '伤害加成')
    : undefined
  const key = element ? 'dmgBonus' : stats.get(name + (percent ? '%' : ''))
  if (!key) throw Error('无法识别属性或单位 ' + name)
  return { key, value, element }
}
const mainKeys = new Map([
  ['atkPercent', 'externalAtkPercent'],
  ['hpPercent', 'externalHpPercent'],
  ['defPercent', 'externalDefPercent'],
])
function parseDisc(raw: unknown, sets: Map<string, string>): DriveDiscPiece {
  if (!record(raw) || typeof raw.名称 !== 'string') throw Error('缺少套装名称')
  const setId = sets.get(raw.名称)
  if (!setId) throw Error('未知套装 ' + raw.名称)
  const { 槽位: slot, 品质: rank, 等级: level, 最大等级: max, 副属性: subs } = raw
  if (
    (rank !== 'S' && rank !== 'A' && rank !== 'B') ||
    rankLevels[rank] !== max ||
    typeof level !== 'number' ||
    typeof slot !== 'number' ||
    !Number.isInteger(slot) ||
    slot < 1 ||
    slot > 6
  )
    throw Error('品质、等级或槽位无效')
  const { key, value, element } = attribute(raw.主属性)
  const main = mainKeys.get(key) ?? key
  const option = discOptions(slot, rank).find((o) => o.id === main)
  if (!option || (level === max && value !== option.value))
    throw Error('主属性与槽位或满级数值不符')
  if (!Array.isArray(subs) || subs.length > 4) throw Error('副属性列表无效')
  const piece: DriveDiscPiece = {
    id: newLocalId('disc'),
    setId,
    slot,
    rank,
    level,
    main,
    ...(element ? { element } : {}),
    ...(level === max ? {} : { mainValue: value }),
    subs: subs.map((rawSub) => {
      const { key, value } = attribute(rawSub)
      const rolls = discRollValues[rank]
      if (!Object.hasOwn(rolls, key)) throw Error('副属性类型错误')
      const sub = key as keyof typeof rolls
      const count = value / rolls[sub]
      if (Math.abs(count - Math.round(count)) > 1e-6) throw Error('副属性数值与强化档位不符')
      return { key: sub, upgrades: Math.round(count) - 1 }
    }),
  }
  const error = discBuildError({ individual: true, pieces: [piece], extraPairs: [] })
  if (error) throw Error(error)
  return piece
}

export function previewScannerFile(
  text: string,
  catalog: { id: string; name: string }[],
  existing: InventoryItem[],
) {
  const rows: unknown = JSON.parse(text)
  if (!Array.isArray(rows) || !rows.length || rows.length > 10000)
    throw Error('请选择 ZZZ-Scanner.Next 的 export.json（1 至 10000 张）')
  const sets = new Map(catalog.map((s) => [s.name, s.id]))
  const rose = sets.get('荆棘玫瑰')
  if (rose && !sets.has('棘刺玫瑰')) sets.set('棘刺玫瑰', rose)
  // 扫描序号随排序变化。按数量一对一抵扣，保留同批中多出的同属性盘。
  const remaining = new Map<string, number>()
  for (const { piece } of existing) {
    const sig = discSignature(piece)
    remaining.set(sig, (remaining.get(sig) ?? 0) + 1)
  }
  const added: InventoryItem[] = [],
    matched: InventoryItem[] = [],
    errors: string[] = []
  rows.forEach((row, index) => {
    try {
      const piece = parseDisc(row, sets)
      const sig = discSignature(piece)
      const count = remaining.get(sig) ?? 0
      if (count) remaining.set(sig, count - 1)
      ;(count ? matched : added).push({ piece, locked: false, tag: '扫盘' })
    } catch (e) {
      errors.push('第 ' + (index + 1) + ' 张 · ' + (e instanceof Error ? e.message : String(e)))
    }
  })
  return { added, matched, errors }
}
