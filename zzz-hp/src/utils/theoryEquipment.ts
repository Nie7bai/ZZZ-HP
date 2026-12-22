import { AGENT_ELEMENTS } from '@/constants/agentElements'
import { fifthBonusId } from './gameAffixRules'
import type { AffixCounts, PanelStats } from '@/types/calculatorPanel'
import { createEmptyAffixCounts, hasCompleteAffixCounts, normalizeBlankAffixCounts } from '@/types/calculatorPanel'
import type { AgentPanelSources } from '@/types/damageCalcHistory'
import { resolveActivePanelSourceKind, writeAffixInputsIntoSource, writePanelSource } from './agentPanelSources'
import type { buildAllocationRows } from './affixOptimizer'
import { computeExternalPanelFromAffixes, firstPanelDifference, type AffixPanelCalcInput } from './affixPanelCalc'
import { formatCalcDecimal, roundCalc, sameCalcValue } from './calcNumberFormat'
import { FINAL_PREVIEW_FIELDS } from './teamPanelPreview'
import { additionalPairs, restoreFifthElement, AFFIX_VALUE_PER_COUNT, type DiscBuild } from './driveDiscBuild'
import { restoreImportedConvertForDisplay } from './panelImportConvertBaked'
import type { TheoryMode } from './theoryLoadout'

export interface TheorySelection {
  index: number
  agentId: string
  mode: TheoryMode
  ctx: Omit<AffixPanelCalcInput, 'affixCounts'>
  rows: ReturnType<typeof buildAllocationRows>
  after: PanelStats
}

export type PrepareTheory = (result: TheorySelection) => {
  description: string
  suggestedName: string
  folder: string
  apply: () => void
  saveAs: (name: string) => Promise<string>
}

// 面板导入只能知道原始总值，不能从总值猜出已有词条。沿用该来源的折算规则。
function appendToImported(after: PanelStats, source: AgentPanelSources) {
  const panel = restoreImportedConvertForDisplay(after, source, 'imported')
  const baked: NonNullable<AgentPanelSources['importedConvertBaked']> = {}
  for (const key of Object.keys(source.importedConvertBaked ?? {}) as (keyof typeof baked)[]) {
    const field = key as keyof PanelStats
    const value = panel[field]
    const base = after[field]
    if (value != null && base != null && !sameCalcValue(value, base)) baked[key] = roundCalc(value - base)
  }
  return writePanelSource(source, 'imported', panel, {
    source: 'manual', importedAt: Date.now(), importedConvertBaked: baked,
  })
}

// 理论结果没有逐盘分配信息。只保留汇总配置能表达的套装与五号位属性，不创建库存盘。
function summaryBuild(build?: DiscBuild): DiscBuild | undefined {
  if (!build) return undefined
  return {
    individual: false, pieces: [], extraPairs: [...additionalPairs(build)],
    element: build.individual ? build.pieces.find(p => p.slot === 5)?.element : build.element,
  }
}

/** 应用与另存共用同一份独立结果，不在预览或保存副本时修改槽位、原面板或仓库。 */
export function buildTheoryEquipment(result: TheorySelection, source?: AgentPanelSources) {
  const { ctx, mode, rows, after } = result
  const { fourPieceDriveDiscId, twoPieceDriveDiscId, discBuild } = ctx.driveDiscSelection
  const mains = { ...ctx.driveDiscMainStats }
  const rebuild = mode === 'rebuild'
  if (rebuild && (fourPieceDriveDiscId === 'none' || twoPieceDriveDiscId === 'none')) {
    throw new Error('结果含假设套装，无法写入角色。请选用实际套装后重新求解。')
  }
  const counts = createEmptyAffixCounts()
  if (mode === 'append') {
    if (discBuild?.individual) {
      for (const piece of discBuild.pieces) {
        for (const sub of piece.subs) counts[sub.key] += 1 + sub.upgrades
      }
    } else if (resolveActivePanelSourceKind(source) !== 'imported') {
      const original = source?.affixCounts && normalizeBlankAffixCounts(source.affixCounts)
      if (!hasCompleteAffixCounts(original)) throw new Error('原配装的副词条不完整，请先在角色配置中补齐档数。')
      Object.assign(counts, original)
    }
  }
  for (const { entry, rolls } of rows) {
    if (rebuild && entry.id.startsWith('main:slot')) continue
    const key = entry.target.slice('panel:'.length) as keyof AffixCounts
    if (!entry.target.startsWith('panel:') || !Object.hasOwn(counts, key) ||
        entry.group !== '副词条' || !sameCalcValue(entry.perRoll, AFFIX_VALUE_PER_COUNT[key])) {
      throw new Error('「' + entry.label + '」无法按游戏词条写入，请改用游戏默认词条重新求解。')
    }
    counts[key] += rolls
  }
  if (mode === 'append' && source && resolveActivePanelSourceKind(source) === 'imported') {
    return {
      gear: {}, sources: appendToImported(after, source),
      description: '将新增属性计入「面板导入」的总值，保留原有的「词条导入」数据。',
    }
  }
  // 重建的套装和主属性都来自胜出上下文。逐盘转汇总时保留原盘元素。
  const selected = rebuild ? AGENT_ELEMENTS.find(element => rows.some(r => r.entry.id === fifthBonusId(element))) : undefined
  const build = restoreFifthElement(summaryBuild(discBuild), mains.slot5MainStat, selected ?? ctx.mainAgentElement)
  if (selected && (mains.slot5MainStat !== 'dmgBonus' || selected !== build?.element)) {
    throw new Error('五号盘增伤元素与求解结果不一致，未更改配置。请重新求解。')
  }
  if (mains.slot5MainStat === 'dmgBonus' && !build?.element) {
    throw new Error('五号盘缺少增伤元素，无法写入。请确认角色属性后重新求解。')
  }
  const gear = { fourPieceDriveDiscId, twoPieceDriveDiscId, discBuild: build }
  const panel = computeExternalPanelFromAffixes({ ...ctx, driveDiscSelection: gear, affixCounts: counts })
  const diff = firstPanelDifference(panel, after)
  if (diff) {
    const label = FINAL_PREVIEW_FIELDS.find(field => field.key === diff)?.label ?? diff
    const show = (value: number | null) => value == null ? '未知' : formatCalcDecimal(value)
    throw new Error(`汇总词条无法完整还原${label}，求解值为 ${show(after[diff])}，写入值为 ${show(panel[diff])}。未更改配置。`)
  }
  const sources = writeAffixInputsIntoSource(
    writePanelSource(source, 'affixDerived', panel, { source: 'affix', importedAt: Date.now() }),
    { affixCounts: counts, affixDriveDiscMainStats: mains },
  )
  const description = {
    append: '保留套装和主属性，在原有副词条上追加本次分配。',
    reallocate: '保留套装和主属性，用本次分配替换原有副词条。',
    rebuild: '使用求解得到的套装、4～6 号位主属性和副词条。',
  }[mode]
  return { gear, sources, description: description + '结果写入「词条导入」，不改动驱动盘仓库。' }
}
