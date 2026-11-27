import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { recognizePanel } from '../src/controllers/ocrController.js'

function createResponse() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(body) {
      this.body = body
      return this
    },
  }
}

test('OCR 配额耗尽时返回 429，而不是云服务失败 502', async () => {
  process.env.TENCENT_SECRET_ID = 'test-only'
  process.env.TENCENT_SECRET_KEY = 'test-only'
  const quotaPath = new URL('../data/ocr-quota.json', import.meta.url)
  const original = fs.readFileSync(quotaPath, 'utf8')
  const quota = JSON.parse(original)
  const now = new Date()
  quota.month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  quota.globalUsed = Number.MAX_SAFE_INTEGER
  fs.writeFileSync(quotaPath, JSON.stringify(quota), 'utf8')
  const res = createResponse()
  await recognizePanel(
    {
      file: { buffer: Buffer.from('test-image') },
      headers: { 'x-ocr-client-id': 'missing-client' },
      query: {},
      body: {},
      socket: { remoteAddress: '127.0.0.1' },
    },
    res,
  )
  fs.writeFileSync(quotaPath, original, 'utf8')
  assert.equal(res.statusCode, 429)
  assert.equal(res.body.data.code, 'OCR_CLIENT_REQUIRED')
})
