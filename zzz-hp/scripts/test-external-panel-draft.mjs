/**
 * 面板导入草稿「空就是空」契约测试。
 *
 * 回归（2026-09-12）：面板草稿曾初始化为占位毕业面板（攻击 4008 / 生命 9873），于是
 * **没导入过的角色**打开弹窗看到一组像配置的假数字；用户只改一两项再确定导入，
 * 剩下的假数字就被当成他填的写进记录。所有者口径：没填就是没填，工具不得替他补。
 *
 * 运行：npx vite-node scripts/test-external-panel-draft.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { disposeStatsDomHarness, mountCalculatorComponent } from './_skillFlowStatsDomHarness.mjs'
import { testAgent } from './_effectPipelineHarness.mjs'
import { createDefaultSkillTalentLevels } from '../src/utils/skillTalentLevels.ts'
import {
  createEmptyAffixCounts,
  createEmptyAffixDriveDiscMainStats,
  createEmptyExternalPanelDraft,
  EXTERNAL_PANEL_INPUT_FIELDS,
  missingExternalPanelInputs,
  resolveExternalPanelDraft,
} from '../src/types/calculatorPanel.ts'

let failed = 0
let passed = 0

function check(name, ok, detail = '') {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

console.log('面板导入草稿：')

const empty = createEmptyExternalPanelDraft()

/** 必填项 = 参与「填没填完」判定的那些（可选字段如冲击力不算） */
const REQUIRED_INPUT_FIELDS = EXTERNAL_PANEL_INPUT_FIELDS.filter((field) => !field.optional)
const OPTIONAL_INPUT_FIELDS = EXTERNAL_PANEL_INPUT_FIELDS.filter((field) => field.optional)

check(
  '空白草稿：录入项全是 null（不是 0，更不是占位面板）',
  EXTERNAL_PANEL_INPUT_FIELDS.every((field) => empty[field.key] === null),
  `录入项 ${EXTERNAL_PANEL_INPUT_FIELDS.length} 项（必填 ${REQUIRED_INPUT_FIELDS.length} + 可选 ${OPTIONAL_INPUT_FIELDS.length}）`,
)

check(
  '可选录入项（冲击力）不参与「填没填完」判定',
  OPTIONAL_INPUT_FIELDS.some((field) => field.key === 'impact') &&
    missingExternalPanelInputs(empty).length === REQUIRED_INPUT_FIELDS.length &&
    !missingExternalPanelInputs(empty).some((item) => item.key === 'impact'),
  `未填项 ${missingExternalPanelInputs(empty).length} 项`,
)
check(
  '空白草稿 → 不能进计算（resolve 返回 null）',
  resolveExternalPanelDraft(empty) === null,
)

const oneMissing = { ...empty, atk: 2000 }
const missingAfterAtk = missingExternalPanelInputs(oneMissing)
check(
  '缺项 → 也不能进计算，且点名缺的是哪一项',
  resolveExternalPanelDraft(oneMissing) === null &&
    missingAfterAtk.some((item) => item.label === '生命值') &&
    !missingAfterAtk.some((item) => item.label === '攻击力'),
)

const full = { ...empty }
for (const field of EXTERNAL_PANEL_INPUT_FIELDS) full[field.key] = 0
check(
  '填 0 也算填了（「没填」和「填了 0」是两回事）',
  resolveExternalPanelDraft(full) !== null &&
    missingExternalPanelInputs(full).length === 0,
)

// 可选字段留空（null）→ 落库补 0，不能把 null 带进 PanelStats（后续加法会变 NaN）
const withoutOptional = { ...full }
for (const field of OPTIONAL_INPUT_FIELDS) withoutOptional[field.key] = null
const resolvedWithoutOptional = resolveExternalPanelDraft(withoutOptional)
check(
  '可选字段留空 → 保留未知',
  resolvedWithoutOptional !== null && resolvedWithoutOptional.impact === null,
  `impact = ${resolvedWithoutOptional?.impact}`,
)
check(
  '可选字段不填也照样能进计算（不阻塞导入）',
  resolvedWithoutOptional !== null,
)

full.hp = 8000
full.atk = 3000
full.critRate = 60
const resolved = resolveExternalPanelDraft(full)
check(
  '填齐 → 原样进计算，不被默认值改写',
  resolved !== null &&
    resolved.hp === 8000 &&
    resolved.atk === 3000 &&
    resolved.critRate === 60,
)

// 源码契约：弹窗草稿不得再用占位毕业面板初始化（注释里提到不算调用）
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const pickerPath = path.resolve('src/components/calculator/UnifiedPresetPicker.vue')
const pickerSource = fs.readFileSync(pickerPath, 'utf8')
const pickerCode = stripComments(pickerSource)
check(
  '弹窗草稿用 createEmptyExternalPanelDraft 初始化',
  /reactive<ExternalPanelDraft>\(createEmptyExternalPanelDraft\(\)\)/.test(pickerCode),
)
check(
  '弹窗里不再拿占位毕业面板当草稿起点',
  !/createDefaultExternalPanel/.test(pickerCode),
)
check(
  '写盘前挡一层：没填齐就提示、不落盘',
  /missingExternalPanelInputs\(draftExternalPanel\)/.test(pickerCode) &&
    /面板还缺/.test(pickerCode),
)

// 源码契约：录入项清单单一事实来源（表单渲染与「填没填完」判定共用一份）
const formSource = fs.readFileSync(
  path.resolve('src/components/calculator/SlotPanelEntryForm.vue'),
  'utf8',
)
check(
  '录入表单的字段清单来自 EXTERNAL_PANEL_INPUT_FIELDS',
  /const EXTERNAL_FIELDS = EXTERNAL_PANEL_INPUT_FIELDS/.test(formSource),
)
check(
  '清空输入框 = null（不是 0）',
  /raw === '' \? null : Number\(raw\)/.test(formSource),
)

// ── 2026-10-08 口径：面板导入未填项回落角色初始面板（resolveExternalPanelDraft 第二参）──
console.log('\n面板导入未填项回落角色初始面板：')

/** 角色初始面板（AgentBuffDoc.basePanel 形状的最小样本） */
const agentBase = {
  hp: 7500,
  atk: 320,
  def: 600,
  critRate: 5,
  critDmg: 50,
  dmgBonus: 0,
  penRate: 0,
  pen: 0,
  mastery: 92,
  anomalyControl: 90,
  energyRegen: 0,
}

const fromBase = resolveExternalPanelDraft({ ...empty, atk: 2100 }, agentBase)
check(
  '未填项回落初始面板、已填项原样保留',
  fromBase !== null &&
    fromBase.hp === 7500 &&
    fromBase.atk === 2100 &&
    fromBase.critRate === 5 &&
    fromBase.mastery === 92,
  fromBase ? `hp=${fromBase.hp} atk=${fromBase.atk} mastery=${fromBase.mastery}` : 'null',
)
check(
  '初始面板没有的键（减防）落 0',
  fromBase !== null && fromBase.reduceDefense === 0,
)
check('可选键冲击力保留未知', fromBase !== null && fromBase.impact === null)

const zeroStillZero = resolveExternalPanelDraft({ ...empty, hp: 0 }, agentBase)
check(
  '显式填 0 不被初始面板覆盖（「没填」和「填了 0」仍是两回事）',
  zeroStillZero !== null && zeroStillZero.hp === 0 && zeroStillZero.atk === agentBase.atk,
)

const allFromBase = resolveExternalPanelDraft(empty, agentBase)
check(
  '全部未填时三项来源属性不套用初始值',
  allFromBase !== null &&
    allFromBase.hp === agentBase.hp &&
    allFromBase.atk === agentBase.atk &&
    allFromBase.def === agentBase.def &&
    allFromBase.anomalyControl === null && allFromBase.impact === null && allFromBase.energyRegen === null,
)

check(
  '不带 fallback 保持旧行为（缺项 → null）',
  resolveExternalPanelDraft(empty) === null && resolveExternalPanelDraft(oneMissing) === null,
)
check('不带 fallback、填齐 → 照常解析', resolveExternalPanelDraft(full) !== null)

// 两类输入都要等 change 才写模型，输入期间先通知父层丢弃迟到的识别结果。
let edits = 0
let form
try {
  form = await mountCalculatorComponent('SlotPanelEntryForm', {
    agents: [testAgent('A')], wengines: [], driveDiscs: [],
    agentId: 'A', agentRank: 3, wengineId: 'none', twoPieceId: 'none', fourPieceId: 'none',
    calcMode: 'affix',
    affixCounts: createEmptyAffixCounts(),
    affixDriveDiscMainStats: createEmptyAffixDriveDiscMainStats(),
    skillTalentLevels: createDefaultSkillTalentLevels(3),
    onPendingInput: () => { edits++ },
  })
  const count = form.one('.field-hint').parentElement.querySelector('input')
  count.value = '8'
  count.dispatchEvent(new window.Event('input', { bubbles: true }))
  check('词条还未失焦就通知识别失效，模型仍未提交', edits === 1 &&
    Object.values(form.state.affixCounts).every(value => value === 0))
  const talent = form.one('.grid.five input')
  talent.value = '9'
  talent.dispatchEvent(new window.Event('input', { bubbles: true }))
  check('技能等级还未失焦就通知识别失效', edits === 2)
} finally {
  form?.unmount()
  await disposeStatsDomHarness()
}

console.log(`\n结果：${passed} PASS / ${failed} FAIL`)
if (failed > 0) process.exitCode = 1
