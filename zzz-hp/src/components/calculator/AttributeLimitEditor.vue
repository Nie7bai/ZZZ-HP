<script setup lang="ts">
import type { AffixAttributeLimit } from '@/utils/affixAttributeLimits'
const attributeLimits = defineModel<AffixAttributeLimit[]>({ required: true })
defineProps<{
  limitEvents: { id: string; label: string }[]
  limitFields: { key: string; label: string }[]
}>()
</script>
<template>
  <div v-for="(rule, index) in attributeLimits" :key="index" class="theory-controls">
    <select v-model="rule.eventId" aria-label="比较范围">
      <option value="">局外面板</option>
      <option
        v-if="rule.eventId && !limitEvents.some((e) => e.id === rule.eventId)"
        :value="rule.eventId"
      >
        事件已失效，请重选
      </option>
      <option v-for="event in limitEvents" :key="event.id" :value="event.id">{{ event.label }}</option>
    </select>
    <select v-model="rule.key" aria-label="属性">
      <option v-for="field in limitFields" :key="field.key" :value="field.key">{{ field.label }}</option>
    </select>
    <select v-model="rule.mode" aria-label="限制方式">
      <option value="min">最低</option>
      <option value="max">最高</option>
      <option value="maintain">不低于原值</option>
    </select>
    <input
      v-if="rule.mode !== 'maintain'"
      v-model.number="rule.threshold"
      type="number"
      step="any"
      placeholder="输入数值"
      aria-label="属性限值"
    />
    <button type="button" class="ghost-btn" @click="attributeLimits.splice(index, 1)">移除</button>
  </div>
  <button
    type="button"
    class="chip"
    @click="attributeLimits.push({ key: 'impact', mode: 'min', threshold: '', eventId: '' })"
  >
    ＋ 添加限制
  </button>
</template>
<style scoped>
.theory-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 0;
  flex-wrap: wrap;
}
select,
input,
button {
  background: transparent;
  color: inherit;
  border: 1px solid #8887;
  border-radius: 7px;
  padding: 6px;
  max-width: 100%;
}
input {
  width: 9em;
}
button {
  cursor: pointer;
}
option {
  background: Canvas;
  color: CanvasText;
}
</style>
