import test from 'node:test'
import assert from 'node:assert/strict'
import { simplifyText } from '../src/services/nanoka/nanokaBuffExtractor.js'
import {
  buildLocalDoc,
  nanokaRulesTable,
  planBuffApply,
  sanitizeEffect,
  smartMergeParse,
} from '../src/services/nanokaBuffService.js'

const effect = (patch = {}) => ({ id: 'effect', stat: 'dmgBonus', kind: 'fixed', value: 20, applyTarget: 'self', ...patch })
const block = (id, name) => ({ id, name, note: `${name}备注`, enabledDefault: true })
const row = (key, patch = {}) => ({ key, source: 'passive.core', slot: 'core', slotLabel: '核心', containerIndex: 0, rawText: '原文', effect: effect({ id: key }), ...patch })
const plan = (rows, local = {}) => planBuffApply({ kind: 'agent', local, rows, skills: ['落雷', 'a', 'b'].map((id) => ({ id })) })

test('安比同型漏判：无职业限制的空人数档与回读 null 等价，反复录入不再增长', () => {
  for (const tierRepresentation of [undefined, null, [], [null, null, null], ['', '', '']]) {
    const local = { mindscapeBuffs: [null, null, { effectBlocks: [{ ...block('anby-2', '2影'), effects: [effect({ id: 'stored', stat: 'skillDmgBonus', value: 30, teamProfessionValues: null })] }] }] }
    const incoming = row('incoming', { source: 'talent', containerIndex: 2, block: block('anby-2', '2影'), effect: effect({ id: 'new-id', stat: 'skillDmgBonus', value: 30, teamProfessionValues: tierRepresentation }) })
    const result = plan([incoming], local)
    assert.equal(result.updated, 0, JSON.stringify(tierRepresentation))
    assert.equal(result.skipped, 1)
    assert.equal(result.groups[0].blocks[0].effects.length, 1)
  }
})

test('同批重复与写库回读后的再录入均幂等；只替换 id、备注、分组也不再追加', () => {
  const rows = [
    row('a', { block: block('core', '核心'), effect: effect({ id: 'first', teamProfessionValues: [null, null, null] }) }),
    row('b', { block: block('core', '核心'), effect: effect({ id: 'second', groupId: 'display-only', note: '人工注释', origin: '同来源说明' }) }),
  ]
  const first = plan(rows)
  assert.equal(first.updated, 1)
  assert.equal(first.skipped, 1)
  const doc = buildLocalDoc({ kind: 'agent', local: {}, groups: first.groups })
  const repeated = plan(rows, doc)
  assert.equal(repeated.updated, 0)
  assert.equal(repeated.skipped, 2)
})

test('新招式目标的顺序、重复成员和元素顺序不影响判重', () => {
  const cases = [
    [{ skillTargets: [{ kind: 'skill', skillId: '落雷' }] }, { skillTargets: [{ kind: 'skill', skillId: '落雷' }] }],
    [{ elementFilter: ['火', '冰'] }, { elementFilter: ['冰', '火', '冰'] }],
    [{ skillTargets: [{ kind: 'skill', skillId: 'a' }, { kind: 'skill', skillId: 'b' }] }, { skillTargets: [{ kind: 'skill', skillId: 'b' }, { kind: 'skill', skillId: 'a' }, { kind: 'skill', skillId: 'a' }] }],
    [{ scope: ['anomaly'] }, { conditions: { damageTypes: ['anomaly'] } }],
  ]
  for (const [first, second] of cases) {
    const result = plan([row('a', { effect: effect(first) }), row('b', { effect: effect(second) })])
    assert.equal(result.updated, 1, JSON.stringify([first, second]))
    assert.equal(result.skipped, 1)
  }
})

test('生效目标、条件、数值和启用状态不同不能误判重复', () => {
  const differences = [
    ['目标', { applyTarget: 'team' }],
    ['失衡', { applySituation: 'stagger' }],
    ['受益职业', { applyProfession: '强攻' }],
    ['队内职业', { teamProfession: '异常', teamProfessionValues: [0, null, null] }],
    ['元素', { elementFilter: ['火'] }],
    ['招式', { skillTargets: [{ kind: 'skill', skillId: '落雷' }] }],
    ['伤害类型', { conditions: { damageTypes: ['normal'] } }],
    ['数值', { value: 30 }],
    ['默认启用', { enabledDefault: false }],
  ]
  for (const [name, difference] of differences) {
    const result = plan([row('a'), row('b', { effect: effect(difference) })])
    assert.equal(result.updated, 2, name)
    assert.equal(result.skipped, 0, name)
  }
  const professionEffects = [effect({ teamProfession: '异常', teamProfessionValues: [0, null, null] }), effect({ teamProfession: '异常', teamProfessionValues: [null, 0, null] })]
  assert.equal(plan(professionEffects.map((item, index) => row(String(index), { effect: item }))).updated, 2)
})

test('不同来源块或不同影画/精炼槽允许相同数值合法叠加', () => {
  const separateBlocks = plan([row('core', { block: block('core', '核心') }), row('extra', { block: block('extra', '额外') })])
  assert.equal(separateBlocks.updated, 2)
  assert.equal(separateBlocks.groups[0].blocks.length, 2)
  const differentRanks = plan([row('rank1', { containerIndex: 1 }), row('rank2', { containerIndex: 2 })])
  assert.equal(differentRanks.updated, 2)
  assert.equal(differentRanks.groups.length, 2)
  const refinements = planBuffApply({ kind: 'wengine', local: {}, rows: [row('ref1', { source: 'refinement', containerIndex: 0 }), row('ref2', { source: 'refinement', containerIndex: 1 })] })
  assert.equal(refinements.updated, 2)
})

test('新版效果块按 id 入库，保留旧块，名称备注与分组条件完整往返', () => {
  const local = { mindscapeBuffs: [{ effectBlocks: [{ id: 'existing', name: '已有', note: '', effects: [effect({ id: 'old' })] }] }] }
  const rows = [row('a', { block: block('core', '核心被动'), effect: effect({ id: 'a', groupId: 'group', conditions: { damageTypes: ['normal', 'pierce'] } }) }), row('b', { block: block('extra', '额外能力') })]
  const first = plan(rows, local)
  assert.equal(first.updated, 2)
  const doc = buildLocalDoc({ kind: 'agent', local, groups: first.groups })
  const blocks = doc.mindscapeBuffs[0].effectBlocks
  assert.deepEqual(blocks.map((item) => item.name), ['已有', '核心被动', '额外能力'])
  assert.equal(blocks[1].note, '核心被动备注')
  assert.equal(blocks[1].effects[0].groupId, 'group')
  assert.deepEqual(blocks[1].effects[0].conditions, { damageTypes: ['normal', 'pierce'] })
  assert.equal(plan(rows, doc).updated, 0)
  assert.equal(plan(rows, doc).skipped, 2)
  assert.equal(local.mindscapeBuffs[0].effectBlocks.length, 1)
})

test('转模门槛、上限不同须分开，退休的手填值不参与判重', () => {
  const base = effect({ kind: 'convert', value: 0, convert: { from: 'mastery', panelSource: 'external', ratioPercent: 10, cap: 100, defaultBase: 0, initialBase: 0 } })
  const patches = [{}, { cap: 200 }, { defaultBase: 100 }, { initialBase: 50 }]
  const rows = patches.map((patch, index) => row(`c${index}`, { effect: { ...base, id: `c${index}`, convert: { ...base.convert, ...patch } } }))
  assert.equal(plan(rows).updated, 3)
  assert.equal(plan([row('a'), row('b', { effect: effect({ enabledDefault: false }) })]).updated, 2)
})

test('同一招式多条关键字累积到一个描述计划，避免最后一条覆盖前面的追加', () => {
  const slots = { stat: '增伤', elements: ['无'], action: '提升', value: 20, unit: '%', target: '自身', conditions: ['无'], scope: '无', stacks: '无', duration: '无', object: '无' }
  const skills = [{ id: 'skill', agentId: 'agent', name: '普通攻击', note: '已有说明', creationSource: 'nanoka' }]
  const rows = [20, 30].map((value) => row(String(value), { rawText: '同一段原文', keywordSlots: { ...slots, value }, skillDesc: { agentId: 'agent', skillName: '普通攻击', category: 'basic' } }))
  const result = planBuffApply({ kind: 'agent', local: {}, rows, skills })
  assert.equal(result.skills.length, 1)
  assert.match(result.skills[0].note, /20/)
  assert.match(result.skills[0].note, /30/)
  assert.match(result.skills[0].note, /已有说明/)
  assert.equal(result.skills[0].note.split('同一段原文').length - 1, 1)
})

test('智能解析使用新版条件字段，人工条件不会被静默覆盖', () => {
  const slots = { stat: '增伤', elements: ['无'], action: '提升', value: 20, unit: '%', target: '自身', conditions: ['无'], scope: '无', stacks: '无', duration: '无', object: '无' }
  const current = effect({ conditions: { damageTypes: ['pierce'] } })
  const result = smartMergeParse({ rows: [{ key: 'a', effect: current, dirty: { conditions: true } }], keywords: [{ key: 'a', slots }] })
  assert.deepEqual(result.rows[0].effect.conditions, current.conditions)
  assert.ok(result.rows[0].conflicts.some((conflict) => conflict.field === 'conditions'))
  assert.equal(sanitizeEffect({ ...current, scope: 'general' }).conditions.damageTypes[0], 'pierce')
  assert.ok(nanokaRulesTable().groups.length > 0)
})

test('异常暴击与全队攻击力转模从关键字到再次解析再到写入预览保持一致', () => {
  for (const [text, stat, fixed, from, initialBase, ratioPercent, cap] of [
    [
      '[灼蚀]状态下的敌人受到属性异常伤害时有概率触发暴击，基础暴击率为30%，暴击伤害为25%，若初始异常掌控大于155点，每点超过的异常掌控会使得该效果的暴击率额外提升0.7%。当初始异常掌控达到255点时，[灼蚀]状态下的敌人受到属性异常伤害的暴击率达到最大值。',
      'attributeAnomalyCritRate', 30, 'anomalyControl', 155, 70, 70,
    ],
    [
      '命中敌人时，使全队角色获得[准星聚焦]效果，持续12秒，重复触发时刷新持续时间，代理人拥有[准星聚焦]效果时，攻击力提升280点，当初始能量自动回复大于等于1.6点时，超过的部分每拥有0.1点初始能量自动回复，攻击力额外提升20点，初始提升与额外提升总共不超过700点。',
      'atk', 280, 'energyRegen', 160, 200, 420,
    ],
  ]) {
    const { effects } = simplifyText({ text })
    assert.ok(effects.some((k) => k.layerC.stat === stat && k.layerC.value === fixed))
    assert.ok(!effects.some((k) => k.layerC.stat === 'critRate'))
    const key = 'scaled'
    const keyword = { ...effects.find((k) => k.convert), key }
    const slots = keyword.convert
    assert.deepEqual([slots.convertInitialBase, slots.convertRatio, slots.convertCap],
      [initialBase, ratioPercent, cap])
    if (stat === 'atk') assert.equal(keyword.durationSeconds, 12)
    const current = row(key, { effect: effect({ id: key }) })
    const { rows: [merged] } = smartMergeParse({ rows: [current], keywords: [keyword] })
    assert.equal(merged.blocked, false)
    const { rows: [again] } = smartMergeParse({ rows: [merged], keywords: [keyword] })
    const preview = plan([row(key, {
      rawText: text, keywordSlots: keyword.slots, convert: slots, effect: again.effect,
    })]).groups[0].blocks[0]
    assert.match(preview.note, new RegExp('折算门槛=' + initialBase))
    assert.doesNotMatch(preview.note, /默认输入值/)
    for (const actual of [keyword.layerC, merged.effect, again.effect, preview.effects[0]]) {
      assert.equal(actual.stat, stat)
      assert.equal(actual.applyTarget, 'team')
      assert.equal(actual.kind, 'convert')
      assert.deepEqual({ ...actual.convert }, { from, panelSource: 'external', initialBase,
        ratioPercent, cap, ...(Object.hasOwn(actual.convert, 'ratioLevelSource') ? { ratioLevelSource: undefined } : {}) })
    }
  }
})

test('旧关键字保留门槛等待确认，选择面板后不再输出手填值', () => {
  const [parsed] = simplifyText({ text: '每1点异常掌控使暴击率提升0.7%。' }).effects
  const current = row('k', { effect: { ...parsed.layerC, convert: { ...parsed.layerC.convert, defaultBase: 155 } } })
  const legacy = { ...parsed, key: 'k', convert: { convertFrom: 'anomalyControl', convertPanelSource: 'manual',
    convertRatio: 0.7, convertBase: 155, convertCap: 70 } }
  const [blocked] = smartMergeParse({ rows: [current], keywords: [legacy] }).rows
  assert.equal(blocked.blocked, true)
  assert.match(blocked.blockReason, /155.*门槛/)
  assert.deepEqual(blocked.effect, current.effect)
  const confirmed = { ...legacy, convert: { ...legacy.convert, convertPanelSource: 'final', convertInitialBase: 155, convertDefaultBase: 205, convertRatio: 70 } }
  const [updated] = smartMergeParse({ rows: [current], keywords: [confirmed] }).rows
  assert.equal(updated.blocked, false)
  assert.equal(updated.effect.convert.defaultBase, undefined)
  assert.equal(updated.effect.convert.initialBase, 155)
  assert.equal(updated.effect.convert.ratioPercent, 70)
  assert.equal(legacy.convert.convertBase, 155)
})
