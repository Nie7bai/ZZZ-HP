import assert from 'node:assert/strict'
import {
  loadCustomSkills,
  migrateLegacyCustomSkills,
  CustomSkillMigrationRequiredError,
} from '../src/utils/skillLibrary.ts'

const CUSTOM_KEY = 'zzz-hp-skill-library-custom'
const stored = new Map()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, String(value)),
    removeItem: (key) => stored.delete(key),
  },
})

const legacyRecord = (overrides = {}) => ({
  id: 'dev-6_2010',
  name: '异放-小旋风',
  agentId: 'velina',
  source: 'custom',
  damageType: 'anomalyRelease',
  skillTypes: [],
  buffAnchorId: 'velina-special-ms4tnsha',
  baseMult: 145,
  multSource: null,
  element: '风',
  ownerGroupId: null,
  note: '',
  ...overrides,
})

function seed(records) {
  stored.clear()
  stored.set(CUSTOM_KEY, JSON.stringify(records))
}

function readStored() {
  return JSON.parse(stored.get(CUSTOM_KEY))
}

// 1. 旧格式（无 multiplierMode / 带退役 buffAnchorId）读取被拒，迁移后可读
seed([
  legacyRecord(),
  legacyRecord({ id: 'dev-6_2018', name: '大招', damageType: 'direct', skillTypes: ['ultimate'], baseMult: 4377 }),
  legacyRecord({ id: 'dev-6_2030', name: '直伤-普闪快', damageType: 'direct', skillTypes: ['basic'], baseMult: 1000 }),
])
assert.throws(() => loadCustomSkills(), CustomSkillMigrationRequiredError, '迁移前应拒绝读取')

const first = migrateLegacyCustomSkills()
assert.equal(first.total, 3)
assert.equal(first.migrated, 3)
assert.deepEqual(first.blocked, [])
assert.ok(first.backupKey && stored.has(first.backupKey), '迁移前应写备份键')

const migratedRecords = readStored()
assert.equal(migratedRecords.length, 3)
for (const record of migratedRecords) {
  assert.ok(['fixed', 'growth', 'event'].includes(record.multiplierMode), '应写入 multiplierMode')
  assert.equal(record.multiplierCorrectionPercent, 100)
  assert.equal(record.isPolarDisorder, false)
  assert.equal('buffAnchorId' in record, false, '退役字段应清掉')
}

const loaded = loadCustomSkills()
assert.equal(loaded.length, 3)
assert.equal(loaded[0].baseMult, 145, '基准倍率保持不变')
assert.equal(loaded[0].multiplierMode, 'fixed')
assert.equal(loaded[1].multiplierMode, 'fixed')

// 2. 零倍率旧记录按事件取值
seed([legacyRecord({ id: 'skill-mt9p8rlw-hlovk', name: '烈霜紊乱', damageType: 'disorder', baseMult: 0 })])
const zeroRun = migrateLegacyCustomSkills()
assert.equal(zeroRun.migrated, 1)
const [zeroMigrated] = readStored()
assert.equal(zeroMigrated.multiplierMode, 'event')
assert.equal(zeroMigrated.baseMult, 0)

// 3. 幂等：再跑一次不改字节
const beforeSecond = new Map(stored)
const second = migrateLegacyCustomSkills()
assert.equal(second.migrated, 0)
assert.deepEqual(stored, beforeSecond, '已是现行格式时不应重写')

// 4. 无法等价折算（baseMultFactor 非默认）时整批不写
seed([
  legacyRecord(),
  legacyRecord({ id: 'legacy-factor', baseMultFactor: 150 }),
])
const original = stored.get(CUSTOM_KEY)
const blockedRun = migrateLegacyCustomSkills()
assert.equal(blockedRun.migrated, 0)
assert.equal(blockedRun.blocked.length, 1)
assert.equal(blockedRun.blocked[0].id, 'legacy-factor')
assert.equal(stored.get(CUSTOM_KEY), original, '有阻塞项时活键必须保持原字节')

// 5. 备份可回滚：备份内容与迁移前一致
seed([legacyRecord()])
const before = readStored()
const run = migrateLegacyCustomSkills()
assert.deepEqual(JSON.parse(stored.get(run.backupKey)), before)

console.log('自定义招式一次性迁移：5 组用例通过')
