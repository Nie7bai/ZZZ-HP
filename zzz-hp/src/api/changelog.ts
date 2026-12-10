import { withAdminAuthHeaders } from '@/utils/adminAuth'
import { readHomeApiResponse } from './homeApiResponse'

export interface ChangelogEntry {
  id: number
  version: string
  title: string
  content: string
  publishedAt: string
  createdAt?: string
  updatedAt?: string
}

export interface ChangelogPayload {
  version: string
  title: string
  content: string
  publishedAt?: string | null
}

async function requestJson<T>(input: RequestInfo, init?: RequestInit): Promise<T> {
  const method = (init?.method || 'GET').toUpperCase()
  const needsAdmin = method !== 'GET' && method !== 'HEAD'
  const headers = needsAdmin ? withAdminAuthHeaders(init?.headers) : init?.headers
  const response = await fetch(input, { ...init, headers })
  return readHomeApiResponse<T>(response)
}

export async function fetchChangelogs(): Promise<ChangelogEntry[]> {
  return requestJson<ChangelogEntry[]>('/api/changelog')
}

export async function createChangelog(payload: ChangelogPayload): Promise<ChangelogEntry> {
  return requestJson<ChangelogEntry>('/api/changelog', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function updateChangelog(
  id: number,
  payload: ChangelogPayload,
): Promise<ChangelogEntry> {
  return requestJson<ChangelogEntry>(`/api/changelog/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function deleteChangelog(id: number): Promise<void> {
  await requestJson<{ id: number }>(`/api/changelog/${id}`, {
    method: 'DELETE',
  })
}
