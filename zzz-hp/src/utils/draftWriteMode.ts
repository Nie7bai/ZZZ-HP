import type { DamageCalcWorkingDraft } from '@/types/damageCalcHistory'
import type { DraftWriteMode } from '@/utils/calculatorStorage'
import { isDefaultSkillTalentLevels } from '@/utils/skillTalentLevels'

/**
 * 去掉 slots 与保存时间后的草稿主体，用于判断是否只需写 slots / 只需写主体。
 *
 * `savedAt` 每次采集都会变：必须排除，否则「没有改动」也会被当成主体变更而白白写盘。
 */
export function draftBodyForDiff(draft: DamageCalcWorkingDraft): string {
  const { slots: _slots, flowVariants: _flowVariants, savedAt: _savedAt, ...body } = draft
  return JSON.stringify(body)
}

export function draftSlotsForDiff(draft: DamageCalcWorkingDraft): string {
  return JSON.stringify(draft.flowVariants ?? draft.slots ?? null)
}

/**
 * 按与上次成功落盘的差异决定写入范围；完全没变返回 null（同一轮合并，不写盘）。
 *
 * - 单行流程改动只改 slots → `slots-only`
 * - 只改主体 → `body-only`
 * - 两者都改 / 没有基准 → `full`
 */
export function resolveDraftWriteMode(
  next: DamageCalcWorkingDraft,
  baseline: DamageCalcWorkingDraft | null,
): DraftWriteMode | null {
  if (!baseline) return 'full'
  const bodySame = draftBodyForDiff(next) === draftBodyForDiff(baseline)
  const slotsSame = draftSlotsForDiff(next) === draftSlotsForDiff(baseline)
  if (bodySame && slotsSame) return null
  if (bodySame) return 'slots-only'
  if (slotsSame) return 'body-only'
  return 'full'
}
/** 只比较业务配置，查看槽位的外置面板已由 slotPanels 记录。 */
export function businessContent(draft: DamageCalcWorkingDraft) {
  const { savedAt: _time, activeSlot: _view, loadedSchemeId: _id, loadedSchemeRevision: _revision,
    envBuffChecks: _checks, panelState, slotPanels, flowVariants, ...config } = draft
  const { externalPanel: _viewPanel, ...panel }: Partial<NonNullable<DamageCalcWorkingDraft['panelState']>> = panelState ?? {}
  // 只在比较副本里折叠等价的显式上限。原件和手填等级保持原样。
  if (panel.skillTalentLevelsByAgent) {
    const levels = { ...panel.skillTalentLevelsByAgent }
    for (const { agentId, rank } of draft.teamSlots ?? []) {
      if (agentId && levels[agentId] && isDefaultSkillTalentLevels(levels[agentId], rank)) delete levels[agentId]
    }
    panel.skillTalentLevelsByAgent = levels
  }
  const panels = Object.fromEntries(Object.entries(slotPanels ?? {}).map(([agent, panel]) => {
    const { importedAt: _imported, affixDerivedAt: _derived, ...provenance } = panel.provenance ?? {}
    return [agent, { ...panel, provenance }]
  }))
  // 编辑器对短流程补齐三个空槽。比较时同样补齐，不改写文件或隔离原件。
  const flows = flowVariants && {
    ...flowVariants,
    variants: flowVariants.variants.map(variant => {
      if (variant.kind !== 'editable' || variant.slots.length >= 3) return variant
      return { ...variant, slots: Array.from({ length: 3 }, (_, i) => variant.slots[i] ?? { flow: [] }) }
    }),
  }
  return JSON.stringify({ ...config, panel, panels, flows }, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value)
}
