import type { Skill, SkillGroup } from '@/types/calculator'
import { convertLegacySchemeInput } from '@shared/legacySchemeConversion.js'
import { getDefaultCalculatorStorage, type CalculatorStorage } from '@/utils/calculatorStorage'
import { exportOriginalArchive, V6_DATABASE } from '@/utils/calculatorStorageMigration'
import { previewV6Upgrade } from '@/utils/calculatorV6Upgrade'
import { importDamageCalcHistoryIntoStorage } from '@/utils/damageCalcHistory'

export interface LegacySchemeAutoUpgradeOptions {
  storage?: CalculatorStorage
  factory?: IDBFactory
  readPresetSkills: () => Promise<Skill[]>
  readPresetGroups: () => Promise<SkillGroup[]>
  readPresetAgents: () => Promise<{ id: string; profession?: string | null }[]>
  getLegacyItem?: (key: string) => string | null
}

export interface LegacySchemeAutoUpgradeResult {
  upgraded: boolean
  message: string
}

function errorText(error: unknown) {
  return error instanceof Error && error.message ? error.message : String(error)
}

function isFreshLibrary(snapshot: {
  draft?: unknown
  currentSchemeId?: unknown
  schemeList?: unknown[]
  store?: { schemes?: Record<string, unknown>; dirs?: Record<string, unknown> }
  customSkills?: unknown[]
  customGroups?: unknown[]
}) {
  return (
    !snapshot.draft &&
    !snapshot.currentSchemeId &&
    (snapshot.schemeList?.length ?? 0) === 0 &&
    Object.keys(snapshot.store?.schemes ?? {}).length === 0 &&
    Object.keys(snapshot.store?.dirs ?? {}).length === 0 &&
    (snapshot.customSkills?.length ?? 0) === 0 &&
    (snapshot.customGroups?.length ?? 0) === 0
  )
}

/**
 * 新库为空时自动把浏览器里的旧方案迁入新版库，免去手动取回原件再导入。
 *
 * - 原库 / 旧 localStorage 都保持原样，不自动删除；
 * - 目标库已有任何内容时不做自动合并，留给「方案库 → 更多 → 旧版方案升级…」里的手动入口。
 */
export async function autoUpgradeLegacySchemeLibrary(
  options: LegacySchemeAutoUpgradeOptions,
): Promise<LegacySchemeAutoUpgradeResult | null> {
  const storage = options.storage ?? getDefaultCalculatorStorage()
  const factory = options.factory ?? globalThis.indexedDB
  try {
    if (!isFreshLibrary(await storage.readFullSnapshot())) return null
  } catch {
    return null
  }

  let hasV6 = false
  try {
    if (factory && typeof factory.databases === 'function') {
      hasV6 = (await factory.databases()).some((db) => db.name === V6_DATABASE)
    }
  } catch {
    /* 无法枚举原库时按旧档原件路径尝试 */
  }
  if (hasV6) {
    try {
      const presetSkills = await options.readPresetSkills()
      const presetGroups = await options.readPresetGroups()
      const upgrade = await previewV6Upgrade({
        chooseFlow: () => {
          throw new Error('存在需要手动选择的流程序号')
        },
        storage,
        factory,
        presetSkills,
        presetGroups,
      })
      if (upgrade.merge) return null
      const report = await upgrade.commit()
      if (report.errors.length) {
        return {
          upgraded: false,
          message: `检测到 v6 方案库，自动升级未完成：${report.errors.join('；')}。可在「方案库 → 更多 → 旧版方案升级…」手动升级。`,
        }
      }
      const detail = upgrade.notices.length ? `（${upgrade.notices.slice(0, 4).join('；')}）` : ''
      return {
        upgraded: true,
        message: `已自动升级 v6 方案库：${upgrade.count} 份方案${detail}。v6 原件仍保留，可在「方案库 → 更多 → 旧版方案升级…」取回。`,
      }
    } catch (error) {
      return {
        upgraded: false,
        message: `检测到 v6 方案库，自动升级未完成：${errorText(error)}。可在「方案库 → 更多 → 旧版方案升级…」手动升级。`,
      }
    }
  }

  let archiveJson: string
  try {
    archiveJson = await exportOriginalArchive({ factory, getLegacyItem: options.getLegacyItem })
  } catch {
    return null
  }
  let raw: unknown
  try {
    raw = JSON.parse(archiveJson)
  } catch {
    return null
  }
  try {
    const [presetSkills, presetGroups, presetAgents] = await Promise.all([
      options.readPresetSkills(),
      options.readPresetGroups(),
      options.readPresetAgents(),
    ])
    const conversion = convertLegacySchemeInput(raw, { presetSkills, presetGroups, presetAgents })
    if (conversion.error || !conversion.converted || !conversion.pack) return null
    const report = await importDamageCalcHistoryIntoStorage(JSON.stringify(conversion.pack), {
      storage,
      mode: 'replace',
      presetSkills,
      presetGroups,
      presetAgents,
    })
    if (report.errors.length) {
      return {
        upgraded: false,
        message: `检测到旧版方案库，自动转换未完成：${report.errors.join('；')}。可在「方案库 → 更多 → 旧版方案升级…」取回旧版原件后手动导入。`,
      }
    }
    const summary = conversion.notices.slice(0, 5).join('；')
    return {
      upgraded: true,
      message: `已自动转换旧版方案库并导入：${report.added} 份方案${summary ? `（${summary}）` : ''}。旧原件仍保留，可在「方案库 → 更多 → 旧版方案升级…」取回。`,
    }
  } catch (error) {
    return {
      upgraded: false,
      message: `检测到旧版方案库，自动转换未完成：${errorText(error)}。可在「方案库 → 更多 → 旧版方案升级…」取回旧版原件后手动导入。`,
    }
  }
}
