import assert from 'node:assert/strict'
import { readScanResponse } from '../src/utils/localDiscScanner.ts'
const data = Buffer.from(JSON.stringify([{ 名称: '荆棘玫瑰' }]))
const status = []
function receive(...parts) {
  const body = new ReadableStream({
    start(c) {
      for (const part of parts) c.enqueue(Buffer.from(part))
      c.close()
    },
  })
  return readScanResponse(body, (t) => status.push(t))
}
assert.equal(
  await receive(
    'con',
    'firm\nprogress 12\nres',
    'ult ' + data.length + '\n',
    data.subarray(0, 6),
    data.subarray(6),
  ),
  data.toString(),
)
assert.match(status[0], /核对/)
assert.match(status[1], /12 张/)
await assert.rejects(receive('result 10\n[]'), /中断/)
await assert.rejects(receive('result 1\n[]'), /中断/)
await assert.rejects(receive('result 2\n[]'), /未扫到/)
await assert.rejects(receive('result 16777217\n'), /中断/)
await assert.rejects(receive('confirm\ncancel\n'), /取消/)
await assert.rejects(receive('progress 12\nfailed\n'), /未完整成功/)
await assert.rejects(receive('busy\n'), /已有/)
await assert.rejects(receive('progress 1\n'), /中断/)
console.log('Local scanner stream tests passed')
