import { readFileSync } from 'node:fs'
import { getSeedRows } from '../changelog-rows.mjs'
import { assertCurrentCalculatorSnapshot } from '../../src/utils/calculatorConfigSnapshot.js'
import { assertCurrentSkillTargetDocument } from '../../src/utils/calculatorSkillConditionValidation.js'
import { assertValidSkillSnapshotDocuments } from '../../src/services/skillLibraryService.js'
import { coerceSeasonSnapshot } from '../../src/services/seasonSnapshotService.js'
import { normalizeBossNameKey } from '../../src/utils/bossFieldBuff.js'
import { sqlRows } from './sql-rows.mjs'

// 明确选择经过验收的来源。合入其他日期的历史备份不应改变同步内容。
export const paths = {
  calculator: 'scripts/data/zzz-hp-calculator-buffs.json',
  bossInfo: 'scripts/data/snapshots/2026-12-21/zzz-hp-boss-info.json',
  crisis: 'scripts/data/snapshots/2026-08-25/zzz-hp-crisis-all.json',
  defense: 'scripts/data/snapshots/2026-08-25/zzz-hp-defense-new-all.json',
  deduction: 'scripts/data/snapshots/2026-08-25/zzz-hp-deduction-all.json',
  fieldBuffSets: 'scripts/data/field-buff-sets.json',
  buff: 'scripts/data/buff.json',
  site: 'scripts/data/cloud-import/site-content.sql',
  changelog: 'scripts/changelog-rows.mjs',
  id_table: 'insert_id_table.sql', id_info: 'insert_id_info.sql', id_buff: 'insert_id_buff.sql',
}

const read = name => readFileSync(new URL('../../' + paths[name], import.meta.url), 'utf8').replace(/^\uFEFF/, '')
const json = name => JSON.parse(read(name))
const camel = key => key.replace(/_([a-z])/g, (_, c) => c.toUpperCase())
const keyFields = {
  date: ['mode', 'version', 'phase'], deduction_node: ['version', 'phase', 'node_id'],
  affix_preset_scheme: ['name'], affix_preset_group: ['scheme', 'name'], affix_preset_entry: ['scheme', 'id'],
  site_info_section: ['panel_key'], changelog: ['version'],
}
export const keysOf = table => keyFields[table] ?? ['id']
const schema = readFileSync(new URL('schema.sql', import.meta.url), 'utf8')
export const tables = Object.fromEntries(schema.trim().split(/;\s*/).filter(Boolean).map(ddl => {
  const table = ddl.match(/^CREATE TABLE .([\w-]+). \(/)?.[1]
  if (!table || !ddl.includes('ENGINE=InnoDB')) throw new Error('同步表定义不完整')
  const fields = Object.fromEntries([...ddl.matchAll(/^  `([\w-]+)` (.+)$/gm)]
    .map(([, name, definition]) => [name, definition.replace(/,$/, '')]))
  const columns = Object.keys(fields).filter(k => !['created_at', 'updated_at'].includes(k) &&
    (k !== 'id' || keysOf(table).includes('id')))
  return [table, { ddl, fields, columns }]
}))

function fromDocument(table, doc, extra = {}) {
  return Object.fromEntries(tables[table].columns.map(k =>
    [k, Object.hasOwn(extra, k) ? extra[k] : (doc[k] ?? doc[camel(k)] ?? null)]))
}

export function calculatorRows(calc) {
  assertCurrentCalculatorSnapshot(calc)
  assertCurrentSkillTargetDocument(calc, '计算器快照')
  assertValidSkillSnapshotDocuments(calc.skills)
  const raw = (table, records) => records.map(doc => fromDocument(table, doc, { raw_json: doc }))
  const presets = calc.affixPresets.schemes
  return {
    character: raw('character', calc.agents),
    'W-Engine': raw('W-Engine', calc.wengines),
    bangboo: raw('bangboo', calc.bangboos),
    drive_disc: raw('drive_disc', calc.driveDiscs),
    calculator_skills: calc.skills.map(doc => fromDocument('calculator_skills', doc, {
      sort_order: doc.sortOrder ?? 0,
      is_polar_disorder: Number(doc.isPolarDisorder), nanoka_protected: Number(!!doc.nanokaProtected),
      // 持续跟随的采集参数由源招式提供，副本仅展示继承结果。
      skill_parameters: doc.cloneRelationMode === 'follow' ? null : doc.skillParameters ?? null,
    })),
    calculator_skill_groups: calc.skillGroups.map(doc => fromDocument('calculator_skill_groups', doc,
      { note: doc.note || null, sort_order: doc.sortOrder ?? 0 })),
    calculator_damage_event_modes: calc.damageEventModes.map(doc => fromDocument('calculator_damage_event_modes', doc,
      { events_json: doc.events, sort_order: doc.sortOrder ?? 0 })),
    affix_preset_scheme: presets.map(s => fromDocument('affix_preset_scheme', s, { is_default: Number(s.isDefault) })),
    affix_preset_group: presets.flatMap(s => s.groups.map(g => fromDocument('affix_preset_group', g,
      { scheme: s.name, raw_json: g.raw }))),
    affix_preset_entry: presets.flatMap(s => s.entries.map(e => fromDocument('affix_preset_entry', e,
      { scheme: s.name, group_name: e.group, raw_json: e.raw, enabled_by_default: Number(e.enabledByDefault) }))),
  }
}

function seasonRows(catalog) {
  const raw = ['crisis', 'defense', 'deduction'].map(key => {
    const doc = json(key)
    if (doc.scheme !== key) throw new Error('期数类型不符 ' + key)
    assertCurrentSkillTargetDocument(doc, key)
    return doc
  })
  const seasons = raw.map(doc => coerceSeasonSnapshot(doc))
  const fields = json('fieldBuffSets')
  const key = (v, p, name) => JSON.stringify([v, p, normalizeBossNameKey(name)])
  const bindings = new Map()
  if (![fields, raw[0]].every(d => Number.isFinite(Date.parse(d.exportedAt)))) throw new Error('场地或危局快照缺少时间')
  if (Date.parse(fields.exportedAt) >= Date.parse(raw[0].exportedAt)) {
    for (const row of fields.bossBindings) {
      const id = key(row.version, row.phase, row.bossName)
      if (bindings.has(id) || !catalog.some(c => c.bossName === row.bossName &&
          c.fieldBuffSets?.some(s => s.id === row.fieldBuffSetId))) throw new Error('场地绑定无效 ' + id)
      bindings.set(id, row)
    }
  }
  const used = new Set()
  const boss = seasons.flatMap(season => season.bosses.map(row => {
    const id = key(row.version, row.phase, row.boss_name)
    const binding = season.scheme === 'crisis' && bindings.get(id)
    if (binding && used.has(id)) throw new Error('同一场地绑定匹配多行 ' + id)
    if (binding) used.add(id)
    return fromDocument('boss', row, {
      mode: season.scheme, boss_name: binding ? binding.bossName : row.boss_name,
      field_buff_set_id: binding ? binding.fieldBuffSetId : row.field_buff_set_id ?? null,
    })
  }))
  if (used.size !== bindings.size) throw new Error('场地绑定存在未匹配的期数')
  return {
    boss,
    date: seasons.flatMap(s => s.dates.map(row => fromDocument('date', row, { mode: s.scheme }))),
    deduction_node: seasons.flatMap(s => s.deductionNodes.map(row => fromDocument('deduction_node', row))),
  }
}

export function loadCatalog() {
  const catalog = json('bossInfo')
  const buff = json('buff')
  assertCurrentSkillTargetDocument(catalog, '怪物基础库')
  assertCurrentSkillTargetDocument(buff, '环境增益')
  if (catalog.count !== catalog.rows.length) throw new Error('怪物库数量声明不符')
  const data = {
    ...calculatorRows(json('calculator')),
    boss_info: catalog.rows.map(row => fromDocument('boss_info', row)),
    buff: buff.rows.map(row => fromDocument('buff', row)),
    ...seasonRows(catalog.rows),
    changelog: getSeedRows(), site_info_section: sqlRows(read('site'), 'site_info_section'),
    ...Object.fromEntries(['id_table', 'id_info', 'id_buff'].map(k => [k, sqlRows(read(k), k)
      .map(row => fromDocument(k, row))])),
  }
  for (const table of Object.keys(tables)) {
    if (!data[table]?.length) throw new Error('共享数据表缺少来源或为空 ' + table)
  }
  return data
}
