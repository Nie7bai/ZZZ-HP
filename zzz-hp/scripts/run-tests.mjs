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
const includeLocal = process.argv.includes('--local')
if (includeLocal && !tests.includes(localSnapshot)) throw new Error('缺少本机方案快照检查 ' + localSnapshot)
if (!includeLocal && tests.includes(localSnapshot)) {
  tests.splice(tests.indexOf(localSnapshot), 1)
  console.log('本机方案快照单独运行 npm run test:buff-build-parity，包含快照的全量检查用 npm run test:all')
}
if (!tests.length) throw new Error('未找到 scripts/test-*.mjs')

const failures = []
const pending = tests.values()
async function worker() {
  for (const name of pending) {
    const file = 'scripts/' + name
    const usesDom = readFileSync(new URL(name, import.meta.url), 'utf8').includes('_skillFlowStatsDomHarness.mjs')
    const config = usesDom ? ['--config', 'scripts/_skillFlowInteractionsViteConfig.mjs'] : []
    try {
      const { stdout, stderr } = await run(process.execPath, [viteNode, ...config, file], {
        cwd: FRONTEND_ROOT, windowsHide: true, maxBuffer: 8 * 1024 * 1024,
      })
      console.log('\n' + file + '\n' + stdout.trimEnd())
      if (stderr) process.stderr.write(stderr)
    } catch (error) {
      failures.push(name)
      console.error('\nFAIL', file, error.stdout, error.stderr || error.message)
    }
  }
}

await Promise.all(Array.from({ length: Math.min(4, availableParallelism(), tests.length) }, worker))
console.log(`\n共运行 ${tests.length} 个脚本，失败 ${failures.length} 个`)
if (failures.length) {
  console.error(failures.join('\n'))
  process.exitCode = 1
}
