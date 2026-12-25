import type { BossInfoRecord } from '@/api/bossInfo'
import type { DefenseSeason } from '@/types/defense'
import type { PhaseData } from '@/types/history'
import type { DamageEnemyInput } from '@/utils/enemyResistance'
import { effectSummaryLabel } from '@/utils/buffEffect'
import { buffStatLabelOf } from '@/utils/buffStatZones'
import {
  environmentBuffSourceKey, listCrisisEnvironmentBuffs, listDefenseEnvironmentBuffs, type EnvironmentBuffEntry,
} from '@/utils/environmentBuffCalc'
import {
  mapBossInfoToDamageEnemyInput, mapBossRecordToDamageEnemyInput, type BossRecordLike,
} from '@/utils/enemyInputFromBoss'

export type TargetMode = 'base' | 'defense' | 'crisis'

export interface BattleField {
  name: string
  text: string
  sourceKey: string
  ready: boolean
  recordId?: number
  fieldSetId?: string | null
}

export interface BattleTarget {
  key: string
  label: string
  record: BossRecordLike
  roomId?: string
  battleRoomId?: string
  wave?: number
  field?: BattleField
}

export interface BattleSelection {
  enemy: DamageEnemyInput
  mode: 'none' | 'defense' | 'crisis'
  periodId: string
  frontierId: string
  version: string
  target?: BattleTarget
  choice?: BattleField
}

export interface BattleCatalog {
  crisis: PhaseData[]
  defense: DefenseSeason[]
  error: string
}

export interface BattleContext extends BattleCatalog {
  mode: BattleSelection['mode'] | 'deduction'
  periodId: string
  frontierId: string
  enemy: DamageEnemyInput
  choiceId?: number
  description: string
  location: string
  warning: string
}

export function baseTargets(records: BossInfoRecord[]): BattleTarget[] {
  return records.map(record => ({
    key: String(record.id), label: '基础怪物', record,
  }))
}

// 有些场地只录入了结构化效果。无说明时沿用汇总的效果文案，不捏造描述或数值。
function fieldDetails(catalog: EnvironmentBuffEntry[], key: string, text?: string) {
  const entry = catalog.find(e => e.sourceKey === key)
  return {
    sourceKey: key, ready: !!entry,
    text: text?.trim() || entry?.effectBlocks.map(block => block.note?.trim() ||
      block.effects.map(effect => effectSummaryLabel(effect, buffStatLabelOf)).join('\n')).join('\n') || '',
  }
}

// 列表按实际房间和怪物构建，不能按是否已有结构化效果过滤。
export function crisisTargets(period: PhaseData): BattleTarget[] {
  const catalog = listCrisisEnvironmentBuffs(period)
  return period.enemies.flatMap(e => {
    if (e.isEmpty || !e.bossName) return []
    const sourceKey = environmentBuffSourceKey('boss-field', e.bossName)
    const label = e.isHardRoom ? '绝境' : e.room ? '房间 ' + e.room : e.label
    return [{
      key: [period.id, e.room, e.recordId].join('/'), label, roomId: e.room,
      record: {
        id: e.recordId, boss_name: e.bossName, boss_image: e.imageUrl,
        defense: e.defense, weakness: e.weakness, resistance: e.resistance,
        resistance_high: e.resistanceHigh, stagger_multiplier: e.staggerMultiplier,
        version: period.version, phase: phaseNumber(period.phase), room: e.room,
      },
      field: {
        ...fieldDetails(catalog, sourceKey, e.fieldBuff?.text),
        name: e.fieldBuff?.name || '首领场地增益', fieldSetId: e.fieldBuffSetId,
      },
    }]
  })
}

export function crisisChoices(period: PhaseData): (BattleField | null)[] {
  const catalog = listCrisisEnvironmentBuffs(period)
  return [1, 2, 3].map(index => {
    const item = period.buffs.find((b, i) => (b.buffIndex ?? i + 1) === index)
    if (!item || item.isEmpty || item.recordId == null || !item.name) return null
    const sourceKey = environmentBuffSourceKey('crisis', String(item.recordId))
    return {
      ...fieldDetails(catalog, sourceKey, item.buffText || item.lines?.join('\n')),
      recordId: item.recordId, name: item.name,
    }
  })
}

export function defenseTargets(season: DefenseSeason, frontierId: string): BattleTarget[] {
  const frontier = season.frontiers.find(f => f.id === frontierId)
  if (!frontier) return []
  const catalog = listDefenseEnvironmentBuffs(season, { frontierId })
  return frontier.rooms.flatMap((room, i) => {
    const buff = room.roomBuff
    const sourceKey = buff?.recordId != null ? environmentBuffSourceKey('defense-room', String(buff.recordId)) : ''
    const field = {
      ...fieldDetails(catalog, sourceKey, buff?.buffText || buff?.lines?.join('\n')),
      name: buff?.name || '房间场地增益', recordId: buff?.recordId,
    }
    const result: BattleTarget[] = []
    for (const battle of room.battleRooms) {
      battle.waves.forEach((wave, w) => {
        wave.enemies.forEach((enemy, j) => {
          if (!enemy.name) return
          const label = ['房间 ' + (i + 1), room.battleRooms.length > 1 ? battle.label : '',
            '第 ' + (w + 1) + ' 波', enemy.isBoss ? '首领' : ''].filter(Boolean).join(' · ')
          const target = {
            key: [season.seasonId, frontierId, room.id, battle.id, w, enemy.id ?? j].join('/'),
            label, roomId: room.id, battleRoomId: battle.id, wave: w + 1, field,
            record: {
              id: enemy.id, boss_name: enemy.name, boss_image: enemy.imageUrl,
              defense: enemy.defense, weakness: enemy.weakness, resistance: enemy.resistance,
              resistance_high: enemy.resistanceHigh,
              version: season.version, phase: phaseNumber(season.phase), room: String(i + 1),
            },
          }
          if (enemy.isBoss) result.unshift(target)
          else result.push(target)
        })
      })
    }
    return result
  })
}

export function phaseNumber(phase: string) {
  return phase.replace(/\D/g, '') || phase
}

export function targetParameters(mode: TargetMode, target: BattleTarget, current: DamageEnemyInput,
  info?: BossInfoRecord | null): DamageEnemyInput {
  if (mode === 'base') return mapBossInfoToDamageEnemyInput(target.record, current)
  const record = target.record
  return {
    ...mapBossRecordToDamageEnemyInput(record, info, current),
    bossRecordLabel: [mode === 'crisis' ? '危局' : '防卫战', record.version, '第' + record.phase + '期',
      target.label, record.boss_name].join(' · '),
  }
}
