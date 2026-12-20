import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compare, replay } from './nanoka-buff-replay.mjs'
import { simplifyText } from '../src/services/nanoka/nanokaBuffExtractor.js'

const buff = { stat: 'critRate', kind: 'fixed', value: 10, applyTarget: 'self' }
const block = (note, effects = [buff]) => ({ name: '核心', note, effects })
const empty = { effectBlocks: [] }
const agent = (id, ...blocks) => ({ id, name: id, mindscapeBuffs: [{ effectBlocks: blocks }] })

test('预测不接触历史字段，重复标签只匹配一次；原文缺失、采集标记和高精炼不进入主对照', () => {
  const snapshot = {
    agents: [
      agent('甲', block('原文：甲的暴击率提升10%。\n[关键字] 不应泄漏'), block('甲的暴击率提升10%。', [buff, buff]),
        block('无数值'), block('攻击力提升20%', [])),
      agent('乙', block('乙的暴击率提升20%。', [{ ...buff, value: 20 }])),
    ],
    wengines: [{ id: 'w', name: '道具', fixedBuffs: empty, refinementBuffs: [
      { effectBlocks: [block('暴击率提升10%')] }, { effectBlocks: [block('暴击率提升12%')] },
    ] }],
    skills: [],
  }
  const report = replay(snapshot, (input) => {
    assert.doesNotMatch(JSON.stringify(input), /关键字|不应泄漏|critRate|applyTarget/)
    return simplifyText(input)
  })
  assert.deepEqual(report.all.errors, [])
  assert.deepEqual(report.excluded, { empty: 1, noNumbers: 1, marked: 1, higherRanks: 1 })
  assert.equal(report.all.blocks, 5)
  assert.equal(report.primary.blocks, 3)
  assert.equal(report.primary.objects, 3)
  assert.equal(report.primary.groups, 2)
  assert.equal(report.primary.matched, 3)
  assert.equal(report.primary.expected, 4)
  assert.equal(report.rows[1].group, report.rows[2].group)
  assert.deepEqual(report.holdoutGroups, [])
  assert.deepEqual(report, replay(snapshot))
})

test('回放逐块隔离解析异常，按历史条目标记得失，不允许跨快照比较', () => {
  const snapshot = {
    agents: [agent('甲', block('暴击率提升10%'), block('暴击率提升20%', [{ ...buff, value: 20 }]))],
    wengines: [], skills: [],
  }
  const before = replay(snapshot, (input) => {
    if (input.text.includes('10%')) throw Error('预期异常')
    return simplifyText(input)
  })
  const after = replay(snapshot)
  assert.equal(before.all.errors.length, 1)
  assert.equal(before.all.matched, 1)
  assert.deepEqual(compare(before, after).added, [['agent/甲/0/0', 0, 'critRate']])
  assert.deepEqual(compare(after, before).lost, [['agent/甲/0/0', 0, 'critRate']])
  assert.deepEqual(compare(after, after), { added: [], lost: [], changed: [] })
  assert.throws(() => compare({ ...before, snapshot: '旧快照' }, after), /相同口径和快照/)
  assert.throws(() => compare({ ...before, rows: undefined }, after), /details/)
})

test('全队加自身抵消只作净值检查，不增加严格相符数；不同元素不合并', () => {
  const team = { ...buff, stat: 'dmgBonus', applyTarget: 'team', value: 20 }
  const self = { ...team, applyTarget: 'self', value: -20 }
  const text = '全队其他角色造成的伤害提升20%'
  const snapshot = { agents: [agent('甲', block(text, [team, self]),
    block(text, [team, { ...self, elementFilter: ['火'] }]))], wengines: [], skills: [] }
  const report = replay(snapshot)
  assert.equal(report.compensation.length, 1)
  assert.deepEqual(report.compensation[0].actual, [0, 20])
  assert.equal(report.compensation[0].matched, true)
  assert.equal(report.all.matched, 0)
})

test('项目离线快照每块都能回放，已知的反向补偿组分别检查自身和其他队员', () => {
  const data = JSON.parse(readFileSync(new URL('./data/zzz-hp-calculator-buffs.json', import.meta.url), 'utf8'))
  const report = replay(data)
  assert.deepEqual(report.all.errors, [])
  assert.ok(report.primary.blocks > 0)
  const checks = report.compensation.filter((row) => row.id.includes('/Crimson_Moon_Casket/') || row.id.includes('/remiel/'))
  for (const row of checks) assert.deepEqual(row.actual, row.expected, row.id)
})
