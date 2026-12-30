import { SCHEME_PACK_VERSION, INCOMPATIBLE_SCHEME, prepareSharedScheme, schemePackFormatError } from '@shared/schemeValidation.js'
import { SKILL_FORMULA_VERSION } from '@shared/skillDefinition.js'
import type { DamageCalcHistoryEntry } from '@/types/damageCalcHistory'
import { CalculatorBuffApiError, fetchPresetSkills } from '@/api/calculatorBuffs'
import { handleAdminSessionExpired, withAdminAuthHeaders } from '@/utils/adminAuth'

/**
 * 共用方案（服务端预设方案）。
 *
 * 读公开；写（导入 / 启停 / 删除）全部带管理员凭据。用户侧拿到的只是只读副本，
 * 点「使用」时由前端复制进本机方案库。
 */

export interface SharedSchemeDoc {
  version: number
  id: string
  name: string
  folder: string
  description: string
  sortOrder: number
  enabled: boolean
  updatedAt?: string
  /** 公开接口带回；管理端列表不带 */
  payload?: DamageCalcHistoryEntry
  dependencies?: Record<string, never>
}

export interface SharedSchemeRecoverySummary {
  id: string
  sourceKey: string
  name: string
  reason: string
  firstSeenAt?: string
}

export interface SharedSchemeImportSummary {
  mode: 'merge' | 'replace'
  imported: number
  skipped: number
  quarantined?: number
  replaced?: boolean
  ids: string[]
}

interface ApiResponse<T> {
  code: number
  message: string
  data: T
}

async function requestJson<T>(
  input: RequestInfo,
  init: RequestInit = {},
  options: { admin?: boolean } = {},
): Promise<T> {
  const headers = options.admin ? withAdminAuthHeaders(init.headers) : (init.headers ?? undefined)
  const requestHeaders = new Headers(headers)
  if (init?.method && init.method !== 'GET') requestHeaders.set('X-Skill-Formula-Version', SKILL_FORMULA_VERSION)
  const response = await fetch(input, { ...init, headers: requestHeaders })
  if (response.status === 404 || response.status === 426) {
    throw new CalculatorBuffApiError('共用方案服务或记录不可用，请核对前后端版本。' + INCOMPATIBLE_SCHEME, response.status)
  }
  let json: ApiResponse<T>
  try {
    json = (await response.json()) as ApiResponse<T>
  } catch {
    throw new CalculatorBuffApiError(`请求失败: ${response.status}`, response.status)
  }
  if (!response.ok || json.code !== 200) {
    if (response.status === 401) handleAdminSessionExpired()
    throw new CalculatorBuffApiError(
      json.message || `请求失败: ${response.status}`,
      response.status,
    )
  }
  return json.data
}

export async function fetchSharedSchemes(): Promise<SharedSchemeDoc[]> {
  const data = await requestJson<{ schemes: SharedSchemeDoc[] }>(`/api/shared-schemes/v${SCHEME_PACK_VERSION}`)
  return data.schemes ?? []
}

export async function fetchAdminSharedSchemes(): Promise<{
  schemes: SharedSchemeDoc[]
  quarantined?: SharedSchemeRecoverySummary[]
}> {
  return requestJson(`/api/shared-schemes/v${SCHEME_PACK_VERSION}/admin`, {}, { admin: true })
}

export async function fetchSharedSchemeRecovery(id: string): Promise<string> {
  const path = `/api/shared-schemes/v${SCHEME_PACK_VERSION}/admin/recovery/${encodeURIComponent(id)}`
  const text = await requestJson<unknown>(path + '?format=json-text', {}, { admin: true })
  if (typeof text !== 'string') throw new Error('请先更新共用方案服务，再下载完整追溯文件')
  return text
}

export async function importSharedSchemesFile(
  file: File,
  mode: 'merge' | 'replace',
): Promise<SharedSchemeImportSummary> {
  if (file.size > 8 * 1024 * 1024) throw new Error('方案包过大（上限 8 MB）')
  const pack = JSON.parse(await file.text())
  const issue = schemePackFormatError(pack)
  if (issue) throw new Error(issue)
  const entries = Object.entries(pack.schemes).map(([key, entry]) => {
    try {
      return { key, prepared: prepareSharedScheme(entry, { publication: true }) }
    } catch (error) {
      throw new Error(key + ' ' + (error instanceof Error ? error.message : String(error)))
    }
  })
  const presets = await fetchPresetSkills()
  const schemes = Object.fromEntries(entries.map(({ key, prepared }) => {
    try {
      return [key, prepared.inspect(presets).entry]
    } catch (error) {
      throw new Error(key + ' ' + String(error))
    }
  }))
  const projected = { type: pack.type, version: pack.version, schemes }
  const form = new FormData()
  form.append('file', new Blob([JSON.stringify(projected)], { type: 'application/json' }), 'shared-schemes.json')
  form.append('mode', mode)
  return requestJson<SharedSchemeImportSummary>(
    `/api/shared-schemes/v${SCHEME_PACK_VERSION}/admin/import`,
    { method: 'POST', body: form },
    { admin: true },
  )
}

export async function updateSharedScheme(
  id: string,
  patch: { enabled?: boolean; name?: string; description?: string; sortOrder?: number },
): Promise<SharedSchemeDoc> {
  return requestJson<SharedSchemeDoc>(
    `/api/shared-schemes/v${SCHEME_PACK_VERSION}/admin/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
    { admin: true },
  )
}

export async function deleteSharedScheme(id: string): Promise<void> {
  await requestJson<{ id: string }>(
    `/api/shared-schemes/v${SCHEME_PACK_VERSION}/admin/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
    { admin: true },
  )
}

interface SharedUpgradePreview {
  imported: number
  recoveryCount: number
  rejected: { oldId: string; name: string; reason: string; recoveryId: string }[]
  assignments: { oldId: string; newId?: string; recoveryId?: string; skillIds?: string[] }[]
  unassigned: unknown[]
  notices: string[]
  conflict: string
}

export interface SharedSchemeOriginals {
  sourceVersion: 7 | 8
  reason: string
  revision: string
  tables: Record<string, unknown[]>
  archived: boolean
  preview: SharedUpgradePreview
}

export async function fetchOriginalSharedSchemes(version?: 7 | 8) {
  return requestJson<SharedSchemeOriginals>(
    `/api/shared-schemes/v${SCHEME_PACK_VERSION}/admin/originals` + (version ? `?version=${version}` : ''), {}, { admin: true })
}

export function upgradeSharedSchemes(revision: string, sourceVersion: 7 | 8) {
  return requestJson<SharedUpgradePreview>(
    `/api/shared-schemes/v${SCHEME_PACK_VERSION}/admin/upgrade`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, sourceVersion }) },
    { admin: true },
  )
}
