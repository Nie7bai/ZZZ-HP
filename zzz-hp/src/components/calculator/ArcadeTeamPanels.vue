<script setup lang="ts">
import { computed, ref } from 'vue'
import ArcadeLayer from './ArcadeLayer.vue'
import type { SlotPanelPreview } from './TeamSlotSwitcher.vue'
import type { AgentBuffDoc } from '@/types/calculator'
import type { AgentPanelSourceKind } from '@/types/damageCalcHistory'
import { AGENT_PANEL_SOURCE_LABELS } from '@/utils/agentPanelSources'
import { EXTERNAL_PREVIEW_FIELDS, FINAL_PREVIEW_FIELDS, SHARPEN_PREVIEW_FIELD, externalPreviewFields, formatStat } from '@/utils/teamPanelPreview'
import { resourceRecoveryRows } from '@/utils/calculatorUi'

const props = defineProps<{
  subject: number | 'all'
  members: (AgentBuffDoc | undefined)[]
  previews: (SlotPanelPreview | null)[]
  active: number
  sources: (AgentPanelSourceKind | null)[]
}>()
defineEmits<{ close: []; edit: [index: number] }>()
const scope = ref<keyof SlotPanelPreview>('external')
const columns = computed(() => {
  if (props.subject !== 'all') return [
    { index: props.subject, title: '局外', key: 'external' as const },
    { index: props.subject, title: '局内', key: 'final' as const },
  ]
  return props.members.map((member, index) => ({
    index, title: member?.name || '空槽 0' + (index + 1), key: scope.value,
  }))
})
const rows = computed(() => {
  const fields = props.subject !== 'all'
    ? FINAL_PREVIEW_FIELDS
    : scope.value === 'external'
      ? (props.members.some((member) => member?.profession === '锋御')
          ? [...EXTERNAL_PREVIEW_FIELDS, SHARPEN_PREVIEW_FIELD]
          : EXTERNAL_PREVIEW_FIELDS)
      : FINAL_PREVIEW_FIELDS
  const sharp = (i: number) => props.members[i]?.profession === '锋御'
  return fields.filter(f => f.key !== 'sharpenCritDmgBonus' || columns.value.some(c => sharp(c.index)))
    .map(field => ({ label: field.label, cells: columns.value.map(({ index, key }) => {
      const panel = props.previews[index]?.[key]
      if (!panel || !props.members[index] || (field.key === 'sharpenCritDmgBonus' && !sharp(index))) return '—'
      if (key === 'external' && !externalPreviewFields(props.members[index]?.profession).some((item) => item.key === field.key)) return '—'
      return formatStat(field.key, panel[field.key])
    }) }))
})
const resources = computed(() => resourceRecoveryRows().map(({ label, key }) => ({
  label, cells: columns.value.map(({ index, key: scope }) => props.members[index] && props.previews[index]?.[scope]
    ? resourceRecoveryRows(props.members[index]?.basePanel).find(r => r.key === key)?.value : '—'),
})))
function sourceFor(i: number) {
  const source = props.sources[i]
  return source ? AGENT_PANEL_SOURCE_LABELS[source] : props.members[i] ? '未导入' : '—'
}
</script>

<template>
  <ArcadeLayer open kind="sheet" icon="grid" :title="subject === 'all' ? '全队面板' : members[subject]?.name + ' · 面板'"
    @close="$emit('close')">
    <template v-if="subject === 'all'" #actions>
      <div class="lineup-scope">
        <button type="button" :aria-pressed="scope === 'external'" @click="scope = 'external'">局外</button>
        <button type="button" :aria-pressed="scope === 'final'" @click="scope = 'final'">局内</button>
      </div>
    </template>
    <table class="lineup-panels">
      <thead><tr>
        <th scope="col">属性</th>
        <th v-for="col in columns" :key="col.index + col.key" scope="col"
          :class="{ current: subject === 'all' && active === col.index }">
          {{ col.title }}<small v-if="subject === 'all'">{{ sourceFor(col.index) }}</small>
        </th>
      </tr></thead>
      <tbody>
        <tr v-for="row in [...rows, ...resources]" :key="row.label">
          <th scope="row">{{ row.label }}</th>
          <td v-for="(cell, index) in row.cells" :key="index">{{ cell }}</td>
        </tr>
      </tbody>
    </table>
    <template #footer>
      <span>{{ subject === 'all' ? '黄色标记当前编辑角色' : sourceFor(subject) }} · — 表示无对应数据</span>
      <button v-if="subject !== 'all'" type="button" class="arc-btn arc-primary" @click="$emit('edit', subject)">编辑面板</button>
    </template>
  </ArcadeLayer>
</template>
