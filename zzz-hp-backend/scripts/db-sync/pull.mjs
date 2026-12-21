import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('../../', import.meta.url))
const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'] }).trim()

try {
  const branch = git('symbolic-ref', '--short', 'HEAD')
  const upstream = git('rev-parse', '--abbrev-ref', '@{upstream}')
  if (upstream !== 'origin/' + branch) throw new Error('请核对当前分支与同名 Gitee 上游')
  if (!/^(?:https:\/\/gitee\.com\/|git@gitee\.com:|ssh:\/\/git@gitee\.com\/)qzl2077\/ZZZ-HP(?:\.git)?\/?$/i.test(
    git('remote', 'get-url', '--all', 'origin'))) throw new Error('origin 不是约定的 Gitee 仓库')
  if (git('status', '--porcelain', '--untracked-files=all')) throw new Error('工作区有未提交内容，尚未拉取')
  git('fetch', '--no-tags', 'origin', 'refs/heads/' + branch + ':refs/remotes/' + upstream)
  const oid = git('rev-parse', upstream)
  if (git('ls-remote', '--heads', 'origin', 'refs/heads/' + branch).split(/\s+/)[0] !== oid) {
    throw new Error('远端已变化，请重试')
  }
  git('merge-base', '--is-ancestor', 'HEAD', oid)
  execFileSync('git', ['merge', '--ff-only', oid], { cwd, stdio: 'inherit', windowsHide: true,
    env: { ...process.env, ZZZ_SYNC_PULL_TARGET: oid } })
  if (git('rev-parse', 'HEAD') !== oid) throw new Error('项目版本与拉取目标不一致')
  // 即使 HEAD 没变化，仍由拉取后的版本检查业务库。
  const result = spawnSync(process.execPath, ['scripts/db-sync.mjs', '--apply'],
    { cwd, stdio: 'inherit', windowsHide: true })
  if (result.error || result.status !== 0 || git('rev-parse', 'HEAD') !== oid) {
    console.error('Git 已更新，数据库未通过验收，本次拉取未完成')
    process.exitCode = result.status || 1
  } else console.log('拉取和数据库同步均已通过 ' + oid)
} catch (error) {
  console.error('拉取未完成', error.status ? 'Git 操作失败，请核对远端、分支和快进条件' : error.message)
  process.exitCode = 1
}
