import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { useFullResponses } from './fixtures/nanoka/index.mjs'

const suites = ['nanoka-basics-mapper', 'nanoka-skill-mapper', 'nanoka-buff-extractor']
  .map(name => new URL(`./${name}.test.mjs`, import.meta.url))
const args = process.argv.slice(2)
const strict = args.includes('--strict')
const [directory, version] = args.filter(arg => arg !== '--strict')

if (args.includes('--help')) {
  console.log(`用法：npm run test:nanoka:replay -- <完整响应目录> <版本号，如 3.4> [--strict]
默认先检查 3.4 固定基准，再独立验算目标版本。退出码 0 通过，2 待人工确认，1 失败。
--strict 直接用全部原断言检查目标版本（包括固定数值）。两种模式都只读本地文件。`)
} else if (args.length !== (strict ? 3 : 2) || !directory || directory.startsWith('--') ||
    !/^\d+(?:\.\d+)+(?:[+_]\d+)?$/.test(version)) {
  console.error('用法：npm run test:nanoka:replay -- <完整响应目录> <版本号，如 3.4> [--strict]')
  process.exitCode = 1
} else if (strict) {
  useFullResponses(directory, version)
  for (const suite of suites) await import(suite.href)
} else {
  // 在独立进程跑全部原断言，避免复核目录改变基准，也避免 node:test 覆盖复核退出码。
  const baseline = spawnSync(process.execPath, ['--test', ...suites.map(url => fileURLToPath(url))],
    { encoding: 'utf8', windowsHide: true })
  if (baseline.status !== 0) {
    console.error('3.4 固定基准失败，停止跨版本复核。', baseline.error ?? '', baseline.stdout, baseline.stderr)
    process.exitCode = 1
  } else {
    const { compareResponses } = await import('./nanoka-replay/compare.mjs')
    process.exitCode = compareResponses(directory, version)
  }
}
