/**
 * 方案包：自包含导出、覆盖导入组库、合并导入改名/换号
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
const exportDamageCalcHistory = (groups = [], options = {}) => exportDamageCalcHistoryFromStorage(groups, { storage, ...options })
const readSchemeStore = async () => (await storage.readFullSnapshot()).store
const listAllDamageCalcHistory = async () => Object.values((await readSchemeStore()).schemes)
const loadCustomSkills = async () => (await storage.readFullSnapshot()).customSkills
const loadCustomSkillGroups = async () => (await storage.readFullSnapshot()).customGroups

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

function group(id, extra = {}) {
  return {
    id,
    agentId: extra.agentId ?? 'alice',
    name: extra.name ?? '连段',
    note: extra.note ?? '',
    source: extra.source ?? 'custom',
    members: extra.members ?? [
      { skillId: extra.memberSkillId ?? 'skill-a', order: 0, count: 1, includeInFlow: true },
    ],
  }
}

function scheme(name, extra = {}) {
  const folder = extra.folder ?? ''
  const path = folder ? `${folder}/${name}` : `/${name}`
  return {
    id: extra.id ?? `s:${path}`,
    name,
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
    slots: extra.slots ?? [
      {
        prepared: extra.prepared ?? [],
        flow: extra.flow ?? [],
      },
    ],
  }
}

function pack(extra = {}) {
  const body = {
    type: 'zzz-hp-schemes',
    version: 4,
    exportedAt: 1,
    dirs: extra.dirs ?? {},
    schemes: extra.schemes ?? {},
    currentId: extra.currentId ?? null,
    customSkills: extra.customSkills ?? [],
  }
  if (!extra.omitGroups) body.skillGroups = extra.skillGroups ?? []
  return JSON.stringify(body)
}

async function names() {
  return (await listAllDamageCalcHistory())
    .map((item) => item.name)
    .sort()
}

async function preparedSkillIds() {
  return (await listAllDamageCalcHistory()).flatMap((entry) =>
    (entry.slots ?? []).flatMap((slot) =>
      (slot.prepared ?? []).map((row) => row.skillId).filter(Boolean),
    ),
  )
}

// ---------- 导出 ----------
reset()
; (await importDamageCalcHistory(
  pack({
    dirs: { '/叶琉千': { createdAt: 1, order: 3 } },
    schemes: {
      's:/叶琉千/标准轴': scheme('标准轴', {
        folder: '/叶琉千',
        prepared: [{ id: 'prep-g', skillGroupId: 'sg-preset-1', skillSource: 'preset' }],
      }),
    },
  }),
))
const exported = JSON.parse(
  (await exportDamageCalcHistory([
    group('sg-preset-1', { name: '预设连段', source: 'preset', memberSkillId: 'dev-1' }),
  ])),
)
check(
  '未使用的旧准备不要求导出预设组文档',
  exported.skillGroups?.some((item) => item.id === 'sg-preset-1' && item.name === '预设连段'),
  false,
)
check('导出保留原始预设组编号', exported.schemes['s:/叶琉千/标准轴'].slots[0].prepared[0].skillGroupId, 'sg-preset-1')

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
  warned.warnings?.some((line) => String(line).includes('dev-6_2019') && String(line).includes('本机库没有')),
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
  (await exportDamageCalcHistory([], { schemeIds: [selectedId] })),
)
check('只导出所选方案', Object.keys(subset.schemes), ['s:/甲/选中'])
check('目录按所选方案裁剪', Object.keys(subset.dirs), ['/甲'])
check('未选中的当前方案不写入 currentId', subset.currentId, null)

// ---------- 覆盖 ----------
reset()
await storage.commitSchemeIdentityBatchV4({ customGroups: { put: [group('sg-leftover', { name: '旧组' })] } })
const overwrite = (await importDamageCalcHistory(
  pack({
    schemes: { 's:/新方案': scheme('新方案') },
    customSkills: [skill('skill-pack')],
    skillGroups: [
      group('sg-pack', { name: '包内组' }),
      group('sg-preset-1', { name: '预设连段', source: 'preset' }),
    ],
  }),
  { presetGroups: [group('sg-preset-1', { name: '预设连段', source: 'preset' })] },
))
check('覆盖导入成功', overwrite.errors, [])
check(
  '覆盖后自建组库等于包（预设 id 不重复写入）',
  (await loadCustomSkillGroups()).map((item) => item.id).sort(),
  ['sg-pack'],
)
check('覆盖后旧自建组被清掉', (await loadCustomSkillGroups()).some((item) => item.id === 'sg-leftover'), false)

reset()
await storage.commitSchemeIdentityBatchV4({ customGroups: { put: [group('sg-keep-legacy', { name: '旧包保留' })] } })
const legacy = (await importDamageCalcHistory(
  pack({
    schemes: { 's:/旧包': scheme('旧包') },
    omitGroups: true,
  }),
))
check('旧包无 skillGroups 仍能覆盖导入', legacy.errors, [])
check(
  '旧包覆盖不碰自建组库',
  (await loadCustomSkillGroups()).map((item) => item.id),
  ['sg-keep-legacy'],
)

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
const { name: _name, id: _id, folder: _folder, order: _order, ...initialDraft } = mergedSource.entry
await storage.saveWorkingDraftV4({ draft: { ...initialDraft, loadedSchemeId: mergeTarget }, expectedDraftRevision: (await storage.readWorkingDraft()).revision })
const draftBeforeMerge = await storage.readWorkingDraft()
const firstMerge = (await importDamageCalcHistory(
  pack({
    dirs: {
      '/叶琉千': { createdAt: 9, order: 99 },
      '/外来': { createdAt: 2, order: 1 },
    },
    schemes: {
      's:/叶琉千/标准轴': scheme('标准轴', { folder: '/叶琉千', tag: 'incoming', order: 8 }),
    },
    customSkills: [skill('skill-in')],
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
      's:/叶琉千/标准轴': scheme('标准轴', { folder: '/叶琉千', tag: 'incoming', order: 8 }),
    },
    customSkills: [skill('skill-in')],
  }),
  { mode: 'merge' },
))
check('再合一次不复制', (await names()), ['标准轴', '标准轴-复制'])
check('再合一次 skippedIdentical', secondMerge.skipped >= 1, true)

// ---------- 合并：招式指纹 / 换号 ----------
reset()
; (await importDamageCalcHistory(
  pack({
    schemes: { 's:/本机': scheme('本机') },
    customSkills: [skill('skill-local', { name: '同内容' })],
  }),
))
const reused = (await importDamageCalcHistory(
  pack({
    schemes: {
      's:/外来': scheme('外来', {
        prepared: [{ id: 'prep-1', skillId: 'skill-incoming', skillSource: 'custom' }],
      }),
    },
    customSkills: [skill('skill-incoming', { name: '同内容' })],
  }),
  { mode: 'merge' },
))
check('同内容不同 id 继续分别保存', (await loadCustomSkills()).map((item) => item.id).sort(), ['skill-incoming', 'skill-local'])
check('准备行保留传入的招式 id', (await preparedSkillIds()), ['skill-incoming'])
check('独立招式新增一条', reused.customSkillCount, 1)

reset()
; (await importDamageCalcHistory(
  pack({
    schemes: { 's:/本机': scheme('本机') },
    customSkills: [skill('skill-same', { name: '本机招', baseMult: 10 })],
  }),
))
const remapped = (await importDamageCalcHistory(
  pack({
    schemes: {
      's:/外来': scheme('外来', {
        prepared: [{ id: 'prep-2', skillId: 'skill-same', skillSource: 'custom' }],
        flow: [
          {
            id: 'flow-1',
            ownerAgentId: 'alice',
            preparedId: 'prep-2',
            count: 1,
            staggerPhase: 'normal',
            critMode: 'expected',
            editorGroupId: 'skill-same',
            buffOverrides: { disabledEffectIds: ['x'] },
          },
        ],
      }),
    },
    customSkills: [skill('skill-same', { name: '外来招', baseMult: 99 })],
  }),
  { mode: 'merge' },
))
const incomingPreparedId = (await listAllDamageCalcHistory())
  .find((item) => item.name === '外来')
  ?.slots?.[0]?.prepared?.[0]?.skillId
const incomingOverride = (await listAllDamageCalcHistory())
  .find((item) => item.name === '外来')
  ?.slots?.[0]?.flow?.[0]
check('同 id 不同内容的招式换号', remapped.remappedSkills, 1)
check('换号后准备行跟着改', incomingPreparedId !== 'skill-same' && Boolean(incomingPreparedId), true)
check('换号后准备实例和行覆盖不变', [incomingOverride?.preparedId, incomingOverride?.buffOverrides?.disabledEffectIds], ['prep-2', ['x']])
check('换号不改编排组编号', incomingOverride?.editorGroupId, 'skill-same')
check('本机原招式仍在', (await loadCustomSkills()).some((item) => item.id === 'skill-same' && item.baseMult === 10), true)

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

  const exportedWithExtras = JSON.parse((await exportDamageCalcHistory([])))
  const exportedScheme =
    Object.values(exportedWithExtras.schemes ?? {}).find((item) => item?.name === '带额外') ?? null
  const exportedCards = exportedScheme?.panelState?.extraGains ?? []
  check('导出方案包保留额外 Buff', exportedCards.length, 2)
  check('导出结构与导入前一致', stable(exportedCards), stable(expected))
}

{
  reset()
  const { rewriteScheme } = await import('../src/utils/schemePack.ts')
  const source = scheme('元素往返', { slots: [{ prepared: [{ id: 'p', skillId: 'old' }], flow: [
    { id: 'A', count: 1, preparedId: 'p', editorGroupId: 'g', elementOverride: '火' },
    { id: 'B', count: 1, preparedId: 'p', editorGroupId: 'g', elementOverride: '冰' },
    { id: 'auto', count: 1, preparedId: 'p', elementOverride: null },
  ] }] })
  await storage.createSchemeV4({ entry: source })
  const exported = (await exportDamageCalcHistory([]))
  reset()
  ; (await importDamageCalcHistory(exported, { mode: 'replace' }))
  const restored = (await listAllDamageCalcHistory()).find(item => item.name === '元素往返')
  check('E7 real export/import keeps group/manual', restored?.slots?.[0]?.flow?.[0]?.elementOverride, '火')
  check('E7 real export/import keeps member/manual', restored?.slots?.[0]?.flow?.[1]?.elementOverride, '冰')
  check('E7 imported automatic field absent', Object.hasOwn(restored.slots[0].flow[2], 'elementOverride'), false)
  const rewritten = rewriteScheme(restored, { old: 'new' }, {})
  check('E7 rewrite keeps element and remaps preparation', [rewritten.slots[0].prepared[0].skillId, rewritten.slots[0].flow[1].elementOverride], ['new', '冰'])
}

// ---------- R9：方案明确指定的 Buff 目标跟随换号，重复导入不新增 ----------
reset()
{
  const sameId = 'skill-r9-id'
  const original = skill(sameId, { baseMult: 100 })
  const target = { kind: 'skill', skillId: sameId }
  const panelState = { extraGains: [{ id: 'gain-a', effects: [{ id: 'effect-a', skillTargets: [target] }] }] }
  ; (await importDamageCalcHistory(pack({ customSkills: [original], schemes: { 's:/原件': scheme('原件', { panelState }) } })))
  const incoming = pack({
    customSkills: [{ ...original, intrinsicMultipliers: { settlementDmgMult: 0 } }],
    schemes: { 's:/另一个': scheme('另一个', { panelState, prepared: [{ id: 'r9', skillId: sameId, skillSource: 'custom' }] }) },
  })
  check('同 ID 仅存在性不同也应换号', (await importDamageCalcHistory(incoming, { mode: 'merge' })).remappedSkills, 1)
  const scenario = (await listAllDamageCalcHistory()).find(item => item.name === '另一个')
  const id = scenario.slots[0].prepared[0].skillId
  check('额外 Buff 和准备项跟随同一换号', [scenario.panelState.extraGains[0].effects[0].id, scenario.panelState.extraGains[0].effects[0].skillTargets[0].skillId], ['effect-a', id])
  check('本机方案额外 Buff 仍指旧 ID', (await listAllDamageCalcHistory()).find(item => item.name === '原件').panelState.extraGains[0].effects[0].skillTargets[0].skillId, sameId)
  check('重导不增加招式和方案', [
    (await importDamageCalcHistory(incoming, { mode: 'merge' })).added, (await loadCustomSkills()).length, (await listAllDamageCalcHistory()).length,
  ], [0, 2, 2])
  for (const mode of ['merge', 'replace']) {
    const before = JSON.stringify(await storage.readFullSnapshot())
    const conflict = pack({
      customSkills: [original, { ...original, ownerGroupId: 'different-owner' }],
      schemes: { 's:/不写入': scheme('不写入') },
    })
    const result = (await importDamageCalcHistory(conflict, { mode }))
    check(`${mode} 同包冲突报告原 ID，存档保持一致`, [
      result.errors.some(error => error.includes(sameId)), JSON.stringify(await storage.readFullSnapshot()) === before,
    ], [true, true])
  }
}

// ---------- 导出与导入同口径：旧扁平额外 Buff 里的退役字段 ----------
// 2026-12-01 用户实际遇到：方案库里某条旧扁平 extraGains 带着 skillCategory，
// 导出时原样带出，导入侧 containsRetiredSkillData 命中一处就整包拒绝 ——
// 导出一次就再也导不回来。这类记录读取时本来就被丢弃（缺 effects），所以导出应剥掉。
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
  ; (await importDamageCalcHistory(
    pack({
      schemes: { 's:/旧扁平': scheme('旧扁平', { panelState: schemaPanelState }) },
    }),
  ))
  const packOut = JSON.parse((await exportDamageCalcHistory([])))
  const flat = packOut.schemes['s:/旧扁平'].panelState.extraGains[0]
  check('导出剥掉不承载条件的退役字段', [
    Object.hasOwn(flat, 'skillCategory'), Object.hasOwn(flat, 'skillSubcategoryId'),
  ], [false, false])
  check('导出仍保留该条增益的其它字段', [flat.id, flat.stat, flat.value], ['extra-legacy-flat', 'inCombatDefPercent', 15])
  // 往返：导出的包能导回去
  check('导出的包可原样导回', (await importDamageCalcHistory(JSON.stringify(packOut), { mode: 'merge' })).errors, [])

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
