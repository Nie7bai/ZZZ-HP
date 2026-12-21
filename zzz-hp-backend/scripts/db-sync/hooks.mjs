import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))

const afterMerge = `#!/bin/sh
# ZZZ-HP db-sync v1
set -e
[ "$ZZZ_SYNC_PULL_TARGET" = "$(git rev-parse HEAD)" ] && exit 0
if ! node zzz-hp-backend/scripts/db-sync.mjs --apply; then
  echo "数据库未同步。Git 已合并，日常拉取未完成，请先处理上方差异。" >&2
  exit 1
fi
`

const beforePush = `#!/bin/sh
# ZZZ-HP db-sync v1
set -eu
[ "$1" = origin ] || exit 0
while read -r local_ref local_oid remote_ref remote_oid; do
  case "$remote_ref" in
    refs/heads/*)
      if [ "$local_oid" != "$(git rev-parse HEAD)" ]; then
        echo "推送的提交不是当前已核验版本，无法确认数据库一致。" >&2
        exit 1
      fi
      node zzz-hp-backend/scripts/db-sync.mjs </dev/null
      ;;
  esac
done
`

export function installHooks(cwd = root) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()
  const hooks = resolve(cwd, git('rev-parse', '--git-path', 'hooks'))
  const local = resolve(cwd, git('rev-parse', '--git-common-dir'), 'hooks')
  if (hooks !== local) throw new Error('已有自定义 hooks 路径，未修改。请将数据库校验接入已有钩子')
  const files = [['pre-push', beforePush], ['post-merge', afterMerge]]
  for (const [name, content] of files) {
    const file = resolve(hooks, name)
    if (existsSync(file) && readFileSync(file, 'utf8') !== content) {
      throw new Error('已有其他 Git 钩子，未覆盖 ' + name)
    }
  }
  mkdirSync(hooks, { recursive: true })
  for (const [name, content] of files) {
    const file = resolve(hooks, name)
    if (!existsSync(file)) writeFileSync(file, content, { flag: 'wx', mode: 0o755 })
    chmodSync(file, 0o755)
  }
}
