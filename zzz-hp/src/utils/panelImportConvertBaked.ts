import type {
  AgentBuffDoc,
  BangbooBuffDoc,
  CharacterAttrKey,
  DriveDiscBuffDoc,
  WengineBuffDoc,
} from '@/types/calculator'
import { fillPanelStatsDefaults, isPlaceholderExternalPanel, type PanelStats } from '@/types/calculatorPanel'
import type { AgentPanelSources } from '@/types/damageCalcHistory'
import { roundCalc } from '@/utils/calcNumberFormat'
import { createEmptyBuffStatModifiers, createEmptyRefinementMods } from '@/utils/calculatorUi'
import { resolveConvertValueDetail } from '@/utils/buffEffect'
import {
  panelToConvertAttrValues,
  collectAllBuffEffects,
  resolveCollectedEffectSourceSlot,
  type PanelCalcContext,
} from '@/utils/panelBuffCalc'
import { fillSkillTalentLevels, type SkillTalentLevels } from '@/utils/skillTalentLevels'

/**
 * 「面板导入」的数字里**已经含着的**转模折算。
 *
 * 为什么要有它：局外面板是从游戏角色面板抄来的，而游戏角色面板已经把「初始属性 → 初始属性」
 * 这类被动折算进显示值了（例：挽昼核心被动「每 1% 初始暴击伤害 → 0.35% 初始暴击率」）。
 * 计算器则按「面板是折算前的初始面板」建模 —— 转模效果会再折算一次，于是同一条被动被算两遍：
 * 面板填 80% 暴击、150% 爆伤，转模再加 52.5% → 局内 132.5%，比游戏里高出一整份折算。
 *
 * 做法：导入时把这份折算量记进 `AgentPanelSources.importedConvertBaked`，**取面板给计算时扣掉**，
 * 再由转模效果照常加回。这样：
 * - 局内最终面板重新等于用户填的数字；
 * - 加一条爆伤词条时，转模照常按 35% 折算（一条爆伤 ≈ 0.7 条暴击的边际收益自然涌现）；
 * - 词条导入那份不含折算，不受影响（`resolveActivePanel` 只对 `imported` 生效）。
 *
 * 为什么只登记下面这张表里的机制：哪些转模会出现在游戏角色面板上，取决于具体被动文案
 * （有的只进战斗面板，有的只落在减防 / 异放等非面板属性上）。未逐条核对前一律反算会改错数。
 */
const IMPORTED_CONVERT_BAKED_RULES: readonly { stat: CharacterAttrKey; from: CharacterAttrKey }[] = [
  // 挽昼（sunbringer）/ 克拉蕾（claret）核心被动：初始暴击伤害 → 初始暴击率，每 1% 折算 0.35%
  { stat: 'critRate', from: 'critDmg' },
]

/** 面板导入折算用的空邦布（邦布不参与角色自身面板的折算） */
export const EMPTY_BANGBOO_DOC: BangbooBuffDoc = {
  id: 'none',
  name: '未选择',
  avatar_image: null,
  effects: [],
  refinementEffects: createEmptyRefinementMods().map(() => []),
  fixedMods: createEmptyBuffStatModifiers(),
  refinementMods: createEmptyRefinementMods(),
}

export interface ImportedConvertBakedEntry {
  effectId: string
  /** 效果块名（展示用，如「核心被动：梦现=源质重构」） */
  blockName: string
  stat: CharacterAttrKey
  from: CharacterAttrKey
  ratioPercent: number
  amount: number
}

/**
 * 该槽位面板导入时**已经含着**的转模折算（逐效果）。
 *
 * 只看该角色自己的装备/影画（`collectAllBuffEffects` 按 `mainSlotIndex` 取），
 * 且不读勾选状态：游戏面板里含不含折算与「这一条在工具里勾没勾」无关。
 */
export function collectImportedConvertBaked(
  ctx: PanelCalcContext,
  slotIndex: number,
  panel: PanelStats,
  options?: { skillTalentLevels?: Partial<SkillTalentLevels> | null },
): ImportedConvertBakedEntry[] {
  const panelValues = panelToConvertAttrValues(fillPanelStatsDefaults(panel))
  const slot = ctx.teamSlots[slotIndex]
  const levels = slot?.agentId
    ? fillSkillTalentLevels(options?.skillTalentLevels ?? ctx.skillTalentLevelsByAgent?.[slot.agentId], slot.rank)
    : undefined
  const entries: ImportedConvertBakedEntry[] = []
  for (const item of collectAllBuffEffects(ctx)) {
    const effect = item.effect
    if (effect.kind !== 'convert' || !effect.convert) continue
    if (effect.extraGain || item.sourceKey.startsWith('extra-')) continue
    if ((effect.convert.panelSource ?? 'external') !== 'external') continue
    // 只有落在提供者自己面板上的转模才会烘进这份面板；全队转模加在受益者身上
    if (effect.applyTarget !== 'self') continue
    // 默认关闭的条件型效果不进游戏面板
    if (effect.enabledDefault === false) continue
    if (resolveCollectedEffectSourceSlot(item) !== slotIndex) continue
    const rule = IMPORTED_CONVERT_BAKED_RULES.find(
      (entry) => entry.stat === effect.stat && entry.from === effect.convert!.from,
    )
    if (!rule) continue
    const detail = resolveConvertValueDetail(
      effect,
      panelValues,
      { external: panelValues },
      levels,
    )
    if (!detail.amount) continue
    entries.push({
      effectId: effect.id,
      blockName: item.blockName,
      stat: rule.stat,
      from: rule.from,
      ratioPercent: detail.ratioPercent,
      amount: detail.amount,
    })
  }
  return entries
}

/** 逐效果 → 按属性汇总（正数 = 面板里已经多算了这么多） */
export function sumImportedConvertBaked(
  entries: readonly ImportedConvertBakedEntry[],
): Partial<Record<CharacterAttrKey, number>> {
  const totals: Partial<Record<CharacterAttrKey, number>> = {}
  for (const entry of entries) {
    totals[entry.stat] = roundCalc((totals[entry.stat] ?? 0) + entry.amount)
  }
  return totals
}

/** 从面板里扣掉已含的折算（返回新对象；没有折算时原样返回） */
export function applyImportedConvertBaked(
  panel: PanelStats,
  baked?: Partial<Record<CharacterAttrKey, number>> | null,
): PanelStats {
  if (!baked) return panel
  let next: PanelStats | null = null
  for (const [key, amount] of Object.entries(baked) as [CharacterAttrKey, number][]) {
    if (!Number.isFinite(amount) || amount === 0) continue
    const attr = key as keyof PanelStats
    const current = panel[attr]
    if (typeof current !== 'number' || !Number.isFinite(current)) continue
    next ??= { ...panel }
    next[attr] = roundCalc(current - amount)
  }
  return next ?? panel
}

/**
 * 展示用：把「面板导入时已折算掉」的那部分按**当前面板**重算后加回去。
 *
 * 计算取数是折算前基准（见 `applyImportedConvertBaked`），但界面上的「局外面板」
 * 要和角色配置卡片一致、显示游戏里那份。按存储面板推出比例（折算量 ÷ 来源属性），
 * 再用当前面板的来源属性重算，因此扫掠改了爆伤时也能拿到正确的转换后暴击率。
 * 只对**面板导入**那份生效（它存的就是游戏面板）；词条导入那份走
 * `restoreAffixDerivedConvertForDisplay`，按当前词条推导出的面板实时折算。
 */
export function restoreImportedConvertForDisplay(
  panel: PanelStats,
  sources: AgentPanelSources | undefined,
  kind: AgentPanelSources['active'],
): PanelStats {
  if (kind !== 'imported') return panel
  const baked = sources?.importedConvertBaked
  const stored = sources?.importedPanel
  if (!baked || !stored) return panel
  let next: PanelStats | null = null
  for (const rule of IMPORTED_CONVERT_BAKED_RULES) {
    const amount = baked[rule.stat]
    const storedFrom = stored[rule.from as keyof PanelStats]
    if (typeof amount !== 'number' || !Number.isFinite(amount) || !amount) continue
    if (typeof storedFrom !== 'number' || !Number.isFinite(storedFrom) || storedFrom <= 0) continue
    const ratio = amount / storedFrom
    const currentFrom = panel[rule.from as keyof PanelStats]
    const currentStat = panel[rule.stat as keyof PanelStats]
    if (typeof currentFrom !== 'number' || !Number.isFinite(currentFrom)) continue
    if (typeof currentStat !== 'number' || !Number.isFinite(currentStat)) continue
    next ??= { ...panel }
    next[rule.stat as keyof PanelStats] = roundCalc(currentStat + ratio * currentFrom)
  }
  return next ?? panel
}

/**
 * 展示用：给「词条导入」推导出来的局外面板补上转模折算。
 *
 * 词条导入面板是由词条数算出的**折算前**初始面板，转模由核心被动在局内加回，所以它本身
 * 不含折算；但游戏角色面板显示的是折算后的值，用户对着两份数字比较时会以为转模没生效。
 * 这里只改展示通道：按当前面板实时算出折算量加回去（加一条爆伤词条时暴击率同步变化），
 * 计算基准仍走 `resolveActivePanel` 的折算前面板。
 */
export function restoreAffixDerivedConvertForDisplay(
  panel: PanelStats,
  ctx: PanelCalcContext,
  slotIndex: number,
  options?: { skillTalentLevels?: Partial<SkillTalentLevels> | null },
): PanelStats {
  const baked = sumImportedConvertBaked(
    collectImportedConvertBaked(ctx, slotIndex, panel, options),
  )
  let next: PanelStats | null = null
  for (const [key, amount] of Object.entries(baked) as [CharacterAttrKey, number][]) {
    if (!Number.isFinite(amount) || amount === 0) continue
    const attr = key as keyof PanelStats
    const current = panel[attr]
    if (typeof current !== 'number' || !Number.isFinite(current)) continue
    next ??= { ...panel }
    next[attr] = roundCalc(current + amount)
  }
  return next ?? panel
}

export interface ImportedConvertBakedBackfillInput {
  slotPanels: Record<string, AgentPanelSources>
  teamSlots: PanelCalcContext['teamSlots']
  agents: AgentBuffDoc[]
  wengines: WengineBuffDoc[]
  driveDiscs: DriveDiscBuffDoc[]
  skillTalentLevelsByAgent?: Record<string, Partial<SkillTalentLevels> | null>
}

/**
 * 老数据补算：此前存的「面板导入」没有折算记录，载入时按同一张规则表补一次。
 *
 * - 已有 `importedConvertBaked`（哪怕是空对象）= 算过了，不再动；
 * - 找不到该角色的文档（目录还没加载完）时不写，留到下次载入再算；
 * - 不修 `affixDerivedPanel`：词条导入那份本来就不含折算。
 */
export function backfillImportedConvertBaked(
  input: ImportedConvertBakedBackfillInput,
): Record<string, AgentPanelSources> {
  const next: Record<string, AgentPanelSources> = { ...input.slotPanels }
  for (const [agentId, sources] of Object.entries(next)) {
    if (!sources?.importedPanel) continue
    if (sources.importedConvertBaked !== undefined) continue
    // 占位面板（4008/9873/48.2/186）不是用户数据，不参与折算
    if (isPlaceholderExternalPanel(sources.importedPanel)) continue
    const slotIndex = input.teamSlots.findIndex((slot) => slot.agentId === agentId)
    if (slotIndex < 0) continue
    if (!input.agents.some((agent) => agent.id === agentId)) continue
    const entries = collectImportedConvertBaked(
      {
        teamSlots: input.teamSlots,
        agents: input.agents,
        wengines: input.wengines,
        driveDiscs: input.driveDiscs,
        bangboo: EMPTY_BANGBOO_DOC,
        bangbooRefine: 1,
        mainSlotIndex: slotIndex,
      },
      slotIndex,
      sources.importedPanel,
      { skillTalentLevels: input.skillTalentLevelsByAgent?.[agentId] ?? null },
    )
    next[agentId] = { ...sources, importedConvertBaked: sumImportedConvertBaked(entries) }
  }
  return next
}

/** 已录面板的折算归属于结果属性。仅重新录入的属性才采用这次装备下的折算。 */
export function mergeImportedConvertBaked(
  previous: AgentPanelSources | undefined,
  recorded: ReadonlySet<string>,
  current: Partial<Record<CharacterAttrKey, number>>,
) {
  if (!previous?.importedPanel) return current
  const result = { ...previous.importedConvertBaked }
  for (const key of recorded) {
    const attr = key as CharacterAttrKey
    if (current[attr] == null) delete result[attr]
    else result[attr] = current[attr]
  }
  return result
}
