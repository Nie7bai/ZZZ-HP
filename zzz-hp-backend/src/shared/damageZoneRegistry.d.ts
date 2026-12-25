import type { resolveSkillDamageFormula } from './skillDefinition.js'

interface Stat {
  key: string
  storageKey?: string
  label: string
  defaultValue: number
  unit: 'flat' | 'percent' | 'factor'
  merge: string
  hint?: string
}
interface ZoneNode {
  outputUnit?: Stat['unit']
  key: string
  label: string
  algorithm: 'panel' | 'event' | 'percentSum' | 'scaledPercentSum'
  inputs: Record<string, { kind: 'node' | 'stat' | 'context'; key: string }>
  evaluate?: (...values: number[]) => number
  curtain?: {
    agentId: string
    keyword: string
    names: string[]
    threshold: number
    lowCap: number
    highCap: number
  }
  group?: string
  field?: string
  order: number
  providers: 'all' | 'owner' | 'team'
  cap?: number
  floor?: number
}
type Formula = ReturnType<typeof resolveSkillDamageFormula> & {
  key: string
  combine: (
    base: number,
    bonus: number,
    mult: number,
    special?: number | object,
    extra?: number,
    directBonus?: number,
  ) => number
  finals: string[]
  self?: string[]
  products: ZoneNode[]
}
export const damageZoneRegistry: {
  options: readonly { id: string; label: string; tier: 1 | 2 | 3 }[]
  stats: Record<string, Stat>
  nodes: Record<string, ZoneNode>
  formulas: Record<string, Formula>
  products: ZoneNode[]
}
export const fixedFields: Stat[]
export const fixedStatKeys: string[]
export function registeredFormula(type: string): Formula
export const CUSTOM_BUFF_STAT_KEY_PATTERN: RegExp
export const factorKeys: string[]
export function requiredBuffDamageTypes(stat?: string | null): readonly ['sharpen'] | undefined
export const anomalyKinds: string[]
