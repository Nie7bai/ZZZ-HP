/**
 * 方案包：自包含导出、覆盖导入、合并导入改名与保号
 *
 * 运行：npm run test:scheme-pack-merge
 */

import { IDBFactory } from 'fake-indexeddb'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { exportDamageCalcHistoryFromStorage, importDamageCalcHistoryIntoStorage } from '../src/utils/damageCalcHistory.ts'

let storage
let seq = 0
function reset() {
  storage?.close()
  storage = createCalculatorStorage({ factory: new IDBFactory(), databaseName: 'scheme-pack-merge-' + (++seq) })
}
const importDamageCalcHistory = (file, options = {}) => importDamageCalcHistoryIntoStorage(file, { storage, mode: 'replace', ...options })
const exportDamageCalcHistory = (options = {}) => exportDamageCalcHistoryFromStorage({ storage, ...options })
const readSchemeStore = async () => (await storage.readFullSnapshot()).store
const listAllDamageCalcHistory = async () => Object.values((await readSchemeStore()).schemes)
const loadCustomSkills = async () => (await listAllDamageCalcHistory()).flatMap(entry => entry.customSkills)

let failed = 0
const check = (name, actual, expected) => {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  const ok = a === e
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      期望 ${e}\n      实际 ${a}`}`)
}

function skill(id, extra = {}) {
  return {
    id,
    name: extra.name ?? '重击',
    agentId: extra.agentId ?? 'alice',
    source: 'custom',
    damageType: extra.damageType ?? 'normal',
    skillTypes: extra.skillTypes ?? ['basic'],
    baseMult: extra.baseMult ?? 100,
    multiplierMode: extra.baseMult === 0 ? 'event' : 'fixed',
    note: extra.note ?? '',
  }
}

function scheme(name, extra = {}) {
  const folder = extra.folder ?? ''
  const path = folder ? `${folder}/${name}` : `/${name}`
  return {
    id: extra.id ?? `s:${path}`,
    name,
    customSkills: extra.customSkills ?? [],
    savedAt: extra.savedAt ?? 1,
    teamSlots: extra.teamSlots ?? [{ agentId: 'alice' }],
    activeSlot: 0,
    selectedBangbooId: 'none',
    bangbooRefine: 1,
    panelCalcMode: 'panel',
    panelState: extra.panelState ?? {},
    directEventModeName: extra.tag ?? name,
    folder,
    order: extra.order ?? 0,
    preparation: [extra.prepared ?? []],
    slots: extra.slots ?? [
      {
        flow: extra.flow ?? [],
      },
    ],
  }
}

function pack(extra = {}) {
  const body = {
    type: 'zzz-hp-schemes',
    version: 8,
    exportedAt: 1,
    dirs: extra.dirs ?? {},
    schemes: extra.schemes ?? {},
    currentId: extra.currentId ?? null,
  }
  return JSON.stringify(body)
}

async function names() {
  return (await listAllDamageCalcHistory())
    .map((item) => item.name)
    .sort()
}

// ---------- 导出 ----------
reset()
; (await importDamageCalcHistory(
  pack({
    schemes: {
      's:/缺招': scheme('缺招', {
        prepared: [{ id: 'prep-miss', skillId: 'dev-6_2019', skillSource: 'custom' }],
      }),
    },
  }),
))
const warned = JSON.parse((await exportDamageCalcHistory()))
check(
  '引用缺失出现在 warnings',
  Boolean(Object.values(warned.schemes)[0]?.preparation[0][0].unboundReason),
  true,
)

// ---------- 导出：所选方案 ----------
reset()
; (await importDamageCalcHistory(
  pack({
    dirs: {
      '/甲': { createdAt: 1, order: 1 },
      '/乙': { createdAt: 2, order: 2 },
    },
    schemes: {
      's:/甲/选中': scheme('选中', { folder: '/甲' }),
      's:/乙/未选': scheme('未选', { folder: '/乙' }),
    },
    currentId: 's:/乙/未选',
  }),
))
const selectedId = (await storage.readCatalogSnapshot()).schemeList.find(row => row.name === '选中').id
const subset = JSON.parse(
  (await exportDamageCalcHistory({ schemeIds: [selectedId] })),
)
check('只导出所选方案', Object.keys(subset.schemes), ['s:/甲/选中'])
check('目录按所选方案裁剪', Object.keys(subset.dirs), ['/甲'])
check('未选中的当前方案不写入 currentId', subset.currentId, null)

// ---------- 覆盖 ----------
reset()
const overwrite = await importDamageCalcHistory(pack({
  schemes: { 's:/新方案': scheme('新方案', { customSkills: [skill('skill-pack')] }) },
}))
check('覆盖导入成功', overwrite.errors, [])
check('未使用的自建招式随方案保存', (await loadCustomSkills()).map(s => s.id), ['skill-pack'])

// ---------- 合并：方案重名 ----------
reset()
; (await importDamageCalcHistory(
  pack({
    dirs: { '/叶琉千': { createdAt: 1, order: 5 } },
    schemes: {
      's:/叶琉千/标准轴': scheme('标准轴', { folder: '/叶琉千', tag: 'local', order: 2, savedAt: 10 }),
    },
    currentId: 's:/叶琉千/标准轴',
  }),
))
const mergeTarget = (await storage.readCatalogSnapshot()).currentSchemeId
const mergedSource = await storage.readScheme(mergeTarget)
const initialDraft = { ...mergedSource.entry }
for (const key of ['name', 'id', 'folder', 'order']) delete initialDraft[key]
await storage.saveWorkingDraftV4({ draft: { ...initialDraft, loadedSchemeId: mergeTarget }, expectedDraftRevision: (await storage.readWorkingDraft()).revision })
const draftBeforeMerge = await storage.readWorkingDraft()
const firstMerge = (await importDamageCalcHistory(
  pack({
    dirs: {
      '/叶琉千': { createdAt: 9, order: 99 },
      '/外来': { createdAt: 2, order: 1 },
    },
    schemes: {
      's:/叶琉千/标准轴': scheme('标准轴', { folder: '/叶琉千', tag: 'incoming', order: 8, customSkills: [skill('skill-in')] }),
    },
  }),
  { mode: 'merge' },
))
check('合并重名改成「标准轴-复制」', (await names()), ['标准轴', '标准轴-复制'])
check('本机原方案仍在', (await listAllDamageCalcHistory()).some((item) => item.name === '标准轴' && item.directEventModeName === 'local'), true)
check('合并改名计数', firstMerge.renamed, 1)
check('合并不改当前打开的方案', await storage.readCurrentSchemeId(), mergeTarget)
check('合并不删工作草稿', await storage.readWorkingDraft(), draftBeforeMerge)
check('目录并集写入外来目录', Boolean((await readSchemeStore()).dirs['/外来']), true)
check('本机目录 order 不变', (await readSchemeStore()).dirs['/叶琉千']?.order, 5)

const secondMerge = (await importDamageCalcHistory(
  pack({
    dirs: { '/叶琉千': { createdAt: 9, order: 99 } },
    schemes: {
      's:/叶琉千/标准轴': scheme('标准轴', { folder: '/叶琉千', tag: 'incoming', order: 8, customSkills: [skill('skill-in')] }),
    },
  }),
  { mode: 'merge' },
))
check('再合一次不复制', (await names()), ['标准轴', '标准轴-复制'])
check('再合一次 skippedIdentical', secondMerge.skipped >= 1, true)

// 同一路径、同样出招，只有定义不同也要另存。
reset()
for (const baseMult of [100, 300, 900]) {
  const customSkills = [skill('X', { baseMult }), skill('Y', { baseMult })]
  const file = pack({ schemes: { 's:/同名': scheme('同名', {
    customSkills, prepared: [{ id: 'p', skillId: 'X', skillSource: 'custom' }],
  }) } })
  check('仅定义不同也保存 ' + baseMult, (await importDamageCalcHistory(file, { mode: 'merge' })).added, 1)
  check('重复导入不新增 ' + baseMult, (await importDamageCalcHistory(file, { mode: 'merge' })).added, 0)
}
check('复制始终按方案命名', await names(), ['同名', '同名-复制', '同名-复制2'])
check('同内容不同号不合并', (await loadCustomSkills()).map(s => s.id).sort(), ['X','X','X','Y','Y','Y'])

// ---------- 额外 Buff 随方案包往返（Spec §6 第 1 项、§7.2 第 19 项） ----------
{
  const { createExtraBuffGain, normalizeExtraGains, serializeExtraGains } = await import(
    '../src/utils/extraBuffCalc.ts'
  )
  const { createEmptyBuffEffect } = await import('../src/utils/buffEffect.ts')
  /** 稳定序列化：结构比较不比键顺序（Spec §7.1 递归比较） */
  const stable = (value) =>
    Array.isArray(value)
      ? `[${value.map(stable).join(',')}]`
      : value && typeof value === 'object'
        ? `{${Object.keys(value)
            .filter((key) => value[key] !== undefined)
            .sort()
            .map((key) => `${key}:${stable(value[key])}`)
            .join(',')}}`
        : JSON.stringify(value ?? null)

  const cards = [
    createExtraBuffGain({
      id: 'pack-fixed',
      name: '包内固定',
      applySlot: 'team',
      effects: [createEmptyBuffEffect({ id: 'pack-fixed-eff', stat: 'atk', value: 88 })],
    }),
    createExtraBuffGain({
      id: 'pack-convert',
      name: '包内转模',
      applySlot: 1,
      sourceSlot: 1,
      effects: [
        createEmptyBuffEffect({
          id: 'pack-convert-eff',
          kind: 'convert',
          stat: 'dmgBonus',
          convert: {
            from: 'atk',
            panelSource: 'external',
            ratioPercent: 10,
            initialBase: 0,
            cap: null,
            defaultBase: null,
          },
          conditions: { damageTypes: ['normal'] },
        }),
      ],
    }),
  ]
  const expected = serializeExtraGains(cards)

  reset()
  ; (await importDamageCalcHistory(
    pack({
      schemes: {
        's:/带额外': scheme('带额外', { panelState: { extraGains: expected } }),
      },
    }),
  ))
  const entry = (await listAllDamageCalcHistory()).find((item) => item.name === '带额外')
  const afterImport = entry?.panelState?.extraGains ?? []
  check('方案包导入后额外 Buff 条数不变', afterImport.length, 2)
  check('导入后结构与包内一致', stable(afterImport), stable(expected))
  check('导入后归一化不丢卡', normalizeExtraGains(afterImport).discardedCount, 0)

  const exportedWithExtras = JSON.parse((await exportDamageCalcHistory()))
  const exportedScheme =
    Object.values(exportedWithExtras.schemes ?? {}).find((item) => item?.name === '带额外') ?? null
  const exportedCards = exportedScheme?.panelState?.extraGains ?? []
  check('导出方案包保留额外 Buff', exportedCards.length, 2)
  check('导出结构与导入前一致', stable(exportedCards), stable(expected))
}

{
  reset()
  const source = scheme('元素往返', { customSkills: [skill('old')], prepared: [{ id: 'p', skillId: 'old', skillSource:'custom' }], slots: [{ flow: [
    { id: 'A', count: 1, skillId: 'old', skillSource: 'custom', editorGroupId: 'g', elementOverride: '火' },
    { id: 'B', count: 1, skillId: 'old', skillSource: 'custom', editorGroupId: 'g', elementOverride: '冰' },
    { id: 'auto', count: 1, skillId: 'old', skillSource: 'custom', elementOverride: null },
  ] }] })
  await storage.createSchemeV4({ entry: source })
  const exported = (await exportDamageCalcHistory())
  reset()
  ; (await importDamageCalcHistory(exported, { mode: 'replace' }))
  const restored = (await listAllDamageCalcHistory()).find(item => item.name === '元素往返')
  check('E7 real export/import keeps group/manual', restored?.slots?.[0]?.flow?.[0]?.elementOverride, '火')
  check('E7 real export/import keeps member/manual', restored?.slots?.[0]?.flow?.[1]?.elementOverride, '冰')
  check('E7 imported automatic field absent', Object.hasOwn(restored.slots[0].flow[2], 'elementOverride'), false)
  check('准备项和编排组号保留', [restored.preparation[0][0].skillId, restored.slots[0].flow[1].editorGroupId], ['old', 'g'])
}

// 方案明确指定的 Buff 目标始终定位到本份招式。
reset()
{
  const sameId = 'skill-r9-id'
  const original = skill(sameId, { baseMult: 100 })
  const target = { kind: 'skill', skillId: sameId, skillSource: 'custom' }
  const panelState = { extraGains: [{ id: 'gain-a', effects: [{ id: 'effect-a', skillTargets: [target] }] }] }
  ; (await importDamageCalcHistory(pack({ schemes: { 's:/原件': scheme('原件', { panelState, customSkills: [original] }) } })))
  const incoming = pack({
    schemes: { 's:/另一个': scheme('另一个', { panelState, customSkills: [{ ...original, intrinsicMultipliers: { settlementDmgMult: 0 } }], prepared: [{ id: 'r9', skillId: sameId, skillSource: 'custom' }] }) },
  })
  await importDamageCalcHistory(incoming, { mode: 'merge' })
  const scenario = (await listAllDamageCalcHistory()).find(item => item.name === '另一个')
  const id = scenario.preparation[0][0].skillId
  check('同 ID 仅存在性不同仍保号', id, sameId)
  check('额外 Buff 和准备项保持一致', [scenario.panelState.extraGains[0].effects[0].id, scenario.panelState.extraGains[0].effects[0].skillTargets[0].skillId], ['effect-a', id])
  check('本机方案额外 Buff 仍指旧 ID', (await listAllDamageCalcHistory()).find(item => item.name === '原件').panelState.extraGains[0].effects[0].skillTargets[0].skillId, sameId)
  check('重导不增加招式和方案', [
    (await importDamageCalcHistory(incoming, { mode: 'merge' })).added, (await loadCustomSkills()).length, (await listAllDamageCalcHistory()).length,
  ], [0, 2, 2])
  for (const mode of ['merge', 'replace']) {
    const before = JSON.stringify(await storage.readFullSnapshot())
    const conflict = pack({
      schemes: { 's:/不写入': scheme('不写入', { customSkills: [original, { ...original, ownerGroupId: 'different-owner' }] }) },
    })
    const result = (await importDamageCalcHistory(conflict, { mode }))
    check(`${mode} 同包冲突报告原 ID，存档保持一致`, [
      result.errors.some(error => error.includes(sameId)), JSON.stringify(await storage.readFullSnapshot()) === before,
    ], [true, true])
  }
}

reset()
{
  const schemaPanelState = {
    extraGains: [
      {
        id: 'extra-legacy-flat',
        name: '自定义增益',
        stat: 'inCombatDefPercent',
        value: 15,
        applySituation: 'global',
        scope: 'skill',
        applySlot: 0,
        applyTarget: 'self',
        skillCategory: 'special',
        skillSubcategoryId: null,
      },
    ],
  }
  const legacy = await importDamageCalcHistory(pack({
    schemes: { 's:/旧扁平': scheme('旧扁平', { panelState: schemaPanelState }) },
  }))
  check('无具体目标的旧扁平增益仍由面板提示跳过', legacy.errors, [])
  const flat = JSON.parse(await exportDamageCalcHistory()).schemes['s:/旧扁平'].panelState.extraGains[0]
  check('导出剥掉不承载条件的退役字段', [Object.hasOwn(flat, 'skillCategory'), Object.hasOwn(flat, 'skillSubcategoryId')], [false, false])
  schemaPanelState.extraGains[0].skillTargets = { skillId: 'x' }
  const malformed = await importDamageCalcHistory(pack({ schemes: { 's:/坏目标': scheme('坏目标', { panelState: schemaPanelState }) } }))
  check('扁平记录不能绕过目标校验', malformed.errors.length > 0, true)

  // 真正承载招式条件的退役字段仍然必须拦住
  const liveEffect = {
    id: 'extra-live',
    name: '自定义增益',
    applySlot: 0,
    sourceSlot: 0,
    effects: [{ id: 'eff-live', kind: 'fixed', stat: 'dmgBonus', value: 10, skillCategory: 'special' }],
  }
  const blocked = (await importDamageCalcHistory(
    pack({ schemes: { 's:/真旧数据': scheme('真旧数据', { panelState: { extraGains: [liveEffect] } }) } }),
  ))
  check('效果对象上的退役字段仍整包拒绝', blocked.errors.length > 0, true)

  // 词条条目上的退役字段同样必须拦住
  const entryBlocked = (await importDamageCalcHistory(
    pack({ schemes: { 's:/词条': scheme('词条', {
      panelState: { affixPresets: [{ id: 'a1', target: 'gain:dmgBonus', perRoll: 15, skillCategory: 'basic' }] },
    }) } }),
  ))
  check('词条条目上的退役字段仍整包拒绝', entryBlocked.errors.length > 0, true)
}

reset()
if (failed) {
  console.error(`\n${failed} failed`)
  process.exit(1)
}
console.log('\nall passed')
