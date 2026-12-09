/** Reply contract shared by the changelog and site information endpoints. */
export async function readHomeApiResponse<T>(response: Response): Promise<T> {
  const statusError = `请求失败: ${response.status}`
  let json: { code?: number; message?: string; data?: T } | null
  try {
    json = await response.json()
  } catch {
    throw new Error(response.ok ? '服务器响应格式无效' : statusError)
  }
  if (!response.ok || json?.code !== 200) {
    const message = typeof json?.message === 'string' ? json.message : ''
    throw new Error(message || statusError)
  }
  return json.data as T
}
