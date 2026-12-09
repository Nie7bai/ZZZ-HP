import assert from 'node:assert/strict'
import { fetchChangelogs } from '../src/api/changelog.ts'
import { fetchSiteInfoSections } from '../src/api/siteInfo.ts'

const originalFetch = globalThis.fetch
const requesters = [fetchChangelogs, fetchSiteInfoSections]

try {
  for (const request of requesters) {
    globalThis.fetch = async () => new Response('<html>Bad Gateway</html>', { status: 502 })
    await assert.rejects(request, { message: '请求失败: 502' })

    globalThis.fetch = async () => new Response('<html>unexpected</html>')
    await assert.rejects(request, { message: '服务器响应格式无效' })

    globalThis.fetch = async () => Response.json(null, { status: 503 })
    await assert.rejects(request, { message: '请求失败: 503' })

    globalThis.fetch = async () => Response.json({ code: 400, message: '标题为必填项' })
    await assert.rejects(request, { message: '标题为必填项' })

    globalThis.fetch = async () => Response.json({ code: 200, data: [{ title: '更新记录' }] })
    assert.deepEqual(await request(), [{ title: '更新记录' }])
  }
} finally {
  globalThis.fetch = originalFetch
}
console.log('首页接口：错误状态、业务错误和正常返回均通过')
