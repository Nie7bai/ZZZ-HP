/** 每个脚本独立运行，避免 DOM、存储替身和模块缓存串到下一项。 */
import { execFile } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { FRONTEND_ROOT } from './_paths.mjs'

const run = promisify(execFile)
const viteNode = fileURLToPath(import.meta.resolve('vite-node/cli'))
const localSnapshot = 'test-buff-build-parity.mjs'
const tests = readdirSync(import.meta.dirname).filter(name => /^test-.*\.mjs$/.test(name)).sort()
const portable = tests.filter(name => name !== localSnapshot)
const quick = [
  'admin-login', 'home-api-response', 'mask-close', 'banner-spans',
  'formula-align-compare', 'zone-golden', 'affix-benefit', 'buff-row-e2e',
  'calculator-storage', 'scheme-pack-storage', 'flow-cache-invalidation', 'damage-comparison-ui',
]
const modules = {
  login: /admin-login|home-api-response/,
  ui: /-ui\.|interactions|arcade-|mask-close|picker|stepper|nav-scroll|page-wiring|mode-panel|vite-node-watch/,
  panel: /panel|entity-id-rule|drive-disc|loadout/,
  nanoka: /nanoka|admin-buff|skill-library|skill-multiplier/,
  storage: /storage|migration|calc-catalog|identity|scheme|calc-pack|draft|history-stats|cutover|directory|concurrency|stale|disc-inventory/,
  affix: /affix|loadout|inventory-optimizer|damage-comparison/,
  buff: /buff|effect|convert|gain|zone|override|event-element/,
  damage: /damage|formula|zone|flow|disorder|anomaly|crit|mult|event-|resistance|stagger|vulnerability|remiel|t40|enemy-params|calc-chain/,
  flow: /flow|skill-|hit-eval|row-|event-/,
  scanner: /scanner|disc-inventory/,
  history: /history|crisis|monster-|banner-|boss-/,
}

const [mode, ...args] = process.argv.slice(2)
function selectTests() {
  if (mode === '--module') {
    if (!args.length || args.some(key => !Object.hasOwn(modules, key))) {
      throw new Error('请选择一个或多个模块：' + Object.keys(modules).join('、'))
    }
    // 同一个脚本可以属于多个模块，合并后只运行一次。
    return portable.filter(name => args.some(key => modules[key].test(name)))
  }
  if (args.length) throw new Error('多余的测试参数：' + args.join(' '))
  if (mode === '--quick') {
    const selected = quick.map(key => 'test-' + key + '.mjs')
    for (const name of selected) if (!portable.includes(name)) throw new Error('缺少快速检查：' + name)
    return selected
  }
  if (mode === '--local') {
    if (!tests.includes(localSnapshot)) throw new Error('缺少本机方案快照检查 ' + localSnapshot)
    return tests
  }
  if (mode) throw new Error('未知测试参数：' + mode)
  console.log('本机方案快照单独运行 npm run test:buff-build-parity，包含快照的全量检查用 npm run test:all')
  return portable
}

const selected = selectTests()
if (!selected.length) throw new Error('未找到匹配的测试脚本')
// 优先启动耗时较长的集成测试，避免最后只剩一个进程在运行。
const longTests = new Set(['test-scanner-helper-windows.mjs', 'test-buff-runtime-boundaries.mjs',
  'test-affix-optimizer.mjs', 'test-main-combo-panel-source.mjs'])
selected.sort((a, b) => Number(longTests.has(b)) - Number(longTests.has(a)))
const started = performance.now()
const durations = []
const failures = []
const pending = selected.values()
async function worker() {
  for (const name of pending) {
    const file = 'scripts/' + name
    const usesDom = readFileSync(new URL(name, import.meta.url), 'utf8').includes('_skillFlowStatsDomHarness.mjs')
    const config = usesDom ? 'scripts/_skillFlowInteractionsViteConfig.mjs' : 'scripts/_testViteConfig.mjs'
    const start = performance.now()
    try {
      const { stdout, stderr } = await run(process.execPath, [viteNode, '--config', config, file], {
        cwd: FRONTEND_ROOT, windowsHide: true, maxBuffer: 8 * 1024 * 1024,
      })
      console.log('\n' + file + '\n' + stdout.trimEnd())
      if (stderr) process.stderr.write(stderr)
    } catch (error) {
      failures.push(name)
      console.error('\nFAIL', file, error.stdout, error.stderr || error.message)
    } finally {
      durations.push({ name, ms: performance.now() - start })
    }
  }
}

await Promise.all(Array.from({ length: Math.min(4, availableParallelism(), selected.length) }, worker))
const seconds = ms => (ms / 1000).toFixed(2) + 's'
const slowest = durations.sort((a, b) => b.ms - a.ms).slice(0, 5)
console.log('\n用时最长：' + slowest.map(item => item.name + ' ' + seconds(item.ms)).join('，'))
console.log(`\n共运行 ${selected.length} 个脚本，失败 ${failures.length} 个，总耗时 ${seconds(performance.now() - started)}`)
if (failures.length) {
  console.error(failures.join('\n'))
  process.exitCode = 1
}
