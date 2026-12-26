import type { Skill, SkillGroup } from '@/types/calculator'
import { convertLegacySchemeInput } from '@shared/legacySchemeConversion.js'
import { getDefaultCalculatorStorage, type CalculatorStorage } from '@/utils/calculatorStorage'
import {
  detectLegacyArchiveSources,
  exportOriginalArchive,
  markLegacyAutoUpgradeDone,
  readLegacyAutoUpgradeState,
} from '@/utils/calculatorStorageMigration'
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

/**
 * 把浏览器里的旧方案迁入新版库（v6 方案库优先于更早的旧版原件）。
 *
 * - 新版库已有方案时按合并方式导入（相同内容跳过，已有方案保留）；
 * - 每类旧数据只自动处理一次，成功后记标记，避免刷新时重复合并；
 * - 原库 / 旧 localStorage 都保持原样，不自动删除。
 */
export async function autoUpgradeLegacySchemeLibrary(
  options: LegacySchemeAutoUpgradeOptions,
): Promise<LegacySchemeAutoUpgradeResult | null> {
  const storage = options.storage ?? getDefaultCalculatorStorage()
  const factory = options.factory ?? globalThis.indexedDB
  const sources = await detectLegacyArchiveSources({ factory, getLegacyItem: options.getLegacyItem }).catch(() => null)
  if (!sources) return null
  const done = readLegacyAutoUpgradeState()

  if (sources.hasV6) {
    if (done.v6) return null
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
      const report = await upgrade.commit()
      if (report.errors.length) {
        return {
          upgraded: false,
          message: `检测到 v6 方案库，自动升级未完成：${report.errors.join('；')}。可在「方案库 → 更多 → 旧版方案升级…」手动升级。`,
        }
      }
      markLegacyAutoUpgradeDone('v6')
      const detail = upgrade.notices.length ? `（${upgrade.notices.slice(0, 4).join('；')}）` : ''
      const v6Message = `已自动升级 v6 方案库：处理 ${upgrade.count} 份方案${detail}。v6 原件仍保留，可在「方案库 → 更多 → 旧版方案升级…」取回。`
      if (sources.hasLegacy) {
        // 更早的旧版原件尚未转换，不能标记为已迁移，也不能当作无问题提示关闭。
        return {
          upgraded: false,
          message: `${v6Message} 浏览器里还有更早的旧版原件未转换，核对前请勿清理旧档；可在「方案库 → 更多 → 旧版方案升级…」处理。`,
        }
      }
      return { upgraded: true, message: v6Message }
    } catch (error) {
      return {
        upgraded: false,
        message: `检测到 v6 方案库，自动升级未完成：${errorText(error)}。可在「方案库 → 更多 → 旧版方案升级…」手动升级。`,
      }
    }
  }

  if (!sources.hasLegacy || done.legacy) return null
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
    if (conversion.error) {
      return {
        upgraded: false,
        message: `检测到旧版方案库，自动转换未完成：${conversion.error}。旧原件保持原样，可在「方案库 → 更多 → 旧版方案升级…」中核对处理。`,
      }
    }
    if (!conversion.converted || !conversion.pack) return null
    const skipped = conversion.skipped ?? []
    if (skipped.length) {
      return {
        upgraded: false,
        message: `检测到旧版方案库，自动转换未完成：以下旧方案无法自动转换，已跳过：${skipped.slice(0, 5).join('；')}${skipped.length > 5 ? ` 等 ${skipped.length} 份` : ''}。未导入任何方案，旧原件保持原样，请在「方案库 → 更多 → 旧版方案升级…」中核对处理。`,
      }
    }
    const report = await importDamageCalcHistoryIntoStorage(JSON.stringify(conversion.pack), {
      storage,
      mode: 'merge',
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
    markLegacyAutoUpgradeDone('legacy')
    const summary = conversion.notices.slice(0, 5).join('；')
    return {
      upgraded: true,
      message: `已自动转换旧版方案库并导入：新增 ${report.added} 份方案${summary ? `（${summary}）` : ''}。旧原件仍保留，可在「方案库 → 更多 → 旧版方案升级…」取回。`,
    }
  } catch (error) {
    return {
      upgraded: false,
      message: `检测到旧版方案库，自动转换未完成：${errorText(error)}。可在「方案库 → 更多 → 旧版方案升级…」取回旧版原件后手动导入。`,
    }
  }
}
