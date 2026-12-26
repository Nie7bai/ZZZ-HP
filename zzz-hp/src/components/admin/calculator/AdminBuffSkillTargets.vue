<script setup lang="ts">
import { computed, inject, nextTick, ref, watch, type Component } from 'vue'
import { storeToRefs } from 'pinia'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import { useMaskClose } from '@/composables/useMaskClose'
import type { BuffSkillTarget, Skill, SkillTypeId } from '@/types/calculator'
import { formatSkillTargetBracket, specificSkillTargetSource } from '@/utils/buffEffect'
import { SKILL_TYPE_OPTIONS } from '@/utils/skillTypes'

const props = defineProps<{
  targets: BuffSkillTarget[]
  agentId?: string
  pendingReview?: boolean
  disabled?: boolean
  compact?: boolean
  allowCustomSkills?: boolean
}>()
const emit = defineEmits<{
  add: [targets: BuffSkillTarget[]]
  remove: [index: number]
  clear: []
}>()

/** 选择器分页：类型 / 本角色招式 / 其他角色招式 / 公共招式。 */
type PickerMode = 'skillType' | 'own' | 'teammate' | 'public'

const { agents, skills: allSkills, skillTargetCatalogReady } = storeToRefs(useCalculatorBuffStore())
const skills = computed(() => props.allowCustomSkills
  ? allSkills.value
  : allSkills.value.filter(skill => skill.source === 'preset'))
const mode = ref<PickerMode>('skillType')
const pickerOpen = ref(false)
const skillType = ref<SkillTypeId>('basic')
// 宿主页可替换类型单选的呈现方式。两处编辑器仍共用本组件的去重和确认逻辑。
const typePicker = inject<Component | null>('adminSkillTypePicker', null)
const search = ref('')
const pickedSkillIds = ref<string[]>([])
const toggleButton = ref<HTMLButtonElement | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)
const overlay = ref<HTMLDialogElement>()
const targetSummary = computed(() => {
  if (props.pendingReview) return '招式目标待补'
  return props.targets.map(target => targetLabel(target) + (invalidTarget(target) ? '（无效）' : '')).join('、') || '不限'
})

const skillsById = computed(() => new Map(skills.value.map((skill) => [skill.id, skill])))
const agentNames = computed(() => new Map(agents.value.map((agent) => [agent.id, agent.name])))
/** 有声归属角色的编辑器才有「其他人」分页；音擎、驱动盘、词条没有归属角色。 */
const hasOwner = computed(() => Boolean(props.agentId))

const modeOptions = computed<Array<{ id: PickerMode; label: string }>>(() => [
  { id: 'skillType', label: '招式类型' },
  { id: 'own', label: '指定招式' },
  ...(hasOwner.value ? [{ id: 'teammate' as PickerMode, label: '指定其他人招式' }] : []),
  { id: 'public', label: '公共招式' },
])

/**
 * 候选池按当前分页收窄。归属只是**列表过滤**，结算按来源和招式 ID 匹配，
 * 所以分页不会改变任何命中结果。
 */
const poolSkills = computed(() => {
  if (mode.value === 'teammate') {
    return skills.value.filter((skill) => skill.agentId && skill.agentId !== props.agentId)
  }
  if (mode.value === 'public') return skills.value.filter((skill) => !skill.agentId)
  if (mode.value === 'own') {
    return hasOwner.value
      ? skills.value.filter((skill) => skill.agentId === props.agentId)
      : skills.value.filter((skill) => Boolean(skill.agentId))
  }
  return skills.value
})

const availableSkills = computed(() => {
  const query = search.value.trim().toLowerCase()
  return [...poolSkills.value]
    .filter((skill) => !query || `${skill.name} ${skill.id} ${agentNames.value.get(skill.agentId) ?? ''}`.toLowerCase().includes(query))
    .sort((left, right) => {
      const ownedFirst = Number(right.agentId === props.agentId) - Number(left.agentId === props.agentId)
      return ownedFirst || left.name.localeCompare(right.name, 'zh-CN') || left.id.localeCompare(right.id)
    })
})

const emptyHint = computed(() => {
  if (search.value.trim()) return '未找到招式'
  return mode.value === 'teammate' ? '没有其他角色的招式' : '没有可选招式'
})

function skillLabel(skill: Skill) {
  const agent = agentNames.value.get(skill.agentId)
  return agent ? `${skill.name}（${agent}）` : skill.name
}

function selectedSkill(target: Extract<BuffSkillTarget, { kind: 'skill' }>) {
  const skill = skillsById.value.get(target.skillId)
  return skill?.source === specificSkillTargetSource(target, !!props.allowCustomSkills) ? skill : undefined
}

function targetLabel(target: BuffSkillTarget) {
  if (target.kind === 'skill') {
    const skill = selectedSkill(target)
    return skill ? skillLabel(skill) : target.skillId
  }
  return formatSkillTargetBracket(target).slice(1, -1)
}

function invalidTarget(target: BuffSkillTarget) {
  return skillTargetCatalogReady.value &&
    target.kind === 'skill' && !selectedSkill(target)
}

function targetKey(target: BuffSkillTarget) {
  return target.kind === 'skill' ? `skill:${target.skillId}` : `type:${target.skillType}`
}

function hasTarget(target: BuffSkillTarget) {
  const key = targetKey(target)
  return props.targets.some((item) => targetKey(item) === key)
}

/** 已选且仍在招式库里的 ID，按选择先后排列。 */
const pickedValidIds = computed(() => pickedSkillIds.value.filter((id) => skillsById.value.has(id)))

/** 待提交的指定招式：待补时按全选提交，否则跳过已添加的条目。 */
const pendingSkillIds = computed(() => props.pendingReview
  ? pickedValidIds.value
  : pickedValidIds.value.filter((id) => !hasTarget({ kind: 'skill', skillId: id })))

const canAdd = computed(() => {
  if (props.disabled) return false
  if (mode.value === 'skillType') {
    return props.pendingReview || !hasTarget({ kind: 'skillType', skillType: skillType.value })
  }
  return pendingSkillIds.value.length > 0
})

const addLabel = computed(() => {
  const count = mode.value === 'skillType' ? 1 : pendingSkillIds.value.length
  return count > 1 ? `添加 ${count} 条条件` : '添加条件'
})

function isPicked(skillId: string) {
  return pickedSkillIds.value.includes(skillId)
}

function isAdded(skillId: string) {
  return !props.pendingReview && hasTarget({ kind: 'skill', skillId })
}

function togglePicked(skillId: string) {
  const index = pickedSkillIds.value.indexOf(skillId)
  if (index >= 0) pickedSkillIds.value.splice(index, 1)
  else pickedSkillIds.value.push(skillId)
}

function closePicker(restoreFocus = false) {
  if (props.compact) overlay.value?.close()
  pickerOpen.value = false
  pickedSkillIds.value = []
  if (restoreFocus) void nextTick(() => toggleButton.value?.focus())
}

function openPicker() {
  pickerOpen.value = true
  void nextTick(() => {
    if (props.compact) overlay.value?.showModal()
    if (mode.value !== 'skillType') searchInput.value?.focus()
  })
}

function changeMode(next: PickerMode) {
  if (mode.value === next) return
  mode.value = next
  search.value = ''
  if (next !== 'skillType') void nextTick(() => searchInput.value?.focus())
}

function addTargets() {
  if (!canAdd.value) return
  emit('add', mode.value === 'skillType'
    ? [{ kind: 'skillType', skillType: skillType.value }]
    : pendingSkillIds.value.map((skillId): BuffSkillTarget => props.allowCustomSkills
      ? { kind: 'skill', skillId, skillSource: skillsById.value.get(skillId)?.source }
      : { kind: 'skill', skillId }))
  closePicker(true)
}

function clearTargets() {
  emit('clear')
  closePicker()
}

// 遮罩点击关闭：按下与松开都在遮罩上才关（弹窗内拖选文字出界不误关）。
const { onMaskPointerDown, onMaskClick } = useMaskClose(() => closePicker(true))

function onOverlayKeydown(event: KeyboardEvent) {
  if (props.compact && event.key === 'Enter' && event.target === searchInput.value) event.preventDefault()
  if (event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  closePicker(true)
}

watch(hasOwner, (owned) => {
  if (!owned && mode.value === 'teammate') mode.value = 'own'
})
</script>

<template>
  <span class="skill-targets">
    <button v-if="compact" ref="toggleButton" type="button" class="buff-choice" aria-haspopup="dialog"
      aria-label="限定招式" :aria-expanded="pickerOpen" :disabled="disabled" :title="targetSummary"
      :class="{ 'buff-warning': pendingReview || targets.some(invalidTarget) }" @click="openPicker">
      <span>{{ targetSummary }}</span>
    </button>
    <template v-else>
      <span v-if="pendingReview" class="target-warning">招式目标待补</span>
      <span
        v-for="(target, index) in targets"
        :key="index"
        class="skill-chip"
        :class="{ 'is-invalid': invalidTarget(target) }"
        :title="target.kind === 'skill' ? target.skillId : undefined"
      >
        {{ targetLabel(target) }}<span v-if="invalidTarget(target)">（无效）</span>
        <button
          type="button"
          class="chip-remove"
          :aria-label="`移除${targetLabel(target)}`"
          :disabled="disabled"
          @click="emit('remove', index)"
        >×</button>
      </span>
      <button
        ref="toggleButton"
        type="button"
        class="target-button"
        :aria-expanded="pickerOpen"
        :disabled="disabled"
        @click="openPicker"
      >＋ 添加</button>
      <button
        v-if="pendingReview || targets.length"
        type="button"
        class="target-button"
        :disabled="disabled"
        @click="clearTargets"
      >不限招式</button>
    </template>

    <component
      :is="compact ? 'dialog' : 'div'"
      v-if="pickerOpen && !disabled"
      ref="overlay"
      class="buff-picker-overlay"
      :role="compact ? undefined : 'presentation'"
      :aria-label="compact ? '限定招式' : undefined"
      @cancel.prevent="closePicker(true)"
      @pointerdown="onMaskPointerDown"
      @click="onMaskClick"
      @keydown="onOverlayKeydown"
    >
      <div
        class="buff-picker-modal skill-picker-modal"
        :role="compact ? undefined : 'dialog'"
        :aria-modal="compact ? undefined : true"
        aria-label="添加招式条件"
      >
        <header class="buff-picker-header">
          <div class="buff-picker-header-main">
            <div class="buff-picker-title-row">
              <h3>{{ compact ? '限定招式' : '添加招式条件' }}</h3>
              <button type="button" class="close-btn" aria-label="关闭" @click="closePicker(true)">×</button>
            </div>
            <p v-if="!typePicker">招式条件只看「这一次结算用的是哪一招」，与招式属于谁无关；可多选，一次加入多条。</p>
          </div>
          <div class="picker-tabs" role="group" aria-label="条件类型">
            <button
              v-for="option in modeOptions"
              :key="option.id"
              type="button"
              class="picker-tab"
              :aria-pressed="mode === option.id"
              @click="changeMode(option.id)"
            >{{ option.label }}</button>
          </div>
          <input
            v-if="mode !== 'skillType'"
            ref="searchInput"
            v-model="search"
            type="search"
            class="picker-search"
            aria-label="搜索招式"
            :placeholder="mode === 'teammate' ? '搜索其他角色的招式、角色或 ID' : '搜索招式、角色或 ID'"
          />
          <p v-else-if="typePicker" class="picker-type-hint">按本次使用的招式类型匹配，所属角色不限。指定具体招式时可多选。</p>
        </header>

        <div v-if="compact" class="buff-picked">
          <span v-if="pendingReview" class="target-warning">招式目标待补</span>
          <span v-else-if="!targets.length">当前不限招式</span>
          <span v-for="(target, index) in targets" :key="targetKey(target)" class="skill-chip" :class="{ 'is-invalid': invalidTarget(target) }">
            {{ targetLabel(target) }}{{ invalidTarget(target) ? '（无效）' : '' }}
            <button type="button" class="chip-remove" :aria-label="'移除' + targetLabel(target)" @click="emit('remove', index)">×</button>
          </span>
          <button v-if="targets.length || pendingReview" type="button" class="target-button" @click="clearTargets">不限招式</button>
        </div>
        <div class="picker-body">
          <component :is="typePicker" v-if="mode === 'skillType' && typePicker" v-model="skillType" />
          <select v-else-if="mode === 'skillType'" v-model="skillType" class="picker-type" aria-label="招式类型">
            <option v-for="option in SKILL_TYPE_OPTIONS" :key="option.id" :value="option.id">
              {{ option.label }}
            </option>
          </select>
          <p v-else-if="!availableSkills.length" class="picker-empty">{{ emptyHint }}</p>
          <label
            v-for="skill in mode === 'skillType' ? [] : availableSkills"
            :key="skill.id"
            class="skill-option"
            :class="{ 'is-picked': isPicked(skill.id), 'is-added': isAdded(skill.id) }"
            :title="isAdded(skill.id) ? '已添加' : skill.id"
          >
            <input
              type="checkbox"
              :checked="isPicked(skill.id)"
              :disabled="isAdded(skill.id)"
              @change="togglePicked(skill.id)"
            />
            <span class="skill-option-label">{{ skillLabel(skill) }}</span>
            <span class="skill-option-id">{{ skill.id }}</span>
            <span v-if="isAdded(skill.id)" class="skill-option-flag">已添加</span>
          </label>
        </div>

        <footer class="buff-picker-footer">
          <span v-if="typePicker && mode === 'skillType'" class="muted">{{ canAdd ? '选择一种招式类型' : '已添加该类型' }}</span>
          <span v-else class="muted">可多选，已选 {{ pendingSkillIds.length }} 条</span>
          <span class="picker-actions">
            <button type="button" class="target-button" @click="closePicker(true)">{{ compact ? '关闭' : '取消' }}</button>
            <button type="button" class="primary" :disabled="!canAdd" @click="addTargets">
              {{ addLabel }}
            </button>
          </span>
        </footer>
      </div>
    </component>
  </span>
</template>

<style scoped>
.skill-targets {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.3rem;
  max-width: 100%;
  min-width: 0;
  font-size: var(--buff-editor-text-size, 0.8rem);
}

.skill-chip,
.target-warning {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  padding: 0.12rem 0.35rem;
  overflow-wrap: anywhere;
}

.target-warning,
.is-invalid {
  color: var(--color-heading);
  border-color: #b58737;
  background: color-mix(in srgb, #b58737 12%, var(--color-background));
}

.chip-remove {
  border: 0;
  color: inherit;
  background: transparent;
  cursor: pointer;
  padding: 0 0.12rem;
}

.target-button {
  min-height: var(--buff-editor-control-height, 1.65rem);
  min-width: 0;
  padding: 0.2rem 0.5rem;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-background);
  color: var(--color-heading);
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
}

.target-button:disabled,
.chip-remove:disabled {
  cursor: default;
  opacity: 0.6;
}

/*
 * 弹窗：`position: fixed` 的整屏遮罩，打开时不进文档流，也不再挤压效果行的排版
 * （原来那块菜单是 `flex-basis: 100%` 的行内元素，一展开就把下面的内容顶下去）。
 * 配色沿用计算器区其它弹窗（ExtraBuffGainModal）的口径：全局 `--color-*`，
 * 随 html[data-theme] 翻转，白天/暗夜同一套声明。
 */
.buff-picker-overlay {
  position: fixed;
  inset: 0;
  z-index: 2400;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  background: rgba(8, 12, 20, 0.62);
}

.buff-picker-modal {
  --eb-surface: var(--color-background-soft, #141922);
  --eb-surface-2: var(--color-background-mute, #1a1f2a);
  --eb-border: var(--color-border, #2d3646);
  --eb-text: var(--color-text, #e8ecf4);
  --eb-muted: color-mix(in srgb, var(--color-text, #e8ecf4) 64%, transparent);
  width: min(1240px, 100%);
  height: min(900px, calc(100vh - 2rem));
  display: flex;
  flex-direction: column;
  border: 1px solid var(--eb-border);
  border-radius: 14px;
  background: var(--eb-surface);
  color: var(--eb-text);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.38);
}

.buff-picker-header {
  padding: 1.1rem 1.3rem 0.95rem;
  border-bottom: 1px solid var(--eb-border);
  flex-shrink: 0;
}

.buff-picker-header-main {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.buff-picker-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

.buff-picker-header h3 {
  margin: 0;
  font-size: 1.2rem;
  color: var(--color-heading, var(--eb-text));
}

.buff-picker-header p {
  margin: 0;
  font-size: 0.9rem;
  line-height: 1.7;
  color: var(--eb-muted);
}

.close-btn {
  border: none;
  background: transparent;
  font-size: 1.7rem;
  line-height: 1;
  cursor: pointer;
  color: var(--eb-muted);
  padding: 0 0.25rem;
}

.close-btn:hover {
  color: var(--eb-text);
}

.picker-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  margin: 0.7rem 0 0;
}

.picker-tab {
  border: 1px solid var(--eb-border);
  border-radius: 8px;
  background: var(--eb-surface-2);
  color: var(--eb-text);
  padding: 0.32rem 0.85rem;
  font-size: 0.9rem;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.picker-tab:hover {
  border-color: color-mix(in srgb, var(--eb-text) 40%, var(--eb-border));
}

.picker-tab[aria-pressed='true'] {
  border-color: #c9a55c;
  background: color-mix(in srgb, #c9a55c 22%, var(--eb-surface-2));
}

.picker-search,
.picker-type {
  width: 100%;
  box-sizing: border-box;
  margin: 0.6rem 0 0;
  min-height: 2.2rem;
  padding: 0.3rem 0.6rem;
  border: 1px solid var(--eb-border);
  border-radius: 8px;
  background: var(--eb-surface-2);
  color: var(--eb-text);
  font: inherit;
  font-size: 0.95rem;
}

.picker-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: grid;
  align-content: start;
  gap: 0.1rem;
  padding: 0.9rem 1.1rem;
}

.picker-empty {
  margin: 0;
  padding: 0.4rem;
  color: var(--eb-muted);
}

.skill-option {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 0.75rem;
  padding: 0.3rem 0.45rem;
  border-radius: 8px;
  cursor: pointer;
  font-size: 0.95rem;
  overflow-wrap: anywhere;
}

.skill-option:hover {
  background: var(--eb-surface-2);
}

.skill-option.is-picked {
  background: color-mix(in srgb, #c9a55c 20%, var(--eb-surface-2));
}

.skill-option.is-added {
  cursor: default;
  opacity: 0.55;
}

.skill-option input[type='checkbox'] {
  width: 1rem;
  height: 1rem;
  min-height: 0;
  margin: 0;
  padding: 0;
  border: 0;
  background: none;
  accent-color: #c9a55c;
}

.skill-option-label {
  min-width: 0;
}

.skill-option-id {
  min-width: 0;
  color: var(--eb-muted);
  font-size: 0.88em;
  overflow-wrap: anywhere;
}

.skill-option-flag {
  white-space: nowrap;
  color: var(--eb-muted);
}

.buff-picker-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.85rem 1.3rem;
  border-top: 1px solid var(--eb-border);
  flex-shrink: 0;
}

.buff-picker-footer .muted {
  font-size: 0.9rem;
  color: var(--eb-muted);
}

.picker-actions {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
}

.primary {
  border: 1px solid color-mix(in srgb, #6b8f4e 70%, var(--eb-border));
  border-radius: 10px;
  background: color-mix(in srgb, #6b8f4e 26%, var(--eb-surface-2));
  color: var(--eb-text);
  padding: 0.5rem 1.15rem;
  font-size: 0.95rem;
  font-weight: 600;
  min-height: 2.4rem;
  cursor: pointer;
}

.primary:hover:not(:disabled) {
  background: color-mix(in srgb, #6b8f4e 38%, var(--eb-surface-2));
}

.primary:disabled {
  cursor: default;
  opacity: 0.55;
}
</style>
