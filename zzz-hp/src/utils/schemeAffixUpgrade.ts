import type { AgentBuffDoc, DriveDiscBuffDoc, WengineBuffDoc } from '@/types/calculator'
import type { DamageCalcHistoryEntry } from '@/types/damageCalcHistory'
import {
  createEmptyAffixCounts, fillPanelStatsDefaults, normalizeAffixDriveDiscMainStats,
  resetSchemeExcludedPanelFields, type PanelStats,
} from '@/types/calculatorPanel'
import { materializeSchemePanels } from './damageCalcHistory'
import { computeExternalPanelFromTeamSlot } from './affixPanelCalc'
import { getInvalidAffixDriveDiscMainSlots } from './affixDriveDiscConfig'
import { normalizeBlankAffixCounts, resolveActivePanelSourceKind } from './agentPanelSources'
import { roundCalc, sameCalcValue } from './calcNumberFormat'
import type { CalculatorStorage } from './calculatorStorage'
import { catalogNameConflictType, type CatalogSnapshot } from './damageCalcCatalog'
import { v4Expected } from './damageCalcCatalogIdentity'
import { allPairIds, discInputs, fifthElement, restoreFifthElement, validSlotDiscs } from './driveDiscBuild'

type Catalog = { agents: AgentBuffDoc[]; wengines: WengineBuffDoc[]; driveDiscs: DriveDiscBuffDoc[] }
type Change = { owner: string; key: keyof PanelStats; before: number | null; after: number | null }
type Candidate = { id: string; entry: DamageCalcHistoryEntry; changes: Change[]; notes: string[]; review: boolean }
export interface AffixUpgradePreview {
  snapshot: CatalogSnapshot
  candidates: Candidate[]
  skipped: { name: string; reason: string }[]
}

// 只用于用户明确发起的转换。正常载入与求解写回仍严格比对保存值。
function convertTeam(entry: DamageCalcHistoryEntry, catalog: Catalog, changes: Change[], notes: string[]) {
  // 在独立副本上统一归位，保留原始词条供下面的完整性检查。
  materializeSchemePanels(entry)
  const seen = new Set<string>()
  let hasAffix = false
  for (const [index, slot] of entry.teamSlots.entries()) {
    if (!slot?.agentId) continue
    const source = entry.slotPanels?.[slot.agentId]
    if (!source?.affixDerivedPanel || resolveActivePanelSourceKind(source) !== 'affixDerived') continue
    hasAffix = true
    const agent = catalog.agents.find(a => a.id === slot.agentId)
    if (!agent?.basePanel) return '缺少角色资料 ' + slot.agentId
    const owner = agent.name
    if (seen.has(slot.agentId)) return owner + ' 在队伍中重复'
    seen.add(slot.agentId)
    if (slot.wengineId && slot.wengineId !== 'none' && !catalog.wengines.some(w => w.id === slot.wengineId))
      return owner + ' 缺少音擎资料'
    const counts = source.affixCounts && normalizeBlankAffixCounts(source.affixCounts)
    if (!counts || (Object.keys(createEmptyAffixCounts()) as (keyof typeof counts)[])
      .some(key => !Number.isFinite(counts[key]) || counts[key] < 0)) return owner + ' 副词条不完整'
    if (Object.keys(counts).some(key => counts[key as keyof typeof counts] !== source.affixCounts?.[key as keyof typeof counts])) {
      notes.push(owner + ' 空白副词条按 0 档保存')
    }
    const mains = normalizeAffixDriveDiscMainStats(source.affixDriveDiscMainStats)
    const invalid = getInvalidAffixDriveDiscMainSlots(mains)
    if (invalid.length) return owner + ' 的 ' + invalid.join('、') + ' 号位主属性无效'
    const priorBuild = slot.discBuild
    const build = restoreFifthElement(priorBuild, mains.slot5MainStat, agent.element)
    if (mains.slot5MainStat === 'dmgBonus' && !fifthElement(build)) return owner + ' 缺少五号位元素'
    if (build !== priorBuild) notes.push(owner + ' 五号位增伤元素补为' + fifthElement(build))
    if (build) slot.discBuild = build
    if (!validSlotDiscs(slot)) return owner + ' 驱动盘配置无效'
    const ids = allPairIds(slot.fourPieceDriveDiscId, slot.twoPieceDriveDiscId, build)
    if (build?.individual) {
      const actual = discInputs(build.pieces)
      if (Object.values(counts).some(n => n !== 0) || (Object.keys(actual) as (keyof typeof actual)[])
        .some(key => actual[key] !== mains[key])) return owner + ' 逐盘记录与汇总值不符'
      ids.push(...build.pieces.map(piece => piece.setId))
    }
    if (ids.some(id => !catalog.driveDiscs.some(d => d.id === id))) return owner + ' 缺少套装资料'
    const saved = resetSchemeExcludedPanelFields(fillPanelStatsDefaults(source.affixDerivedPanel))
    const current = resetSchemeExcludedPanelFields(computeExternalPanelFromTeamSlot({
      ...catalog, slot, overrideAffix: { affixCounts: counts, affixDriveDiscMainStats: mains },
    }))
    for (const key of Object.keys(current) as (keyof PanelStats)[]) {
      const before = saved[key], after = current[key]
      if (after != null && !Number.isFinite(after)) return owner + ' 计算资料不完整'
      if (!sameCalcValue(before, after)) changes.push({ owner, key, before, after })
    }
    source.affixCounts = counts
    source.affixDriveDiscMainStats = mains
    source.affixDerivedPanel = current
    if (index === entry.activeSlot) entry.panelState.externalPanel = current
  }
  if (!hasAffix) return '没有使用词条导入的队员'
  if (!changes.length && !notes.length) return '面板已一致'
}

function requiresReview({ key, before, after }: Change) {
  if (key === 'anomalyControl' && before != null && Math.floor(before) === after) return false
  if (key === 'impact' && before === 0 && after == null) return false
  return after == null || before !== roundCalc(after, 2)
}

export async function previewAffixUpgrades(storage: CalculatorStorage, catalog: Catalog): Promise<AffixUpgradePreview> {
  const snapshot = await storage.readCatalogSnapshot()
  const rows = await storage.readSchemes(snapshot.schemeList.map(s => s.id))
  const result: AffixUpgradePreview = { snapshot, candidates: [], skipped: [] }
  const destinations = new Set<string>()
  for (const { id, entry, revision } of rows) {
    const folder = entry.folder ?? ''
    const name = (folder ? folder + '/' : '') + entry.name
    const copyName = entry.name.replaceAll('/', '／') + '（新配装）'
    const destination = folder + '/' + copyName
    if (snapshot.schemeRevisions[id] !== revision) throw new Error('方案已变化，请重新预览')
    const changes: Change[] = []
    const notes: string[] = []
    // readSchemes 返回独立的存储副本，预览不操作页面、当前草稿或原记录。
    const reason = convertTeam(entry, catalog, changes, notes)
      || (catalogNameConflictType(snapshot, folder, copyName, 'scheme') ? '同名新版已存在' : '')
      || (destinations.has(destination) ? '转换后重名，请先改名' : '')
    if (reason) {
      result.skipped.push({ name, reason })
      continue
    }
    delete entry.sharedPresetId
    destinations.add(destination)
    result.candidates.push({
      id, changes, notes, review: changes.some(requiresReview),
      entry: { ...entry, id: '', origin: 'user', name: copyName },
    })
  }
  return result
}

export function saveAffixUpgrades(storage: CalculatorStorage, preview: AffixUpgradePreview, ids: string[]) {
  const selected = new Set(ids)
  const copies = preview.candidates.filter(row => selected.has(row.id))
  if (!copies.length || copies.length !== selected.size) throw new Error('请重新选择要转换的方案')
  const folders = copies.map(row => row.entry.folder ?? '')
  const savedAt = Date.now()
  return storage.commitSchemeIdentityBatchV4({
    expected: v4Expected(preview.snapshot, undefined, folders, ids),
    createSchemes: copies.map(row => ({ clientKey: row.id, entry: { ...row.entry, savedAt } })),
  })
}
