/**
 * 旧存档纯解码入口回归（P1）：`zzz-hp/src/utils/legacyStorageDecode.ts`
 * 以及 `damageCalcHistory.ts` / `skillLibrary.ts` / `skillGroup.ts` 的 `decodeLegacy*`。
 *
 * 覆盖：旧方案数组、目录与方案 ID 归位、当前方案、草稿缺字段与显式空槽、
 * 可折算旧自建招式与有效自建技能组；并与公开旧入口（loadWorkingDraft、
 * listAllDamageCalcHistory、migrateLegacyCustomSkills + loadCustomSkills、
 * loadCustomSkillGroups）比对。
 *
 * 校验修正（Spec v0.2 §3.1、§3.3）：
 * - 只有 null 表示键缺失；已存在的空字符串、无法解释的错误容器、无效记录在纯入口
 *   一律抛 `LegacyStorageDecodeError`，并带来源与可定位的 ID / 索引；
 * - 旧公开入口共享核心规则但保留原有容错：坏记录跳过、坏值整体兜底，
 *   混有坏记录时不连带丢掉可读记录；
 * - 纯转换期间 localStorage 调用计数为零。
 *
 * 运行：npx vite-node scripts/test-legacy-storage-decode.mjs
 */
import assert from 'node:assert/strict'

// localStorage 打桩：可切换「正常 / 一律抛错」两种模式，并记录调用次数
const memory = new Map()
let storageCalls = 0
let storageMode = 'normal'
const storage = {
  getItem(key) {
    storageCalls += 1
    if (storageMode === 'throw') throw new Error('storage unavailable')
    return memory.has(key) ? memory.get(key) : null
  },
  setItem(key, value) {
    storageCalls += 1
    if (storageMode === 'throw') throw new Error('storage unavailable')
    memory.set(key, String(value))
  },
  removeItem(key) {
    storageCalls += 1
    if (storageMode === 'throw') throw new Error('storage unavailable')
    memory.delete(key)
  },
  clear() {
    storageCalls += 1
    memory.clear()
  },
  key(index) {
    return [...memory.keys()][index] ?? null
  },
  get length() {
    return memory.size
  },
}
globalThis.localStorage = storage

const {
  decodeLegacySchemeStore,
  decodeLegacyWorkingDraft,
  loadWorkingDraft,
  listAllDamageCalcHistory,
  getLoadedSchemeId,
} = await import('../src/utils/damageCalcHistory.ts')
const {
  decodeLegacyCustomSkills,
  loadCustomSkills,
  migrateLegacyCustomSkills,
  CustomSkillMigrationRequiredError,
} = await import('../src/utils/skillLibrary.ts')
const { decodeLegacyCustomSkillGroups, loadCustomSkillGroups } = await import(
  '../src/utils/skillGroup.ts'
)
const { LegacyStorageDecodeError } = await import('../src/utils/legacyStorageDecode.ts')

const SCHEME_KEY = 'zzz-hp-damage-calc-history'
const LOADED_KEY = 'zzz-hp-scheme-loaded'
const DRAFT_KEY = 'zzz-hp-damage-calc-draft'
const SKILL_KEY = 'zzz-hp-skill-library-custom'
const GROUP_KEY = 'zzz-hp-skill-groups-custom'

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}
function canon(value) {
  const sortKeys = (input) => {
    if (Array.isArray(input)) return input.map(sortKeys)
    if (!input || typeof input !== 'object') return input
    return Object.fromEntries(
      Object.keys(input)
        .sort()
        .map((key) => [key, sortKeys(input[key])]),
    )
  }
  return JSON.stringify(sortKeys(value))
}
function captureThrows(run) {
  try {
    run()
  } catch (error) {
    return error
  }
  return null
}
function checkThrows(name, run, expectSource, expectIds = null) {
  const error = captureThrows(run)
  if (!error) {
    check(name, false, '未抛错')
    return null
  }
  const located = error instanceof LegacyStorageDecodeError
  const sourceOk = located && error.source === expectSource
  const keyOk = located && typeof error.sourceKey === 'string' && error.sourceKey.startsWith('zzz-hp-')
  const idsOk = !expectIds || expectIds.every((id) => error.ids.includes(id))
  check(name, located && sourceOk && keyOk && idsOk, error.message)
  return error
}

const teamSlot = (agentId = 'a') => ({
  agentId,
  rank: 0,
  wengineId: '',
  wengineRefine: 1,
  twoPieceDriveDiscId: '',
  fourPieceDriveDiscId: '',
})
const schemeEntry = (over = {}) => ({
  id: '/旧/角色A方案',
  name: '角色A方案',
  folder: '/旧',
  savedAt: 100,
  teamSlots: [teamSlot()],
  activeSlot: 0,
  selectedBangbooId: 'none',
  bangbooRefine: 1,
  panelCalcMode: 'panel',
  panelState: { externalPanel: {}, enemyInput: {} },
  ...over,
})
console.log('[1] 旧方案数组：数组形状、目录/ID 归位与公开旧入口一致')
const legacyArray = [
  schemeEntry(),
  schemeEntry({ id: '/方案B', name: '方案B', folder: '', savedAt: 200 }),
  // 同目录同名 → 沿用原有加后缀规则
  schemeEntry({ id: '/旧/角色A方案-副本', name: '角色A方案', folder: '/旧', savedAt: 150 }),
]
const legacyArrayRaw = JSON.stringify(legacyArray)

memory.clear()
memory.set(SCHEME_KEY, legacyArrayRaw)
const fromLegacyArray = decodeLegacySchemeStore(legacyArrayRaw, null)
check('识别为旧数组', fromLegacyArray.legacyArray === true)
check('纯转换不改写存储', memory.get(SCHEME_KEY) === legacyArrayRaw)
const arrayIds = Object.keys(fromLegacyArray.store.schemes).sort()
check(
  '数组记录按路径归位',
  canon(arrayIds) === canon(['s:/方案B', 's:/旧/角色A方案', 's:/旧/角色A方案-2']),
  arrayIds.join(','),
)
check('根目录方案 folder 为空串', fromLegacyArray.store.schemes['s:/方案B'].folder === '')

const publicArrayList = listAllDamageCalcHistory()
check(
  '公开旧入口自动落盘为新结构',
  (() => {
    const stored = JSON.parse(memory.get(SCHEME_KEY))
    return !Array.isArray(stored) && !!stored.schemes['s:/旧/角色A方案']
  })(),
)
const publicArrayIds = publicArrayList.map((entry) => entry.id).sort()
check('公开旧入口与纯转换方案集合一致', canon(publicArrayIds) === canon(arrayIds))

console.log('[1b] 旧方案数组混有坏记录：严格入口逐条报错，公开旧入口不丢可读记录')
const badLegacyArray = [
  ...legacyArray,
  { id: 42, name: '坏记录' }, // 第 4 条：id 不是字符串
  null, // 第 5 条：不是对象
  { id: '/旧/缺字段', name: '缺字段' }, // 第 6 条：缺 savedAt / teamSlots / panelState
]
const badLegacyArrayRaw = JSON.stringify(badLegacyArray)
const badArrayError = checkThrows(
  '坏记录不再被静默跳过',
  () => decodeLegacySchemeStore(badLegacyArrayRaw, null),
  'schemes',
  ['/旧/缺字段'],
)
check(
  '坏记录按索引定位',
  !!badArrayError &&
    [3, 4, 5].every((index) => badArrayError.issues.some((issue) => issue.index === index)) &&
    !badArrayError.issues.some((issue) => issue.index < 3),
  badArrayError?.issues.map((issue) => `#${issue.index}:${issue.id ?? '-'}`).join(' '),
)
memory.clear()
memory.set(SCHEME_KEY, badLegacyArrayRaw)
const tolerantArrayList = listAllDamageCalcHistory()
check(
  '公开旧入口仍读出 3 条可读方案',
  tolerantArrayList.length === 3 &&
    canon(tolerantArrayList.map((entry) => entry.id).sort()) === canon(arrayIds),
  tolerantArrayList.map((entry) => entry.id).join(','),
)

console.log('[2] 对象方案库：s: 前缀污染与目录归位')
const pollutedStore = {
  version: 3,
  dirs: { '/父': { createdAt: 1, order: 0 }, '/s:/父/子': { createdAt: 2, order: 0 } },
  schemes: {
    's:/s:/父/名': schemeEntry({ id: 's:/s:/父/名', name: '名', folder: '/s:/父', savedAt: 300 }),
    's:/甲': schemeEntry({ id: 's:/甲', name: '甲', folder: '', savedAt: 400 }),
    '/乙': schemeEntry({ id: '/乙', name: '乙', folder: '', savedAt: 500 }),
  },
}
const pollutedRaw = JSON.stringify(pollutedStore)
memory.clear()
memory.set(SCHEME_KEY, pollutedRaw)
const decodedStore = decodeLegacySchemeStore(pollutedRaw, null)
check('对象库不标记旧数组', decodedStore.legacyArray === false)
check(
  '多层 s: 前缀归位到正确 key 与目录',
  (() => {
    const entry = decodedStore.store.schemes['s:/父/名']
    return !!entry && entry.folder === '/父' && entry.name === '名' && entry.id === 's:/父/名'
  })(),
)
check('旧 key 已清除', decodedStore.store.schemes['s:/s:/父/名'] === undefined)
check(
  '未前缀 key 归位',
  !!decodedStore.store.schemes['s:/乙'] && decodedStore.store.schemes['/乙'] === undefined,
)
check('目录元数据保留', !!decodedStore.store.dirs['/父'] && decodedStore.store.version >= 3)

memory.set(SCHEME_KEY, pollutedRaw)
const publicPollutedList = listAllDamageCalcHistory()
const decodedIds = Object.keys(decodedStore.store.schemes).sort()
check(
  '公开旧入口与纯转换方案集合一致',
  canon(publicPollutedList.map((entry) => entry.id).sort()) === canon(decodedIds),
)
check(
  '公开旧入口与纯转换逐条目录/名称一致',
  canon(publicPollutedList.map((entry) => [entry.id, entry.folder, entry.name]).sort()) ===
    canon(
      Object.values(decodedStore.store.schemes)
        .map((entry) => [entry.id, entry.folder, entry.name])
        .sort(),
    ),
)

console.log('[2b] 对象方案库里的无效记录：严格入口报来源与 key，公开旧入口保留可读方案')
const storeWithBadRecords = {
  version: 3,
  dirs: { '/父': { createdAt: 1, order: 0 } },
  schemes: {
    's:/甲': schemeEntry({ id: 's:/甲', name: '甲', folder: '', savedAt: 400 }),
    's:/乙': null,
    's:/丙': schemeEntry({ id: 7, name: '丙', folder: '', savedAt: 500 }),
  },
}
const storeWithBadRaw = JSON.stringify(storeWithBadRecords)
const badStoreError = checkThrows(
  '对象库坏记录不再抛无来源 TypeError',
  () => decodeLegacySchemeStore(storeWithBadRaw, null),
  'schemes',
  ['s:/乙', 's:/丙'],
)
check(
  '坏记录按方案 key 定位',
  !!badStoreError &&
    badStoreError.issues.some((issue) => issue.id === 's:/乙') &&
    badStoreError.issues.some((issue) => issue.id === 's:/丙'),
  badStoreError?.message,
)
memory.clear()
memory.set(SCHEME_KEY, storeWithBadRaw)
const tolerantStoreList = listAllDamageCalcHistory()
check(
  '公开旧入口跳过坏记录并保留可读方案',
  tolerantStoreList.length >= 1 && tolerantStoreList.some((entry) => entry.id === 's:/甲'),
  tolerantStoreList.map((entry) => entry.id).join(','),
)

console.log('[3] 当前方案（loadedId）归位')
check('缺失时为空串', decodeLegacySchemeStore(null, '/父/名').loadedId === '')
check('有效 ID 原样返回', decodeLegacySchemeStore(pollutedRaw, 's:/甲').loadedId === 's:/甲')
check('旧路径 ID 归位到 s: key', decodeLegacySchemeStore(pollutedRaw, '/父/名').loadedId === 's:/父/名')
check('不存在的 ID 归不了位', decodeLegacySchemeStore(pollutedRaw, 's:/不存在').loadedId === '')

memory.set(SCHEME_KEY, pollutedRaw)
memory.set(LOADED_KEY, '/父/名')
listAllDamageCalcHistory()
check('公开旧入口把当前方案 ID 改写到新 key', getLoadedSchemeId() === 's:/父/名')
check('公开旧入口确实写了存储', memory.get(LOADED_KEY) === 's:/父/名')
console.log('[4] 工作草稿：缺失、缺字段、显式空槽与坏结构')
const draftBase = {
  savedAt: 10,
  loadedSchemeId: 's:/甲',
  teamSlots: [teamSlot()],
  activeSlot: 0,
  selectedBangbooId: 'none',
  bangbooRefine: 1,
  panelCalcMode: 'panel',
}
const draftWithoutSlots = JSON.stringify(draftBase)
const draftWithEmptySlots = JSON.stringify({ ...draftBase, slots: [{ flow: [] }, {}] })

check('缺失键返回 null（区别于损坏）', decodeLegacyWorkingDraft(null) === null)
checkThrows('已存在的空串视为损坏而不是缺失', () => decodeLegacyWorkingDraft(''), 'draft')
const decodedMissingSlots = decodeLegacyWorkingDraft(draftWithoutSlots)
check('缺 slots 字段时不补造槽位', decodedMissingSlots?.slots === undefined)
check('其余字段原值保留', decodedMissingSlots?.loadedSchemeId === 's:/甲')
const draftWithNullPanel = JSON.stringify({ ...draftBase, slots: [], panelState: null })
const decodedNullPanel = decodeLegacyWorkingDraft(draftWithNullPanel)
check(
  'panelState 为 null 保持合法',
  decodedNullPanel?.panelState === null && Array.isArray(decodedNullPanel?.slots),
)
const decodedEmptySlots = decodeLegacyWorkingDraft(draftWithEmptySlots)
check(
  '显式空流程保持为空数组',
  Array.isArray(decodedEmptySlots?.slots?.[0]?.flow) && decodedEmptySlots.slots[0].flow.length === 0,
)
check(
  '缺失 flow 的槽位按空流程处理',
  Array.isArray(decodedEmptySlots?.slots?.[1]?.flow) && decodedEmptySlots.slots[1].flow.length === 0,
)
checkThrows(
  'slots 不是数组时报来源而不是无来源 TypeError',
  () => decodeLegacyWorkingDraft(JSON.stringify({ ...draftBase, slots: {} })),
  'draft',
  ['s:/甲'],
)
checkThrows(
  '槽位不是对象时报槽位索引',
  () => decodeLegacyWorkingDraft(JSON.stringify({ ...draftBase, slots: [null] })),
  'draft',
  ['s:/甲'],
)
checkThrows(
  '槽位 flow 不是数组时报槽位索引',
  () => decodeLegacyWorkingDraft(JSON.stringify({ ...draftBase, slots: [{ flow: 'x' }] })),
  'draft',
  ['s:/甲'],
)

memory.clear()
memory.set(DRAFT_KEY, draftWithoutSlots)
const publicDraft = loadWorkingDraft()
check('公开旧入口与纯转换一致（缺 slots）', canon(publicDraft) === canon(decodedMissingSlots))
memory.set(DRAFT_KEY, draftWithEmptySlots)
check('公开旧入口与纯转换一致（显式空槽）', canon(loadWorkingDraft()) === canon(decodedEmptySlots))
memory.set(DRAFT_KEY, '')
check('公开旧入口把空串仍按无草稿处理', loadWorkingDraft() === null)
memory.set(DRAFT_KEY, JSON.stringify({ ...draftBase, slots: {} }))
check('公开旧入口对坏草稿仍按原规则兜底', loadWorkingDraft() === null)

console.log('[5] 旧自建招式：可折算记录与公开旧入口一致')
const legacySkill = (over = {}) => ({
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
  ...over,
})
const legacySkillRaw = JSON.stringify([
  legacySkill(),
  legacySkill({
    id: 'dev-6_2018',
    name: '大招',
    damageType: 'direct',
    skillTypes: ['ultimate'],
    baseMult: 4377,
  }),
])
const decodedSkills = decodeLegacyCustomSkills(legacySkillRaw)
check('缺失键返回空列表', decodeLegacyCustomSkills(null).length === 0)
checkThrows('已存在的空串视为损坏而不是缺失', () => decodeLegacyCustomSkills(''), 'customSkills')
check('可折算记录逐条产出', decodedSkills.length === 2)
check(
  '旧倍率按现有规则折算为固定倍率',
  decodedSkills[0].multiplierMode === 'fixed' && decodedSkills[0].baseMult === 145,
)
check('退役字段未被带出', !('buffAnchorId' in decodedSkills[0]))
check('来源统一为 custom', decodedSkills.every((skill) => skill.source === 'custom'))

memory.clear()
memory.set(SKILL_KEY, legacySkillRaw)
let migrationBlockedBefore = false
try {
  loadCustomSkills()
} catch (error) {
  migrationBlockedBefore = error instanceof CustomSkillMigrationRequiredError
}
check('迁移前公开读取仍按原规则要求一次性迁移', migrationBlockedBefore)
const migrationRun = migrateLegacyCustomSkills()
check('公开迁移入口照旧写盘', migrationRun.migrated === 2 && migrationRun.backupKey != null)
const loadedAfterMigration = loadCustomSkills()
check(
  '公开旧入口与纯转换逐条相等',
  canon(loadedAfterMigration) === canon(decodedSkills),
  loadedAfterMigration.map((skill) => skill.id).join(','),
)
console.log('[6] 自建技能组：有效记录、坏记录与公开旧入口容错')
const validGroup = {
  id: 'sg-custom-a-1',
  name: '组A',
  agentId: 'a',
  source: 'custom',
  members: [
    { skillId: 's1', order: 1, count: 2 },
    { skillId: 's2', order: 0 },
  ],
}
const groupRaw = JSON.stringify([validGroup])
const decodedGroups = decodeLegacyCustomSkillGroups(groupRaw)
check('缺失键返回空列表', decodeLegacyCustomSkillGroups(null).length === 0)
checkThrows('已存在的空串视为损坏而不是缺失', () => decodeLegacyCustomSkillGroups(''), 'customSkillGroups')
check('有效组被保留', decodedGroups.length === 1 && decodedGroups[0].id === 'sg-custom-a-1')
check(
  '组成员按序号排序且补齐默认值',
  decodedGroups[0].members.map((member) => member.skillId).join(',') === 's2,s1' &&
    decodedGroups[0].members[1].count === 2 &&
    decodedGroups[0].members[0].includeInFlow === true,
)
memory.clear()
memory.set(GROUP_KEY, groupRaw)
check('公开旧入口与纯转换相等', canon(loadCustomSkillGroups()) === canon(decodedGroups))

const groupsWithBadRecords = JSON.stringify([validGroup, { name: '缺少 ID 的组' }, 7])
const badGroupError = checkThrows(
  '无效组不再被静默跳过',
  () => decodeLegacyCustomSkillGroups(groupsWithBadRecords),
  'customSkillGroups',
)
check(
  '无效组按索引定位',
  !!badGroupError &&
    badGroupError.issues.some((issue) => issue.index === 1) &&
    badGroupError.issues.some((issue) => issue.index === 2),
  badGroupError?.issues.map((issue) => `#${issue.index}:${issue.id ?? '-'}`).join(' '),
)
memory.clear()
memory.set(GROUP_KEY, groupsWithBadRecords)
const tolerantGroups = loadCustomSkillGroups()
check(
  '公开旧入口跳过坏记录并保留有效组',
  tolerantGroups.length === 1 && tolerantGroups[0].id === 'sg-custom-a-1',
  tolerantGroups.map((group) => group.id).join(','),
)

console.log('[7] 空串、损坏 JSON、无效容器、无效记录与无法折算')
checkThrows('方案库已存在空串报 schemes 来源', () => decodeLegacySchemeStore('', null), 'schemes')
checkThrows('方案库损坏 JSON 报 schemes 来源', () => decodeLegacySchemeStore('{"broken', null), 'schemes')
checkThrows('方案库无效顶层容器报错', () => decodeLegacySchemeStore('"字符串"', null), 'schemes')
checkThrows('方案库无效目录容器报错', () => decodeLegacySchemeStore('{"dirs":[]}', null), 'schemes')
checkThrows('方案库无效方案容器报错', () => decodeLegacySchemeStore('{"schemes":[]}', null), 'schemes')
checkThrows('草稿损坏 JSON 报 draft 来源', () => decodeLegacyWorkingDraft('{oops'), 'draft')
checkThrows('草稿非对象容器报错', () => decodeLegacyWorkingDraft('[]'), 'draft')
checkThrows(
  '草稿缺 teamSlots 报错',
  () => decodeLegacyWorkingDraft('{"loadedSchemeId":"s:/甲"}'),
  'draft',
  ['s:/甲'],
)
checkThrows('自建招式损坏 JSON 报 customSkills 来源', () => decodeLegacyCustomSkills('{"broken'), 'customSkills')
checkThrows('自建招式非数组容器报错', () => decodeLegacyCustomSkills('{"a":1}'), 'customSkills')
checkThrows('自建招式无效记录报错', () => decodeLegacyCustomSkills('[1]'), 'customSkills')
checkThrows(
  '自建技能组损坏 JSON 报 customSkillGroups 来源',
  () => decodeLegacyCustomSkillGroups('{oops'),
  'customSkillGroups',
)
checkThrows('自建技能组非数组容器报错', () => decodeLegacyCustomSkillGroups('{}'), 'customSkillGroups')
checkThrows(
  '无法折算的旧招式记录报出记录 ID',
  () =>
    decodeLegacyCustomSkills(
      JSON.stringify([legacySkill(), legacySkill({ id: 'legacy-factor', baseMultFactor: 150 })]),
    ),
  'customSkills',
  ['legacy-factor'],
)
check(
  '损坏数据的公开入口仍按原规则兜底',
  (() => {
    memory.clear()
    memory.set(SCHEME_KEY, '{"broken')
    const schemeEmpty = listAllDamageCalcHistory().length === 0
    memory.set(DRAFT_KEY, '{oops')
    const draftEmpty = loadWorkingDraft() === null
    memory.set(SKILL_KEY, '{oops')
    const skillsEmpty = loadCustomSkills().length === 0
    memory.set(GROUP_KEY, '{oops')
    const groupsEmpty = loadCustomSkillGroups().length === 0
    return schemeEmpty && draftEmpty && skillsEmpty && groupsEmpty
  })(),
)
check(
  '已存在空串的公开入口仍按原规则兜底',
  (() => {
    memory.clear()
    memory.set(SCHEME_KEY, '')
    const schemeEmpty = listAllDamageCalcHistory().length === 0
    memory.set(DRAFT_KEY, '')
    const draftEmpty = loadWorkingDraft() === null
    memory.set(SKILL_KEY, '')
    const skillsEmpty = loadCustomSkills().length === 0
    memory.set(GROUP_KEY, '')
    const groupsEmpty = loadCustomSkillGroups().length === 0
    return schemeEmpty && draftEmpty && skillsEmpty && groupsEmpty
  })(),
)

console.log('[8] 纯转换不触及实际存储')
storageMode = 'throw'
storageCalls = 0
let pureOk = true
try {
  decodeLegacySchemeStore(legacyArrayRaw, '/父/名')
  decodeLegacySchemeStore(pollutedRaw, 's:/甲')
  decodeLegacyWorkingDraft(draftWithEmptySlots)
  decodeLegacyCustomSkills(legacySkillRaw)
  decodeLegacyCustomSkillGroups(groupRaw)
} catch {
  pureOk = false
}
check('存储读写一律抛错时纯转换仍可用', pureOk)
check('纯转换期间 localStorage 调用为零', storageCalls === 0, `calls=${storageCalls}`)
storageMode = 'normal'

console.log(`\n结果：${passed} passed, ${failed} failed`)
assert.equal(failed, 0)
if (failed) process.exit(1)
