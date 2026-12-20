/**
 * 行级例外对「额外 Buff」的过滤 —— 语义验证（真实 fixture，不需要 dev server）。
 *
 * 背景（2026-09-22 用户反馈）：额外 Buff 在流程增益表里看不到，行级例外也管不到它；
 * 当时根因是额外 Buff **单独收集**，不经过 `collectAllBuffEffects` 里那个唯一的行级过滤点。
 * 2026-09-24 阶段 3 起额外增益已并入统一收集，本脚本的测量点随之改到统一产物（键仍是 `extra-<id>`）。
 *
 * 断言：
 * 1. 额外 Buff 的块键 = `extra-<id>`（显示与过滤必须是同一个，否则表里关不掉）
 * 2. 行级「块禁用」关掉额外 Buff → 该行 mods 少掉它
 * 3. 行级「单条禁用」同样生效
 * 4. 没设例外的上下文不受影响（无污染）
 *
 * 用法：npx vite-node scripts/test-row-override-extra-gain.mjs [方案JSON]
 */
import { rowBuffFixture } from './_rowBuffFixture.mjs'

import { buildOptimalEvalContext } from '../src/utils/optimalAffixAlloc.ts'
import {
  blockKeyOfCollected,
  collectAllBuffEffects,
  collectPanelBuffMods,
  extraGainBlockKey,
  invalidateBuffCatalogCache,
} from '../src/utils/panelBuffCalc.ts'
import { createExtraBuffGain } from '../src/utils/extraBuffCalc.ts'
import { createEmptyBuffEffect } from '../src/utils/buffEffect.ts'

let passed = 0
let failed = 0
function check(label, condition, detail) {
  if (condition) {
    passed += 1
    console.log(`  PASS  ${label}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${label}${detail ? ` —— ${detail}` : ''}`)
  }
}

const { scheme, contextInput } = rowBuffFixture(process.argv[2])
const evalCtx = buildOptimalEvalContext(contextInput)

const EXTRA_ID = 'test-extra-in-combat-atk'
const EXTRA_EFFECT_ID = 'test-extra-in-combat-atk-eff'
const EXTRA_GAIN = createExtraBuffGain({
  id: EXTRA_ID,
  name: '测试额外 Buff',
  applySlot: 'team',
  effects: [
    createEmptyBuffEffect({
      id: EXTRA_EFFECT_ID,
      stat: 'inCombatAtkPercent',
      kind: 'fixed',
      value: 30,
      applyTarget: 'team',
      enabledDefault: true,
    }),
  ],
})
const EXTRA_KEY = extraGainBlockKey(EXTRA_ID)

invalidateBuffCatalogCache()
const base = { ...evalCtx.panelContext, extraGains: [EXTRA_GAIN] }

console.log('=== 场景 ===')
console.log(`  方案：${scheme.name ?? '(无名)'}`)
console.log(`  额外 Buff：${EXTRA_GAIN.name}（${EXTRA_GAIN.stat} +${EXTRA_GAIN.value}）`)

console.log('\n=== 1. 块键（显示与过滤必须同一个）===')
// 阶段 3.2：额外增益已并入统一收集 —— 这里从统一产物里取额外增益那几条（键仍是 extra-<id>）
const extraOnly = (ctx) =>
  collectAllBuffEffects(ctx).filter((item) => item.sourceKey?.startsWith('extra-'))
const collected = extraOnly(base)
check('额外 Buff 被收集到（统一产物）', collected.length === 1, `实际 ${collected.length} 条`)
const key = collected[0] ? blockKeyOfCollected(collected[0]) : null
console.log(`  块键：${key}`)
check('块键 = extra-<id>', key === EXTRA_KEY, `期望 ${EXTRA_KEY}，实际 ${key}`)

console.log('\n=== 2. 行级「块禁用」→ 额外 Buff 不参与 ===')
const modsBase = collectPanelBuffMods(base).inCombatAtkPercent
const blockOffCtx = { ...base, rowBuffOverride: { disabledBlockIds: [EXTRA_KEY] } }
const modsBlockOff = collectPanelBuffMods(blockOffCtx).inCombatAtkPercent
console.log(`  未禁用 ${modsBase} / 块禁用后 ${modsBlockOff}（差 ${modsBase - modsBlockOff}）`)
check('块禁用后局内攻击力% 少了 30', Math.abs(modsBase - modsBlockOff - 30) < 1e-6, `差 ${modsBase - modsBlockOff}`)
check('块禁用后收集列表里没有它', extraOnly(blockOffCtx).length === 0)

console.log('\n=== 3. 行级「单条禁用」同样生效 ===')
const effectOffCtx = { ...base, rowBuffOverride: { disabledEffectIds: [EXTRA_EFFECT_ID] } }
const modsEffectOff = collectPanelBuffMods(effectOffCtx).inCombatAtkPercent
console.log(`  单条禁用后 ${modsEffectOff}（差 ${modsBase - modsEffectOff}）`)
check('单条禁用后同样少 30', Math.abs(modsBase - modsEffectOff - 30) < 1e-6, `差 ${modsBase - modsEffectOff}`)

console.log('\n=== 4. 无例外上下文不受影响 ===')
const modsAgain = collectPanelBuffMods(base).inCombatAtkPercent
check('回到未禁用口径逐位相同', modsAgain === modsBase, `${modsBase} vs ${modsAgain}`)

console.log('\n=== 5. 作用对象字段（阶段 1：收集器统一填 applicableSlots / providerSlot）===')
const slotCount = scheme.teamSlots.length
const catalog = collectAllBuffEffects(base)
const teamItems = catalog.filter((i) => i.effect.applyTarget === 'team')
const selfItems = catalog.filter((i) => i.effect.applyTarget === 'self')
check(
  '全队类 → applicableSlots 覆盖全部槽位',
  teamItems.length > 0 && teamItems.every((i) => i.applicableSlots.length === slotCount),
  JSON.stringify(teamItems.map((i) => i.applicableSlots)),
)
check(
  '自身类 → applicableSlots = [该槽位]（且与 providerSlot 一致）',
  selfItems.every((i) => i.applicableSlots.length === 1 && i.applicableSlots[0] === i.providerSlot),
  JSON.stringify(selfItems.map((i) => [i.providerSlot, i.applicableSlots])),
)
check(
  '槽位来源条目带 providerSlot',
  catalog.some((i) => i.providerSlot != null) && catalog.every((i) => i.providerSlot == null || i.providerSlot < slotCount),
  JSON.stringify([...new Set(catalog.map((i) => i.providerSlot))]),
)
check(
  '额外 Buff（阶段 1）仍按全队填 —— 表里显示不变',
  collected[0]?.applicableSlots.length === slotCount && collected[0]?.providerSlot === null,
  JSON.stringify([collected[0]?.applicableSlots, collected[0]?.providerSlot]),
)

console.log('')
console.log(`=== 结果：passed = ${passed}, failed = ${failed} ===`)
if (failed > 0) process.exit(1)
