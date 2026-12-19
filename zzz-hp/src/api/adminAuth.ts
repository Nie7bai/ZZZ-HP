interface AdminLoginResult {
  code: number
  message: string
  data: { authenticated: boolean; token?: string } | null
}

const serviceUnavailable = '暂时无法连接后端服务，请确认服务已启动后重试'

export async function loginAdmin(password: string) {
  let response: Response
  let body: AdminLoginResult | null
  try {
    response = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    })
    // 开发代理连不上后端时可能返回空的 502 响应。
    body = await response.json()
  } catch {
    throw new Error(serviceUnavailable)
  }

  if (typeof body?.code !== 'number') throw new Error(serviceUnavailable)
  if (!response.ok || body.code < 200 || body.code >= 300) {
    throw new Error(body.message || '登录失败，请稍后重试')
  }
  if (!body.data) throw new Error('登录响应异常，请稍后重试')
  return body.data
}
