<script setup lang="ts">
import { useId } from 'vue'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'

defineProps<{
  title: string
  icon: InstanceType<typeof ArcadeIcon>['$props']['name']
  description?: string
}>()
const helpId = useId()
</script>

<template>
  <header class="admin-heading">
    <h1>
      <i><ArcadeIcon :name="icon" :size="22" /></i>{{ title }}
      <button v-if="description" type="button" class="admin-help" :popovertarget="helpId"
        :aria-label="title + '说明'">?</button>
    </h1>
    <div v-if="description" :id="helpId" class="admin-explainer" popover>{{ description }}</div>
    <div v-if="$slots.default" class="admin-sections"><slot /></div>
    <div v-if="$slots.actions" class="admin-actions"><slot name="actions" /></div>
  </header>
</template>
