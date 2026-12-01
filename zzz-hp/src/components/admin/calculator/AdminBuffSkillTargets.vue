<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import type { BuffSkillTarget, Skill, SkillTypeId } from '@/types/calculator'
import { formatSkillTargetBracket } from '@/utils/buffEffect'
import { SKILL_TYPE_OPTIONS } from '@/utils/skillTypes'

const props = defineProps<{
  targets: BuffSkillTarget[]
  agentId?: string
  pendingReview?: boolean
  disabled?: boolean
}>()
const emit = defineEmits<{
  add: [targets: BuffSkillTarget[]]
  remove: [index: number]
  clear: []
}>()

const { agents, skills, skillTargetCatalogReady } = storeToRefs(useCalculatorBuffStore())
const mode = ref<'skillType' | 'skill'>('skillType')
const menuOpen = ref(false)
const skillType = ref<SkillTypeId>('basic')
const search = ref('')
const pickedSkillIds = ref<string[]>([])
const toggleButton = ref<HTMLButtonElement | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)

const skillsById = computed(() => new Map(skills.value.map((skill) => [skill.id, skill])))
const agentNames = computed(() => new Map(agents.value.map((agent) => [agent.id, agent.name])))
const availableSkills = computed(() => {
  const query = search.value.trim().toLowerCase()
  return [...skillsById.value.values()]
    .filter((skill) => !query || `${skill.name} ${skill.id} ${agentNames.value.get(skill.agentId) ?? ''}`.toLowerCase().includes(query))
    .sort((left, right) => {
      const ownedFirst = Number(right.agentId === props.agentId) - Number(left.agentId === props.agentId)
      return ownedFirst || left.name.localeCompare(right.name, 'zh-CN') || left.id.localeCompare(right.id)
    })
})

function skillLabel(skill: Skill) {
  const agent = agentNames.value.get(skill.agentId)
  return agent ? `${skill.name}（${agent}）` : skill.name
}

function targetLabel(target: BuffSkillTarget) {
  if (target.kind === 'skill') {
    const skill = skillsById.value.get(target.skillId)
    return skill ? skillLabel(skill) : target.skillId
  }
  return formatSkillTargetBracket(target).slice(1, -1)
}

function invalidTarget(target: BuffSkillTarget) {
  return skillTargetCatalogReady.value &&
    target.kind === 'skill' && !skillsById.value.has(target.skillId)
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

function changeMode(next: 'skillType' | 'skill') {
  mode.value = next
  if (next === 'skill') void nextTick(() => searchInput.value?.focus())
}

function closeMenu(restoreFocus = false) {
  menuOpen.value = false
  pickedSkillIds.value = []
  if (restoreFocus) void nextTick(() => toggleButton.value?.focus())
}

function onEscape(event: KeyboardEvent) {
  if (!menuOpen.value) return
  event.stopPropagation()
  closeMenu(true)
}

function toggleMenu() {
  if (menuOpen.value) {
    closeMenu()
    return
  }
  menuOpen.value = true
  if (mode.value === 'skill') void nextTick(() => searchInput.value?.focus())
}

function addTargets() {
  if (!canAdd.value) return
  emit('add', mode.value === 'skillType'
    ? [{ kind: 'skillType', skillType: skillType.value }]
    : pendingSkillIds.value.map((skillId): BuffSkillTarget => ({ kind: 'skill', skillId })))
  closeMenu(true)
}

function clearTargets() {
  emit('clear')
  closeMenu()
}

watch(menuOpen, (open, _, onCleanup) => {
  if (!open) return
  const close = () => closeMenu()
  document.addEventListener('click', close)
  onCleanup(() => document.removeEventListener('click', close))
})
</script>

<template>
  <span class="skill-targets" @keydown.esc="onEscape">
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
      :aria-expanded="menuOpen"
      :disabled="disabled"
      @click.stop="toggleMenu"
    >＋ 添加</button>
    <button
      v-if="pendingReview || targets.length"
      type="button"
      class="target-button"
      :disabled="disabled"
      @click="clearTargets"
    >不限招式</button>

    <span v-if="menuOpen && !disabled" class="skill-menu" @click.stop>
      <span class="menu-modes" role="group" aria-label="添加招式条件">
        <button
          type="button"
          class="target-button"
          :aria-pressed="mode === 'skillType'"
          @click="changeMode('skillType')"
        >招式类型</button>
        <button
          type="button"
          class="target-button"
          :aria-pressed="mode === 'skill'"
          @click="changeMode('skill')"
        >指定招式</button>
      </span>
      <select v-if="mode === 'skillType'" v-model="skillType" aria-label="招式类型">
        <option v-for="option in SKILL_TYPE_OPTIONS" :key="option.id" :value="option.id">
          {{ option.label }}
        </option>
      </select>
      <template v-else>
        <input ref="searchInput" v-model="search" type="search" aria-label="搜索招式" placeholder="搜索招式、角色或 ID" />
        <span class="skill-list" role="group" aria-label="指定招式">
          <span v-if="!availableSkills.length" class="skill-list-empty">未找到招式</span>
          <label
            v-for="skill in availableSkills"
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
            <span class="skill-option-label">{{ skillLabel(skill) }} · {{ skill.id }}</span>
            <span v-if="isAdded(skill.id)" class="skill-option-flag">已添加</span>
          </label>
        </span>
        <span class="skill-list-foot">可多选，已选 {{ pendingSkillIds.length }} 条</span>
      </template>
      <button type="button" class="target-button confirm-target" :disabled="!canAdd" @click="addTargets">
        {{ addLabel }}
      </button>
    </span>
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

.skill-menu {
  display: grid;
  flex-basis: 100%;
  gap: 0.35rem;
  max-width: 28rem;
  min-width: 0;
  padding: 0.45rem;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-background-soft, var(--color-background));
}

.menu-modes {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
}

.target-button,
input,
select {
  min-height: var(--buff-editor-control-height, 1.65rem);
  min-width: 0;
  padding: 0.2rem 0.4rem;
  color: var(--color-heading);
  background: var(--color-background);
  border: 1px solid var(--color-border);
  border-radius: 6px;
  font: inherit;
}

.target-button {
  cursor: pointer;
  white-space: nowrap;
}

.target-button[aria-pressed='true'] {
  border-color: currentColor;
  background: var(--color-background-mute, var(--color-background));
}

.target-button:disabled,
.chip-remove:disabled {
  cursor: default;
  opacity: 0.6;
}

.confirm-target {
  justify-self: end;
}

.skill-list {
  display: grid;
  gap: 0.1rem;
  max-height: 12rem;
  overflow-y: auto;
  padding: 0.15rem;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-background);
}

.skill-list-empty {
  padding: 0.2rem 0.3rem;
  opacity: 0.75;
}

.skill-option {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.15rem 0.3rem;
  border-radius: 5px;
  cursor: pointer;
  overflow-wrap: anywhere;
}

.skill-option:hover {
  background: var(--color-background-mute, var(--color-background));
}

.skill-option.is-picked {
  background: color-mix(in srgb, currentColor 10%, transparent);
}

.skill-option.is-added {
  cursor: default;
  opacity: 0.55;
}

.skill-option input[type='checkbox'] {
  flex: 0 0 auto;
  width: 0.95rem;
  height: 0.95rem;
  min-height: 0;
  margin: 0;
  padding: 0;
  border: 0;
  background: none;
  accent-color: var(--color-heading, currentColor);
}

.skill-option-label {
  min-width: 0;
}

.skill-option-flag {
  white-space: nowrap;
  opacity: 0.8;
}

.skill-list-foot {
  opacity: 0.75;
}
</style>
