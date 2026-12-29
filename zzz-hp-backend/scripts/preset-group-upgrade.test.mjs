import test from 'node:test'
import assert from 'node:assert/strict'
import pool from '../src/config/db.js'
import { upsertSkillGroup, deleteSkillGroup } from '../src/services/skillGroupService.js'
import { readOriginalSharedSchemes, upgradeSharedSchemes, listSharedSchemes, importSharedSchemes, updateSharedScheme } from '../src/services/sharedSchemeService.js'

const first = { skillId: 'a', count: 1, order: 0, includeInFlow: true }
const group = { name: '预设', agentId: 'a', members: [first] }
function groupFixture(t) {
  const writes = []
  const query = async (sql, args) => {
    if (/^(INSERT|UPDATE|DELETE)/.test(sql.trim())) writes.push(sql)
    if (sql.includes('FROM calculator_skills')) return [['a','b','private','follow'].filter(id => args[0].includes(id)).map(id => ({
      name: id, damage_type: 'normal', multiplier_mode: 'fixed', base_mult: 1,
      multiplier_correction_percent: 100, is_polar_disorder: 0,
      ...(id === 'follow' ? { clone_relation_mode: 'follow', cloned_from_skill_id: 'missing' } : {}),
      id, agent_id: id === 'b' ? 'b' : 'a', owner_group_id: id === 'private' ? 'g' : null,
    }))]
    if (sql.includes('character')) return [[{ element: '火' }]]
    return [[{ id: args?.[0], name: group.name, agent_id: 'a', members: JSON.stringify(group.members) }]]
  }
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'getConnection', async () => ({ query, beginTransaction() {}, commit() {}, rollback() {}, release() {} }))
  return writes
}
for (const change of [{ skillId: null }, { skillId: 'missing' }, { skillId: 'private' }, { skillId: 'b' }, { skillId: 'follow' },
  { includeInFlow: false }, { count: 0 }, { count: 1.5 }, { count: '2' }, { order: 0 }, { skillSource: 'custom' }, { ownerGroupId: 'g' }, { unboundReason: '旧记录' }]) {
  test('管理员保存拒绝损坏成员 ' + JSON.stringify(change), async t => {
    const writes = groupFixture(t)
    await assert.rejects(upsertSkillGroup({ ...group, members: [first, { ...first, order: 1, ...change }] }), /成员/)
    assert.deepEqual(writes, [])
  })
}

test('删除模板不删除历史私有招式', async t => {
  const writes = groupFixture(t)
  await deleteSkillGroup('g')
  assert.ok(writes.every(sql => !sql.includes('calculator_skills')))
})

test('管理员取回 v6 共用方案及恢复资料的原始文本', async t => {
  const original = [{ payload: '{"id":9007199254740993}', enabled: 0, sort_order: 15 }]
  t.mock.method(pool, 'query', async request => {
    const sql = request.sql ?? request
    assert.match(sql, /^SELECT /)
    return [sql.includes('_v6') ? original : []]
  })
  const { tables } = await readOriginalSharedSchemes()
  assert.deepEqual(tables.calculator_shared_scheme_v6, original)
  assert.deepEqual(tables.calculator_shared_scheme_v6_recovery, original)
})

test('同时创建两个同名预设，使用独立编号且不覆盖', async t => {
  const writes = groupFixture(t)
  const [a, b] = await Promise.all([upsertSkillGroup(group), upsertSkillGroup(group)])
  assert.notEqual(a.id, b.id)
  assert.deepEqual(a.members, group.members)
  assert.equal(writes.length, 2)
  assert.ok(writes.every(sql => sql.startsWith('INSERT') && !sql.includes('DUPLICATE')))
})

function upgradeFixture(t, version = 7) {
  const source = [0, 1].map(enabled => ({
    id: 'scheme' + enabled, name: '同名', folder: '/旧', description: '说明',
    sort_order: 17 - enabled, enabled, format_version: 7,
    payload: JSON.stringify({
      id: 'source', name: '原始方案', savedAt: 1, panelState: {}, teamSlots: [{ agentId: 'a' }],
      slots: [{ flow: [] }],
    }),
    dependencies: JSON.stringify({ customSkills: [
      { id: 'local', source: 'custom', name: '自建', damageType: 'normal', multiplierMode: 'fixed', baseMult: enabled ? 900 : 300 },
      { id: 'unused', source: 'custom', name: '未使用', damageType: 'normal', multiplierMode: 'fixed', baseMult: 100 },
    ], skillGroups: [] }),
  }))
  const db = { source, oldRecovery: [{ id: 'broken', raw_record: '{"id":9007199254740993}' }],
    target: { live: [], recovery: [], backup: [] }, fail: '', rollback: 0 }
  let staged
  const query = async (request, args) => {
    const sql = (request.sql ?? request).trim()
    const target = staged ?? db.target
    if (sql.startsWith('CREATE TABLE')) {
      assert.match(sql, /calculator_shared_scheme_v9/)
      return [[]]
    }
    if (sql.startsWith('SELECT')) {
      if (sql.includes('FROM calculator_skills')) {
        if (db.fail === '招式') throw Error('模拟招式查询失败')
        db.skillReads ??= []
        db.skillReads.push({ ids:args[0], locked:sql.includes('FOR UPDATE') })
        return [['origin','origin-other'].filter(id => args[0].includes(id)).map(id => ({
          id, name:'源', agent_id:'a', damage_type:'normal',
          base_mult:250, multiplier_mode:'fixed', multiplier_correction_percent:100, is_polar_disorder:0,
        }))]
      }
      if (sql.includes('FROM calculator_shared_scheme_v' + version + '_recovery')) return [db.oldRecovery]
      if (sql.includes('FROM calculator_shared_scheme_v' + version + ' ')) return [source]
      if (sql.includes('FROM calculator_shared_scheme_v9_upgrade_backup')) return [target.backup]
      if (sql.includes('FROM calculator_shared_scheme_v9_recovery')) return [target.recovery]
      if (sql.includes('FROM calculator_shared_scheme_v9')) {
        if (sql.includes('WHERE name IN')) {
          assert.match(sql,/FOR UPDATE/)
          return [target.live.filter(row=>args[0].includes(row.name))]
        }
        if (sql.includes('WHERE id IN')) return [target.live.filter(row=>args.includes(row.id))]
        return [target.live.filter(row => !sql.includes('AND enabled = 1') || row.enabled)]
      }
      return [[]]
    }
    if (sql === 'UPDATE calculator_shared_scheme_v9 SET name = ? WHERE id = ?') {
      const row = target.live.find(row => row.id === args[1])
      row.name = args[0]
      return [{affectedRows:1}]
    }
    assert.ok(staged)
    assert.match(sql, /^INSERT INTO calculator_shared_scheme_v9/)
    if (sql.includes('_upgrade_backup')) {
      if (db.fail === '备份') throw Error('备份失败')
      staged.backup.push({ snapshot: args[0] })
    } else if (sql.includes('_recovery')) {
      if (db.fail === '恢复') throw Error('恢复失败')
      staged.recovery.push({ id: args[0], source_key: args[1], raw: JSON.parse(args[4]) })
    } else {
      if (db.fail === '第二条' && staged.live.length === 1) throw Error('第二条失败')
      const [id, name, folder, description, payload, dependencies, sort_order, enabled, format_version] = args
      const old = staged.live.find(row=>row.id===id)
      if (sql.includes('ON DUPLICATE KEY UPDATE')) {
        assert.doesNotMatch(sql.split('ON DUPLICATE KEY UPDATE')[1], /enabled/)
        const changes = { id, name, folder, description, payload, dependencies, sort_order }
        if (old) Object.assign(old,changes)
        else staged.live.push({...changes,enabled:1,format_version:9})
      } else staged.live.push({ id, name, folder, description, payload, dependencies, sort_order, enabled, format_version })
    }
    return [[]]
  }
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'getConnection', async () => ({
    query,
    beginTransaction() { staged = structuredClone(db.target) },
    rollback() { db.rollback++; staged = undefined },
    commit() { db.target = staged; staged = undefined },
    release() {},
  }))
  return db
}

test('v7 来源、恢复表或目标变化均阻止升级，备份、主表和恢复表任一失败整批回滚', async t => {
  const db = upgradeFixture(t)
  const { revision } = await readOriginalSharedSchemes()
  db.source[0].sort_order++
  await assert.rejects(upgradeSharedSchemes(revision, 7), /变化/)
  db.source[0].sort_order--
  db.oldRecovery.push({ id: 'new' })
  await assert.rejects(upgradeSharedSchemes(revision, 7), /变化/)
  db.oldRecovery.pop()
  for (const rows of [db.target.recovery, db.target.live]) {
    rows.push({ id: 'new' })
    assert.equal((await readOriginalSharedSchemes()).revision, '')
    await assert.rejects(upgradeSharedSchemes(revision, 7), /未覆盖/)
    rows.pop()
  }
  for (const issue of ['备份', '第二条', '恢复']) {
    db.fail = issue
    await assert.rejects(upgradeSharedSchemes(revision, 7), new RegExp(issue + '失败'))
    assert.deepEqual(db.target, { live: [], recovery: [], backup: [] })
  }
  assert.equal(db.rollback, 7)
})

test('升级不分配旧共享定义，保留旧编号映射、停用、排序和固定原件，重复确认无写入', async t => {
  const db = upgradeFixture(t)
  const original = structuredClone(db.source)
  const { preview, revision } = await readOriginalSharedSchemes()
  assert.equal(preview.imported, 2, JSON.stringify(preview.rejected))
  assert.equal(preview.unassigned.length, 4)
  assert.deepEqual(await upgradeSharedSchemes(revision, 7), preview)
  assert.deepEqual(db.source, original)
  assert.deepEqual(db.target.recovery.map(item => item.raw), db.oldRecovery)
  const records = await listSharedSchemes({ enabledOnly: false })
  assert.equal(records.length, 2)
  assert.notEqual(records[0].id, records[1].id)
  assert.deepEqual(await listSharedSchemes(), [records[1]])
  for (const [index, row] of records.entries()) {
    const mapping = preview.assignments.find(item => item.oldId === original[index].id)
    assert.equal(row.id, mapping.newId)
    assert.notEqual(row.id, mapping.oldId)
    assert.equal(row.sortOrder, original[index].sort_order)
    assert.equal(row.name, original[index].name)
    assert.equal(row.version, 9)
    assert.equal(row.enabled, !!index)
    assert.deepEqual(row.dependencies, {})
    assert.deepEqual(row.payload.customSkills, [])
  }
  db.source[0].name = '旧版后续写入'
  db.oldRecovery.length = 0
  const backup = await readOriginalSharedSchemes()
  assert.equal(backup.archived, true)
  assert.deepEqual(backup.tables.calculator_shared_scheme_v7, original)
  assert.equal(backup.tables.calculator_shared_scheme_v7_recovery[0].raw_record, '{"id":9007199254740993}')
  await assert.rejects(upgradeSharedSchemes(revision, 7), /已确认/)
  assert.deepEqual(await listSharedSchemes({ enabledOnly: false }), records)
})

test('旧库无法解析的方案列明拒绝原因并随恢复资料留档，不能自动发布', async t => {
  const db = upgradeFixture(t)
  const entry = JSON.parse(db.source[1].payload)
  entry.slots[0].flow.push({id:'r',count:1,skillId:'local',skillSource:'custom'})
  db.source[1].payload = JSON.stringify(entry)
  const { preview, revision } = await readOriginalSharedSchemes()
  assert.equal(preview.imported, 1)
  assert.equal(preview.recoveryCount, 2)
  assert.equal(preview.rejected[0].oldId, db.source[1].id)
  assert.match(preview.rejected[0].reason, /旧自建招式 local/)
  await upgradeSharedSchemes(revision, 7)
  assert.equal(db.target.live.length, 1)
  assert.deepEqual(db.target.recovery.find(item => item.id === preview.rejected[0].recoveryId).raw, db.source[1])
})

test('v7 旧自建招式引用异常时指出方案、流程及真实槽位行号', async t => {
  const db = upgradeFixture(t)
  const [good,broken] = db.source
  const entry = JSON.parse(good.payload)
  entry.teamSlots.push({agentId:'b'})
  entry.slots.push({flow:[
    {id:'first',count:1,skillId:'origin',skillSource:'preset'},
    {id:'row',count:1,skillId:{toString:'invalid'},skillSource:'custom'},
  ]})
  broken.payload = JSON.stringify(entry)
  const multi = { ...entry, slots:undefined, flowVariants:{activeId:'first',variants:[
    {id:'first',name:'甲',kind:'editable',slots:[{flow:[]}]},
    {id:'second',name:'乙',kind:'editable',slots:entry.slots},
  ]} }
  db.source.push({...broken,id:'multi',payload:JSON.stringify(multi)})
  const {preview} = await readOriginalSharedSchemes(7)
  assert.equal(preview.imported, 1)
  assert.deepEqual(preview.rejected.map(item=>item.oldId), [broken.id,'multi'])
  assert.match(preview.rejected[0].reason, /槽位 2 第 2 行.*旧自建招式.*编号.*无效/)
  assert.match(preview.rejected[1].reason, /流程 2.*槽位 2 第 2 行.*旧自建招式.*编号.*无效/)
})

test('空表导入保留原组 ID，多组失败整批回滚', async t => {
  const { importCalculatorBuffSnapshot } = await import('../src/services/calculatorBuffSnapshotService.js')
  const rows = new Map()
  let staged
  const query = async (sql, args) => {
    if (sql.includes('FROM calculator_skills')) return [[{ id: 'a', name: 'a', agent_id: 'a', damage_type: 'normal',
      multiplier_mode: 'fixed', base_mult: 1, multiplier_correction_percent: 100, is_polar_disorder: 0 }]]
    if (sql.includes('FROM `character`')) return [[{ element: '火' }]]
    if (sql.includes('FROM calculator_skill_groups WHERE')) return [[...staged.values()].filter(row => row.id === args[0])]
    if (sql.startsWith('INSERT INTO calculator_skill_groups')) {
      const [agent_id, name, note, members, id] = args
      if (id === 'fail') throw Error('注入第二组失败')
      staged.set(id, { id, name, agent_id, note, members })
    }
    return [[]]
  }
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'getConnection', async () => ({ query, beginTransaction() { staged = new Map(rows) },
    commit() { for (const [k,v] of staged) rows.set(k,v) }, rollback() { staged = null }, release() {} }))
  const skillGroups = ['first','fail'].map(id => ({ ...group, id }))
  await assert.rejects(importCalculatorBuffSnapshot({ skillGroups }), /注入第二组失败/)
  assert.equal(rows.size, 0)
  await importCalculatorBuffSnapshot({ skillGroups: skillGroups.slice(0,1) })
  assert.deepEqual([...rows.keys()], ['first'])
})

test('v8 共用升级按槽转换、保留开关与排序，重复角色留档，预览绑定来源和修订', async t => {
  const db = upgradeFixture(t, 8)
  for (const [index,row] of db.source.entries()) {
    const payload = JSON.parse(row.payload)
    payload.customSkills = []
    payload.teamSlots = [{agentId:'a'}, {}, {agentId:index ? 'b' : 'a'}]
    payload.slotPanels = { a:{active:'imported',importedPanel:{
      atk:2500, hp:10000, def:0, critRate:0, critDmg:0, pen:0, penRate:0, dmgBonus:0, mastery:0,
    }} }
    payload.panelState.skillTalentLevelsByAgent = { b:{ basic:4 } }
    if (index) row.id = 'schv8-0123456789abcdef'
    row.format_version=8
    row.dependencies='{}'
    row.payload=JSON.stringify(payload)
  }
  const original = structuredClone(db.source)
  const { revision, preview, sourceVersion } = await readOriginalSharedSchemes()
  assert.equal(sourceVersion,8)
  assert.equal(preview.imported,1, JSON.stringify(preview.rejected))
  assert.match(preview.rejected[0].reason,/a.*1.*3/)
  await assert.rejects(upgradeSharedSchemes(revision,7),/变化/)
  db.source[1].enabled=0
  await assert.rejects(upgradeSharedSchemes(revision,8),/变化/)
  db.source[1].enabled=1
  db.fail='恢复'
  await assert.rejects(upgradeSharedSchemes(revision,8),/恢复失败/)
  assert.deepEqual(db.target,{live:[],recovery:[],backup:[]})
  db.fail=''
  await upgradeSharedSchemes(revision,8)
  const [record]=await listSharedSchemes()
  assert.equal(record.id, 'schv9-schv8-0123456789abcdef')
  assert.equal(record.payload.teamSlots[0].panelSources.importedPanel.atk,2500)
  assert.equal(record.payload.teamSlots[2].skillTalentLevels.basic,4)
  assert.equal(record.payload.slotPanels,undefined)
  assert.equal(record.sortOrder,original[1].sort_order)
  assert.equal(db.target.recovery.length,2)
  assert.deepEqual(db.source,original)
  db.source[1].name='事后修改'
  const fixed=await readOriginalSharedSchemes()
  assert.equal(fixed.sourceVersion,8)
  assert.deepEqual(fixed.tables.calculator_shared_scheme_v8,original)
})

function oldV8Scheme(t, follow = false) {
  const db = upgradeFixture(t, 8)
  db.source.splice(1)
  const row = db.source[0]
  const payload = JSON.parse(row.payload)
  payload.customSkills = []
  if (follow) {
    payload.customSkills.push({ id:'copy', name:'跟随', agentId:'a', source:'custom', damageType:'normal',
      multiplierMode:'fixed', baseMult:10, creationSource:'clone', clonedFromSkillId:'origin', cloneRelationMode:'follow' })
    payload.slots[0].flow.push({id:'first',ownerAgentId:'a',skillSource:'custom',skillId:'copy',count:1})
  }
  Object.assign(row, { id:'schv8-0123456789abcdef', format_version:8, dependencies:'{}',payload:JSON.stringify(payload) })
  return db
}

test('v8 只引用自建跟随副本也会按正文查询并锁定官方源，升级后能读回', async t => {
  const db = oldV8Scheme(t, true)
  db.source[0].enabled=1
  const {preview,revision}=await readOriginalSharedSchemes()
  assert.equal(preview.imported,1,JSON.stringify(preview.rejected))
  assert.ok(db.skillReads.some(read=>read.ids.includes('origin')))
  await upgradeSharedSchemes(revision,8)
  assert.ok(db.skillReads.some(read=>read.ids.includes('origin')&&read.locked))
  const [item]=await listSharedSchemes()
  assert.equal(item.payload.customSkills[0].clonedFromSkillId,'origin')
  assert.equal(item.payload.slots[0].flow[0].skillId,'copy')
})

test('v7 正文混用自建列表或旧目录损坏时跳过独有预设，预览和确认只升级健康方案', async t => {
  const db = upgradeFixture(t)
  const [good] = db.source
  good.dependencies = JSON.stringify({ customSkills: null })
  const payload = JSON.parse(good.payload)
  payload.slots[0].flow.push({ id:'ref', count:1, skillId:'origin', skillSource:'preset' })
  const damaged = [
    { ...good, id:'mixed', payload:JSON.stringify({ ...payload, customSkills:[] }) },
    { ...good, id:'embedded', payload:JSON.stringify({ ...payload, dependencies:{} }) },
    { ...good, id:'skills', payload:JSON.stringify(payload), dependencies:JSON.stringify({ customSkills:{} }) },
    { ...good, id:'groups', payload:JSON.stringify(payload), dependencies:JSON.stringify({ skillGroups:{} }) },
  ]
  db.source.splice(1, 1, ...damaged)
  const before = structuredClone(db.source)
  db.fail = '招式'
  const { preview, revision } = await readOriginalSharedSchemes(7)
  assert.equal(preview.imported, 1)
  assert.deepEqual(preview.rejected.map(row => row.oldId), damaged.map(row => row.id))
  for (const row of preview.rejected.slice(0, 2)) assert.match(row.reason, /混用新旧定义/)
  for (const row of preview.rejected.slice(2)) assert.match(row.reason, /旧招式目录格式错误/)
  await upgradeSharedSchemes(revision, 7)
  assert.equal(db.target.live.length, 1)
  for (const row of damaged) {
    assert.deepEqual(db.target.recovery.find(item => item.source_key === 'v7/' + row.id).raw, row)
  }
  assert.deepEqual(db.source, before)
})

test('v8 预览在没有可选流程时展示缺失招式原因，升级后仍可取回完整编号', async t => {
  const db = oldV8Scheme(t)
  const [healthy] = db.source
  const payload = JSON.parse(healthy.payload)
  delete payload.slots
  const skillId = 'lost-' + 'x'.repeat(295)
  payload.flowVariants = { activeId: null, variants: [
    { id: 'bad', name: '坏套', kind: 'editable', slots: [
      { flow: [{ id: 'row', count: 1, skillId, skillSource: 'preset' }] },
    ] },
  ] }
  const broken = { ...healthy, id: 'bad', payload: JSON.stringify(payload) }
  db.source.push(broken)
  const { preview, revision } = await readOriginalSharedSchemes(8)
  assert.equal(preview.imported, 1)
  const [{ reason, recoveryId }] = preview.rejected
  assert.ok(reason.length <= 500)
  assert.match(reason, /没有可用流程.*坏套.*槽位 1.*行1.*lost-.*缺少可用招式/)
  await upgradeSharedSchemes(revision, 8)
  assert.deepEqual(db.target.recovery.find(item => item.id === recoveryId).raw, broken)
})

test('v8 新隔离的备用流程在预览标明位置，旧隔离不重复通知，升级后可读回健康套及原件', async t => {
  const db = oldV8Scheme(t)
  const [row] = db.source
  const entry = JSON.parse(row.payload)
  delete entry.slots
  entry.flowVariants = { activeId:'ok', variants:[
    { id:'ok', name:'可用', kind:'editable', slots:[{ flow:[] }] },
    { id:'bad', name:'备用', kind:'editable', slots:[{ flow:[
      { id:'r', count:1, skillId:'x', skillSource:{ toString:'invalid' } },
    ] }] },
    { id:'old', name:'已处理', kind:'isolated', reason:'原有隔离', rawJson:'{}' },
  ] }
  Object.assign(row, { enabled:1, payload:JSON.stringify(entry) })
  const { preview, revision } = await readOriginalSharedSchemes(8)
  assert.equal(preview.imported, 1)
  assert.deepEqual(preview.rejected, [])
  assert.ok(preview.notices.some(text => text.includes(row.id) && /备用.*槽位 1 第 1 行.*来源/.test(text)))
  assert.doesNotMatch(preview.notices.join(' '), /原有隔离/)
  await upgradeSharedSchemes(revision, 8)
  const [current] = await listSharedSchemes()
  assert.deepEqual(current.payload.flowVariants.variants.map(item => item.id), ['ok'])
  assert.deepEqual(db.target.recovery.find(item => item.source_key === 'v8/' + row.id).raw, row)
})

test('v8 面板结构损坏或组归属为零的方案不查独有预设，健康项可读回', async t => {
  const db = oldV8Scheme(t)
  const [good] = db.source
  good.enabled = 1
  const payload = JSON.parse(good.payload)
  payload.slots[0].flow.push({ id:'ref', count:1, skillId:'origin', skillSource:'preset' })
  const patches = [
    { slotPanels:[] }, { anomalySlotPanels:{ a:[] } }, { panelState:{ skillTalentLevelsByAgent:[] } },
    { teamSlots:[{ agentId:'a', panelSources:{} }] }, { teamSlots:[{ agentId:'a', skillTalentLevels:{} }] },
    { customSkills:[{ id:'skill', name:'旧招式', source:'custom', ownerGroupId:0, damageType:'normal', multiplierMode:'fixed', baseMult:10 }] },
  ]
  const damaged = patches.map((patch, i) => ({ ...good, id:'bad' + i, payload:JSON.stringify({ ...payload, ...patch }) }))
  db.source.push(...damaged)
  db.fail = '招式'
  const { preview, revision } = await readOriginalSharedSchemes(8)
  assert.equal(preview.imported, 1)
  assert.deepEqual(preview.rejected.map(item => item.oldId), damaged.map(item => item.id))
  assert.match(preview.rejected.at(-1).reason, /定义无效 skill/)
  await upgradeSharedSchemes(revision, 8)
  assert.equal((await listSharedSchemes()).length, 1)
  for (const row of damaged) assert.deepEqual(db.target.recovery.find(item => item.source_key === 'v8/' + row.id).raw, row)
})

test('v8 缺少必填招式列表的方案不参与目录查询，旧库原件仍可取回', async t => {
  const db = oldV8Scheme(t)
  const [good] = db.source
  const payload = JSON.parse(good.payload)
  delete payload.customSkills
  payload.slots[0].flow.push({id:'ref',count:1,skillId:'origin',skillSource:'preset'})
  const bad = {...good,id:'bad',payload:JSON.stringify(payload)}
  db.source.push(bad)
  db.fail = '招式'
  const {preview,revision} = await readOriginalSharedSchemes(8)
  assert.equal(preview.imported, 1)
  assert.match(preview.rejected[0].reason, /自建招式列表/)
  await upgradeSharedSchemes(revision,8)
  assert.deepEqual(db.target.recovery.find(row=>row.source_key === 'v8/bad').raw, bad)
})

test('v8 坏方案独有的固定倍率错误不查目录，目录不可用时仍可确认并读回健康方案', async t => {
  const db = oldV8Scheme(t)
  const [good] = db.source
  good.enabled = 1
  const payload = JSON.parse(good.payload)
  payload.customSkills = [{ id:'lookup', source:'custom', damageType:'normal', multiplierMode:'fixed', baseMult:{} }]
  const bad = { ...good, id:'bad-fixed', payload:JSON.stringify(payload) }
  db.source.push(bad)
  const before = structuredClone(db.source)
  db.fail = '招式'
  const { preview, revision } = await readOriginalSharedSchemes(8)
  assert.equal(preview.imported, 1)
  assert.ok(revision)
  assert.deepEqual(preview.rejected.map(row => row.oldId), [bad.id])
  assert.match(preview.rejected[0].reason, /lookup.*固定倍率/)
  assert.deepEqual(db.target, { live:[], recovery:[], backup:[] })
  await upgradeSharedSchemes(revision, 8)
  assert.deepEqual((await listSharedSchemes()).map(row => row.payload.customSkills), [[]])
  assert.deepEqual(db.target.recovery.find(row => row.source_key === 'v8/' + bad.id).raw, bad)
  assert.deepEqual(db.source, before)
})

test('旧共用库里同编号的自建招式有一份倍率损坏，只留档出错的方案并标明招式', async t => {
  const db = oldV8Scheme(t, true)
  const [good] = db.source
  good.enabled = 1
  const payload = JSON.parse(good.payload)
  payload.customSkills[0].multiplierMode = 'invalid'
  const bad = { ...good, id:'bad-mult', payload:JSON.stringify(payload) }
  db.source.push(bad)
  const {preview,revision} = await readOriginalSharedSchemes(8)
  assert.equal(preview.imported, 1)
  assert.deepEqual(preview.rejected.map(row=>row.oldId), ['bad-mult'])
  assert.match(preview.rejected[0].reason, /copy.*倍率模式无效/)
  await upgradeSharedSchemes(revision,8)
  assert.deepEqual(db.target.recovery.find(row=>row.source_key === 'v8/bad-mult').raw, bad)
  const current = await listSharedSchemes()
  assert.deepEqual(current.map(row=>row.payload.customSkills[0].multiplierMode), ['fixed'])
})

test('损坏单套流程先留档，健康共用方案合并读依赖，确认时重新锁定', async t => {
  const db = oldV8Scheme(t, true)
  const [good] = db.source
  const broken = { ...good, id:'damaged', payload:JSON.stringify({
    ...JSON.parse(good.payload), slots:[null], customSkills:[{id:'not-required'}],
  }) }
  const other = JSON.parse(good.payload)
  other.customSkills[0].clonedFromSkillId='origin-other'
  db.source.push(broken, { ...good, id:'scheme0', enabled:1, payload:JSON.stringify(other) })
  const before = structuredClone(db.source)
  const {preview, revision} = await readOriginalSharedSchemes()
  assert.equal(preview.imported,2,JSON.stringify(preview))
  assert.deepEqual(preview.rejected.map(r=>r.oldId), ['damaged'])
  assert.match(preview.rejected[0].reason,/招式流程/)
  assert.deepEqual(db.skillReads.map(r=>r.locked),[false])
  assert.ok(db.skillReads[0].ids.includes('origin'))
  assert.ok(!db.skillReads[0].ids.includes('not-required'))
  await upgradeSharedSchemes(revision,8)
  assert.deepEqual(db.skillReads.map(r=>r.locked),[false,true,false])
  for (const { ids } of db.skillReads) {
    assert.ok(ids.includes('origin') && ids.includes('origin-other'))
    assert.ok(!ids.includes('not-required'))
  }
  assert.deepEqual(db.target.live.map(r=>r.id),['schv9-schv8-0123456789abcdef','schv9-576df98740598ac35564987432ebff0b'])
  assert.deepEqual(db.target.recovery.find(r=>r.source_key==='v8/damaged').raw,broken)
  assert.deepEqual(db.source,before)
})

for (const version of [7, 8]) {
  test('v' + version + ' 的招式编号损坏时照常升级健康方案并留档原件', async t => {
    const db = version === 8 ? oldV8Scheme(t) : upgradeFixture(t)
    db.source.splice(1)
    const [healthy] = db.source
    const payload = JSON.parse(healthy.payload)
    payload.slots[0].flow.push({id:'row-x', count:1, skillSource:'preset', skillId:{toString:'invalid'}})
    const broken = { ...healthy, id:'bad', payload:JSON.stringify(payload) }
    db.source.unshift(broken)
    const before = structuredClone(db.source)
    const { preview, revision } = await readOriginalSharedSchemes(version)
    assert.equal(preview.imported, 1, JSON.stringify(preview))
    assert.deepEqual(preview.rejected.map(r => r.oldId), ['bad'])
    assert.match(preview.rejected[0].reason, /槽位 1 第 1 行.*row-x.*招式编号或来源非法/)
    await upgradeSharedSchemes(revision, version)
    assert.deepEqual(db.source, before)
    assert.equal(db.target.live.length, 1)
    assert.deepEqual(db.target.recovery.find(r => r.source_key === 'v'+version+'/bad').raw, broken)
  })
}

test('v8 增益待补证据损坏只隔离本条，查询、加锁和回读只使用有效编号', async t => {
  const db = oldV8Scheme(t, true)
  const [good] = db.source
  const invalid = { ...good, id:'brokenSkill', payload:JSON.stringify({
    ...JSON.parse(good.payload),
    panelState:{extraGains:[{effects:[{skillTargetsPendingReview:true, pendingCustomSkillRefs:[{skillId:[],skillSource:'custom'}]}]}]},
  }) }
  db.source.push(invalid)
  const { preview, revision } = await readOriginalSharedSchemes()
  assert.equal(preview.imported,1)
  assert.match(preview.rejected[0].reason,/待补证据无效/)
  await upgradeSharedSchemes(revision,8)
  assert.ok(db.skillReads.every(read => read.ids.every(id => typeof id === 'string' && id.trim())))
  assert.deepEqual(db.target.recovery.find(r => r.source_key === 'v8/brokenSkill').raw,invalid)
})

for (const version of [7,8]) {
  test('v' + version + ' 第二条健康方案复制故障阻止预览确认，原库可取回，事务回滚后可重试', async t => {
    const db = version === 8 ? oldV8Scheme(t) : upgradeFixture(t)
    const [first] = db.source
    const payload = { ...JSON.parse(first.payload), name:'复制故障' }
    db.source[1] = { ...first, id:'second', payload:JSON.stringify(payload) }
    const original = structuredClone(db.source)
    const {preview,revision} = await readOriginalSharedSchemes(version)
    assert.equal(preview.imported,2)
    const clone = globalThis.structuredClone
    const fault = version === 7 ? new DOMException('模拟复制失败','OperationError') : new Error('模拟复制失败')
    const mock = t.mock.method(globalThis,'structuredClone',(value,options) => {
      if (value?.name === '复制故障') throw fault
      return clone(value,options)
    })
    const failed = await readOriginalSharedSchemes(version)
    assert.equal(failed.revision,'')
    assert.match(failed.preview.conflict,/预检失败/)
    assert.deepEqual(failed.preview.rejected,[])
    assert.deepEqual(failed.tables['calculator_shared_scheme_v' + version],original)
    await assert.rejects(upgradeSharedSchemes(revision,version), error => error === fault)
    assert.equal(db.rollback,1)
    assert.deepEqual(db.target,{live:[],recovery:[],backup:[]})
    assert.deepEqual(db.source,original)
    mock.mock.restore()
    await upgradeSharedSchemes(revision,version)
    assert.equal(db.target.live.length,2)
  })
}

test('编号转换环境故障时整批停止，原件可取回，恢复后可重试', async t => {
  const db = oldV8Scheme(t)
  db.source.push({ ...db.source[0], id:'scheme0' })
  const first = await readOriginalSharedSchemes()
  assert.equal(first.preview.imported,2)
  const digest = t.mock.method(globalThis.crypto.subtle, 'digest', async () => {
    throw new Error('模拟底层故障')
  })
  const failed = await readOriginalSharedSchemes()
  assert.equal(failed.revision,'')
  assert.match(failed.preview.conflict,/预检失败/)
  assert.doesNotMatch(failed.preview.conflict,/模拟底层故障/)
  assert.deepEqual(failed.tables.calculator_shared_scheme_v8,db.source)
  await assert.rejects(upgradeSharedSchemes(first.revision,8),{name:'OperationError'})
  assert.equal(db.rollback,1)
  assert.deepEqual(db.target,{live:[],recovery:[],backup:[]})
  digest.mock.restore()
  await upgradeSharedSchemes(first.revision,8)
  assert.equal(db.target.live.length,2)
})

test('管理员改名后，按原名合并不能覆盖现存正文，整批不写入', async t=>{
  const db=oldV8Scheme(t)
  const initial={...JSON.parse(db.source[0].payload),name:'旧名',folder:'/目录'}
  const pack=schemes=>({type:'zzz-hp-schemes',version:9,schemes})
  await importSharedSchemes(pack({initial}))
  const id=db.target.live[0].id
  await updateSharedScheme(id,{name:'新名'})
  assert.equal(db.target.live[0].name,'新名')
  const before=structuredClone(db.target)
  const conflict={...initial,teamSlots:[{agentId:'a',rank:4}]}
  await assert.rejects(importSharedSchemes(pack({other:{...initial,name:'另一份'},conflict})), /旧名.*新名/)
  assert.equal(db.rollback,1)
  assert.deepEqual(db.target,before)
  await importSharedSchemes(pack({unique:{...conflict,name:'另存'}}))
  assert.deepEqual(db.target.live.map(r=>r.name),['新名','另存'])
})

test('升级查招式失败仍可取回原件和切换版本，不得确认或泄露内部错误', async t => {
  const db=oldV8Scheme(t,true)
  const first=await readOriginalSharedSchemes()
  db.fail='招式'
  const failed=await readOriginalSharedSchemes()
  assert.equal(failed.revision,'')
  assert.match(failed.preview.conflict,/预检失败/)
  assert.doesNotMatch(failed.preview.conflict,/模拟招式查询失败/)
  assert.deepEqual(failed.tables.calculator_shared_scheme_v8,db.source)
  assert.equal((await readOriginalSharedSchemes(7)).sourceVersion,7)
  await assert.rejects(upgradeSharedSchemes(failed.revision,8),/预览/)
  await assert.rejects(upgradeSharedSchemes(first.revision,8),/模拟招式查询失败/)
  assert.deepEqual(db.target,{live:[],recovery:[],backup:[]})
})

test('合并命中同目录同名的升级记录，保留原编号和停用状态，重名冲突整批拒绝',async t=>{
  const db=oldV8Scheme(t)
  const {revision}=await readOriginalSharedSchemes()
  await upgradeSharedSchemes(revision,8)
  const [upgraded]=db.target.live
  assert.equal(upgraded.enabled,0)
  const same={...JSON.parse(upgraded.payload),folder:'旧/',name:upgraded.name,description:'已更新'}
  const pack={type:'zzz-hp-schemes',version:9,schemes:{same}}
  await importSharedSchemes(pack,{mode:'merge'})
  assert.equal(db.target.live.length,1)
  assert.equal(db.target.live[0].description,'已更新')
  assert.equal(db.target.live[0].enabled,0)
  assert.equal(db.target.live[0].id,upgraded.id)
  assert.deepEqual(await listSharedSchemes(),[])
  const elsewhere={...same,folder:'/其他'}
  await importSharedSchemes({...pack,schemes:{elsewhere}})
  assert.equal(db.target.live.length,2)
  await assert.rejects(importSharedSchemes({...pack,schemes:{same,duplicate:same}}),/同名/)
  db.target.live.push({...upgraded,id:'schv9-schv8-another'})
  const before=structuredClone(db.target)
  await assert.rejects(importSharedSchemes({...pack,schemes:{elsewhere,same}}),/同名/)
  assert.deepEqual(db.target,before)
})

test('旧表非标准编号升级后也能按目录和名称合并且保持停用', async t => {
  const db=upgradeFixture(t)
  db.source.splice(1)
  const {revision}=await readOriginalSharedSchemes(7)
  await upgradeSharedSchemes(revision,7)
  const [row]=db.target.live
  const incoming={...JSON.parse(row.payload),name:row.name,folder:row.folder,description:'新版'}
  const result=await importSharedSchemes({type:'zzz-hp-schemes',version:9,schemes:{incoming}})
  assert.deepEqual(result.ids,[row.id])
  assert.equal(db.target.live.length,1)
  assert.equal(db.target.live[0].enabled,0)
  assert.equal(db.target.live[0].description,'新版')
})
