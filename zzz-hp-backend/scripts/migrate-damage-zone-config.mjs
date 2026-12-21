import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import baseline from './legacy-damage-zone-baseline.json' with { type: 'json' }
import { damageZoneRegistry } from '../src/shared/damageZoneRegistry.js'

const tables = {
  zoneDefinitions: 'calculator_zone_definitions',
  zoneSchemes: 'calculator_zone_schemes',
  damageChains: 'calculator_damage_chains',
}
function normalizeRow(row) {
  const data = {}
  for (const [name, value] of Object.entries(row)) {
    if (['id', 'updated_at', 'updated_by'].includes(name)) continue
    data[name.replace(/_([a-z])/g, (_, c) => c.toUpperCase())] =
      name === 'enabled' && [0, 1].includes(value) ? Boolean(value) : value
  }
  if (data.appliesTo) {
    const { providers, ...scope } = data.appliesTo
    data.appliesTo = scope
    data.providers = providers
  }
  return data
}

export function convertSnapshot(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('需要计算器快照')
  if (!Object.keys(tables).some((k) => Object.hasOwn(data, k))) return data
  const out = { ...data }
  const errors = []
  for (const name of Object.keys(tables)) {
    const rows = data[name]
    if (!Array.isArray(rows)) throw Error('缺失或无效配置 ' + name)
    const key = (r) => r.zoneKey ?? r.chainKey ?? r.scope + '/' + r.targetId
    const expected = new Map(baseline[name].map((r) => [key(r), r]))
    for (const row of rows) {
      const id = key(row)
      const original = expected.get(id)
      if (!isDeepStrictEqual(row, original)) {
        const changed = Object.keys({ ...original, ...row }).filter(
          (k) => !isDeepStrictEqual(row[k], original?.[k]),
        )
        errors.push(
          name + ' ' + id + ' ' + changed.join(',') + ' ' + (row.rules ?? []).map((r) => r.key).join(','),
        )
      }
      expected.delete(id)
    }
    for (const id of expected.keys()) errors.push(name + ' 缺失 ' + id)
    delete out[name]
  }
  for (const rule of baseline.zoneSchemes[0].rules) {
    const n = damageZoneRegistry.nodes[rule.key]
    const keys = [...rule.params.statKeys, ...(rule.params.scalingStatKeys ?? [])]
    if (
      !n ||
      n.algorithm !== rule.module ||
      n.providers !== 'all' ||
      n.order !== rule.params.order ||
      !isDeepStrictEqual(
        Object.values(n.inputs).map((r) => damageZoneRegistry.stats[r.key].storageKey),
        keys,
      ) ||
      Object.values(damageZoneRegistry.formulas).some((f) => !f.products.includes(n))
    )
      errors.push(rule.key)
  }
  if (errors.length) throw Error('配置不符，未写入 ' + errors.join(' / '))
  return out
}

export async function legacyZoneTables(conn) {
  const names = Object.values(tables)
  const [found] = await conn.query(
    'SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN (?)',
    [names],
  )
  if (!found.length) return []
  if (found.length !== names.length) throw Error('旧表不完整 ' + JSON.stringify(found))
  return names
}

export async function checkLegacyZones(conn) {
  const config = {}
  for (const [key, table] of Object.entries(tables)) {
    const [rows] = await conn.query('SELECT * FROM ' + table)
    config[key] = rows.map(normalizeRow)
  }
  convertSnapshot(config)
}

async function migrateDatabase(database, apply) {
  const { default: pool } = await import('../src/config/db.js')
  try {
    const conn = await pool.getConnection()
    try {
      const [[{ name }]] = await conn.query('SELECT DATABASE() AS name')
      if (name !== database) throw Error('连接库与指定库不一致')
      const names = await legacyZoneTables(conn)
      if (!names.length) return '无旧表'
      // 同一连接锁住三张旧表，避免核对与删除之间旧服务改写规则。
      await conn.query('LOCK TABLES ' + names.map((t) => t + ' WRITE').join(','))
      try {
        await checkLegacyZones(conn)
        if (apply) await conn.query('DROP TABLE ' + names.join(','))
        return (apply ? '已退役 ' : '预检通过 ') + names.join(',')
      } finally {
        await conn.query('UNLOCK TABLES')
      }
    } finally {
      conn.release()
    }
  } finally {
    await pool.end()
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [mode, source, target, ...rest] = process.argv.slice(2)
  if (mode === '--file' && source && target && !rest.length) {
    const data = convertSnapshot(JSON.parse(readFileSync(source, 'utf8')))
    writeFileSync(target, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
  } else if (mode === '--database' && source && (!target || target === '--apply') && !rest.length) {
    console.log(await migrateDatabase(source, target === '--apply'))
  } else throw Error('--file input output | --database DB_NAME [--apply]')
}
