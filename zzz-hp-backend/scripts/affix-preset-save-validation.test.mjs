/**
 * 官方预设词条库：排序值唯一性（保存路径）。
 *
 * 用户口径（2026-09-13）：「这个排序值0-49不允许重复保存」——
 * 同号会让「谁先谁后」没有唯一答案。拦住它有两道：
 * 1. 控制器：逐条校验时挑出同号，回 **400**（友好消息，指明第几条撞第几条）；
 * 2. service：写库前的最终闸门（脚本等不经控制器的调用方也挡），
 *    且在 `ensureTables()` **之前**触发。
 *
 * 本文件里的用例**全部在触库之前返回**（400 或抛错），所以不需要数据库、
 * 也不会往真库里写东西 —— 谁把闸门挪到写库之后，这里会红。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import pool from '../src/config/db.js'
import { runAffixPresetRestore } from './restore-affix-preset.mjs'
import { prepareAffixPresetImport } from './import-affix-preset.mjs'
import {
  normalizeEntryPayload,
  replaceAffixPresetHandler,
} from '../src/controllers/affixPresetController.js'
import {
  findDuplicateSortValue, replaceAffixPreset, createAffixPresetScheme,
  renameAffixPresetScheme, deleteAffixPresetScheme,
} from '../src/services/affixPresetService.js'

/** 假 res：只用得上 status().json() 链（与 utils/response.js 的用法一致） */
function createRes() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.body = payload
      return this
    },
  }
}

function entry(id, sortOrder, overrides = {}) {
  return {
    id,
    label: id,
    target: 'panel:dmgBonus',
    perRoll: 1,
    cap: 0,
    group: '',
    rollCost: 1,
    enabledByDefault: false,
    sortOrder,
    ...overrides,
  }
}

test('findDuplicateSortValue：无重复回 null，有重复回第一对', () => {
  assert.equal(findDuplicateSortValue([]), null)
  assert.equal(findDuplicateSortValue([0, 1, 2, 40, 49]), null)
  assert.deepEqual(findDuplicateSortValue([0, 40, 40, 49]), {
    value: 40,
    firstIndex: 1,
    secondIndex: 2,
  })
  // 第一处重复优先（后面的重复不再找）
  assert.deepEqual(findDuplicateSortValue([3, 3, 5, 5]), { value: 3, firstIndex: 0, secondIndex: 1 })
})

test('控制器：条目排序值重复 → 400，且消息指明是第几条撞第几条', async () => {
  const res = createRes()
  await replaceAffixPresetHandler(
    {
      body: {
        scheme: '测试方案',
        entries: [entry('a', 10), entry('b', 11), entry('c', 11)],
        groups: [],
      },
    },
    res,
  )
  assert.equal(res.statusCode, 400)
  assert.match(res.body.message, /^第 3 条：/)
  assert.match(res.body.message, /与第 2 条重复/)
})

test('控制器：分组排序值重复 → 400', async () => {
  const res = createRes()
  await replaceAffixPresetHandler(
    {
      body: {
        scheme: '测试方案',
        entries: [],
        groups: [
          { name: 'g1', cap: 0, sortOrder: 0 },
          { name: 'g2', cap: 0, sortOrder: 0 },
        ],
      },
    },
    res,
  )
  assert.equal(res.statusCode, 400)
  assert.match(res.body.message, /^第 2 个分组：/)
  assert.match(res.body.message, /与第 1 个分组重复/)
})

test('控制器：字符串数字与数字按同一个值算（"40" 与 40 重复）', async () => {
  const res = createRes()
  await replaceAffixPresetHandler(
    {
      body: {
        scheme: '测试方案',
        entries: [entry('a', '40'), entry('b', 40)],
        groups: [],
      },
    },
    res,
  )
  assert.equal(res.statusCode, 400)
  assert.match(res.body.message, /与第 1 条重复/)
})

test('service：排序值重复在触库之前抛错，不写库', async () => {
  await assert.rejects(
    () =>
      replaceAffixPreset({
        scheme: '测试方案',
        entries: [entry('a', 7), entry('b', 7)],
        groups: [],
      }),
    /条目排序值重复：第 1 条与第 2 条同为 7/,
  )
  await assert.rejects(
    () =>
      replaceAffixPreset({
        scheme: '测试方案',
        entries: [],
        groups: [
          { name: 'g1', cap: 0, sortOrder: 2 },
          { name: 'g2', cap: 0, sortOrder: 2 },
        ],
      }),
    /分组排序值重复/,
  )
})

/**
 * 增益落点 `gain:`（2026-09-13 步骤 58；合法前缀只剩 `panel:` / `gain:`）。
 *
 * 判读方式：故意让排序值重复 —— 若 `gain:` 被前缀闸门拦下，报错会是「目标须以…开头」；
 * 若它通过校验，报错才是「与第 N 条重复」。**错误文案就是闸门位置的证据**，
 * 且两条用例都在触库之前返回，不碰数据库。
 */
test('控制器：gain: 目标通过前缀校验（不被「目标须以…开头」拦住）', async () => {
  const res = createRes()
  await replaceAffixPresetHandler(
    {
      body: {
        scheme: '测试方案',
        entries: [entry('a', 5, { target: 'gain:inCombatAtkPercent' }), entry('b', 5)],
        groups: [],
      },
    },
    res,
  )
  assert.equal(res.statusCode, 400)
  assert.doesNotMatch(res.body.message, /目标须以/)
  assert.match(res.body.message, /与第 1 条重复/)
})

test('控制器：不属于 panel:/gain: 命名空间的目标仍被拦下', async () => {
  const res = createRes()
  await replaceAffixPresetHandler(
    {
      body: {
        scheme: '测试方案',
        entries: [entry('a', 5, { target: 'bogus:whatever' })],
        groups: [],
      },
    },
    res,
  )
  assert.equal(res.statusCode, 400)
  assert.match(res.body.message, /目标须以/)
})

test('normalizeEntryPayload 保留 gain 条件与 effectJson', () => {
  const payload = normalizeEntryPayload({
    id: 'gain:basic-dmg',
    label: '普攻增伤',
    target: 'gain:dmgBonus',
    perRoll: 15,
    cap: 1,
    applySituation: 'global',
    scope: 'skill',
    skillTargets: [{ kind: 'skillType', skillType: 'basic' }],
    effectJson: { version: 1, allocation: 'effect', legacyTarget: 'gain:dmgBonus' },
  })
  assert.equal(payload.error, undefined)
  assert.equal(payload.scope, 'skill')
  assert.deepEqual(payload.skillTargets, [{ kind: 'skillType', skillType: 'basic' }])
  assert.equal(payload.effectJson.allocation, 'effect')
  assert.equal(payload.target, 'gain:dmgBonus')
})

test('normalizeEntryPayload 只交 effectJson 也能派生 target', () => {
  const payload = normalizeEntryPayload({
    id: 'panel-crit',
    label: '暴击',
    perRoll: 2.4,
    cap: 0,
    effectJson: { version: 1, allocation: 'count', legacyTarget: 'panel:critRate' },
  })
  assert.equal(payload.error, undefined)
  assert.equal(payload.target, 'panel:critRate')
  assert.equal(payload.effectJson.allocation, 'count')
})

test('normalizeEntryPayload 只交旧 target 仍编出 effectJson（迁移器）', () => {
  const payload = normalizeEntryPayload({
    id: 'panel-pen',
    label: '穿透率',
    target: 'panel:penRate',
    perRoll: 24,
    cap: 1,
  })
  assert.equal(payload.error, undefined)
  assert.equal(payload.target, 'panel:penRate')
  assert.equal(payload.effectJson.allocation, 'effect')
  assert.equal(payload.effectJson.legacyTarget, 'panel:penRate')
  assert.equal(payload.effectJson.spec.stat, 'penRate')
})

test('normalizeEntryPayload 模板与 body.target 冲突时以模板为准', () => {
  const payload = normalizeEntryPayload({
    id: 'x',
    label: 'x',
    target: 'panel:dmgBonus',
    perRoll: 1,
    cap: 0,
    effectJson: { version: 1, allocation: 'count', legacyTarget: 'panel:critRate' },
  })
  assert.equal(payload.error, undefined)
  assert.equal(payload.target, 'panel:critRate')
})

test('normalizeEntryPayload 既无模板也无目标 → 报错', () => {
  const payload = normalizeEntryPayload({
    id: 'x',
    label: 'x',
    perRoll: 1,
    cap: 0,
  })
  assert.equal(payload.error, '效果模板或目标为必填项')
})

test('buildAffixEffectTemplate：十格形态 panel 是 count，其余 panel/gain 是 effect', async () => {
  const { buildAffixEffectTemplate } = await import('../src/utils/affixEffectTemplate.js')
  const count = buildAffixEffectTemplate({ target: 'panel:critRate' })
  assert.equal(count.allocation, 'count')
  const panel = buildAffixEffectTemplate({ target: 'panel:penRate' })
  assert.equal(panel.allocation, 'effect')
  assert.equal(panel.spec.stage, 'external')
  assert.equal(panel.spec.stat, 'penRate')
  const gain = buildAffixEffectTemplate({
    target: 'gain:dmgBonus',
    scope: 'skill',
    skillTargets: [{ kind: 'skillType', skillType: 'basic' }],
  })
  assert.equal(gain.allocation, 'effect')
  assert.equal(gain.spec.stage, 'combatPreConvert')
  assert.equal(gain.spec.conditions.skillTargets[0].skillType, 'basic')
})
const emptyScheme = { name: '第一套', entries: [], groups: [] }
const silence = () => {}

test('恢复预检拒绝整份备份中的坏方案，正式和 dry 均不调用写入', async () => {
  for (const [scheme, reason] of [
    [{ entries: [], groups: [] }, /名称须为非空字符串/],
    [{ ...emptyScheme, name: '　 ' }, /名称须为非空字符串/],
    [{ ...emptyScheme, name: 42 }, /名称须为非空字符串/],
    [{ ...emptyScheme, name: '  第一套 ' }, /方案名称重复/],
    [{ ...emptyScheme, name: '第二套', entries: undefined }, /entries 须明确提供数组/],
    [{ ...emptyScheme, name: '第二套', groups: {} }, /groups 须明确提供数组/],
    [{ ...emptyScheme, name: '第二套', groups: [null] }, /分组不是对象/],
    [{ ...emptyScheme, name: '第二套', entries: [entry('a', 1, { target: '' })] }, /缺少效果模板/],
    [{ ...emptyScheme, name: '第二套', entries: [entry('a', 1), entry('a', 2)] }, /条目 id 重复/],
    [{ ...emptyScheme, name: '第二套', groups: [{ name: 'g', sortOrder: 1 }, { name: 'g', sortOrder: 2 }] }, /分组 name 重复/],
  ]) {
    for (const dryRun of [false, true]) {
      const replace = () => assert.fail('只要后一套错误，前一套也不能写')
      await assert.rejects(runAffixPresetRestore({ schemes: [emptyScheme, scheme] }, { dryRun, replace, log: silence }), reason)
    }
  }
})

test('恢复预检与正式入口使用相同的归一名称，明确的空数组可以恢复', async () => {
  const payload = { affixPresets: { schemes: [{ ...emptyScheme, name: ' 第一套 ' }] } }
  const calls = []
  const replace = async (value) => { calls.push(value); return value }
  await runAffixPresetRestore(payload, { dryRun: true, replace, log: silence })
  assert.deepEqual(calls, [])
  await runAffixPresetRestore(payload, { replace, log: silence })
  assert.deepEqual(calls, [{ scheme: '第一套', entries: [], groups: [] }])
})

test('真实恢复 CLI 在两种模式均拒绝空名，合法 dry 完成且不连接数据库', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'affix-restore-test-'))
  const file = join(dir, 'backup.json')
  const restore = fileURLToPath(new URL('./restore-affix-preset.mjs', import.meta.url))
  const env = { ...process.env, DB_HOST: '127.0.0.1', DB_PORT: '1', DB_USER: 'mock', DB_PASSWORD: 'mock', DB_NAME: 'mock' }
  try {
    await writeFile(file, JSON.stringify({ schemes: [emptyScheme, { ...emptyScheme, name: '' }] }))
    for (const flags of [[], ['--dry']]) {
      const result = spawnSync(process.execPath, [restore, file, ...flags], { env, encoding: 'utf8' })
      assert.equal(result.status, 1)
      assert.match(result.stderr, /第 2 套方案名称须为非空字符串/)
      assert.doesNotMatch(result.stderr, /ECONNREFUSED/)
    }
    await writeFile(file, JSON.stringify({ schemes: [emptyScheme] }))
    const result = spawnSync(process.execPath, [restore, file, '--dry'], { env, encoding: 'utf8' })
    assert.equal(result.status, 0)
    assert.match(result.stdout, /--dry：未写库/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('官方预设替换：写失败正常回滚，回滚失败时销毁而不归还连接', async (t) => {
  const writeError = new Error('write error')
  const rollbackError = new Error('rollback error')
  t.mock.method(pool, 'query', async (sql) => {
    if (/information_schema.COLUMNS/.test(sql)) return [[{ n: 1 }]]
    if (/is_default = 1/.test(sql)) return [[{ name: '默认' }]]
    return [[]]
  })
  for (const failRollback of [false, true]) {
    const calls = []
    const mock = t.mock.method(pool, 'getConnection', async () => ({
      beginTransaction() { calls.push('begin') },
      async query(sql) {
        if (sql.includes('SELECT')) return [[{ name: emptyScheme.name }]]
        calls.push('write')
        throw writeError
      },
      rollback() { calls.push('rollback'); if (failRollback) throw rollbackError },
      commit() { assert.fail('失败后不得提交') },
      release() { calls.push('release') },
      destroy() { calls.push('destroy') },
    }))
    await assert.rejects(replaceAffixPreset({ ...emptyScheme, scheme: emptyScheme.name }), (error) => {
      if (!failRollback) return error === writeError
      assert.ok(error instanceof AggregateError)
      assert.deepEqual(error.errors, [writeError, rollbackError])
      return true
    })
    assert.deepEqual(calls, ['begin', 'write', 'rollback', failRollback ? 'destroy' : 'release'])
    mock.mock.restore()
  }
})

test('官方导入：显式的旧平铺格式仍写字面默认方案，缺失列表不猜作空数组', () => {
  assert.deepEqual(prepareAffixPresetImport({ entries: [], groups: [] }), [
    { scheme: '默认', entries: [], groups: [], isDefault: undefined },
  ])
  assert.throws(() => prepareAffixPresetImport({ entries: [] }), /groups 须明确提供数组/)
  assert.throws(() => prepareAffixPresetImport({ entries: false, groups: [] }), /entries 须明确提供数组/)
  assert.throws(() => prepareAffixPresetImport({ entries: [], groups: [], affixPresets: { schemes: null } }), /没有可恢复/)
  assert.throws(() => prepareAffixPresetImport({
    entries: [entry('a', 0, { group: '未定义' })], groups: [],
  }), /不在 groups 列表/)
})

test('真实官方导入同时拒绝坏名单套和多套备份，不触碰数据库与备份目录', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'affix-import-test-'))
  const file = join(dir, 'input.json')
  const script = fileURLToPath(new URL('./import-affix-preset.mjs', import.meta.url))
  const env = { ...process.env, DB_HOST: '127.0.0.1', DB_PORT: '1', DB_USER: 'mock', DB_PASSWORD: 'mock', DB_NAME: 'mock' }
  try {
    for (const [payload, expected] of [
      [{ affixPresets: { schemes: [emptyScheme, { ...emptyScheme, name: ' ' }] } }, /第 2 套方案名称须为非空字符串/],
      [{ schemes: [emptyScheme, { ...emptyScheme, name: '第二套', entries: 4 }] }, /entries 须明确提供数组/],
      [{ entries: [] }, /groups 须明确提供数组/],
    ]) {
      await writeFile(file, JSON.stringify(payload))
      for (const flags of [[], ['--dry']]) {
        const result = spawnSync(process.execPath, [script, file, ...flags], { cwd: dir, env, encoding: 'utf8' })
        assert.equal(result.status, 1)
        assert.match(result.stderr, expected)
        assert.doesNotMatch(result.stderr, /ECONNREFUSED/)
      }
    }
    await writeFile(file, JSON.stringify({ entries: [], groups: [] }))
    const valid = spawnSync(process.execPath, [script, file, '--dry'], { cwd: dir, env, encoding: 'utf8' })
    assert.equal(valid.status, 0)
    assert.match(valid.stdout, /方案「默认」：待写入 0 条 \/ 0 组/)
    assert.deepEqual(await import('node:fs/promises').then((fs) => fs.readdir(dir)), ['input.json'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('官方预设新建、复制、重命名及删除复用失败连接销毁规则', async (t) => {
  const writeError = new Error('write error')
  const rollbackError = new Error('rollback error')
  t.mock.method(pool, 'query', async (sql, params) => {
    if (/information_schema.COLUMNS/.test(sql)) return [[{ n: 1 }]]
    if (/is_default = 1/.test(sql)) return [[{ name: '默认' }]]
    if (params?.[0] === '原方案') return [[{ name: '原方案', is_default: 0 }]]
    return [[]]
  })
  for (const mutation of [
    () => createAffixPresetScheme({ name: '新方案' }),
    () => createAffixPresetScheme({ name: '新方案', copyFrom: '原方案' }),
    () => renameAffixPresetScheme('原方案', '新方案'),
    () => deleteAffixPresetScheme('原方案'),
  ]) {
    const calls = []
    const mock = t.mock.method(pool, 'getConnection', async () => ({
      beginTransaction() { calls.push('begin') },
      async query(sql) {
        if (sql.startsWith('SELECT')) return [[{ next_order: 1 }]]
        calls.push('write')
        throw writeError
      },
      rollback() { calls.push('rollback'); throw rollbackError },
      commit() { assert.fail('失败后不得提交') },
      release() { calls.push('release') },
      destroy() { calls.push('destroy') },
    }))
    await assert.rejects(mutation(), (error) => {
      assert.ok(error instanceof AggregateError)
      assert.deepEqual(error.errors, [writeError, rollbackError])
      return true
    })
    assert.deepEqual(calls, ['begin', 'write', 'rollback', 'destroy'])
    mock.mock.restore()
  }
})
