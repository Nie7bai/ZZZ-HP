<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import type { BuffSkillTarget, Skill, SkillTypeId, StoredBuffSkillTarget } from '@/types/calculator'
import { formatSkillTargetBracket } from '@/utils/buffEffect'
import { SKILL_TYPE_OPTIONS } from '@/utils/skillTypes'

const props = defineProps<{
  targets: StoredBuffSkillTarget[]
  agentId?: string
  pendingReview?: boolean
  disabled?: boolean
}>()
const emit = defineEmits<{
  add: [target: BuffSkillTarget]
  remove: [index: number]
  clear: []
}>()

const { agents, skills, skillTargetMigrationIndex, skillSubcategories } = storeToRefs(useCalculatorBuffStore())
const mode = ref<'skillType' | 'skill'>('skillType')
const menuOpen = ref(false)
const skillType = ref<SkillTypeId>('basic')
const search = ref('')
const skillId = ref('')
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

function targetLabel(target: StoredBuffSkillTarget) {
  if ('kind' in target && target.kind === 'skill') {
    const skill = skillsById.value.get(target.skillId)
    return skill ? skillLabel(skill) : target.skillId
  }
  return formatSkillTargetBracket(target, skillSubcategories.value).slice(1, -1)
}

function invalidTarget(target: StoredBuffSkillTarget) {
  return skillTargetMigrationIndex.value != null &&
    'kind' in target && target.kind === 'skill' && !skillsById.value.has(target.skillId)
}

const nextTarget = computed<BuffSkillTarget | null>(() => {
  if (mode.value === 'skillType') return { kind: 'skillType', skillType: skillType.value }
  if (availableSkills.value.some((skill) => skill.id === skillId.value)) {
    return { kind: 'skill', skillId: skillId.value }
  }
  return null
})

const canAdd = computed(() => {
  const next = nextTarget.value
  if (!next) return false
  return props.pendingReview || !props.targets.some((target) => {
    if (!('kind' in target)) return false
    return next.kind === 'skill'
      ? target.kind === 'skill' && target.skillId === next.skillId
      : target.kind === 'skillType' && target.skillType === next.skillType
  })
})

function changeMode(next: 'skillType' | 'skill') {
  mode.value = next
  if (next === 'skill') void nextTick(() => searchInput.value?.focus())
}

function closeMenu(restoreFocus = false) {
  menuOpen.value = false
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

function addTarget() {
  if (!canAdd.value || !nextTarget.value || props.disabled) return
  emit('add', nextTarget.value)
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
      :title="'kind' in target && target.kind === 'skill' ? target.skillId : undefined"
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
        <select v-model="skillId" aria-label="指定招式" :size="Math.min(6, availableSkills.length || 1)">
          <option v-if="!availableSkills.length" value="" disabled>未找到招式</option>
          <option v-else-if="availableSkills.length === 1" value="" disabled>请选择招式</option>
          <option v-for="skill in availableSkills" :key="skill.id" :value="skill.id">
            {{ skillLabel(skill) }} · {{ skill.id }}
          </option>
        </select>
      </template>
      <button type="button" class="target-button confirm-target" :disabled="!canAdd" @click="addTarget">添加条件</button>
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
</style>
