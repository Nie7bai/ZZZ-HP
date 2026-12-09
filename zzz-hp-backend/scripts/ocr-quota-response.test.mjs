import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import tencentcloud from 'tencentcloud-sdk-nodejs'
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

test('OCR 配额耗尽时返回 429，不读写运行时配额、不调用腾讯云', async (t) => {
  for (const key of ['TENCENT_SECRET_ID', 'TENCENT_SECRET_KEY']) {
    const original = process.env[key]
    process.env[key] = 'test-only'
    t.after(() => {
      if (original === undefined) delete process.env[key]
      else process.env[key] = original
    })
  }

  const quotaDir = fileURLToPath(new URL('../data', import.meta.url))
  const quotaPath = fileURLToPath(new URL('../data/ocr-quota.json', import.meta.url))
  const now = new Date()
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  const quotaFixture = JSON.stringify({ month, globalUsed: Number.MAX_SAFE_INTEGER, users: {} })

  const { existsSync, readFileSync, writeFileSync } = fs
  t.mock.method(fs, 'existsSync', (file) =>
    file === quotaDir || file === quotaPath ? true : existsSync(file),
  )
  t.mock.method(fs, 'readFileSync', (file, options) =>
    file === quotaPath ? quotaFixture : readFileSync(file, options),
  )
  const writeQuota = t.mock.method(fs, 'writeFileSync', (file, ...args) => {
    if (file === quotaPath) throw new Error('OCR quota precheck must not write')
    return writeFileSync(file, ...args)
  })
  const recognize = t.mock.method(
    tencentcloud.ocr.v20181119.Client.prototype,
    'GeneralAccurateOCR',
    async () => { throw new Error('OCR must not be called for exhausted quota') },
  )

  const res = createResponse()
  await recognizePanel(
    {
      file: { buffer: Buffer.from('test-image') },
      headers: { 'x-ocr-client-id': 'test-client' },
      query: {},
      body: {},
      socket: { remoteAddress: '127.0.0.1' },
    },
    res,
  )
  assert.equal(res.statusCode, 429)
  assert.equal(res.body.data.quota.globalRemaining, 0)
  assert.equal(writeQuota.mock.calls.filter(({ arguments: [file] }) => file === quotaPath).length, 0)
  assert.equal(recognize.mock.callCount(), 0)
})
