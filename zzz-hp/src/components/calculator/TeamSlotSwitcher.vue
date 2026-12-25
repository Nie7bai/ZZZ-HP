<script setup lang="ts">
import { resourceRecoveryRows } from '@/utils/calculatorUi'
import { additionalPairs } from '@/utils/driveDiscBuild'
import { computed, onUnmounted, ref } from 'vue'
import CalculatorAvatar from '@/components/calculator/CalculatorAvatar.vue'
import DiscSetText from './DiscSetText.vue'
import type { TeamSlot } from '@/components/calculator/DamageCalcPage.vue'
import type { AgentBuffDoc, DriveDiscBuffDoc, WengineBuffDoc } from '@/types/calculator'
import type { AgentPanelSourceKind } from '@/types/damageCalcHistory'
import type { PanelStats } from '@/types/calculatorPanel'
import { isWengineProfessionMatch } from '@/utils/calculatorUi'
import { AGENT_PANEL_SOURCE_LABELS, AGENT_PANEL_SOURCE_ORDER } from '@/utils/agentPanelSources'
import { teamSlotDisplayLabel } from '@/utils/teamSlotLabel'
import { FINAL_PREVIEW_FIELDS, externalPreviewFields, formatStat } from '@/utils/teamPanelPreview'

export type SlotPanelPreview = {
  external: PanelStats
  final?: PanelStats | null
}

const props = defineProps<{
  arcade?: boolean
  teamSlots: TeamSlot[]
  agents: AgentBuffDoc[]
  wengines: WengineBuffDoc[]
  driveDiscs: DriveDiscBuffDoc[]
  activeIndex: number
  panelPreviews?: Array<SlotPanelPreview | PanelStats | null | undefined>
  /** 各槽位**当前生效**的面板来源（面板导入 / 词条导入）；没数据时为 null */
  panelSourceKinds?: Array<AgentPanelSourceKind | null | undefined>
  /** 含局外/局内转模效果的槽位索引 */
  convertSlotIndexes?: Set<number> | number[]
}>()

const emit = defineEmits<{
  select: [index: number]
  import: [index: number]
  clear: [index: number]
}>()

const hoverIndex = ref<number | null>(null)
let hoverHideTimer: ReturnType<typeof setTimeout> | null = null

function clearHoverHideTimer() {
  if (hoverHideTimer == null) return
  clearTimeout(hoverHideTimer)
  hoverHideTimer = null
}

function showHover(index: number) {
  clearHoverHideTimer()
  hoverIndex.value = index
}

function scheduleHideHover() {
  clearHoverHideTimer()
  hoverHideTimer = setTimeout(() => {
    hoverIndex.value = null
    hoverHideTimer = null
  }, 220)
}

function openAvatarImport(index: number) {
  clearHoverHideTimer()
  hoverIndex.value = null
  emit('import', index)
}

onUnmounted(() => {
  clearHoverHideTimer()
})

function isConvertSlot(index: number) {
  if (!props.convertSlotIndexes) return false
  if (props.convertSlotIndexes instanceof Set) return props.convertSlotIndexes.has(index)
  return props.convertSlotIndexes.includes(index)
}

function label(slot: TeamSlot, index: number) {
  return teamSlotDisplayLabel(slot, index, props.agents)
}

function agentOf(slot: TeamSlot) {
  if (!slot.agentId) return undefined
  return props.agents.find((item) => item.id === slot.agentId)
}

function wengineOf(slot: TeamSlot) {
  if (!slot.wengineId || slot.wengineId === 'none') return undefined
  return props.wengines.find((item) => item.id === slot.wengineId)
}

function discOf(id: string) {
  if (!id || id === 'none') return undefined
  return props.driveDiscs.find((item) => item.id === id)
}

function normalizePreview(index: number): SlotPanelPreview | null {
  const raw = props.panelPreviews?.[index]
  if (!raw) return null
  if ('external' in raw && raw.external) {
    return { external: raw.external, final: raw.final ?? null }
  }
  return { external: raw as PanelStats, final: null }
}

/** 该槽当前生效的面板来源；两份都没数据时为 null（卡片不标来源） */
function panelSourceKindOf(index: number): AgentPanelSourceKind | null {
  return props.panelSourceKinds?.[index] ?? null
}

/**
 * 卡面标签的文字：该槽位**当前生效**那份面板的名字；没导入过 → 空串（卡面整块不渲染）。
 *
 * 只读，且**故意不提供切换**（用户 2026-09-17 口径：卡片上那个点击只负责"选谁在编辑"，
 * 不该有改配置的能力 —— 切换激活份是改计算取数来源，去下方「局外面板」块走
 * `update:active-panel-source`）。口径与悬停卡右上那两个胶囊一致：只回答"现在算的是哪一份"。
 */
function panelSourceLabelOf(index: number): string {
  const kind = panelSourceKindOf(index)
  return kind ? AGENT_PANEL_SOURCE_LABELS[kind] : ''
}

/** 胶囊 tooltip：说清「标的是生效那份」以及去哪切换 */
function panelSourceTitle(kind: AgentPanelSourceKind, index: number) {
  const current = panelSourceKindOf(index)
  return kind === current
    ? `当前生效：${AGENT_PANEL_SOURCE_LABELS[kind]}（卡片的局外/局内都取自这份）`
    : `未生效：${AGENT_PANEL_SOURCE_LABELS[kind]}；在${props.arcade ? '编辑角色' : '导入弹窗'}的「面板来源」里切换`
}

/**
 * 悬停卡顶部的角色身份三行（2026-10-01 用户口径，显示在「局外面板」之前）：
 * 名字 · 属性 · 职业 / 影 · 音擎 / 驱动盘。按槽位取数（卡片是逐槽悬停的），
 * 与编辑区那套 activeSlot 版摘要同口径。
 */
function identityLinesOf(index: number): string[] {
  const slot = props.teamSlots[index]
  if (!slot?.agentId) return []
  const agent = agentOf(slot)
  if (!agent) return []
  const lines: string[] = []
  lines.push([agent.name, agent.element, agent.profession].filter(Boolean).join(' · '))
  const wengine = wengineOf(slot)
  const wengineParts = [`${slot.rank}影`]
  if (wengine) {
    wengineParts.push(
      isWengineProfessionMatch(agent.profession, wengine.profession)
        ? `${wengine.name} · 精${slot.wengineRefine}`
        : `${wengine.name} · 异职`,
    )
  } else {
    wengineParts.push('未佩戴音擎')
  }
  lines.push(wengineParts.join(' · '))
  const discParts: string[] = []
  const four = discOf(slot.fourPieceDriveDiscId)
  const two = discOf(slot.twoPieceDriveDiscId)
  if (four?.name) discParts.push(`4件套 ${four.name}`)
  for (const id of additionalPairs(slot.discBuild)) {
    const extra = discOf(id)
    if (extra) discParts.push('2件套 ' + extra.name)
  }
  if (two?.name) discParts.push(`2件套 ${two.name}`)
  const pieces = slot.discBuild?.pieces.length ?? 0
  lines.push(discParts.length ? discParts.join(' · ') : pieces ? '散搭 ' + pieces + ' 件' : '未选驱动盘')
  return lines
}

function finalPreviewFieldsFor(index: number) {
  const agent = agentOf(props.teamSlots[index]!)
  if (agent?.profession === '锋御') return FINAL_PREVIEW_FIELDS
  return FINAL_PREVIEW_FIELDS.filter((field) => field.key !== 'sharpenCritDmgBonus')
}

function externalPreviewFieldsFor(index: number) {
  const slot = props.teamSlots[index]
  const agent = slot ? agentOf(slot) : undefined
  return externalPreviewFields(agent?.profession)
}

const activeSlot = computed(() => props.teamSlots[props.activeIndex])
const activeAgent = computed(() => (activeSlot.value ? agentOf(activeSlot.value) : undefined))
const actionLabel = computed(() => props.arcade ? (activeAgent.value ? '编辑' : '添加') : '导入')
const activeWengine = computed(() => (activeSlot.value ? wengineOf(activeSlot.value) : undefined))
const activeFourPiece = computed(() =>
  activeSlot.value ? discOf(activeSlot.value.fourPieceDriveDiscId) : undefined,
)
const activeTwoPiece = computed(() =>
  activeSlot.value ? discOf(activeSlot.value.twoPieceDriveDiscId) : undefined,
)

const wengineProfessionMatch = computed(() => {
  if (!activeAgent.value || !activeWengine.value) return true
  return isWengineProfessionMatch(activeAgent.value.profession, activeWengine.value.profession)
})

function updateRank(value: number) {
  const slot = activeSlot.value
  if (!slot) return
  slot.rank = value
}

function updateRefine(value: number) {
  const slot = activeSlot.value
  if (!slot || !activeWengine.value || !wengineProfessionMatch.value) return
  slot.wengineRefine = value
}

const identityMetaLine = computed(() => {
  const agent = activeAgent.value
  if (!agent) return ''
  return [agent.element, agent.profession].filter(Boolean).join(' · ')
})

/**
 * 详情条那一行里的「小卡片」：音擎 / 4件套 / 2件套。
 * 影画与精炼不再重复成文字 —— 右边滑杆已经把数值和档位摆在那里了。
 */
interface IdentityChip {
  key: string
  /** 卡面标签（音擎 / 4件套 / 2件套） */
  tag: string
  /** 卡面正文 */
  text: string
  /** 悬停说明 */
  hint: string
  kind: 'wengine' | 'disc'
  /** 缺件 / 异职：淡红提示 */
  warn?: boolean
}

const identityChips = computed<IdentityChip[]>(() => {
  const slot = activeSlot.value
  const agent = activeAgent.value
  if (!slot || !agent) return []
  const chips: IdentityChip[] = []
  const wengine = activeWengine.value
  if (wengine) {
    if (wengineProfessionMatch.value) {
      chips.push({
        key: 'wengine',
        tag: '音擎',
        text: `${wengine.name} · 精${slot.wengineRefine}`,
        hint: `音擎：${wengine.name}（精炼 ${slot.wengineRefine}）`,
        kind: 'wengine',
      })
    } else {
      chips.push({
        key: 'wengine',
        tag: '音擎',
        text: `${wengine.name} · 异职`,
        hint: `异职音擎：只吃基础属性，增益与精炼不生效`,
        kind: 'wengine',
        warn: true,
      })
    }
  } else {
    chips.push({
      key: 'wengine',
      tag: '音擎',
      text: '未佩戴',
      hint: `未佩戴音擎：点右侧「${actionLabel.value}」选择`,
      kind: 'wengine',
      warn: true,
    })
  }

  const four = activeFourPiece.value?.name
  const two = activeTwoPiece.value?.name
  if (four) {
    chips.push({
      key: 'disc4',
      tag: '4件套',
      text: four,
      hint: `4 件驱动盘：${four}`,
      kind: 'disc',
    })
  }
  if (two) {
    chips.push({ key: 'disc2', tag: '2件套', text: two, hint: `2 件驱动盘：${two}`, kind: 'disc' })
  }
  for (const id of additionalPairs(activeSlot.value?.discBuild)) {
    const extra = discOf(id)
    if (extra) chips.push({ key: 'pair-' + id, tag: '2件套', text: extra.name, hint: extra.name, kind: 'disc' })
  }
  if (!chips.some(chip => chip.kind === 'disc')) {
    const pieces = activeSlot.value?.discBuild?.pieces.length ?? 0
    chips.push({
      key: 'disc-none',
      tag: '驱动盘',
      text: pieces ? '散搭 ' + pieces + ' 件' : '未选',
      hint: pieces ? '当前未凑齐套装' : `未选驱动盘：点右侧「${actionLabel.value}」选择`,
      kind: 'disc',
      warn: !pieces,
    })
  }
  return chips
})
</script>

<template>
  <div class="team-slot-switcher">
    <div class="slot-tabs" role="tablist" aria-label="角色切换">
      <div
        v-for="(slot, index) in teamSlots"
        :key="index"
        class="slot-wrap"
        @mouseenter="showHover(index)"
        @mouseleave="scheduleHideHover"
      >
        <div class="slot-btn" :class="{ active: activeIndex === index, empty: !slot.agentId }" @click="emit('select', index)">
          <button
            v-if="agentOf(slot)"
            type="button"
            class="slot-avatar-import"
            :aria-label="(arcade ? '编辑' : '导入') + agentOf(slot)!.name + '的配置'"
            aria-haspopup="dialog"
            :title="arcade ? '编辑角色' : '打开该角色的导入'"
            @click.stop="openAvatarImport(index)"
          >
            <CalculatorAvatar
              class="slot-avatar"
              :avatar-image="agentOf(slot)!.avatar_image"
              :name="agentOf(slot)!.name"
            />
          </button>
          <button
            type="button"
            class="slot-select"
            role="tab"
            :aria-selected="activeIndex === index"
          >
            <span class="slot-name">{{ label(slot, index) }}</span>
            <span
              v-if="isConvertSlot(index)"
              class="convert-dot"
              title="该角色影画/音擎/驱动盘含局外或局内转模"
              >转模</span
            >
            <!-- 当前生效的面板来源（**只读**）：只显示激活那一份，没导入过不显示；切换在下方「局外面板」块 -->
            <span
              v-if="panelSourceLabelOf(index)"
              class="panel-source-dot"
              :title="`当前使用${panelSourceLabelOf(index)}，可在「${arcade ? '编辑' : '导入'}」的「面板来源」中切换`"
              >{{ panelSourceLabelOf(index) }}</span
            >
          </button>
        </div>
        <div
          v-if="hoverIndex === index && slot.agentId && normalizePreview(index)"
          class="panel-hover-card"
          :class="{ 'panel-hover-card--end': index === teamSlots.length - 1 }"
          role="tooltip"
          @mouseenter="showHover(index)"
          @mouseleave="scheduleHideHover"
        >
          <div v-if="identityLinesOf(index).length" class="panel-hover-identity">
            <p
              v-for="(line, lineIndex) in identityLinesOf(index)"
              :key="`identity-${index}-${lineIndex}`"
            >
              <DiscSetText v-if="arcade && lineIndex === 2" :text="line" :sets="driveDiscs" />
              <template v-else>{{ line }}</template>
            </p>
          </div>
          <div class="panel-hover-head">
            <p class="panel-hover-title">局外面板</p>
            <span v-if="panelSourceKindOf(index)" class="panel-source-tags">
              <span
                v-for="kind in AGENT_PANEL_SOURCE_ORDER"
                :key="`src-${kind}`"
                class="panel-source-tag"
                :class="{ active: panelSourceKindOf(index) === kind }"
                :title="panelSourceTitle(kind, index)"
              >
                {{ AGENT_PANEL_SOURCE_LABELS[kind] }}
              </span>
            </span>
          </div>
          <dl class="panel-hover-grid">
            <div
              v-for="field in externalPreviewFieldsFor(index)"
              :key="`ext-${field.key}`"
              class="panel-hover-item"
            >
              <dt>{{ field.label }}</dt>
              <dd>{{ formatStat(field.key, normalizePreview(index)!.external[field.key]) }}</dd>
            </div>
            <div v-for="row in resourceRecoveryRows(agentOf(slot)?.basePanel)" :key="row.key" class="panel-hover-item">
              <dt>{{ row.label }}</dt>
              <dd>{{ row.value }}</dd>
            </div>
          </dl>
          <template v-if="normalizePreview(index)!.final">
            <p class="panel-hover-title panel-hover-title--final">局内面板</p>
            <dl class="panel-hover-grid">
              <div
                v-for="field in finalPreviewFieldsFor(index)"
                :key="`fin-${field.key}`"
                class="panel-hover-item"
              >
                <dt>{{ field.label }}</dt>
                <dd>{{ formatStat(field.key, normalizePreview(index)!.final![field.key]) }}</dd>
              </div>
              <div v-for="row in resourceRecoveryRows(agentOf(slot)?.basePanel)" :key="row.key" class="panel-hover-item">
                <dt>{{ row.label }}</dt>
                <dd>{{ row.value }}</dd>
              </div>
            </dl>
          </template>
          <p v-else class="panel-hover-empty">暂无局内结果</p>
        </div>
      </div>
    </div>

    <div class="slot-editor" :class="{ empty: !activeAgent }">
      <template v-if="activeAgent && activeSlot">
        <div class="editor-identity">
          <strong class="identity-title">{{ activeAgent.name }}</strong>
          <span v-if="identityMetaLine" class="identity-meta">{{ identityMetaLine }}</span>
          <span class="identity-divider" aria-hidden="true"></span>
          <span class="identity-chips">
            <span
              v-for="chip in identityChips"
              :key="chip.key"
              class="identity-chip"
              :class="[`is-${chip.kind}`, { 'is-warn': chip.warn }]"
              :title="chip.hint"
            >
              <em class="chip-tag">{{ chip.tag }}</em>
              <span class="chip-text">
                <DiscSetText v-if="arcade && chip.kind === 'disc'" :text="chip.text" :sets="driveDiscs" />
                <template v-else>{{ chip.text }}</template>
              </span>
            </span>
          </span>
        </div>
        <div class="editor-controls">
          <label class="control">
            <span>影画</span>
            <input
              class="slider"
              type="range"
              min="0"
              max="6"
              step="1"
              :value="activeSlot.rank"
              @input="updateRank(Number(($event.target as HTMLInputElement).value))"
            />
            <em>{{ activeSlot.rank }}影</em>
          </label>
          <label class="control">
            <span>精炼</span>
            <input
              class="slider"
              type="range"
              min="1"
              max="5"
              step="1"
              :disabled="!activeWengine || !wengineProfessionMatch"
              :value="activeSlot.wengineRefine"
              @input="updateRefine(Number(($event.target as HTMLInputElement).value))"
            />
            <em>{{ wengineProfessionMatch ? `精${activeSlot.wengineRefine}` : '精-' }}</em>
          </label>
        </div>
      </template>
      <p v-else class="empty-hint">{{ arcade ? '点「添加」配置角色' : '当前槽位未配置角色，点「导入」选择角色、音擎、驱动盘和面板' }}</p>
      <div class="editor-actions">
        <button type="button" class="import-btn" @click="emit('import', activeIndex)">{{ actionLabel }}</button>
        <button
          v-if="arcade || activeAgent"
          :disabled="!activeAgent"
          type="button"
          class="clear-btn"
          @click="emit('clear', activeIndex)"
        >
          移除
        </button>
        <slot name="after-actions" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.team-slot-switcher {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  min-width: 0;
}

.slot-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.45rem;
  width: 100%;
}

.slot-wrap {
  position: relative;
  min-width: 0;
}

.slot-btn {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 0.45rem;
  width: 100%;
  min-width: 0;
  min-height: 2.15rem;
  padding: 0.35rem 0.55rem;
  border: 1px solid #343a44;
  border-radius: 10px;
  background: #1a1e26;
  color: #d7dde8;
  font: inherit;
  font-size: 0.82rem;
  line-height: 1.3;
  cursor: pointer;
  text-align: left;
}

.slot-btn.empty {
  color: #8b93a3;
}

.slot-btn.active {
  border-color: rgba(201, 165, 92, 0.75);
  background: linear-gradient(180deg, #242a36 0%, #1c212b 100%);
  color: #f0e6d0;
  font-weight: 600;
  box-shadow: inset 0 0 0 1px rgba(201, 165, 92, 0.28);
}

.slot-btn:hover {
  border-color: #4a5363;
  background: #222833;
}

.slot-select,
.slot-avatar-import {
  appearance: none;
  display: flex;
  align-items: center;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.slot-select {
  flex: 1;
  min-width: 0;
  gap: inherit;
  text-align: left;
}

.slot-avatar-import {
  flex: none;
  border-radius: 50%;
}

.slot-avatar-import:is(:hover, :focus-visible) {
  outline: 2px solid var(--arc-yellow, #c9a55c);
  outline-offset: 1px;
}

.slot-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.convert-dot {
  flex-shrink: 0;
  border-radius: 6px;
  border: 1px solid transparent;
  font-size: 0.64rem;
  font-weight: 650;
  letter-spacing: 0.02em;
  padding: 0.1rem 0.38rem;
  line-height: 1.2;
  margin-left: auto;
  border-color: rgba(126, 168, 200, 0.4);
  background: rgba(126, 168, 200, 0.14);
  color: #c5d8ea;
}

/*
 * 卡面「当前生效的面板来源」标签：只读，观感与悬停卡里 `.panel-source-tag.active` 同色系
 * （红 = 当前生效那份）。只显示激活那一份；没导入过整块不渲染。
 * **不提供点击** —— 卡片的点击是"选谁在编辑"，不该有改配置的能力（用户 2026-09-17 口径）。
 */
.panel-source-dot {
  flex-shrink: 0;
  border-radius: 6px;
  border: 1px solid rgba(224, 112, 112, 0.45);
  background: rgba(224, 112, 112, 0.12);
  color: #f0a8a8;
  font-size: 0.64rem;
  font-weight: 650;
  letter-spacing: 0.02em;
  padding: 0.1rem 0.38rem;
  line-height: 1.2;
  white-space: nowrap;
}

.slot-editor {
  display: flex;
  align-items: center;
  gap: 0.7rem;
  min-width: 0;
  padding: 0.4rem 0.55rem;
  border: 1px solid #343a44;
  border-radius: 10px;
  background: #161a21;
}

.slot-editor.empty {
  justify-content: space-between;
}

.editor-identity {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.3rem 0.45rem;
  min-width: 0;
  flex: 1 1 auto;
}

.editor-identity strong,
.editor-identity .identity-title {
  font-size: 0.92rem;
  color: #e8edf5;
  font-weight: 700;
  letter-spacing: 0.01em;
  white-space: nowrap;
}

.editor-identity .identity-meta {
  font-size: 0.82rem;
  font-weight: 550;
  color: #9aa3b5;
  white-space: nowrap;
}

/* 角色名/属性 与 装备小卡 之间的竖线 */
.identity-divider {
  width: 1px;
  height: 0.95rem;
  margin: 0 0.1rem;
  background: #4c5563;
  flex: 0 0 auto;
}

.identity-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.3rem;
  min-width: 0;
}

/*
 * 装备小卡：标签 + 名字，音擎与驱动盘用不同色温区分。
 * 颜色都按「深色底稿」给足对比（2026-10-22 用户：黄字在深浅两个模式下都看不清）；
 * 浅色模式的那一套在 assets/calculatorLight.css 里同参覆盖。
 */
.identity-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  max-width: 100%;
  padding: 0.1rem 0.45rem 0.1rem 0.32rem;
  border: 1px solid #4c5563;
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.06);
  font-size: 0.8rem;
  line-height: 1.45;
  color: #eaf0fa;
  white-space: nowrap;
}

.identity-chip .chip-tag {
  font-style: normal;
  font-size: 0.7rem;
  font-weight: 700;
  letter-spacing: 0.02em;
  padding: 0 0.26rem;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.14);
  color: #dbe4f2;
}

.identity-chip .chip-text {
  overflow: hidden;
  text-overflow: ellipsis;
}

.identity-chip.is-wengine {
  border-color: rgba(214, 178, 104, 0.62);
  background: rgba(201, 165, 92, 0.18);
  color: #faeed2;
}

.identity-chip.is-wengine .chip-tag {
  background: rgba(214, 178, 104, 0.34);
  color: #ffe9bd;
}

.identity-chip.is-disc {
  border-color: rgba(150, 182, 232, 0.5);
  background: rgba(140, 170, 220, 0.16);
  color: #e2ebfa;
}

.identity-chip.is-disc .chip-tag {
  background: rgba(150, 182, 232, 0.28);
  color: #d3e2f8;
}

.identity-chip.is-warn {
  border-color: rgba(228, 138, 138, 0.62);
  background: rgba(214, 122, 122, 0.18);
  color: #ffdede;
}

.identity-chip.is-warn .chip-tag {
  background: rgba(228, 138, 138, 0.32);
  color: #ffd2d2;
}

.gear-summary {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.editor-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 0.55rem 0.85rem;
  flex-shrink: 0;
}

.control {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.8rem;
  color: #d7dde8;
}

.control span {
  color: #e8c07a;
  font-weight: 700;
}

.control em {
  min-width: 2.4rem;
  font-style: normal;
  font-weight: 700;
  color: #f7ecd2;
}

.slider {
  width: 88px;
  accent-color: #c9a55c;
}

.slider:disabled {
  opacity: 0.45;
}

.editor-actions {
  display: flex;
  gap: 0.4rem;
  flex-shrink: 0;
  margin-left: auto;
}

.import-btn,
.clear-btn {
  appearance: none;
  border-radius: 8px;
  padding: 0.32rem 0.7rem;
  font: inherit;
  font-size: 0.82rem;
  font-weight: 600;
  cursor: pointer;
  box-shadow: none;
  transition:
    background 0.12s ease,
    border-color 0.12s ease,
    color 0.12s ease;
}

.import-btn {
  border: 1px solid #4a5363;
  background: #222833;
  color: #e8edf5;
}

.import-btn:hover {
  border-color: rgba(201, 165, 92, 0.55);
  background: #2a3140;
  color: #f3e6c4;
}

.clear-btn {
  border: 1px solid #4a5363;
  background: transparent;
  color: #b0b8c8;
}

.clear-btn:hover {
  border-color: #6a7385;
  background: rgba(255, 255, 255, 0.04);
  color: #e0e5ef;
}

.empty-hint {
  margin: 0;
  font-size: 0.85rem;
  color: #9aa3b5;
}

.panel-hover-card {
  position: absolute;
  top: calc(100% + 0.55rem);
  left: 0;
  z-index: 50;
  width: min(38rem, 94vw);
  max-height: min(70vh, 36rem);
  overflow: auto;
  padding: 0.65rem 0.8rem;
  border: 1px solid rgba(201, 165, 92, 0.45);
  border-radius: 10px;
  background: #1a1e26;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  color: #d7dde8;
  pointer-events: auto;
}

/* 桥接槽位与卡片之间的空隙，避免慢速移入时断开 */
.panel-hover-card::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: -0.7rem;
  height: 0.7rem;
}

.panel-hover-card--end {
  left: auto;
  right: 0;
}

.panel-hover-title {
  margin: 0 0 0.4rem;
  font-size: 0.76rem;
  font-weight: 700;
  color: #c9a55c;
}

/* 标题行：来源胶囊与「局外面板」同一行，右侧对齐 */
.panel-hover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
  margin-bottom: 0.4rem;
}

/* 角色身份三行（2026-10-01）：名字·属性·职业 / 影·音擎 / 驱动盘，压在「局外面板」之前 */
.panel-hover-identity {
  margin-bottom: 0.5rem;
  padding-bottom: 0.45rem;
  border-bottom: 1px solid rgba(201, 165, 92, 0.25);
}

/* 白天主题：悬停卡在白天是**白底**（calculatorLight.css 有整卡覆盖），身份行必须给深字。
   组件内不再写 light 覆盖（此前误按深底写了浅字，正是"白天看不清"的根因）。 */
.panel-hover-identity p {
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.55;
  color: #ecf1f8;
  white-space: nowrap;
}

.panel-hover-identity p:first-child {
  font-weight: 600;
  color: #f0d7a2;
}

.panel-hover-head .panel-hover-title {
  margin: 0;
}

.panel-source-tags {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  flex-shrink: 0;
}

/* 两枚胶囊：生效那份红字（同导入弹窗的「面板来源」），另一枚淡灰提亮到可读（2026-10-01 用户反馈） */
.panel-source-tag {
  padding: 0.05rem 0.45rem;
  border: 1px solid #4a5668;
  border-radius: 999px;
  color: #a3aebb;
  font-size: 0.68rem;
  line-height: 1.5;
  white-space: nowrap;
}

.panel-source-tag.active {
  border-color: #e07070;
  color: #e53935;
  font-weight: 650;
}

.panel-hover-title--final {
  margin-top: 0.55rem;
  padding-top: 0.45rem;
  border-top: 1px solid #343a44;
  color: #8fbc7a;
}

.panel-hover-empty {
  margin: 0.35rem 0 0;
  font-size: 0.72rem;
  color: #b6c0cd;
}

.panel-hover-grid {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.28rem 0.85rem;
}

.panel-hover-item {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 0.2rem;
  min-width: 0;
}

.panel-hover-item dt {
  margin: 0;
  flex: 1 1 auto;
  font-size: 0.72rem;
  color: #b6c0cd;
  line-height: 1.35;
}

.panel-hover-item dd {
  margin: 0;
  flex: 0 0 auto;
  font-size: 0.74rem;
  font-weight: 600;
  color: #f2f6fb;
  font-variant-numeric: tabular-nums;
}

@media (max-width: 980px) {
  .slot-editor {
    flex-wrap: wrap;
  }

  .editor-actions {
    width: 100%;
    margin-left: 0;
  }

  .import-btn,
  .clear-btn {
    flex: 1;
  }
}

@media (max-width: 720px) {
  .slot-btn {
    font-size: 0.76rem;
  }
}
</style>
