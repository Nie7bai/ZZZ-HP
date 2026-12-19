<script setup lang="ts">
import type { AffixAttributeLimit } from '@/utils/affixAttributeLimits'
import AttributeLimitEditor from './AttributeLimitEditor.vue'
import GearDisclosure from './GearDisclosure.vue'

const limits = defineModel<AffixAttributeLimit[]>({ required: true })
defineProps<{
  events: { id: string; label: string }[]
  fields: { key: string; label: string }[]
  disabled?: boolean
}>()
</script>

<template>
  <GearDisclosure
    arcade
    wide
    title="属性约束"
    :disabled="disabled"
    :summary="limits.length ? limits.length + ' 项' : '不限'"
  >
    <p>
      筛选组合排行和理论求解结果。事件按当前角色当次出手的面板判断。单槽和手动试算仍可查看未达标的结果。
    </p>
    <AttributeLimitEditor v-model="limits" :limit-events="events" :limit-fields="fields" />
  </GearDisclosure>
</template>
