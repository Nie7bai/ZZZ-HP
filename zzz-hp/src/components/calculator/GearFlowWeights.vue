<script setup lang="ts">
import GearDisclosure from './GearDisclosure.vue'

defineProps<{
  arcade: boolean
  flows?: { id: string; name: string; current: boolean }[]
  weights: ReadonlyMap<string, number>
  busy: boolean
}>()
const extraFlowIds = defineModel<string[]>({ required: true })
defineEmits<{ weight: [id: string, event: Event] }>()
</script>

<template>
  <GearDisclosure
    v-if="flows && flows.length > 1"
    :arcade="arcade"
    class="theory-loadout"
    title="参与流程"
    :summary="1 + extraFlowIds.length + ' 条流程'"
    :disabled="busy"
  >
    <p>按各流程相对原配装的提升率加权。库存求解和理论求解共用此选择，事件约束只限制当前流程。</p>
    <div v-for="flow in flows" :key="flow.id" class="theory-controls">
      <label v-if="flow.current">{{ flow.name }}（当前）</label>
      <label v-else
        ><input v-model="extraFlowIds" type="checkbox" :value="flow.id" /> {{ flow.name }}</label
      >
      <label v-if="extraFlowIds.length && (flow.current || extraFlowIds.includes(flow.id))">
        权重
        <input
          type="number"
          min="0"
          step="any"
          :value="weights.get(flow.id) ?? 1"
          @input="$emit('weight', flow.id, $event)"
        />
      </label>
    </div>
  </GearDisclosure>
</template>
