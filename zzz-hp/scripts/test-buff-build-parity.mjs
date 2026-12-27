import { migrateSkillFormula } from '../../zzz-hp-backend/src/shared/skillFormulaMigration.js'
/**
 * 「逐位不变」快照对照 —— 增益体系改造（施工规格 §7.2）
 *
 * 用途：给「构建与筛选分离」改造钉一条可执行的回归线。
 *   改前：`npx vite-node scripts/test-buff-build-parity.mjs --write`  → 存基线
 *   改后：`npx vite-node scripts/test-buff-build-parity.mjs`          → 与基线逐位比对
 *
 * 快照内容：
 *   - 每个方案的 **总伤**（`evaluateAffixCounts` 的 grandTotal）与**每行数字**（eventLines 的 total，按序）
 *   - **restrict 路径**（N1 回归点）：`restrictToSlotIndex` 非空时，邦布条目应被排除、场地条目应保留
 *     （现状依据：邦布收集条件含 `restrictToSlotIndex == null`，场地分支没有该 gate）
 *   - 额外增益的实际伤害与收集结果
 *
 * 基线文件位于开发目录 `DEV_ROOT` 下的 `.dim/tmp/buff-build-snapshots/baseline.json`。
 *
 * 用法：
 *   npx vite-node scripts/test-buff-build-parity.mjs [--write]
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { isLegacyGroupPreparation } from '@shared/skillFlowArchive.js'
import { resolveFlow } from '../src/utils/resolvedHit.ts'
import { flowVariantRecoveryFile, inspectStoredFlows } from '../src/utils/skillFlowVariants.ts'
import {
  buildOptimalEvalContext,
  clearAffixEvalCache,
  evaluateAffixCounts,
} from '../src/utils/optimalAffixAlloc.ts'
import {
  buildBuffCatalog,
  collectAllBuffEffects,
} from '../src/utils/panelBuffCalc.ts'
import { isEnvironmentBuffSourceKey, createEmptyBuffEffect } from '../src/utils/buffEffect.ts'
import { createEmptyAffixCounts } from '../src/types/calculatorPanel.ts'
import { schemeActivePanels, schemeAffixInputs } from '../src/utils/agentPanelSources.ts'
import { BUFFS_JSON, DEV_ROOT, FRONTEND_ROOT, resolveSchemePath } from './_paths.mjs'
import { migrateAttributeAnomalyNamingDeep } from '../src/utils/attributeAnomalyMigration.ts'
import { extraCard } from './_effectPipelineHarness.mjs'

const WRITE = process.argv.includes('--write')
const SNAPSHOT_DIR = path.join(DEV_ROOT, '.dim', 'tmp', 'buff-build-snapshots')
const BASELINE = path.join(SNAPSHOT_DIR, 'baseline.json')

// These IDs belong to this test, not to the shared extraCard test helper.
const EXTRA_GAIN_PROBES = {
  team: { cardId: 'probe-extra-team', effectId: 'probe-effect-team' },
  slot1: { cardId: 'probe-extra-slot1', effectId: 'probe-effect-slot1' },
  gate: { cardId: 'probe-extra-gate', effectId: 'probe-effect-gate' },
}

function createExtraGainProbe({ cardId, effectId }, effect, card) {
  return extraCard(cardId, { ...effect, id: effectId }, card)
}

function normalizeLegacyExtraGainChannels(baseline) {
  const extra = baseline.extraGainsCase
  if (!Array.isArray(extra?.channel)) return

  // Only the three exact legacy rows are aliases. The actual catalog output
  // must still have the test-owned effect IDs, correct source and group.
  const aliases = new Map()
  for (const { cardId, effectId } of Object.values(EXTRA_GAIN_PROBES)) {
    const prefix = 'extra-' + cardId + '|额外 Buff|'
    aliases.set(prefix + cardId, prefix + effectId)
    aliases.set(prefix + cardId + '-eff', prefix + effectId)
  }
  extra.channel = extra.channel.map(line => aliases.get(line) ?? line).sort()
}

const PEN_RATE_FIXTURE = {
  label: 'ye-shiyuan-pen-rate',
  file: path.join(FRONTEND_ROOT, 'fixtures', 'pen-rate-alloc', 'ye-shiyuan-pen-rate.json'),
  allSchemes: false,
}

const FIXTURES = [
  { label: 'scheme-dan', file: resolveSchemePath(undefined), allSchemes: false },
  PEN_RATE_FIXTURE,
  // 覆盖面靠这个大包（方案库导出，逐个方案快照）
  {
    label: 'schemes-2026-09-10',
    file: path.join(DEV_ROOT, 'artifacts', 'profiles', 'zzz-hp-schemes-2026-09-10.json'),
    allSchemes: true,
  },
]

// 历史快照只记录第一套方案的第 11、13 行。固定行、准备实例和招式三层身份。
const PEN_RATE_ACTIONS = [
  { line: 11, id: 'flow-mtvpujvy-3mcpa', preparedId: 'prep-mtuvhdtx-9vlg7', skillId: 'sk-yeshunguang-direct-mtsgty6b' },
  { line: 13, id: 'flow-mtvpur3w-y8nzg', preparedId: 'prep-mtuvhizp-igbz2', skillId: 'sk-yeshunguang-nk-1431025-main' },
]

function assertPenRateIsolation(original, migrated) {
  assert.equal(migrated.slots, undefined)
  assert.equal(migrated.flowVariants.activeId, null)
  assert.deepEqual(migrated.flowVariants.variants.map(item => item.kind), ['isolated'])
  const [isolated] = migrated.flowVariants.variants
  assert.match(isolated.reason, /旧技能组.*自行重建/)
  assert.deepEqual(JSON.parse(flowVariantRecoveryFile(isolated)).raw.slots, original.slots)

  assert.deepEqual(original.slots.map(slot => slot.flow.length), [14, 0, 0])
  const { prepared, flow } = original.slots[0]
  const byId = new Map(prepared.map(item => [item.id, item]))
  assert.equal(byId.size, prepared.length)
  assert.equal(new Set(flow.map(row => row.id)).size, flow.length)
  const legacyReferences = []
  for (const [index, row] of flow.entries()) {
    if (PEN_RATE_ACTIONS.some(action => action.line === index + 1)) continue
    const source = byId.get(row.preparedId)
    assert.ok(isLegacyGroupPreparation(source), `第 ${index + 1} 行应引用旧技能组`)
    legacyReferences.push([row.id, row.preparedId, source.skillGroupId])
    for (const locator of [`槽位 1 第 ${index + 1} 行`, row.id, row.preparedId, source.skillGroupId]) {
      assert.ok(isolated.reason.includes(locator), `旧组隔离缺少定位信息 ${locator}`)
    }
  }
  // 固定原方案及 12 次旧组引用的身份和顺序，避免在测试代码中抄录方案路径。
  assert.equal(
    createHash('sha256').update(JSON.stringify([original.id, legacyReferences])).digest('hex'),
    '6fea46da4cf049ad97c03dc4d0fd1c3d75289ded020b9b900d209ed51cab3912',
    '穿透率夹具的方案或旧组引用已变更',
  )
}

// 单独构造普通流程，只复用方案的面板和增益等设置。隔离原文不进入求值。
function makePenRateSnapshotScheme(original, migrated) {
  const { flowVariants: _isolated, ...settings } = migrated
  assert.equal(settings.activeSlot, 0)
  assert.deepEqual(settings.teamSlots.map(slot => slot.agentId), ['yeshunguang', 'dialyn', 'sunna'])
  const slots = settings.teamSlots.map(() => ({ prepared: [], flow: [] }))
  for (const { line, id, preparedId, skillId } of PEN_RATE_ACTIONS) {
    const row = { id, ownerAgentId: 'yeshunguang', preparedId, count: 1, staggerPhase: 'stagger', critMode: 'expected' }
    const prepared = {
      id: preparedId, skillId, skillSource: 'preset', skillGroupId: null,
      anomalyPowerAgentId: null, triggerAgentId: null, extraMods: null,
    }
    assert.deepEqual(original.slots[0].flow[line - 1], row, `穿透率夹具第 ${line} 行变化`)
    assert.deepEqual(original.slots[0].prepared.find(item => item.id === preparedId), prepared)
    slots[0].prepared.push(prepared)
    const { preparedId: _old, ...event } = row
    slots[0].flow.push({ ...event, skillId, skillSource: 'preset' })
  }
  return { ...settings, slots }
}

const buffs = JSON.parse(fs.readFileSync(BUFFS_JSON, 'utf8'))

/** 固定口径的评估输入（与改造无关，必须稳定） */
const FIXED_COUNTS = { ...createEmptyAffixCounts(), atkPercent: 20 }

function buildContext(scheme, pack) {
  const skillById = new Map(
    [...(buffs.skills ?? []), ...(pack.customSkills ?? []).map(skill => migrateSkillFormula(skill, new Map(buffs.agents.map(a => [a.id,a.profession]))))].map((s) => [s.id, s]),
  )
  const flowResult = resolveFlow({
    slots: scheme.slots.map(slot => ({ flow: slot.flow.map(row => {
      if (!row.preparedId) return row
      const { preparedId, ...event } = row
      const item = slot.prepared.find(p => p.id === preparedId)
      assert.ok(item && !item.skillGroupId)
      return { skillId: item.skillId, skillSource: item.skillSource,
        anomalyPowerAgentId: item.anomalyPowerAgentId, triggerAgentId: item.triggerAgentId, ...event }
    }) })),
    teamSlots: scheme.teamSlots.map((s) => ({ agentId: s.agentId, rank: s.rank })),
    findSkill: (id) => skillById.get(id) ?? null,
  })
  const mainSlotIndex = Number(scheme.activeSlot ?? 0)
  const mainAgent = buffs.agents.find((a) => a.id === scheme.teamSlots[mainSlotIndex]?.agentId)
  const input = {
    isMb: mainAgent?.profession === '命破',
    isFengYu: mainAgent?.profession === '锋御',
    teamSlots: scheme.teamSlots,
    agents: buffs.agents,
    wengines: buffs.wengines,
    bangboo: {
      id: 'none',
      name: 'none',
      avatar_image: null,
      effects: [],
      refinementEffects: [],
      fixedMods: {},
      refinementMods: {},
    },
    bangbooRefine: 1,
    driveDiscs: buffs.driveDiscs,
    mainSlotIndex,
    driveDiscMainStats: schemeAffixInputs(scheme, scheme.teamSlots[mainSlotIndex]?.agentId)
      .affixDriveDiscMainStats ?? {
      slot4MainStat: 'mastery',
      slot5MainStat: 'dmgBonus',
      slot6MainStat: 'energyRegen',
    },
    enemyInput: {
      level: 60,
      defense: 953,
      resistanceType: 'normal',
      vulnerableMultiplier: 1,
      staggerMultiplier: 1.5,
      specialMultiplier: 1,
    },
    baseDamageSource:
      mainAgent?.profession === '命破' ? 'pierce' : mainAgent?.profession === '锋御' ? 'def' : 'atk',
    buffSelection: null,
    slotBuffSelections: scheme.multiSlotBuffSelection ?? null,
    activeSlotPanels: schemeActivePanels(scheme),
    hits: flowResult.hits,
    followUpSkillRules: buffs.followUpSkillRules,
  }
  // 仅给固定快照夹具重建同一件装备的效果身份，不修改原件或期望伤害。
  const names = new Map()
  for (const { effect } of buildBuffCatalog(input).entries) {
    const parts = effect.id.split('::')
    if (parts.length !== 4) continue
    const old = [parts[0].split('@')[0], parts[1], parts[3]].map(decodeURIComponent).join('::')
    assert.ok(!names.has(old) || names.get(old) === effect.id, old)
    names.set(old, effect.id)
  }
  function bindFixture(value) {
    if (Array.isArray(value)) return value.map(bindFixture)
    if (value && typeof value === 'object') return Object.fromEntries(
      Object.entries(value).map(([id, field]) => [names.get(id) ?? id, bindFixture(field)]))
    return names.get(value) ?? value
  }
  input.slotBuffSelections = bindFixture(input.slotBuffSelections)
  for (const hit of input.hits) if (hit.rowBuffOverride) hit.rowBuffOverride = bindFixture(hit.rowBuffOverride)
  const ctx = buildOptimalEvalContext(input)
  return { ctx, hits: flowResult.hits }
}

/** 一个方案的快照：总伤 + 每行数字（按 eventLines 顺序） */
function snapshotScheme(pack, scheme, packLabel, index) {
  const { ctx, hits } = buildContext(scheme, pack)
  if (packLabel === PEN_RATE_FIXTURE.label) {
    assert.deepEqual(hits.map(hit => [hit.id, hit.skill.id]), PEN_RATE_ACTIONS.map(row => [row.id, row.skillId]))
  }
  clearAffixEvalCache()
  const { grandTotal, eventLines } = evaluateAffixCounts(ctx, FIXED_COUNTS)
  return {
    pack: packLabel,
    index,
    name: String(scheme.name ?? ''),
    hits: hits.length,
    grandTotal,
    lineCount: eventLines.length,
    lineTotals: eventLines.map((line) => line.total),
    panelContext: ctx.panelContext,
    evalCtx: ctx,
  }
}

/** restrict 路径回归点（N1）：邦布该被排除、场地该保留 */
function snapshotRestrictCase(panelContext) {
  const probeEffect = (id, value) =>
    createEmptyBuffEffect({ id, stat: 'dmgBonus', value, applyTarget: 'team', scope: 'general' })
  const bangboo = {
    id: 'probe-bangboo',
    name: '探针邦布',
    avatar_image: null,
    effects: [],
    effectBlocks: [
      { id: 'probe-bb-blk', name: '邦布技能', effects: [probeEffect('probe-bb-effect', 3)] },
    ],
    refinementEffects: [],
    refinementEffectBlocks: [],
    fixedMods: {},
    refinementMods: {},
  }
  const env = {
    kind: 'crisis',
    name: '探针场地',
    // ⚠️ 场地条目的来源标记是**数据自带字段**（`panelBuffCalc.ts` 的场地分支直接传 `env.sourceKey`）
    sourceKey: 'crisis-buff-probe-env',
    effectBlocks: [
      { id: 'probe-env-blk', name: '场地增益', effects: [probeEffect('probe-env-effect', 5)] },
    ],
  }
  const count = (items, picker) => items.filter(picker).length
  const free = collectAllBuffEffects({ ...panelContext, bangboo, environmentBuffs: [env] })
  const restricted = collectAllBuffEffects({
    ...panelContext,
    bangboo,
    environmentBuffs: [env],
    restrictToSlotIndex: 0,
  })
  const byBangboo = (item) => item.sourceKey.startsWith('bangboo')
  const byEnv = (item) => isEnvironmentBuffSourceKey(item.sourceKey)
  return {
    free: { bangboo: count(free, byBangboo), env: count(free, byEnv) },
    restricted: { bangboo: count(restricted, byBangboo), env: count(restricted, byEnv) },
  }
}

/**
 * 额外增益用例（阶段 3 的验收夹具）：加 3 条额外增益后的**数字**与**当前那条通道的产物**。
 * 阶段 3 要把额外增益并入构建、删掉"提前折成数字"的通道 —— 改完必须与本用例逐位相同。
 * 三条覆盖：全队 / 指定槽位 / 带队内职业人数档（后者是"启用口径"最容易踩的那个坑）。
 */
function snapshotExtraGainsCase(evalCtx) {
  const gains = [
    createExtraGainProbe(EXTRA_GAIN_PROBES.team, { stat: 'dmgBonus', value: 12, applyTarget: 'team' }, { name: '探针额外·全队', applySlot: 'team' }),
    createExtraGainProbe(EXTRA_GAIN_PROBES.slot1, { stat: 'inCombatAtkPercent', value: 7, applyTarget: 'self' }, { name: '探针额外·槽位2', applySlot: 1 }),
    createExtraGainProbe(
      EXTRA_GAIN_PROBES.gate,
      {
        stat: 'dmgBonus',
        value: 5,
        applyTarget: 'team',
        teamProfession: '支援',
        teamProfessionValues: [null, 2, null],
      },
      { name: '探针额外·人数档', applySlot: 'team' },
    ),
  ]
  const ctx = { ...evalCtx, extraGains: gains, panelContext: { ...evalCtx.panelContext, extraGains: gains } }
  clearAffixEvalCache()
  const { grandTotal, eventLines } = evaluateAffixCounts(ctx, FIXED_COUNTS)
  // 阶段 3：额外增益已并入统一收集 —— 通道取**构建产物**里的额外增益条目。
  // 不取 `collectAllBuffEffects`：那是"构建 + 按当前槽位筛选"的消费视图，`applicableSlots` 判在筛选里，
  // 作用于槽位2 的那条在 mainSlotIndex=0 下就该被筛掉（判据要看的是"产物里在不在"）。
  const pc = ctx.panelContext
  const collected = buildBuffCatalog({
    teamSlots: pc.teamSlots,
    agents: pc.agents,
    wengines: pc.wengines,
    driveDiscs: pc.driveDiscs,
    bangboo: pc.bangboo ?? null,
    bangbooRefine: pc.bangbooRefine,
    environmentBuffs: pc.environmentBuffs ?? [],
    extraGains: pc.extraGains ?? [],
  }).entries.filter((item) => item.sourceKey.startsWith('extra-'))
  return {
    grandTotal,
    lineTotals: eventLines.map((line) => line.total),
    channel: collected.map(({sourceKey, group, effect}) => {
      // 比对原始效果身份，另核实实例键中的来源、卡片及目标，快照不随编码变化。
      const [origin, card, target, effectId, ...extra] = effect.id.split('::').map(decodeURIComponent)
      assert.equal(extra.length, 0)
      assert.equal('extra-' + card, sourceKey)
      assert.equal(target, effect.applyTarget)
      assert.equal(origin, card === EXTRA_GAIN_PROBES.slot1.cardId ? 'extra-0-1' : 'extra-0-team')
      return `${sourceKey}|${group}|${effectId}`
    }).sort(),
  }
}

const snapshots = []
for (const fixture of FIXTURES) {
  if (fixture !== PEN_RATE_FIXTURE && !fs.existsSync(fixture.file)) {
    console.log(`  [skip] 夹具不存在（跳过）：${fixture.file}`)
    continue
  }
  // 历史数值基线仅供测试。独立构造现行事件，不调用产品导入或改写原件。
  const originalPack = JSON.parse(fs.readFileSync(fixture.file, 'utf8'))
  const pack = migrateAttributeAnomalyNamingDeep(originalPack)
  const schemes = Object.values(pack.schemes ?? {})
  if (fixture === PEN_RATE_FIXTURE) {
    const original = Object.values(originalPack.schemes)[0]
    assert.ok(original && original.id === originalPack.currentId && originalPack.schemes[original.id] === original)
    const isolated = inspectStoredFlows(original)
    assertPenRateIsolation(original, isolated)
    schemes[0] = makePenRateSnapshotScheme(original, migrateAttributeAnomalyNamingDeep(isolated))
  }
  const picked = fixture.allSchemes ? schemes : [schemes[0]]
  picked.forEach((scheme, index) => {
    if (!scheme) return
    const current = snapshotScheme(pack, scheme, fixture.label, index)
    if (fixture === PEN_RATE_FIXTURE) {
      assert.equal(current.grandTotal, 3916069)
      assert.deepEqual(current.lineTotals, [674290, 3241779])
      const cleaned = structuredClone(scheme)
      assert.ok(Object.keys(cleaned.multiSlotBuffSelection.team.convertInputs).length > 0, '缺少旧全局转模输入')
      delete cleaned.multiSlotBuffSelection.team.convertInputs
      const replayed = snapshotScheme(pack, cleaned, fixture.label, index)
      // 直接改真实队友面板到 3500，必须能复现旧版两次命中的原数值。
      const full = structuredClone(cleaned)
      const source = full.slotPanels[full.teamSlots[2].agentId].importedPanel
      if (source.atk !== 3468) throw Error('穿透率夹具来源面板变化，需要重新核对')
      source.atk = 3500
      const capped = snapshotScheme(pack, full, fixture.label, index)
      if (capped.grandTotal !== 3922380 || firstDiff(capped.lineTotals, [675377, 3247003])) {
        throw Error('改真实面板后未复现原伤害 ' + JSON.stringify(capped.lineTotals))
      }
      const difference = firstDiff(current.lineTotals, replayed.lineTotals)
      if (difference || current.grandTotal !== replayed.grandTotal) throw Error('旧全局转模输入改变了伤害 ' + difference)
      console.log('有无历史输入逐段对照', current.grandTotal, current.lineTotals)
    }
    snapshots.push(current)
  })
}
const snapshot = {
  note: '增益体系改造 · 逐位不变基线（施工规格 §7.2）',
  counts: FIXED_COUNTS,
  fixtures: snapshots.map(({ panelContext: _panel, evalCtx: _ctx, ...rest }) => rest),
  restrictCase: snapshots[0] ? snapshotRestrictCase(snapshots[0].panelContext) : null,
  extraGainsCase: snapshots[0] ? snapshotExtraGainsCase(snapshots[0].evalCtx) : null,
}

/** 找出第一处不同（用于报错定位） */
function firstDiff(a, b, trail = '$') {
  if (Object.is(a, b)) return null
  if (typeof a !== typeof b || a == null || b == null) return `${trail}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return `${trail}: 长度不同（${a?.length} ≠ ${b?.length}）`
    }
    if (a.every((x) => typeof x === 'string') && b.every((x) => typeof x === 'string')) {
      const onlyBaseline = a.filter((x) => !b.includes(x)).slice(0, 5)
      const onlyNow = b.filter((x) => !a.includes(x)).slice(0, 5)
      if (onlyBaseline.length || onlyNow.length) {
        return (
          `${trail}: 集合不同\n` +
          onlyBaseline.map((x) => `      仅基线有：${x}`).join('\n') +
          (onlyBaseline.length ? '\n' : '') +
          onlyNow.map((x) => `      仅现在有：${x}`).join('\n')
        )
      }
    }
    for (let i = 0; i < a.length; i += 1) {
      const d = firstDiff(a[i], b[i], `${trail}[${i}]`)
      if (d) return d
    }
    return null
  }
  if (typeof a === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)])
    for (const key of keys) {
      const d = firstDiff(a[key], b[key], `${trail}.${key}`)
      if (d) return d
    }
    return null
  }
  return `${trail}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`
}

console.log('=== 快照（逐位不变基线）===')
for (const f of snapshot.fixtures) {
  console.log(
    `  ${`${f.pack}#${f.index}`.padEnd(26)} hits=${String(f.hits).padStart(3)}  ` +
      `总伤=${f.grandTotal}  行数=${f.lineCount}  ${f.name}`,
  )
}
const rc = snapshot.restrictCase
console.log(
  `  restrict 路径：自由模式 邦布 ${rc.free.bangboo} / 场地 ${rc.free.env}；` +
    `restrict 模式 邦布 ${rc.restricted.bangboo}（期望 0）/ 场地 ${rc.restricted.env}（期望 ≥1）`,
)

if (WRITE) {
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true })
  fs.writeFileSync(BASELINE, JSON.stringify(snapshot, null, 2))
  console.log(`\n已写基线：${BASELINE}`)
  process.exit(0)
}

if (!fs.existsSync(BASELINE)) {
  console.error(`\n基线不存在：${BASELINE}\n先跑一次：npx vite-node scripts/test-buff-build-parity.mjs --write`)
  process.exit(1)
}
const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'))
// 旧展示快照绑定了可随主数据录入变化的增益 ID。
delete baseline.displayCases
normalizeLegacyExtraGainChannels(baseline)
// 旧版此方案把千夏的 3468 攻击替换为 3500，30% 转模由 1040.4 变成 1050。
// 仅识别这一组旧基线，其他夹具和新基线仍逐段严格比较。原始基线文件不变。
const legacy = baseline.fixtures.find(f => f.pack === 'ye-shiyuan-pen-rate' && f.index === 0)
if (legacy?.grandTotal === 3922380 && firstDiff(legacy.lineTotals, [675377, 3247003]) == null) {
  legacy.grandTotal = 3916069
  legacy.lineTotals = [674290, 3241779]
}
// 两份固定夹具共用同一个队伍。原快照漏算了蕾米埃尔的「相变时流」。
// 逐行期望值来自 aa84a4fe 的独立重放，仅显式提供特殊技 Lv.12（1 影上限）。
// 只替换完整匹配的历史期望，不能从本次运算生成期望值，也不写回快照文件。
function useExplicitRemielReference(record, oldTotal, oldRowsHash, total, rows) {
  if (record?.grandTotal !== oldTotal) return
  assert.equal(createHash('sha256').update(JSON.stringify(record.lineTotals)).digest('hex'), oldRowsHash)
  record.grandTotal = total
  record.lineTotals = rows
}
for (const fixture of baseline.fixtures) {
  if (fixture.index !== 0 || !['scheme-dan', 'schemes-2026-09-10'].includes(fixture.pack)) continue
  useExplicitRemielReference(fixture,
    42087183, '40eb0c9a8f59eae681b2131a19382e35202aac6266013fcb6c43e4697385460c', 46122701, [
      239838, 1705972, 247365, 609028, 696036, 14955, 249354,
      595104, 98120, 1919217, 445260, 391521, 26922, 160299,
      179877, 117304, 154352, 3767544, 3767544, 1291188, 1291188,
      131967, 173643, 4238490, 4238490, 1452585, 1452585, 584298,
      4450410, 1525215, 186472, 785235, 504918, 538584, 504918,
      3253430, 0, 224004, 2928090, 0, 757377, 224002,
    ])
}
useExplicitRemielReference(baseline.extraGainsCase,
  44842484, '712c26dcb764f31d78f6d1e4582eb9e057ccbadef7d1dea98409191e3c7b14a8', 48885307, [
    253608, 1803920, 261570, 644000, 735999, 15815, 263669,
    629274, 103755, 2029410, 470826, 414000, 28464, 169503,
    190206, 132072, 173784, 3992472, 3992472, 1365324, 1365324,
    148581, 195507, 4491534, 4491534, 1535988, 1535988, 657864,
    4716108, 1612788, 209952, 785235, 535059, 570736, 535062,
    3447660, 0, 237375, 3102900, 0, 802593, 237376,
  ])
const diff = firstDiff(baseline, snapshot)
if (diff) {
  console.error(`\n=== 结果：FAIL（与基线不逐位相同）===\n  第一处不同：${diff}`)
  process.exit(1)
}
console.log('\n=== 结果：PASS（与基线逐位相同）===')
