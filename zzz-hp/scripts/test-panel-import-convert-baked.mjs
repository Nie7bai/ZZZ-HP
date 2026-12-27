/**
 * 面板导入已含转模折算（面板导入反算）契约测试。
 *
 * 依据 `dev-docs/panel-import-convert-baked.md`：
 * 游戏角色面板已把「初始暴击伤害 → 初始暴击率」折算进显示值，面板导入填的就是这个显示值。
 * 计算器按「面板是折算前初始面板」建模，所以取面板给计算时要先扣掉这份折算（记在
 * `AgentPanelSources.importedConvertBaked`），再由核心被动的转模加回：
 * - 局内最终面板回到用户填的数字；
 * - 加一条爆伤词条仍按 35% 折算（一条爆伤 ≈ 0.7 条暴击的边际收益）。
 *
 * 词条导入推导出的是折算前面板，计算基准不变；展示时用
 * `restoreAffixDerivedConvertForDisplay()` 按当前面板实时补上折算，与游戏角色面板一致。
 *
 * 运行：npx vite-node scripts/test-panel-import-convert-baked.mjs
 */
import assert from 'node:assert/strict'
import { BUFFS_JSON, readJson } from './_paths.mjs'
import { createDefaultExternalPanel } from '../src/types/calculatorPanel.ts'
import {
  createAgentPanelSources,
  resolveActivePanel,
  writePanelSource,
} from '../src/utils/agentPanelSources.ts'
import { normalizeSelfTeamBuffs } from '../src/utils/calculatorUi.ts'
import { computePanelStages } from '../src/utils/panelBuffCalc.ts'
import {
  EMPTY_BANGBOO_DOC,
  backfillImportedConvertBaked,
  restoreImportedConvertForDisplay,
  restoreAffixDerivedConvertForDisplay,
  collectImportedConvertBaked,
  sumImportedConvertBaked,
} from '../src/utils/panelImportConvertBaked.ts'

const data = readJson(BUFFS_JSON)
let passed = 0
let failed = 0

function check(name, ok, detail = '') {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

function near(actual, expected, tolerance = 1e-6) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance
}

/** 按 store 口径标准化角色文档（effectBlocks / 旧 effects 两种表示都走同一条路） */
function buildAgent(agentId) {
  const raw = data.agents.find((entry) => entry.id === agentId)
  assert.ok(raw, `missing agent doc: ${agentId}`)
  const ranks = raw.mindscapeBuffs ?? []
  return {
    ...raw,
    mindscapeBuffs: Array.from({ length: 7 }, (_, index) =>
      normalizeSelfTeamBuffs(ranks[index] ?? {}),
    ),
  }
}

const SUNBRINGER = buildAgent('sunbringer')
const TEAM_SLOTS = [
  {
    agentId: 'sunbringer',
    rank: 0,
    wengineId: 'none',
    wengineRefine: 1,
    twoPieceDriveDiscId: 'none',
    fourPieceDriveDiscId: 'none',
  },
]

function makeCtx() {
  return {
    teamSlots: TEAM_SLOTS,
    agents: [SUNBRINGER],
    wengines: [],
    driveDiscs: [],
    bangboo: EMPTY_BANGBOO_DOC,
    bangbooRefine: 1,
    mainSlotIndex: 0,
  }
}

/** 游戏里看到的那份面板：暴击率 80 已含 150 爆伤 × 35% = 52.5 的折算 */
function gamePanel(overrides = {}) {
  return { ...createDefaultExternalPanel(), critRate: 80, critDmg: 150, ...overrides }
}

// ===================== 1. 折算识别 =====================
const entries = collectImportedConvertBaked(makeCtx(), 0, gamePanel())
check('识别到 1 条已含折算', entries.length === 1, JSON.stringify(entries.map((e) => [e.stat, e.from])))
check('折算目标 = 暴击率', entries[0]?.stat === 'critRate')
check('折算来源 = 爆伤', entries[0]?.from === 'critDmg')
check('折算比例 35%', near(entries[0]?.ratioPercent, 35))
check('折算量 = 150 × 35% = 52.5', near(entries[0]?.amount, 52.5))

const baked = sumImportedConvertBaked(entries)
check('按属性汇总', near(baked.critRate, 52.5) && Object.keys(baked).length === 1, JSON.stringify(baked))

// 同一份三影面板，未填写等级和明确填写上限时，面板扣减与战斗转模使用同一等级。
{
  const ctx = structuredClone(makeCtx())
  ctx.teamSlots[0].rank = 3
  const pack = ctx.agents[0].mindscapeBuffs[0]
  const effects = [...pack.effects, ...pack.effectBlocks.flatMap(block => block.effects)]
  for (const effect of effects) {
    if (effect.stat !== 'critRate' || effect.convert?.from !== 'critDmg') continue
    Object.assign(effect.convert, { ratioLevelSource: 'skillLevelSpecial', ratioPercent: 10, ratioPercentPerLevel: 1 })
  }
  const amount = levels => collectImportedConvertBaked(ctx, 0, gamePanel(), { skillTalentLevels: levels })[0].amount
  check('手填等级按 7 级折算', near(amount({ special: 7 }), 24))
  check('缺省等级按三影上限 14 级折算', near(amount(), 34.5))
  const restored = backfillImportedConvertBaked({
    ...ctx, slotPanels: { sunbringer: { ...createAgentPanelSources(), importedPanel: gamePanel(), active: 'imported' } },
  })
  check('方案补录折算使用相同等级', near(restored.sunbringer.importedConvertBaked?.critRate, 34.5))
}

// ===================== 2. 取面板时扣减 =====================
const storedPanel = gamePanel()
const record = {
  ...createAgentPanelSources(),
  importedPanel: storedPanel,
  importedConvertBaked: baked,
  active: 'imported',
}
const forCalculation = resolveActivePanel(record)
check('计算用面板：暴击率扣回折算前', near(forCalculation.critRate, 27.5), String(forCalculation.critRate))
check('计算用面板：爆伤原样', near(forCalculation.critDmg, 150))
check('原记录面板不被改写', near(record.importedPanel.critRate, 80))

const affixRecord = {
  ...createAgentPanelSources(),
  affixDerivedPanel: gamePanel(),
  importedConvertBaked: baked,
  active: 'affixDerived',
}
check(
  '词条导入面板不扣折算',
  near(resolveActivePanel(affixRecord).critRate, 80),
  String(resolveActivePanel(affixRecord).critRate),
)

const noBaked = { ...createAgentPanelSources(), importedPanel: gamePanel(), active: 'imported' }
check(
  '没有折算记录时原样返回（老数据）',
  near(resolveActivePanel(noBaked).critRate, 80),
)

// 展示还原：界面上的「局外面板」要回到游戏里那份（含爆伤转模）
const displayRecord = { ...record }
check(
  '展示还原：折算前基准 + 已含折算 = 游戏面板',
  near(restoreImportedConvertForDisplay(forCalculation, displayRecord, 'imported').critRate, 80),
)
check(
  '展示还原：按当前面板的爆伤重算（扫掠爆伤后也对）',
  near(
    restoreImportedConvertForDisplay({ ...forCalculation, critDmg: 154.8 }, displayRecord, 'imported')
      .critRate,
    81.68,
    1e-6,
  ),
)
check(
  '展示还原：词条导入那份原样（不含折算）',
  near(restoreImportedConvertForDisplay(forCalculation, displayRecord, 'affixDerived').critRate, 27.5),
)
check(
  '展示还原：没有折算记录时原样',
  near(
    restoreImportedConvertForDisplay(
      forCalculation,
      { ...createAgentPanelSources(), importedPanel: gamePanel(), active: 'imported' },
      'imported',
    ).critRate,
    27.5,
  ),
)

// ===================== 2b. 词条导入展示：实时补上折算 =====================
const affixPanel = { ...createDefaultExternalPanel(), critRate: 33.8, critDmg: 80 }
const affixDisplay = restoreAffixDerivedConvertForDisplay(affixPanel, makeCtx(), 0)
check(
  '词条导入展示：暴击率补上 80 × 35% = 28',
  near(affixDisplay.critRate, 61.8),
  String(affixDisplay.critRate),
)
check('词条导入展示：爆伤原样', near(affixDisplay.critDmg, 80))
check('词条导入展示：不改写原面板', near(affixPanel.critRate, 33.8))
check(
  '词条导入展示：加一条爆伤后按新爆伤折算',
  near(restoreAffixDerivedConvertForDisplay({ ...affixPanel, critDmg: 84.8 }, makeCtx(), 0).critRate, 63.48),
  String(restoreAffixDerivedConvertForDisplay({ ...affixPanel, critDmg: 84.8 }, makeCtx(), 0).critRate),
)
check(
  '词条导入展示：计算基准仍不含折算',
  near(
    resolveActivePanel({ ...createAgentPanelSources(), affixDerivedPanel: affixPanel, active: 'affixDerived' })
      .critRate,
    33.8,
  ),
)
check(
  '词条导入展示：无转模角色原样',
  near(
    restoreAffixDerivedConvertForDisplay(
      affixPanel,
      {
        ...makeCtx(),
        teamSlots: [{ ...TEAM_SLOTS[0], agentId: 'no-convert-agent' }],
        agents: [
          {
            ...SUNBRINGER,
            id: 'no-convert-agent',
            mindscapeBuffs: Array.from({ length: 7 }, () => ({
              effectBlocks: [],
              effects: [],
              selfMods: {},
              teamMods: {},
            })),
          },
        ],
        mainSlotIndex: 0,
      },
      0,
    ).critRate,
    33.8,
  ),
)

// ===================== 3. 端到端：局内面板回到导入数字 =====================
function finalCritRate(panel) {
  return computePanelStages(panel, makeCtx()).finalBreakdown.finalPanel.critRate
}

const bakedFinal = finalCritRate(forCalculation)
const doubleCounted = finalCritRate(gamePanel())
check(
  '扣掉折算后局内暴击率比「二次转模」低 52.5',
  near(bakedFinal, doubleCounted - 52.5, 1e-4),
  `baked=${bakedFinal} double=${doubleCounted}`,
)
check(
  '核心被动的其他固定增益仍在（+40 暴击）',
  near(bakedFinal, 27.5 + 52.5 + 40, 1e-4),
  String(bakedFinal),
)

// ===================== 4. 词条边际收益：一条爆伤 ≈ 0.7 条暴击 =====================
// 词条分析把词条加在取到的（折算前）面板上，折算量保持导入时那份不变
const withCritDmgAffix = { ...forCalculation, critDmg: forCalculation.critDmg + 4.8 }
const gain = finalCritRate(withCritDmgAffix) - bakedFinal
check('一条爆伤（+4.8）带来 +1.68 暴击', near(gain, 1.68, 1e-4), String(gain))
check('1.68 = 0.7 × 一条暴击（2.4）', near(gain, 0.7 * 2.4, 1e-4))

// ===================== 5. 写入与老数据补算 =====================
const written = writePanelSource(undefined, 'imported', gamePanel(), {
  importedAt: 1,
  importedConvertBaked: baked,
})
check('写入时记录折算', near(written.importedConvertBaked?.critRate, 52.5))
const rewritten = writePanelSource(written, 'imported', gamePanel({ critRate: 90 }), { importedAt: 2 })
check('重导时清掉旧折算', rewritten.importedConvertBaked === undefined)

const legacy = {
  sunbringer: { ...createAgentPanelSources(), importedPanel: gamePanel(), active: 'imported' },
}
const backfilled = backfillImportedConvertBaked({
  slotPanels: legacy,
  teamSlots: TEAM_SLOTS,
  agents: [SUNBRINGER],
  wengines: [],
  driveDiscs: [],
})
check('老数据补算折算', near(backfilled.sunbringer.importedConvertBaked?.critRate, 52.5))
check('老数据取面板照样回到导入数字', near(
  finalCritRate(resolveActivePanel(backfilled.sunbringer)),
  bakedFinal,
  1e-4,
))

const alreadyDone = backfillImportedConvertBaked({
  slotPanels: { sunbringer: { ...legacy.sunbringer, importedConvertBaked: {} } },
  teamSlots: TEAM_SLOTS,
  agents: [SUNBRINGER],
  wengines: [],
  driveDiscs: [],
})
check('已有记录不再重算', Object.keys(alreadyDone.sunbringer.importedConvertBaked ?? {}).length === 0)

// ===================== 6. 其他角色不被误扣 =====================
const others = data.agents
  .filter((agent) => agent.id !== 'sunbringer' && agent.id !== 'claret')
  .slice(0, 20)
  .map((agent) => agent.id)
const wronglyBaked = []
for (const agentId of others) {
  const agent = buildAgent(agentId)
  const slot = {
    agentId,
    rank: 6,
    wengineId: 'none',
    wengineRefine: 1,
    twoPieceDriveDiscId: 'none',
    fourPieceDriveDiscId: 'none',
  }
  const ctx = {
    teamSlots: [slot],
    agents: [agent],
    wengines: [],
    driveDiscs: [],
    bangboo: EMPTY_BANGBOO_DOC,
    bangbooRefine: 1,
    mainSlotIndex: 0,
  }
  for (const entry of collectImportedConvertBaked(ctx, 0, gamePanel({ hp: 20000, atk: 3000, mastery: 500 }))) {
    wronglyBaked.push(`${agentId}:${entry.effectId}`)
  }
}
check('规则表外的转模不参与反算', wronglyBaked.length === 0, wronglyBaked.join(', '))

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
