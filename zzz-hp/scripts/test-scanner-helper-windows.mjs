// Run with vite-node on Windows. No registry, external protocol handler or game needed.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { IDBFactory } from 'fake-indexeddb'
import { startLocalScan } from '../src/utils/localDiscScanner.ts'
import { previewScannerFile } from '../src/utils/discScanner.ts'
import { inventoryStorage, mergeInventory } from '../src/utils/discInventory.ts'

if (process.platform !== 'win32') {
  console.log('Skipped Windows-only helper integration')
  process.exit(0)
}
const dir = mkdtempSync(join(tmpdir(), 'hp-ocr-fixture-'))
const exe = join(dir, 'ZZZ-Scanner.Next.exe')
const source = fileURLToPath(new URL('../../scanner-helper/', import.meta.url))
execFileSync(
  join(process.env.WINDIR, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
  [
    '/nologo',
    '/codepage:65001',
    '/main:ScannerFixture',
    '/target:exe',
    '/r:System.IO.Compression.dll',
    '/r:System.IO.Compression.FileSystem.dll',
    '/out:' + exe,
    join(source, 'DiscHelper.cs'),
    join(source, 'ScannerSetup.cs'),
    join(source, 'ScannerFixture.cs'),
  ],
  { windowsHide: true },
)
const realFetch = globalThis.fetch
const origin = 'http://localhost:5173'
globalThis.fetch = (url, init) => realFetch(url, { ...init, headers: { Origin: origin } })
const db = inventoryStorage(new IDBFactory())
for (const mode of [
  'ok',
  'deny',
  'failed',
  'empty',
  'slow',
  'retry',
  'decline',
  'repeat',
  'visited',
  'level',
  'max-retry',
  'unknown',
]) {
  let finished
  globalThis.window = {
    isSecureContext: true,
    location: {
      set href(url) {
        const { protocol, hostname, pathname } = new URL(url)
        assert.equal(protocol, 'zzz-hp-scan:')
        assert.equal(hostname, 'start')
        const child = spawn(exe, ['serve', pathname.slice(1)], {
          windowsHide: true,
          env: { ...process.env, FIXTURE_MODE: mode },
        })
        finished = once(child, 'exit')
      },
    },
  }
  const controller = new AbortController()
  const phases = []
  let partial = false
  const request = startLocalScan(
    controller.signal,
    (status) => {
      phases.push(status)
      if (mode === 'slow' && status.includes('已识别 1')) controller.abort()
    },
    () => {
      partial = true
    },
    mode === 'level' || mode === 'max-retry',
  )
  if (mode === 'level' || mode === 'max-retry') {
    assert.equal(JSON.parse(await request).length, 1)
    assert.equal(partial, true)
    assert.equal(
      phases.some((s) => s.includes('游戏权限较高')),
      mode === 'max-retry',
    )
  } else if (mode === 'retry') {
    const text = await request
    assert.equal(JSON.parse(text)[0].名称, '折枝剑歌')
    assert.equal(phases.filter((s) => s.includes('游戏权限较高')).length, 1)
  } else if (mode === 'ok') {
    const text = await request
    const catalog = [{ name: '折枝剑歌', id: 'SuitBranch&BladeSong' }]
    const preview = previewScannerFile(text, catalog, [])
    assert.deepEqual(preview.errors, [])
    assert.equal(preview.added.length, 1)
    assert.equal((await db.read()).items.length, 0)
    await db.save(0, mergeInventory([], preview.added).items)
    assert.equal(previewScannerFile(text, catalog, (await db.read()).items).added.length, 0)
    assert.ok(phases.some((s) => s.includes('已识别 1')))
  } else {
    await assert.rejects(
      request,
      {
        deny: /已取消/,
        failed: /未完整成功/,
        empty: /没有完整/,
        slow: /abort/i,
        decline: /取消 Windows 授权/,
        repeat: /游戏权限高于/,
        visited: /未完整成功/,
        unknown: /没有完整/,
      }[mode],
    )
  }
  assert.deepEqual(await finished, [0, null])
  console.log(mode, 'OK')
}
