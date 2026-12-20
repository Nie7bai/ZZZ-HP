// 只读离线命令。复用前端的 TypeScript 运行器和模块别名，不启动站点或数据库。
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const frontend = new URL('../../zzz-hp/', import.meta.url)
const args = process.argv.slice(2).map(arg => arg.startsWith('--scheme=')
  ? '--scheme=' + resolve(arg.slice('--scheme='.length)) : arg)
if (args.includes('--help')) {
  console.log('node scripts/compare-affix-solvers.mjs [--scheme=方案库.json --index=1] [--rounds=3] [--rolls=30] [--fine]')
  console.log('不传方案时运行内置边界案例。方案从 1 编号，按当前装备追加副词条。需要安装同仓库前端依赖。')
} else {
  const cli = createRequire(new URL('package.json', frontend)).resolve('vite-node/cli')
  const run = spawnSync(process.execPath, [cli, '--config', 'scripts/_testViteConfig.mjs',
    'scripts/bench-affix-reference.mjs', ...args],
  { cwd: fileURLToPath(frontend), stdio: 'inherit', windowsHide: true })
  if (run.error) throw run.error
  process.exitCode = run.status ?? 1
}
