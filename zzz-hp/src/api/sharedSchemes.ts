import { SCHEME_PACK_VERSION, INCOMPATIBLE_SCHEME } from '@shared/schemeValidation.js'
import { SKILL_FORMULA_VERSION } from '@shared/skillDefinition.js'
import type { Skill, SkillGroup } from '@/types/calculator'
import type { DamageCalcHistoryEntry } from '@/types/damageCalcHistory'
import { CalculatorBuffApiError } from '@/api/calculatorBuffs'
import { handleAdminSessionExpired, withAdminAuthHeaders } from '@/utils/adminAuth'

/**
 * 共用方案（服务端预设方案）。
 *
 * 读公开；写（导入 / 启停 / 删除）全部带管理员凭据。用户侧拿到的只是只读副本，
 * 点「使用」时由前端复制进本机方案库。
 */

export interface SharedSchemeDependencies {
  customSkills?: Skill[]
  skillGroups?: SkillGroup[]
}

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
  dependencies?: SharedSchemeDependencies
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
  conversionNotices?: string[]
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

export function fetchSharedSchemeRecovery(id: string): Promise<unknown> {
  return requestJson(`/api/shared-schemes/v${SCHEME_PACK_VERSION}/admin/recovery/${encodeURIComponent(id)}`, {}, { admin: true })
}

export async function importSharedSchemesFile(
  file: File,
  mode: 'merge' | 'replace',
): Promise<SharedSchemeImportSummary> {
  const form = new FormData()
  form.append('file', file)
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

export async function fetchOriginalSharedSchemes() {
  return requestJson<{ reason: string; revision: string; tables: Record<string, unknown[]> }>(
    `/api/shared-schemes/v${SCHEME_PACK_VERSION}/admin/originals`, {}, { admin: true })
}

export function upgradeV6SharedSchemes(revision: string, selections: Record<string, string> = {}) {
  return requestJson<{ imported: number; notices: string[]; choice?: import('@/utils/calculatorV6Upgrade').V6FlowChoice & { schemeId: string } }>(
    `/api/shared-schemes/v${SCHEME_PACK_VERSION}/admin/upgrade-v6`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, selections }) },
    { admin: true },
  )
}
