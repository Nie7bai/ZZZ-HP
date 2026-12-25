<script setup lang="ts">
import { resourceRecoveryRows } from '@/utils/calculatorUi'
import { additionalPairs, discInputs } from '@/utils/driveDiscBuild'
import { AGENT_ELEMENTS, type AgentElement } from '@/constants/agentElements'
import { computed, watch } from 'vue'
import InfoTip from '@/components/common/InfoTip.vue'
import DiscSetText from './DiscSetText.vue'
import { commonDiscStat } from '@/components/calculator/discDisplay'
import type { AgentBuffDoc, CharacterAttrKey, DriveDiscBuffDoc, WengineBuffDoc } from '@/types/calculator'
import { CHARACTER_ATTR_OPTIONS } from '@/types/calculator'
import {
  createEmptyExternalPanelDraft,
  EXTERNAL_PANEL_INPUT_FIELDS,
  type AffixCounts,
  type AffixDriveDiscMainStats,
  type ExternalPanelDraft,
  type ExternalPanelInputKey,
  type PanelCalcMode,
  type PanelStats,
} from '@/types/calculatorPanel'
import {
  AFFIX_DRIVE_DISC_SLOT_1_HP,
  AFFIX_DRIVE_DISC_SLOT_2_ATK,
  DRIVE_DISC_SLOT_4_OPTIONS,
  DRIVE_DISC_SLOT_5_OPTIONS,
  DRIVE_DISC_SLOT_6_OPTIONS,
} from '@/utils/affixDriveDiscConfig'
import { hasCompleteAffixCounts, normalizeBlankAffixCounts } from '@/types/calculatorPanel'
import { AFFIX_COUNT_FIELDS, computeExternalPanelFromTeamSlot, hasAvailableWengine } from '@/utils/affixPanelCalc'
import { formatStat as formatValue } from '@/utils/teamPanelPreview'
import {
  CONVERT_SOURCE_ATTRS_OFF_PANEL,
  externalConvertFieldClass,
  type ConvertSourceMark,
  type PanelCalcContext,
} from '@/utils/panelBuffCalc'
import {
  EMPTY_BANGBOO_DOC,
  restoreAffixDerivedConvertForDisplay,
} from '@/utils/panelImportConvertBaked'
import {
  SKILL_TALENT_LEVEL_KEYS,
  SKILL_TALENT_LEVEL_LABELS,
  clampSkillTalentLevel,
  createDefaultSkillTalentLevels,
  skillTalentLevelBoundsForRank,
  type SkillTalentLevels,
} from '@/utils/skillTalentLevels'

const calcMode = defineModel<Extract<PanelCalcMode, 'panel' | 'affix'>>('calcMode', {
  default: 'panel',
})

const props = defineProps<{
  arcade?: boolean
  agents: AgentBuffDoc[]
  wengines: WengineBuffDoc[]
  driveDiscs: DriveDiscBuffDoc[]
  agentId: string
  /** 当前槽位影画，决定技能等级上下限 */
  agentRank?: number
  wengineId: string
  discBuild?: import('@/utils/driveDiscBuild').DiscBuild
  twoPieceId: string
  fourPieceId: string
  /** 当前槽位局内最终面板（只读预览；随局外草稿与增益实时更新） */
  finalPanel?: PanelStats | null
  /** 该角色作为转模来源时的属性标记（局外/局内） */
  convertSourceMarks?: ConvertSourceMark[]
  /**
   * 面板导入数字里**已经含着**的转模折算说明（游戏面板已把折算算进显示值）。
   * 只做提示：计算取数时会先扣掉这部分、再由转模效果加回。
   */
  bakedConvertNotes?: string[]
  /** 未选代理人时禁用录入 */
  disabled?: boolean
}>()

/**
 * 局外面板草稿：录入项允许**留空**（null = 用户还没填），不预填占位毕业面板。
 * 面板 Tab 用；词条 Tab 不看它。
 */
const externalPanel = defineModel<ExternalPanelDraft>('externalPanel', {
  default: () => createEmptyExternalPanelDraft(),
})
const affixCounts = defineModel<AffixCounts>('affixCounts', { required: true })
const affixDriveDiscMainStats = defineModel<AffixDriveDiscMainStats>('affixDriveDiscMainStats', {
  required: true,
})
const emit = defineEmits<{ 'update:discElement': [element: AgentElement | undefined] }>()
const skillTalentLevels = defineModel<SkillTalentLevels>('skillTalentLevels', {
  default: () => createDefaultSkillTalentLevels(),
})

// 下拉框只展示具体增伤，存档仍分开记录主属性 ID 和元素。
const slot5Options = DRIVE_DISC_SLOT_5_OPTIONS.flatMap<{ id: string; label: string }>(option =>
  option.id === 'dmgBonus'
    ? AGENT_ELEMENTS.map(element => ({ id: element, label: element + option.label }))
    : [option],
)
const slot5Main = computed<string>({
  get() {
    const stat = affixDriveDiscMainStats.value.slot5MainStat
    return stat === 'dmgBonus' ? props.discBuild?.element ?? '' : stat
  },
  set(value) {
    const element = AGENT_ELEMENTS.find(item => item === value)
    emit('update:discElement', element)
    affixDriveDiscMainStats.value.slot5MainStat = element
      ? 'dmgBonus'
      : DRIVE_DISC_SLOT_5_OPTIONS.find(item => item.id === value)?.id ?? ''
  },
})

const talentBounds = computed(() => skillTalentLevelBoundsForRank(props.agentRank))

watch(
  () => props.agentRank,
  (rank) => {
    // 影画变化：技能等级跟随新影画档位上限（语义见 dev-docs/skill-talent-level-rank-sync.md）
    skillTalentLevels.value = createDefaultSkillTalentLevels(rank)
  },
)

function onTalentLevelInput(key: (typeof SKILL_TALENT_LEVEL_KEYS)[number], raw: unknown) {
  skillTalentLevels.value = {
    ...skillTalentLevels.value,
    [key]: clampSkillTalentLevel(Number(raw), props.agentRank),
  }
}

const isAffixMode = computed(() => calcMode.value === 'affix')

const agent = computed(() => props.agents.find((item) => item.id === props.agentId))
const wengine = computed(() =>
  props.wengineId && props.wengineId !== 'none'
    ? props.wengines.find((item) => item.id === props.wengineId)
    : undefined,
)

const derivedExternal = computed(() => {
  if (!hasAvailableWengine(props.wengineId, props.wengines)) return null
  const counts = props.discBuild?.individual ? undefined : normalizeBlankAffixCounts(affixCounts.value)
  if (counts && !hasCompleteAffixCounts(counts)) return null
  return computeExternalPanelFromTeamSlot({
    slot: {
      agentId: props.agentId,
      wengineId: props.wengineId,
      discBuild: props.discBuild,
      twoPieceDriveDiscId: props.twoPieceId,
      fourPieceDriveDiscId: props.fourPieceId,
      affixCounts: counts,
      affixDriveDiscMainStats: props.discBuild?.individual ? discInputs(props.discBuild.pieces) : affixDriveDiscMainStats.value,
    },
    agents: props.agents,
    wengines: props.wengines,
    driveDiscs: props.driveDiscs,
  })
})

/** 词条导入展示折算用的最少上下文：只读自身效果，不参与结算 */
const displayConvertContext = computed<PanelCalcContext>(() => ({
  teamSlots: [{
    agentId: props.agentId,
    rank: props.agentRank ?? 0,
    wengineId: props.wengineId,
    wengineRefine: 1,
    twoPieceDriveDiscId: props.twoPieceId,
    fourPieceDriveDiscId: props.fourPieceId,
  }],
  agents: props.agents,
  wengines: props.wengines,
  driveDiscs: props.driveDiscs,
  bangboo: EMPTY_BANGBOO_DOC,
  bangbooRefine: 1,
  mainSlotIndex: 0,
}))

/**
 * 词条导入表单展示的局外面板：与游戏角色面板一致（含爆伤转模折算）。
 * 计算基准仍是 `derivedExternal`（折算前），这里只改展示。
 */
const displayDerivedExternal = computed(() => {
  const derived = derivedExternal.value
  if (!derived || !isAffixMode.value || !props.agentId) return derived
  return restoreAffixDerivedConvertForDisplay(
    derived,
    displayConvertContext.value,
    0,
    { skillTalentLevels: skillTalentLevels.value },
  )
})

/** 锋御的初始锐爆伤害只读展示：旧面板没存值时回落到角色基础值。 */
const externalSharpenDisplay = computed<number | null>(() => {
  if (agent.value?.profession !== '锋御') return null
  if (isAffixMode.value) {
    return displayDerivedExternal.value?.sharpenCritDmgBonus ?? agent.value.basePanel.sharpenCritDmgBonus
  }
  const value = externalPanel.value.sharpenCritDmgBonus
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : agent.value.basePanel.sharpenCritDmgBonus
})

/** 录入项留空（清空输入框）= null，不是 0 —— 「没填」和「填了 0」是两回事 */
function onExternalPanelInput(key: ExternalPanelInputKey, raw: string) {
  externalPanel.value[key] = raw === '' ? null : Number(raw)
}

const driveDiscSummary = computed(() => {
  const four = props.driveDiscs.find((d) => d.id === props.fourPieceId)?.name
  const two = props.driveDiscs.find((d) => d.id === props.twoPieceId)?.name
  const parts: string[] = []
  if (four) parts.push(`4件：${four}`)
  if (two && two !== four) parts.push(`2件：${two}`)
  for (const id of additionalPairs(props.discBuild)) {
    const disc = props.driveDiscs.find(d => d.id === id)
    if (disc) parts.push('2件：' + disc.name)
  }
  return parts.length ? parts.join(' · ') : '未选择套装，4～6 号位主属性可留空'
})

const convertAttrs = computed(() => {
  const marks = props.convertSourceMarks ?? []
  return {
    external: new Set(marks.filter((m) => m.panelSource === 'external').map((m) => m.attr)),
    final: new Set(marks.filter((m) => m.panelSource === 'final').map((m) => m.attr)),
  }
})

const offPanelConvertHints = computed(() =>
  (props.convertSourceMarks ?? [])
    .filter((item) => CONVERT_SOURCE_ATTRS_OFF_PANEL.includes(item.attr))
    .map((item) => {
      const source = item.panelSource === 'final' ? '局内' : '局外'
      const label = CHARACTER_ATTR_OPTIONS.find((opt) => opt.id === item.attr)?.label ?? item.attr
      return `${source}·${label}`
    }),
)

function fieldConvertClass(key: string, panel: 'external' | 'final') {
  if (panel === 'final') {
    return { 'is-convert-source': convertAttrs.value.final.has(key as CharacterAttrKey) }
  }
  return externalConvertFieldClass({ key, id: key }, convertAttrs.value)
}

/** 录入项清单来自类型层的单一事实来源（表单渲染与「填没填完」判定共用一份） */
const EXTERNAL_FIELDS = EXTERNAL_PANEL_INPUT_FIELDS

/** 4/5/6 主属性的「空」选项：可以什么都不选（按不提供该主属性计），默认就是空 */
const MAIN_STAT_EMPTY_LABEL = '未选择（空）'

const FINAL_FIELDS: { key: keyof PanelStats; label: string }[] = [
  { key: 'hp', label: '生命值' },
  { key: 'atk', label: '攻击力' },
  { key: 'def', label: '防御力' },
  { key: 'critRate', label: '暴击率%' },
  { key: 'critDmg', label: '爆伤%' },
  { key: 'sharpenCritDmgBonus', label: '锐爆伤害%' },
  { key: 'dmgBonus', label: '增伤%' },
  { key: 'penRate', label: '穿透率%' },
  { key: 'pen', label: '穿透值' },
  { key: 'reduceDefense', label: '无视防御/减防%' },
  { key: 'mastery', label: '精通' },
  { key: 'anomalyControl', label: '异常掌控' },
  { key: 'energyRegen', label: 'SP 能量回复效率%' },
  { key: 'impact', label: '冲击力' },
  { key: 'attributeAnomalyCritRate', label: '属性异常暴击%' },
  { key: 'attributeAnomalyCritDmg', label: '属性异常爆伤%' },
  { key: 'attributeAnomalyDmgBonus', label: '属性异常增伤%' },
  { key: 'anomalyReleaseCritRate', label: '异放暴击%' },
  { key: 'anomalyReleaseCritDmg', label: '异放爆伤%' },
  { key: 'anomalyReleaseDmgBonus', label: '异放增伤%' },
  { key: 'disorderDmgBonus', label: '紊乱增伤%' },
  { key: 'turbulenceDmgBonus', label: '乱流增伤%' },
]

const visibleFinalFields = computed(() => {
  if (agent.value?.profession === '锋御') return FINAL_FIELDS
  return FINAL_FIELDS.filter((field) => field.key !== 'sharpenCritDmgBonus')
})

</script>

<template>
  <div class="slot-panel-entry" :class="{ 'is-disabled': disabled }">
    <div class="entry-mode-row">
      <span class="entry-mode-label">
        录入方式
        <InfoTip v-if="arcade" label="录入方式说明" title="录入方式">
          <dl class="arc-tip-guide">
            <dt>面板导入</dt><dd>填写局外面板，或用截图识别填入。</dd>
            <dt>词条导入</dt><dd>选择汇总词条可直接填写条数。逐盘录入时查看已选盘和词条汇总，点「调整驱动盘」换盘或试算。</dd>
            <dt>逐盘与汇总</dt><dd>只保存当前方式，另一种方式的草稿会清空。</dd>
            <dt>保存范围</dt><dd>只保存当前方式的草稿。已有的另一份面板仍保留，可在「面板来源」切换。</dd>
          </dl>
        </InfoTip>
        <InfoTip v-else
          label="录入方式说明"
          text="导入方式 2 者取其一，以最后一次点击「确认导入」时的选择作为基准的局外面板。"
        />
      </span>
      <button
        type="button"
        class="entry-mode-tab"
        :class="{ active: calcMode === 'panel' }"
        :disabled="disabled"
        @click="calcMode = 'panel'"
      >
        面板导入
      </button>
      <button
        type="button"
        class="entry-mode-tab"
        :class="{ active: calcMode === 'affix' }"
        :disabled="disabled"
        @click="calcMode = 'affix'"
      >
        词条导入
      </button>

    </div>

    <p v-if="disabled" class="disabled-hint">请先在「角色」Tab 选择代理人后再录入面板。</p>

    <section class="panel-block">
      <header class="panel-block-header">
        <h3>技能等级</h3>
      </header>
      <div class="grid five">
        <label v-for="key in SKILL_TALENT_LEVEL_KEYS" :key="key" class="field">
          <span>{{ SKILL_TALENT_LEVEL_LABELS[key] }}</span>
          <input
            :value="skillTalentLevels[key]"
            type="number"
            :min="talentBounds.min"
            :max="talentBounds.max"
            step="1"
            :disabled="disabled"
            @change="onTalentLevelInput(key, ($event.target as HTMLInputElement).value)"
          />
        </label>
      </div>
    </section>

    <slot v-if="isAffixMode" />
    <section v-if="!discBuild?.individual" class="panel-block">
      <header class="panel-block-header">
        <h3>驱动盘主属性</h3>
        <p>
          <DiscSetText v-if="arcade" :sets="driveDiscs" :text="driveDiscSummary" />
          <template v-else>{{ driveDiscSummary }}</template>
          · 1 号盘固定生命 {{ AFFIX_DRIVE_DISC_SLOT_1_HP }}，2 号盘固定攻击
          {{ AFFIX_DRIVE_DISC_SLOT_2_ATK }}
          <template v-if="!isAffixMode">
            · 面板导入也可填写；不参与局外数字计算，写入后供词条分析（上限 / 组合试算）使用，可留空
          </template>
        </p>
      </header>
      <div class="grid four">
        <label class="field">
          <span>4 号盘主属性</span>
          <select v-model="affixDriveDiscMainStats.slot4MainStat" :disabled="disabled">
            <option value="">{{ MAIN_STAT_EMPTY_LABEL }}</option>
            <option v-for="option in DRIVE_DISC_SLOT_4_OPTIONS" :key="option.id" :value="option.id">
              {{ option.label }}
            </option>
          </select>
        </label>
        <label class="field">
          <span>5 号盘主属性</span>
          <select v-model="slot5Main" :disabled="disabled">
            <option value="">{{ MAIN_STAT_EMPTY_LABEL }}</option>
            <option v-for="option in slot5Options" :key="option.id" :value="option.id">
              {{ option.label }}
            </option>
          </select>
        </label>
        <label class="field">
          <span>6 号盘主属性</span>
          <select v-model="affixDriveDiscMainStats.slot6MainStat" :disabled="disabled">
            <option value="">{{ MAIN_STAT_EMPTY_LABEL }}</option>
            <option v-for="option in DRIVE_DISC_SLOT_6_OPTIONS" :key="option.id" :value="option.id">
              {{ option.label }}
            </option>
          </select>
        </label>
      </div>
    </section>

    <section v-if="isAffixMode && !discBuild?.individual" class="panel-block">
      <header class="panel-block-header">
        <h3>
          词条数
          <InfoTip v-if="arcade" label="词条数说明" title="词条数">
            <dl class="arc-tip-guide">
              <dt>填写</dt><dd>填副词条的条数，每条按输入框下方的数值折算。</dd>
              <dt>底色</dt><dd>底色稍深的是当前职业常用的副词条，仅供参考。</dd>
              <dt>预览</dt><dd>局外面板包含角色基础面板、音擎和驱动盘属性。</dd>
            </dl>
          </InfoTip>
          <InfoTip v-else
            label="词条数说明"
            text="基于角色基础面板、音擎与驱动盘属性推导局外；每条副词条按固定数值折算。"
          />
        </h3>
      </header>
      <p v-if="!agent" class="hint">请先在「角色」Tab 选择代理人。</p>
      <div class="grid four">
        <label v-for="field in AFFIX_COUNT_FIELDS" :key="field.key" class="field"
          :class="{ 'common-stat': arcade && commonDiscStat(agent?.profession, field.key) }">
          <span>{{ field.label }}（{{ field.unitLabel }}）</span>
          <input
            v-model.lazy.number="affixCounts[field.key]"
            type="number"
            min="0"
            step="1"
            :disabled="disabled"
          />
          <span class="field-hint">每条 +{{ field.perCount }}</span>
        </label>
      </div>
      <p v-if="agent" class="hint">
        基础来源：{{ agent.name }}（生命 {{ agent.basePanel.hp }} / 攻击 {{ agent.basePanel.atk }}）
        <template v-if="wengine"> · {{ wengine.name }}（音擎攻击 {{ wengine.baseAtk }}） </template>
      </p>
    </section>

    <section class="panel-block">
      <header class="panel-block-header">
        <h3>局外面板（初始）</h3>
        <p>
          {{
            isAffixMode
              ? '由词条数、驱动盘与角色/音擎基础属性自动计算，只读预览。'
              : '填写局外面板。冲击力、异常掌控和能量回复留空时显示未知，依赖该值的自动转模不生效。其余未填项沿用初始面板。'
          }}
          <template v-if="convertAttrs.external.size"> 实线绿框为局外转模来源。</template>
          <template v-if="convertAttrs.final.size"> 虚线绿框为局内转模对应的局外属性。</template>
        </p>
        <p v-if="offPanelConvertHints.length" class="convert-source-hint">
          下列转模来源未在本表展示：{{ offPanelConvertHints.join('、') }}
        </p>
        <p
          v-for="note in bakedConvertNotes ?? []"
          :key="note"
          class="convert-baked-hint"
        >
          {{ note }}
        </p>
      </header>
      <div class="grid four">
        <label
          v-for="field in EXTERNAL_FIELDS"
          :key="field.key"
          class="field"
          :class="fieldConvertClass(field.key, 'external')"
        >
          <span>
            {{ field.label }}<em v-if="field.hint" class="field-example">{{ field.hint }}</em>
          </span>
          <input
            v-if="!isAffixMode"
            :value="externalPanel[field.key]"
            type="number"
            step="any"
            :disabled="disabled"
            @input="onExternalPanelInput(field.key, ($event.target as HTMLInputElement).value)"
          />
          <input
            v-else
            :value="displayDerivedExternal ? formatValue(field.key, displayDerivedExternal[field.key]) : '—'"
            type="text"
            readonly
            :disabled="disabled"
          />
        </label>
        <label v-if="externalSharpenDisplay != null" class="field">
          <span>锐爆伤害%</span>
          <input :value="formatValue('sharpenCritDmgBonus', externalSharpenDisplay)" type="text" readonly :disabled="disabled" />
        </label>
        <label v-for="row in resourceRecoveryRows(agent?.basePanel)" :key="row.key" class="field">
          <span>{{ row.label }}</span>
          <input type="text" :value="row.value" readonly />
        </label>
      </div>
    </section>

    <section class="panel-block panel-block--final">
      <header class="panel-block-header">
        <h3>局内面板（最终）</h3>
        <p>
          叠加自身/队友/音擎/邦布/驱动盘/额外 Buff 后的战斗面板，只读；随局外草稿与增益勾选实时更新。
          <template v-if="convertAttrs.final.size"> 实线绿框为局内转模来源。</template>
        </p>
      </header>
      <p v-if="!finalPanel" class="hint">暂无局内结果，录入局外或确认增益后可在此查看。</p>
      <div v-else class="grid four">
        <label
          v-for="field in visibleFinalFields"
          :key="field.key"
          class="field"
          :class="fieldConvertClass(field.key, 'final')"
        >
          <span>{{ field.label }}</span>
          <input :value="formatValue(field.key, finalPanel[field.key])" type="text" readonly />
        </label>
        <label v-for="row in resourceRecoveryRows(agent?.basePanel)" :key="row.key" class="field">
          <span>{{ row.label }}</span>
          <input type="text" :value="row.value" readonly />
        </label>
      </div>
    </section>
  </div>
</template>

<style scoped>
.slot-panel-entry {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.slot-panel-entry.is-disabled {
  opacity: 0.55;
}

.disabled-hint {
  margin: 0;
  padding: 0.55rem 0.7rem;
  border-radius: 8px;
  border: 1px dashed #3a4250;
  background: #14181f;
  color: #9aa3b0;
  font-size: 0.78rem;
}

/*
 * 「录入方式」按钮（.entry-mode-*）的样式已提为**全站唯一来源**：
 * `src/assets/entryModeTabs.css`（弹窗 Teleport 到 body，scoped 样式跨不过去；
 * 白天主题也在那份里用 :where([data-theme='light']) 覆盖）。这里不要再写一份。
 */

.panel-block {
  border: 1px solid #2d323a;
  border-radius: 12px;
  padding: 0.75rem;
  background: #10141a;
  min-width: 0;
}

.panel-block--final {
  border-color: #3a4a31;
  background: linear-gradient(180deg, #121712 0%, #0f1410 100%);
}

.panel-block-header h3 {
  margin: 0;
  font-size: 0.9rem;
  color: #e8ebf0;
}

.panel-block-header p,
.hint,
.field-hint,
.convert-source-hint,
.convert-baked-hint {
  margin: 0.25rem 0 0.55rem;
  font-size: 0.74rem;
  color: #8f96a3;
  line-height: 1.4;
}

.convert-source-hint {
  color: #b7c98a;
}

.convert-baked-hint {
  color: #ffd479;
}

/* 录入项后面的填写示例：与灰色 label 区分开的强调色（白天主题另有一档） */
.field-example {
  margin-left: 0.25rem;
  font-style: normal;
  font-size: 0.72rem;
  font-weight: 600;
  color: #ffd479;
}

.grid.four {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0.55rem 0.65rem;
}

.grid.five {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 0.55rem 0.65rem;
}

@media (max-width: 720px) {
  .grid.five {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.field {
  display: flex;
  flex-direction: column;
  gap: 0.28rem;
  font-size: 0.8rem;
  color: #9aa3b0;
  min-width: 0;
}

.field > input,
.field > select {
  border: 1px solid #333841;
  border-radius: 8px;
  background: #0f1217;
  color: #e8eaed;
  padding: 0.45rem 0.55rem;
  font: inherit;
  width: 100%;
  box-sizing: border-box;
}

.field.is-convert-source,
.field.is-convert-source-via-final {
  padding: 0.3rem 0.34rem 0.36rem;
  border-radius: 10px;
  background: rgba(136, 171, 78, 0.18);
}

.field.is-convert-source {
  border: 1px solid #4a6a38;
}

.field.is-convert-source-via-final {
  border: 1px dashed #6a9450;
  background: rgba(136, 171, 78, 0.1);
}

.field.is-convert-source > span,
.field.is-convert-source-via-final > span {
  color: #d6e8b5;
}

.field.is-convert-source > input,
.field.is-convert-source > input:read-only,
.field.is-convert-source-via-final > input,
.field.is-convert-source-via-final > input:read-only {
  border-color: #6a9450;
  background: rgba(136, 171, 78, 0.16);
  opacity: 1;
}

.field.is-convert-source-via-final > input,
.field.is-convert-source-via-final > input:read-only {
  border-style: dashed;
  background: rgba(136, 171, 78, 0.08);
}
</style>
