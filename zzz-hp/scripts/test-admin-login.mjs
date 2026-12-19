import assert from 'node:assert/strict'
import { loginAdmin } from '../src/api/adminAuth.ts'

const originalFetch = globalThis.fetch
const success = { authenticated: true, token: 'test-token' }
const replies = [
  () => Promise.reject(new TypeError('Failed to fetch')),
  () => new Response(null, { status: 502 }),
  () => new Response('<html>Bad Gateway</html>', { status: 503 }),
  () => new Response(''),
  () => Response.json({ code: 401, message: '密码错误' }, { status: 401 }),
  () => Response.json({ code: 429, message: '登录尝试过于频繁，请稍后再试' }, { status: 429 }),
  () => Response.json({ code: 200, data: success }),
]

let calls = 0
try {
  globalThis.fetch = async (url, init) => {
    assert.equal(url, '/api/admin/login')
    assert.equal(init.method, 'POST')
    assert.deepEqual(JSON.parse(init.body), { password: 'test' })
    return replies[calls++]()
  }
  const submit = () => loginAdmin('test')
  for (let i = 1; i <= 4; i++) {
    await assert.rejects(submit, /后端服务.*重试/)
    assert.equal(calls, i, '每次提交只发送一次登录请求')
  }
  await assert.rejects(submit, { message: '密码错误' })
  await assert.rejects(submit, { message: '登录尝试过于频繁，请稍后再试' })
  assert.deepEqual(await submit(), success)
  assert.equal(calls, replies.length)
} finally {
  globalThis.fetch = originalFetch
}
console.log('管理员登录：连接异常、业务提示与手动重试通过')
