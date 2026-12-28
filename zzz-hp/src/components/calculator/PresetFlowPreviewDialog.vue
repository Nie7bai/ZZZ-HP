<script setup lang="ts">
import { computed } from 'vue'
import ArcadeIcon from './ArcadeIcon.vue'
import SkillFlowCard from './SkillFlowCard.vue'
import SkillFlowDialog from './SkillFlowDialog.vue'
import type { Skill, SkillGroup } from '@/types/calculator'
import { buildPresetFlowPreview } from '@/utils/presetFlowPreview'
import { skillTypeIcon } from '@/utils/skillTypeIcons'

const props = defineProps<{
  arcade: boolean
  group: SkillGroup
  ownerAgentId: string
  ownerName: string
  element: string
  findSkill: (id: string) => Skill | null
}>()
const emit = defineEmits<{ close: [] }>()
const preview = computed(() => buildPresetFlowPreview(props.group, props.findSkill, props.ownerAgentId, props.element))
function typeIconFor(skill: Skill | null) {
  return props.arcade ? skillTypeIcon(skill) : undefined
}
</script>

<template>
  <SkillFlowDialog :arcade="arcade" label="预设招式组预览" @close="emit('close')">
    <div class="skill-detail-panel flow-preset-preview-panel" :role="arcade ? undefined : 'dialog'"
      :aria-modal="arcade ? undefined : true" aria-label="预设招式组预览">
      <header class="skill-detail-head">
        <i v-if="arcade"><ArcadeIcon name="book" /></i>
        <h3>预设预览 · {{ ownerName }}</h3>
        <button type="button" class="close-btn" aria-label="关闭预设预览" @click="emit('close')">×</button>
      </header>
      <div class="skill-detail-body flow-preset-preview-body">
        <p class="flow-preset-preview-summary">
          共 {{ preview.totalRows }} 行 · 仅展示，不参与计算
          <span v-if="preview.invalidMembers" class="flow-preset-preview-warn"> · {{ preview.invalidMembers }} 个成员不可用</span>
        </p>
        <p v-if="preview.issue" class="flow-preset-preview-warn" role="alert">{{ preview.issue }}</p>
        <ul class="flow-preset-preview-list">
          <SkillFlowCard v-for="(row, index) in preview.rows" :key="row.key"
            :arcade="arcade ? 'flow' : undefined"
            readonly
            compact
            :can-open="false"
            :index="index + 1"
            :name="row.name"
            :type-icon="typeIconFor(row.skill)"
            :count="1"
            :stagger="false"
            :row-draggable="false"
            :skip="row.invalid"
            :skip-reason="row.reason"
            :name-tooltip-enabled="false"
          />
        </ul>
        <p v-if="preview.truncated" class="flow-preset-preview-more">
          其余 {{ preview.totalRows - preview.rows.length }} 行未在预览中显示
        </p>
      </div>
    </div>
  </SkillFlowDialog>
</template>

<style scoped>
.skill-detail-panel {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: min(760px, calc(100vw - 2rem));
  min-height: 0;
  max-height: min(80vh, 680px);
  overflow: hidden;
  color: #e8edf5;
  background: #181d27;
  border: 1px solid #2a3038;
  border-radius: 12px;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
}
.skill-detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex: 0 0 auto;
  padding: 0.75rem 1.1rem;
  border-bottom: 1px solid #2a3038;
}
.skill-detail-head h3 {
  margin: 0;
  font-size: 0.95rem;
  color: #e8edf5;
}
.close-btn {
  display: grid;
  place-items: center;
  width: 2rem;
  height: 2rem;
  font-size: 1.2rem;
  line-height: 1;
  color: #d5dae4;
  cursor: pointer;
  background: #0f1217;
  border: 1px solid #2d323a;
  border-radius: 8px;
}
.close-btn:hover {
  color: #e8edf5;
  border-color: #c9a55c;
}
.skill-detail-body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  padding: 0.95rem 1.1rem 1.15rem;
  overflow: auto;
  overscroll-behavior: contain;
}
.flow-preset-preview-summary {
  margin: 0;
  font-size: 12px;
  opacity: 0.85;
}
.flow-preset-preview-warn {
  margin: 0;
  color: #dd643b;
  opacity: 1;
}
.flow-preset-preview-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.flow-preset-preview-more {
  margin: 0;
  opacity: 0.75;
}
:global([data-theme='light']) .skill-detail-panel {
  color: #1c212a;
  background: #fff;
  border-color: #d7dde6;
  box-shadow: 0 18px 48px rgba(40, 48, 60, 0.18);
}
:global([data-theme='light']) .skill-detail-head {
  background: #f7f8fb;
  border-color: #e4e8ef;
}
:global([data-theme='light']) .skill-detail-head h3 {
  color: #2b3038;
}
</style>
