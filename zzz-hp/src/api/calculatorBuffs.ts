import { SKILL_FORMULA_VERSION } from '@shared/skillDefinition.js'
import type {
  AgentBuffDoc,
  BangbooBuffDoc,
  CalculatorBuffData,
  CalculatorBuffImportSummary,
  DamageEventMode,
  DriveDiscBuffDoc,
  Skill,
  SkillGroup,
  WengineBuffDoc,
} from '@/types/calculator'
import { handleAdminSessionExpired, withAdminAuthHeaders } from '@/utils/adminAuth'
import { findRetiredSkillField } from '@shared/skillTargets.js'
import {
  findIncompatibleSkillMultiplierFields,
  SKILL_TALENT_LEVEL_KEYS,
} from '@shared/skillDefinition.js'

interface ApiResponse<T> {
  code: number
  message: string
  data: T
  /** 冲突响应里后端会额外平铺这两个字段（409 / error='stale'） */
  error?: string
  updatedAt?: string | null
}

export class CalculatorBuffApiError extends Error {
  status: number
  apiCode: string

  constructor(message: string, status: number, apiCode = '') {
    super(message)
    this.name = 'CalculatorBuffApiError'
    this.status = status
    this.apiCode = apiCode
  }
}

/**
 * 保存被拒：库里的行已经被其它操作更新（后端 HTTP 409 / `error: 'stale'`）。
 *
 * 管理端「角色增益」面板保存时会提交整份 7 档 mindscapeBuffs；面板打开期间库里被
 * 批量脚本、SQL 之类改过，再写回去就是整份旧覆盖。所以后端拒绝写入，前端必须
 * **不提示保存成功**，改为提示刷新，并把 `updatedAt`（库里当前值）带出来备查。
 */
export class StaleWriteError extends CalculatorBuffApiError {
  /** 可识别标记：`err.code === 'stale'` */
  code = 'stale' as const
  /** 库里当前最新 updated_at（ISO），可能为 null（例如行已被删） */
  updatedAt: string | null

  constructor(message: string, updatedAt: string | null = null) {
    super(message, 409, 'STALE_WRITE')
    this.name = 'StaleWriteError'
    this.updatedAt = updatedAt
  }
}

/** 把 409 / stale 响应统一成可识别错误 */
export function isStaleWriteError(err: unknown): err is StaleWriteError {
  if (err instanceof StaleWriteError) return true
  return (
    err instanceof CalculatorBuffApiError &&
    (err.status === 409 || err.apiCode === 'STALE_WRITE')
  )
}

/** 稳定机器码形如 `SKILL_MIGRATION_REQUIRED`；普通中文错误文案不会匹配。 */
const MACHINE_API_CODE_PATTERN = /^[A-Z][A-Z0-9_]*$/

function readApiCode(data: unknown): string {
  if (!data || typeof data !== 'object') return ''
  const record = data as { code?: unknown; error?: unknown }
  if (typeof record.code === 'string' && record.code) return record.code
  // 旧版后端把稳定错误码放在 `data.error`（如 503 的 SKILL_MIGRATION_REQUIRED）。
  return typeof record.error === 'string' && MACHINE_API_CODE_PATTERN.test(record.error)
    ? record.error
    : ''
}

function readStaleMarker(json: ApiResponse<unknown>): string {
  const fromData =
    json.data && typeof json.data === 'object' && 'error' in json.data
      ? (json.data as { error?: unknown }).error
      : undefined
  if (typeof fromData === 'string') return fromData
  return typeof json.error === 'string' ? json.error : ''
}

function readStaleUpdatedAt(json: ApiResponse<unknown>): string | null {
  const fromData =
    json.data && typeof json.data === 'object' && 'updatedAt' in json.data
      ? (json.data as { updatedAt?: unknown }).updatedAt
      : undefined
  for (const candidate of [fromData, json.updatedAt]) {
    if (typeof candidate === 'string' && candidate) return candidate
  }
  // 行已被删时后端给 null
  return null
}

async function requestJson<T>(input: RequestInfo, init?: RequestInit): Promise<T> {
  const headers = withAdminAuthHeaders(init?.headers)
  const requestHeaders = new Headers(headers)
  if (init?.method && init.method !== 'GET') requestHeaders.set('X-Skill-Formula-Version', SKILL_FORMULA_VERSION)
  const response = await fetch(input, { ...init, headers: requestHeaders })
  let json: ApiResponse<T>
  try {
    json = (await response.json()) as ApiResponse<T>
  } catch {
    throw new CalculatorBuffApiError(`请求失败: ${response.status}`, response.status)
  }
  if (!response.ok || json.code !== 200) {
    const apiCode = readApiCode(json.data)
    // 会话已被服务器判死：同步清掉本地登录态，路由守卫才不会拿旧标记拦人
    if (response.status === 401 || apiCode === 'ADMIN_AUTH_REQUIRED') {
      handleAdminSessionExpired()
    }
    // 保存并发保护：409 / error='stale' → 可识别的 StaleWriteError（含后端给的 updatedAt）
    if (response.status === 409 || readStaleMarker(json) === 'stale') {
      throw new StaleWriteError(
        json.message || '数据已被其它操作更新',
        readStaleUpdatedAt(json),
      )
    }
    throw new CalculatorBuffApiError(
      json.message || `请求失败: ${response.status}`,
      response.status,
      apiCode,
    )
  }
  return json.data
}

export function isAdminAuthError(err: unknown): boolean {
  return (
    err instanceof CalculatorBuffApiError &&
    (err.status === 401 || err.apiCode === 'ADMIN_AUTH_REQUIRED')
  )
}

export async function fetchCalculatorBuffs(): Promise<CalculatorBuffData> {
  const data = await requestJson<CalculatorBuffData>('/api/calculator-buffs')
  if (findRetiredSkillField(data)) {
    throw new Error('计算器数据仍为旧版格式，请完成招式目标迁移并使用新版后端。')
  }
  return data
}

/** 保存角色时的请求体：`baseUpdatedAt` = 加载该行时拿到的 `updatedAt`（乐观锁基准） */
export type AgentBuffSavePayload = AgentBuffDoc & { baseUpdatedAt?: string }

export async function saveAgentBuff(doc: AgentBuffSavePayload): Promise<AgentBuffDoc> {
  return requestJson<AgentBuffDoc>('/api/calculator-buffs/agents', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(doc),
  })
}

export const SKILL_LIBRARY_MIGRATION_REQUIRED_CODE = 'SKILL_MIGRATION_REQUIRED'

/** 后端招式库仍有未切换旧行：把该特定错误抛给 store，避免用空目录掩盖待切换状态。 */
export function isSkillLibraryMigrationRequiredError(err: unknown): boolean {
  return (err instanceof CalculatorBuffApiError && err.apiCode === SKILL_LIBRARY_MIGRATION_REQUIRED_CODE)
}

/**
 * 现行招式定义（Spec §2.2）的读取问题列表：模式、修正、极性须显式且合法，
 * 且不得带退役非决算字段。空数组表示已切换。
 */
export function findPresetSkillDefinitionProblems(skill: unknown): string[] {
  if (!skill || typeof skill !== 'object' || Array.isArray(skill)) return ['skill']
  const record = skill as Record<string, unknown>
  const problems: string[] = []
  const mode = record.multiplierMode
  if (mode !== 'fixed' && mode !== 'growth' && mode !== 'event') problems.push('multiplierMode')
  const correction = record.multiplierCorrectionPercent
  if (typeof correction !== 'number' || !Number.isFinite(correction) || correction <= 0) {
    problems.push('multiplierCorrectionPercent')
  }
  if (typeof record.isPolarDisorder !== 'boolean') problems.push('isPolarDisorder')
  const talentKey = record.multiplierTalentLevelKey
  if (mode === 'growth') {
    if (typeof talentKey !== 'string' || !(SKILL_TALENT_LEVEL_KEYS as readonly string[]).includes(talentKey)) {
      problems.push('multiplierTalentLevelKey')
    }
  } else if (talentKey != null) {
    problems.push('multiplierTalentLevelKey')
  }
  const baseMult = record.baseMult
  if (mode === 'event' && baseMult !== 0) problems.push('baseMult')
  if (mode === 'fixed' && (typeof baseMult !== 'number' || !Number.isFinite(baseMult))) {
    problems.push('baseMult')
  }
  problems.push(...findIncompatibleSkillMultiplierFields(record))
  return problems
}

export async function fetchPresetSkills(): Promise<Skill[]> {
  const skills = await requestJson<Skill[]>('/api/calculator-buffs/skills')
  if (!Array.isArray(skills)) {
    throw new CalculatorBuffApiError('招式库返回格式错误', 502)
  }
  // 较旧后端可能仍用 HTTP 200 返回旧定义；此时不能当已切换目录使用。
  const unswitched = skills.filter((skill) => findPresetSkillDefinitionProblems(skill).length > 0)
  if (unswitched.length > 0) {
    const ids = unswitched.map((skill) => String(skill?.id ?? '未知')).slice(0, 5).join('、')
    throw new CalculatorBuffApiError(
      `招式库仍是迁移前旧格式（${ids}），需要执行一次性迁移后才能读取`,
      503,
      SKILL_LIBRARY_MIGRATION_REQUIRED_CODE,
    )
  }
  return skills
}

export async function savePresetSkill(doc: Skill): Promise<Skill> {
  // 表单已移除固有倍率 / 清空修正时显式传 null；省略字段的调用仍保留库内原值。
  const payload: Record<string, unknown> = { ...doc }
  if (Object.hasOwn(doc, 'intrinsicMultipliers')) {
    payload.intrinsicMultipliers = doc.intrinsicMultipliers ?? null
  }
  if (Object.hasOwn(doc, 'multiplierCorrectionPercent') && doc.multiplierCorrectionPercent === undefined) {
    payload.multiplierCorrectionPercent = null
  }
  return requestJson<Skill>('/api/calculator-buffs/skills', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function deletePresetSkill(id: string): Promise<void> {
  await requestJson<{ id: string }>(`/api/calculator-buffs/skills/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

export async function fetchPresetSkillGroups(): Promise<SkillGroup[]> {
  return requestJson<SkillGroup[]>('/api/calculator-buffs/skill-groups')
}

export async function savePresetSkillGroup(doc: SkillGroup): Promise<SkillGroup> {
  return requestJson<SkillGroup>('/api/calculator-buffs/skill-groups', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(doc),
  })
}

export async function deletePresetSkillGroup(id: string): Promise<void> {
  await requestJson<{ id: string }>(
    `/api/calculator-buffs/skill-groups/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  )
}

export async function fetchDamageEventModes(): Promise<DamageEventMode[]> {
  return requestJson<DamageEventMode[]>('/api/calculator-buffs/damage-event-modes')
}

export async function saveDamageEventMode(doc: DamageEventMode): Promise<DamageEventMode> {
  return requestJson<DamageEventMode>('/api/calculator-buffs/damage-event-modes', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(doc),
  })
}

export async function deleteDamageEventMode(id: string): Promise<void> {
  await requestJson<{ id: string }>(
    `/api/calculator-buffs/damage-event-modes/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  )
}

export async function deleteAgentBuff(id: string): Promise<void> {
  await requestJson<{ id: string }>(`/api/calculator-buffs/agents/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

export async function saveWengineBuff(doc: WengineBuffDoc, previousId?: string): Promise<WengineBuffDoc> {
  const suffix = previousId ? '/' + encodeURIComponent(previousId) : ''
  return requestJson<WengineBuffDoc>('/api/calculator-buffs/wengines' + suffix, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(doc),
  })
}

export async function deleteWengineBuff(id: string): Promise<void> {
  await requestJson<{ id: string }>(`/api/calculator-buffs/wengines/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

export async function saveBangbooBuff(doc: BangbooBuffDoc, previousId?: string): Promise<BangbooBuffDoc> {
  const suffix = previousId ? '/' + encodeURIComponent(previousId) : ''
  return requestJson<BangbooBuffDoc>('/api/calculator-buffs/bangboos' + suffix, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(doc),
  })
}

export async function deleteBangbooBuff(id: string): Promise<void> {
  await requestJson<{ id: string }>(`/api/calculator-buffs/bangboos/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

export async function saveDriveDiscBuff(doc: DriveDiscBuffDoc, previousId?: string): Promise<DriveDiscBuffDoc> {
  const suffix = previousId ? '/' + encodeURIComponent(previousId) : ''
  return requestJson<DriveDiscBuffDoc>('/api/calculator-buffs/drive-discs' + suffix, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(doc),
  })
}

export async function deleteDriveDiscBuff(id: string): Promise<void> {
  await requestJson<{ id: string }>(`/api/calculator-buffs/drive-discs/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

export async function fetchCalculatorBuffSnapshot(): Promise<CalculatorBuffData> {
  return requestJson<CalculatorBuffData>('/api/calculator-buffs/export')
}

export async function importCalculatorBuffSnapshotFile(
  file: File,
): Promise<CalculatorBuffImportSummary> {
  const form = new FormData()
  form.append('file', file)
  return requestJson<CalculatorBuffImportSummary>('/api/calculator-buffs/import', {
    method: 'POST',
    body: form,
  })
}
