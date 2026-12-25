<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { AGENT_ELEMENTS } from '@/constants/agentElements'
import { AFFIX_COUNT_FIELDS } from '@/utils/affixPanelCalc'
import {
  discBuildError,
  discMainValue,
  discOptions,
  discRollValues,
  rankLevels,
  type DriveDiscPiece,
} from '@/utils/driveDiscBuild'
import type { DiscSetItem } from '@/components/calculator/discDisplay'
import ArcadeLayer from '@/components/calculator/ArcadeLayer.vue'
import CalculatorAvatar from '@/components/calculator/CalculatorAvatar.vue'

const props = defineProps<{
  open: boolean
  editing: boolean
  sets: DiscSetItem[]
  piece: DriveDiscPiece
  tag: string
  busy: boolean
  statusMessage: string
}>()

const emit = defineEmits<{
  close: []
  save: [payload: { piece: DriveDiscPiece; tag: string }]
}>()

const localPiece = ref<DriveDiscPiece>(JSON.parse(JSON.stringify(props.piece)))
const localTag = ref(props.tag)
const setSearch = ref('')

watch(
  () => [props.open, props.piece, props.tag] as const,
  ([isOpen]) => {
    if (!isOpen) return
    localPiece.value = JSON.parse(JSON.stringify(props.piece))
    localTag.value = props.tag
    setSearch.value = ''
  },
  { immediate: true },
)

const validSets = computed(() => props.sets.filter((d) => d.id !== 'none'))
const searchedSets = computed(() => {
  const q = setSearch.value.trim().toLowerCase()
  if (!q) return validSets.value
  return validSets.value.filter(
    (s) => s.name.toLowerCase().includes(q) || s.id.toLowerCase().includes(q),
  )
})
const currentSet = computed(() => validSets.value.find((s) => s.id === localPiece.value.setId))
const maxLevel = computed(() => rankLevels[localPiece.value.rank])
const maxUpgrades = computed(() => Math.floor(localPiece.value.level / 3))
const mainChoices = computed(() => discOptions(localPiece.value.slot, localPiece.value.rank))
const mainLabel = computed(
  () => mainChoices.value.find((o) => o.id === localPiece.value.main)?.label ?? localPiece.value.main,
)
const subLabels = new Map(AFFIX_COUNT_FIELDS.map((f) => [f.key, f.label]))

function unit(key: string) {
  return /Flat$|^mastery$|^pen$/.test(key) ? '' : '%'
}

function subDisplayValue(key: keyof typeof discRollValues.S, upgrades: number) {
  return Number(((upgrades + 1) * discRollValues[localPiece.value.rank][key]).toFixed(3))
}

function selectSlot(slot: number) {
  if (props.editing || localPiece.value.slot === slot) return
  localPiece.value.slot = slot
  localPiece.value.main = discOptions(slot, localPiece.value.rank)[0]!.id
  delete localPiece.value.mainValue
  delete localPiece.value.element
}

function selectRank(rank: DriveDiscPiece['rank']) {
  localPiece.value.rank = rank
  localPiece.value.level = rankLevels[rank]
  const opts = discOptions(localPiece.value.slot, rank)
  if (!opts.some((o) => o.id === localPiece.value.main)) {
    localPiece.value.main = opts[0]!.id
  }
  resetMain()
}

function setLevel(raw: number) {
  const clamped = Math.max(0, Math.min(maxLevel.value, Math.trunc(Number(raw) || 0)))
  localPiece.value.level = clamped
  resetMain()
}

function resetMain() {
  delete localPiece.value.mainValue
  if (localPiece.value.main !== 'dmgBonus') delete localPiece.value.element
}

function addSub() {
  if (localPiece.value.subs.length >= 4) return
  const next = AFFIX_COUNT_FIELDS.find(
    (f) => !localPiece.value.subs.some((s) => s.key === f.key) && f.key !== localPiece.value.main,
  )
  if (next) localPiece.value.subs.push({ key: next.key, upgrades: 0 })
}

function changeUpgrades(index: number, delta: number) {
  const sub = localPiece.value.subs[index]
  if (!sub) return
  sub.upgrades = Math.max(0, Math.min(maxUpgrades.value, sub.upgrades + delta))
}

const problem = computed(() => {
  const tagText = localTag.value.trim()
  if (tagText.length > 20) return '标签最多 20 个字'
  const buildErr = discBuildError({ individual: true, pieces: [localPiece.value], extraPairs: [] })
  if (buildErr) return buildErr
  if (!validSets.value.some((d) => d.id === localPiece.value.setId)) return '请选择有效套装'
  return ''
})

function onSave() {
  if (problem.value || props.busy) return
  emit('save', {
    piece: JSON.parse(JSON.stringify(localPiece.value)),
    tag: localTag.value.trim(),
  })
}
</script>

<template>
  <ArcadeLayer
    :open="open"
    kind="sheet"
    icon="swap"
    :title="(editing ? '编辑' : '新增') + '驱动盘'"
    class="wh-editor-layer"
    @close="emit('close')"
  >
    <div class="wh-editor-stack">
      <!-- 顶部实时盘面预览 -->
      <div class="wh-editor-preview">
        <CalculatorAvatar
          v-if="currentSet"
          class="wh-ep-icon"
          aria-hidden="true"
          :avatar-image="currentSet.avatar_image"
          :name="currentSet.name"
        />
        <span v-else class="wh-ep-icon-fallback" aria-hidden="true">?</span>

        <div class="wh-ep-main">
          <div class="wh-ep-top">
            <h4>{{ localPiece.slot }} 号位 · {{ currentSet?.name || '未选择套装' }}</h4>
            <span class="wh-rank-badge" :class="'rank-' + localPiece.rank">
              {{ localPiece.rank }} · Lv.{{ localPiece.level }}
            </span>
            <span
              v-if="localTag.trim()"
              class="wh-ep-tag"
              :class="{ 'is-scan': localTag.trim() === '扫盘' }"
            >
              {{ localTag.trim() }}
            </span>
          </div>
          <div class="wh-ep-stat">
            {{ localPiece.element || '' }}{{ mainLabel }} +{{
              localPiece.level === maxLevel ? discMainValue(localPiece) : localPiece.mainValue ?? '?'
            }}{{ unit(localPiece.main) }}
          </div>
        </div>

        <div v-if="localPiece.subs.length" class="wh-ep-subs">
          <span v-for="(s, idx) in localPiece.subs" :key="idx">
            {{ subLabels.get(s.key) }} +{{ subDisplayValue(s.key, s.upgrades) }}{{ unit(s.key) }}（{{
              s.upgrades + 1
            }}条）
          </span>
        </div>
      </div>

      <!-- 1. 套装搜索选择 -->
      <section class="wh-ed-sec">
        <div class="wh-ed-sec-head">
          <strong>1. 选择套装</strong>
          <small>支持按名称搜索</small>
        </div>
        <input
          v-model="setSearch"
          type="search"
          class="wh-ed-search"
          placeholder="输入套装名称搜索…"
          aria-label="搜索套装"
        />
        <div v-if="searchedSets.length" class="wh-ed-set-grid">
          <button
            v-for="set in searchedSets"
            :key="set.id"
            type="button"
            class="wh-ed-set-cell"
            :class="{ active: localPiece.setId === set.id }"
            :aria-pressed="localPiece.setId === set.id"
            @click="localPiece.setId = set.id"
          >
            <CalculatorAvatar
              class="wh-ed-set-icon"
              aria-hidden="true"
              :avatar-image="set.avatar_image"
              :name="set.name"
            />
            <span>{{ set.name }}</span>
          </button>
        </div>
        <p v-else class="wh-ed-empty">没有匹配的套装。</p>
      </section>

      <!-- 2. 基础信息与主属性 -->
      <section class="wh-ed-sec">
        <div class="wh-ed-sec-head">
          <strong>2. 基础信息与主属性</strong>
          <small>
            {{ editing ? '编辑已有盘不可变更位置；未满级时填当前主属性值' : '满级自动填充标准主属性，未满级填当前值' }}
          </small>
        </div>
        <div class="wh-ed-form-grid">
          <div class="wh-ed-field">
            <label>位置</label>
            <div class="wh-ed-seg-row" role="group" aria-label="驱动盘位置">
              <button
                v-for="i in 6"
                :key="i"
                type="button"
                class="wh-ed-chip"
                :aria-pressed="localPiece.slot === i"
                :disabled="editing"
                @click="selectSlot(i)"
              >
                {{ i }}号
              </button>
            </div>
          </div>

          <div class="wh-ed-field">
            <label>品质</label>
            <div class="wh-ed-seg-row" role="group" aria-label="驱动盘品质">
              <button
                v-for="r in (['S', 'A', 'B'] as const)"
                :key="r"
                type="button"
                class="wh-ed-chip"
                :aria-pressed="localPiece.rank === r"
                @click="selectRank(r)"
              >
                {{ r }}
              </button>
            </div>
          </div>

          <div class="wh-ed-field">
            <label>等级（0–{{ maxLevel }}）</label>
            <div class="wh-ed-level-row">
              <input
                type="range"
                :value="localPiece.level"
                min="0"
                :max="maxLevel"
                aria-label="等级滑块"
                @input="setLevel(Number(($event.target as HTMLInputElement).value))"
              />
              <input
                type="number"
                class="wh-ed-num"
                :value="localPiece.level"
                min="0"
                :max="maxLevel"
                aria-label="等级数值"
                @input="setLevel(Number(($event.target as HTMLInputElement).value))"
              />
              <button type="button" class="wh-ed-mini-btn" @click="setLevel(maxLevel)">满级</button>
            </div>
          </div>

          <div class="wh-ed-field">
            <label>主属性</label>
            <div class="wh-ed-main-row">
              <select
                v-model="localPiece.main"
                class="wh-ed-select"
                aria-label="主属性"
                :disabled="localPiece.slot <= 3"
                @change="resetMain"
              >
                <option v-for="o in mainChoices" :key="o.id" :value="o.id">
                  {{ o.label }}
                </option>
              </select>
              <select
                v-if="localPiece.main === 'dmgBonus'"
                v-model="localPiece.element"
                class="wh-ed-select wh-ed-el-select"
                aria-label="增伤元素"
              >
                <option :value="undefined" disabled>选择元素</option>
                <option v-for="el in AGENT_ELEMENTS" :key="el" :value="el">{{ el }}</option>
              </select>
              <strong v-if="localPiece.level === maxLevel" class="wh-ed-main-val">
                +{{ discMainValue(localPiece) }}{{ unit(localPiece.main) }}
              </strong>
              <span v-else class="wh-ed-main-custom">
                <input
                  v-model.number="localPiece.mainValue"
                  class="wh-ed-num"
                  aria-label="当前主属性"
                  type="number"
                  min="0"
                  step="any"
                />
                <span>{{ unit(localPiece.main) }}</span>
              </span>
            </div>
          </div>
        </div>
      </section>

      <!-- 3. 副词条 -->
      <section class="wh-ed-sec">
        <div class="wh-ed-sec-head">
          <strong>3. 副词条（{{ localPiece.subs.length }} / 4）</strong>
          <button
            type="button"
            class="wh-ed-mini-btn"
            :disabled="localPiece.subs.length >= 4"
            @click="addSub"
          >
            ＋ 添加副词条
          </button>
        </div>
        <div v-if="localPiece.subs.length" class="wh-ed-subs-grid">
          <div v-for="(s, idx) in localPiece.subs" :key="idx" class="wh-ed-sub-card">
            <select v-model="s.key" class="wh-ed-sub-select" aria-label="副属性">
              <option v-for="field in AFFIX_COUNT_FIELDS" :key="field.key" :value="field.key">
                {{ field.label }}
              </option>
            </select>
            <div class="wh-ed-stepper">
              <button
                type="button"
                aria-label="减少词条数"
                :disabled="s.upgrades <= 0"
                @click="changeUpgrades(idx, -1)"
              >
                −
              </button>
              <span>{{ s.upgrades + 1 }}条</span>
              <button
                type="button"
                aria-label="增加词条数"
                :disabled="s.upgrades >= maxUpgrades"
                @click="changeUpgrades(idx, 1)"
              >
                ＋
              </button>
            </div>
            <span class="wh-ed-sub-val">
              +{{ subDisplayValue(s.key, s.upgrades) }}{{ unit(s.key) }}
            </span>
            <button
              type="button"
              class="wh-ed-sub-del"
              aria-label="删除副属性"
              @click="localPiece.subs.splice(idx, 1)"
            >
              ×
            </button>
          </div>
        </div>
        <p v-else class="wh-ed-empty">暂无副词条，点击右上角「＋ 添加副词条」录入。</p>
      </section>

      <!-- 4. 标签（可选，可自由修改） -->
      <section class="wh-ed-sec">
        <div class="wh-ed-sec-head">
          <strong>4. 来源 / 分类标签（可选）</strong>
          <small>仅用于仓库分辨，可随时修改或清空，不影响计算与方案</small>
        </div>
        <div class="wh-ed-tag-row">
          <input
            v-model="localTag"
            type="text"
            maxlength="20"
            class="wh-ed-tag-input"
            placeholder="例如：扫盘、雅专属、待强化（留空视为手动盘）"
            aria-label="驱动盘标签"
          />
          <button type="button" class="wh-ed-mini-btn" @click="localTag = '扫盘'">设为「扫盘」</button>
          <button
            type="button"
            class="wh-ed-mini-btn"
            :disabled="!localTag"
            @click="localTag = ''"
          >
            清空
          </button>
        </div>
      </section>
    </div>

    <template #footer>
      <div class="wh-ed-status" :class="{ warning: !!problem }" role="status">
        {{ problem || statusMessage || '副词条条数 = 初始 1 条 + 强化次数，核对无误后保存。' }}
      </div>
      <button type="button" class="wh-ed-foot-btn" @click="emit('close')">取消</button>
      <button
        type="button"
        class="wh-ed-foot-btn wh-ed-foot-primary"
        :disabled="!!problem || busy"
        @click="onSave"
      >
        保存
      </button>
    </template>
  </ArcadeLayer>
</template>

<style scoped>
.wh-editor-layer {
  --arc-sheet-height: min(760px, 92dvh);
}

.wh-editor-stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.wh-editor-preview {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 14px;
  padding: 12px 15px;
  border-radius: 16px;
  background: linear-gradient(135deg, #2d2f33, #17181b);
  border: 2px solid #090a0c;
  color: #fff;
  box-shadow: 0 3px #090a0c;
}

.wh-ep-icon {
  width: 54px;
  height: 54px;
  border: 2px solid var(--arc-yellow);
  background: #111;
  flex: none;
}

.wh-ep-icon-fallback {
  display: grid;
  place-items: center;
  width: 54px;
  height: 54px;
  border-radius: 50%;
  border: 2px dashed #ffffff55;
  color: #bbb;
  font-size: 20px;
  font-weight: 900;
  flex: none;
}

.wh-ep-main {
  flex: 1;
  min-width: 180px;
}

.wh-ep-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

.wh-ep-top h4 {
  margin: 0;
  font-size: 16px;
  font-weight: 950;
  font-style: italic;
}

.wh-ep-stat {
  font-size: 14px;
  font-weight: 850;
  color: var(--arc-yellow);
}

.wh-ep-tag {
  padding: 2px 8px;
  border-radius: 10px;
  background: #ffffff1f;
  color: #f4f4f2;
  font-size: 11px;
  font-weight: 850;
}

.wh-ep-tag.is-scan {
  background: #1d5a3f;
  color: #b7f5d8;
}

.wh-ep-subs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
}

.wh-ep-subs span {
  padding: 3px 8px;
  border-radius: 10px;
  background: #ffffff14;
  color: #eceee9;
  font-weight: 750;
}

.wh-rank-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 20px;
  font-size: 12px;
  font-weight: 900;
  border: 1.5px solid #141518;
}

.wh-rank-badge.rank-S {
  background: linear-gradient(160deg, #fff2a1, #f6c42d);
  color: #16171a;
}

.wh-rank-badge.rank-A {
  background: linear-gradient(160deg, #cfa6ff, #8e59d6);
  color: #fff;
  border-color: #452572;
}

.wh-rank-badge.rank-B {
  background: linear-gradient(160deg, #9ec7e8, #5788b5);
  color: #fff;
  border-color: #2b4c6b;
}

.wh-ed-sec {
  background: #fffefa;
  border: var(--arc-panel-edge);
  border-radius: 16px;
  box-shadow: var(--arc-panel-shadow);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.wh-ed-sec-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.wh-ed-sec-head strong {
  font-size: 14px;
  font-weight: 900;
  color: var(--arc-ink);
}

.wh-ed-sec-head small {
  font-size: 12px;
  color: var(--arc-secondary);
}

.wh-ed-search,
.wh-ed-tag-input {
  width: 100%;
  height: 36px;
  padding: 0 14px;
  border-radius: 18px;
  border: var(--arc-panel-edge);
  background: #fff;
  color: var(--arc-ink);
  font: inherit;
  font-size: 13px;
  font-weight: 650;
}

.wh-ed-set-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
  gap: 8px;
  max-height: 210px;
  overflow: auto;
  scrollbar-width: thin;
  scrollbar-gutter: stable;
  padding: 2px;
}

.wh-ed-set-cell {
  position: relative;
  display: grid;
  grid-template-rows: 48px auto;
  justify-items: center;
  align-items: center;
  gap: 4px;
  padding: 7px 4px;
  border-radius: 14px;
  border: var(--arc-panel-edge);
  box-shadow: var(--arc-panel-shadow);
  background: #fffefa;
  color: var(--arc-ink);
  font: inherit;
  font-size: 11.5px;
  font-weight: 800;
  cursor: pointer;
  text-align: center;
}

.wh-ed-set-cell:hover {
  background: #fff7ba;
}

.wh-ed-set-cell.active {
  background: var(--arc-solid);
  border-color: #141519;
  box-shadow: 0 2px #0a0a0a, inset 0 -3px #ffcd07;
}

.wh-ed-set-cell.active::after {
  content: '✓';
  position: absolute;
  top: 3px;
  right: 4px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #151618;
  color: var(--arc-yellow);
  display: grid;
  place-items: center;
  font-size: 11px;
  font-weight: 950;
}

.wh-ed-set-icon {
  width: 44px;
  height: 44px;
  border: 2px solid #242528;
  background: #e4e5e2;
}

.wh-ed-empty {
  margin: 0;
  font-size: 12.5px;
  color: var(--arc-secondary);
}

.wh-ed-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.wh-ed-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.wh-ed-field label {
  font-size: 12px;
  font-weight: 850;
  color: var(--arc-secondary);
}

.wh-ed-seg-row,
.wh-ed-main-row,
.wh-ed-level-row,
.wh-ed-tag-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.wh-ed-tag-input {
  flex: 1;
  min-width: 180px;
}

.wh-ed-chip {
  min-height: 30px;
  padding: 3px 11px;
  border-radius: 20px;
  border: 1px solid var(--arc-control-border);
  background: var(--arc-control);
  color: var(--arc-ink);
  box-shadow: var(--arc-control-shadow);
  font: inherit;
  font-size: 12.5px;
  font-weight: 800;
  cursor: pointer;
}

.wh-ed-chip[aria-pressed='true'] {
  background: var(--arc-solid);
  color: #111;
  border: 2px solid #0b0b0c;
  box-shadow: 0 2px #0b0b0c;
}

.wh-ed-chip:disabled {
  opacity: 0.68;
  cursor: default;
}

.wh-ed-level-row input[type='range'] {
  flex: 1;
  min-width: 90px;
  accent-color: #d4a700;
}

.wh-ed-num,
.wh-ed-select {
  min-height: 34px;
  padding: 4px 10px;
  border: var(--arc-panel-edge);
  border-radius: 12px;
  background-color: #fff;
  color: var(--arc-ink);
  font: inherit;
  font-size: 13px;
  font-weight: 750;
}

.wh-ed-num {
  width: 68px;
  text-align: center;
}

.wh-ed-el-select {
  min-width: 84px;
}

.wh-ed-main-val {
  font-size: 14px;
  font-weight: 900;
  color: #88500a;
}

.wh-ed-main-custom {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: 800;
}

.wh-ed-mini-btn {
  min-height: 30px;
  padding: 4px 12px;
  border-radius: 20px;
  border: 1px solid var(--arc-control-border);
  background: var(--arc-control);
  color: var(--arc-ink);
  box-shadow: var(--arc-control-shadow);
  font: inherit;
  font-size: 12px;
  font-weight: 800;
  cursor: pointer;
}

.wh-ed-mini-btn:enabled:hover {
  background: #fff9db;
  border-color: var(--arc-selected-border);
}

.wh-ed-mini-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.wh-ed-subs-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 12px;
}

.wh-ed-sub-card {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 9px;
  border-radius: 12px;
  background: #f5f4ee;
  border: 1.5px solid #c9cbc5;
}

.wh-ed-sub-select {
  flex: 1;
  min-width: 0;
  min-height: 32px;
  padding: 3px 7px;
  border: 1.5px solid #26272a;
  border-radius: 10px;
  background-color: #fff;
  color: var(--arc-ink);
  font: inherit;
  font-size: 12.5px;
  font-weight: 800;
}

.wh-ed-stepper {
  display: inline-flex;
  align-items: center;
  border: 1.5px solid #26272a;
  border-radius: 18px;
  background: #fff;
  overflow: hidden;
  flex: none;
}

.wh-ed-stepper button {
  width: 24px;
  height: 28px;
  border: 0;
  background: transparent;
  color: var(--arc-ink);
  font-weight: 900;
  cursor: pointer;
}

.wh-ed-stepper button:enabled:hover {
  background: var(--arc-yellow);
}

.wh-ed-stepper button:disabled {
  opacity: 0.35;
  cursor: default;
}

.wh-ed-stepper span {
  min-width: 34px;
  text-align: center;
  font-size: 12px;
  font-weight: 900;
}

.wh-ed-sub-val {
  min-width: 48px;
  text-align: right;
  font-size: 12px;
  font-weight: 900;
  color: #88500a;
}

.wh-ed-sub-del {
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: #666;
  font-size: 16px;
  font-weight: 900;
  cursor: pointer;
  flex: none;
}

.wh-ed-sub-del:hover {
  background: #ffe0d6;
  color: #b7200d;
}

.wh-ed-status {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  font-weight: 750;
  color: var(--arc-ink);
  line-height: 1.4;
}

.wh-ed-status.warning {
  color: #9b3600;
}

.wh-ed-foot-btn {
  min-height: 36px;
  padding: 6px 16px;
  border-radius: 24px;
  border: 1px solid var(--arc-control-border);
  background: var(--arc-control);
  color: var(--arc-ink);
  box-shadow: var(--arc-control-shadow);
  font: inherit;
  font-size: 13px;
  font-weight: 850;
  cursor: pointer;
  white-space: nowrap;
}

.wh-ed-foot-btn:enabled:hover {
  background: #fff9db;
  border-color: var(--arc-selected-border);
}

.wh-ed-foot-btn:disabled {
  opacity: 0.48;
  cursor: default;
}

.wh-ed-foot-primary {
  border: 2px solid #090909;
  background: var(--arc-solid);
  color: #111;
  box-shadow: inset 0 2px #fff9, 0 2px #090909, inset 0 -2px #d99b00;
}

@media (max-width: 720px) {
  .wh-ed-form-grid,
  .wh-ed-subs-grid {
    grid-template-columns: 1fr;
  }

  .wh-ed-set-grid {
    grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
  }
}
</style>
