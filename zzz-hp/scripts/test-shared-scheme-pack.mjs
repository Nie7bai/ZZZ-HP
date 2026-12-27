/**
 * 共用方案 → 本机方案包：只带这条方案与它引用的依赖。
 * 运行：npx vite-node scripts/test-shared-scheme-pack.mjs
 */
import { buildSharedSchemePack } from '../src/utils/sharedSchemePack.ts'

let failed = 0
let passed = 0

function check(name, ok, detail = '') {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const payload = {
  id: '/测试/方案A',
  name: '方案A',
  folder: '/测试',
  savedAt: 1,
  teamSlots: [],
  panelState: {},
  customSkills: [{ id: 'custom-a', name: '自建招式' }],
}

const pack = buildSharedSchemePack({ version: 8,
  id: 'schv1-abc',
  name: '方案A',
  folder: '/测试',
  payload,
  dependencies: {},
})

check('type 为 zzz-hp-schemes', pack.type === 'zzz-hp-schemes')
check('version 为当前方案库版本', pack.version === 8, String(pack.version))
check('只含一条方案', Object.keys(pack.schemes).length === 1)
check('方案 key 沿用 payload.id', Object.keys(pack.schemes)[0] === '/测试/方案A')
check(
  '名称/目录正确',
  pack.schemes['/测试/方案A'].name === '方案A' && pack.schemes['/测试/方案A'].folder === '/测试',
)
check('依赖原样带入', pack.schemes[payload.id].customSkills[0].id === 'custom-a')
check(
  '不把整库其它内容带进来',
  Object.keys(pack).sort().join(',') ===
    'dirs,exportedAt,schemes,type,version',
)

const rootPack = buildSharedSchemePack({ version: 8,
  id: 'x',
  name: '根方案',
  folder: '',
  payload: { ...payload, id: '', name: '根方案', folder: '' },
})
check('根目录 key 为 /名称', Object.keys(rootPack.schemes)[0] === '/根方案')

for (const dependencies of [{ customSkills: [] }, { skillGroups: [] }, null, []]) {
  let rejected = false
  try { buildSharedSchemePack({ version: 8, id: 'x', payload, dependencies }) } catch { rejected = true }
  check('拒绝非空或损坏的依赖容器', rejected)
}

let threw = false
try {
  buildSharedSchemePack({ version: 8, id: 'x', name: '空', folder: '', payload: undefined })
} catch {
  threw = true
}
check('缺少 payload 时拒绝', threw)

console.log(`\n结果：${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
