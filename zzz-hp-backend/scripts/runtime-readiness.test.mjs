import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createRuntimeReadiness } from '../src/bootstrap/runtimeReadiness.js'

async function readReady(readiness) {
  const res = {
    status(code) {
      this.code = code
      return this
    },
    json(body) {
      return { status: this.code, body }
    },
  }
  return readiness.handle({}, res)
}

const ready = { status: 200, body: { code: 200, message: 'ready' } }
const notReady = { status: 503, body: { code: 503, message: 'not ready' } }

test('readiness does not probe the database until schema initialization succeeds', async () => {
  const { promise, resolve } = Promise.withResolvers()
  let probes = 0
  const readiness = createRuntimeReadiness({
    initializeSchema: () => promise,
    probeDatabase: async () => { probes += 1 },
  })

  assert.deepEqual(await readReady(readiness), notReady)
  const initializing = readiness.initialize()
  assert.deepEqual(await readReady(readiness), notReady)
  assert.equal(probes, 0)
  resolve()
  await initializing
  assert.deepEqual(await readReady(readiness), ready)
  assert.equal(probes, 1)
})

test('schema failure leaves readiness unavailable and propagates to the startup logger', async () => {
  const problem = new Error('private schema failure')
  let probes = 0
  const readiness = createRuntimeReadiness({
    initializeSchema: async () => { throw problem },
    probeDatabase: async () => { probes += 1 },
  })

  await assert.rejects(readiness.initialize(), (error) => error === problem)
  assert.deepEqual(await readReady(readiness), notReady)
  assert.equal(probes, 0)
})

test('database outages after initialization are reported without details and can recover', async () => {
  let offline = true
  const readiness = createRuntimeReadiness({
    initializeSchema: async () => {},
    probeDatabase: async () => {
      if (offline) throw new Error('private database failure')
    },
  })
  await readiness.initialize()
  assert.deepEqual(await readReady(readiness), notReady)
  offline = false
  assert.deepEqual(await readReady(readiness), ready)
})

test('the app entry point parses without starting the HTTP server', () => {
  const entry = fileURLToPath(new URL('../src/app.js', import.meta.url))
  execFileSync(process.execPath, ['--check', entry], { stdio: 'pipe' })
})

test('app registers the readiness route and initializes schema from the listen callback', async () => {
  const source = await readFile(new URL('../src/app.js', import.meta.url), 'utf8')
  assert.match(source, /app\.get\('\/ready', runtimeReadiness\.handle\)/)
  assert.match(source, /app\.listen\(port, \(\) => \{[\s\S]*?runtimeReadiness\.initialize\(\)\.catch\(/)
})
