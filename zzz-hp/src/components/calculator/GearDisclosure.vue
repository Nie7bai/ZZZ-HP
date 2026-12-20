<script setup lang="ts">
import { ref } from 'vue'
import ArcadeLayer from './ArcadeLayer.vue'
import ArcadeIcon from './ArcadeIcon.vue'

defineOptions({ inheritAttrs: false })
defineProps<{
  arcade?: boolean
  title: string
  summary?: string
  help?: boolean
  flat?: boolean
  disabled?: boolean
  completionIssue?: string
  wide?: boolean
}>()
const open = ref(false)
</script>

<template>
  <template v-if="arcade">
    <button
      type="button"
      :class="help ? 'ag-help' : 'ag-disclose'"
      :aria-label="help ? title : undefined"
      :aria-expanded="open"
      :disabled="disabled"
      aria-haspopup="dialog"
      @click="open = true"
    >
      <template v-if="help">?</template>
      <template v-else>
        {{ title }}<slot name="badge" />
        <span v-if="summary">{{ summary }}</span>
        <ArcadeIcon name="go" :size="14" />
      </template>
    </button>
    <ArcadeLayer
      v-if="open"
      :open="open"
      icon="gear"
      :title="title"
      :kind="wide ? 'wide' : 'sheet'"
      @close="open = false"
    >
      <div class="ag-options" v-bind="$attrs"><slot /></div>
      <template #footer>
        <span v-if="completionIssue" class="ag-completion-issue" role="status">{{ completionIssue }}</span>
        <button type="button" class="ag-primary" :disabled="!!completionIssue" @click="open = false">完成</button>
      </template>
    </ArcadeLayer>
  </template>
  <slot v-else-if="flat" />
  <details v-else v-bind="$attrs">
    <summary>
      <slot name="label"
        >{{ title }}<template v-if="summary"> · {{ summary }}</template></slot
      >
    </summary>
    <slot />
  </details>
</template>

<style scoped>
.ag-completion-issue { margin-right: auto; color: #973815; font-size: 13px; font-weight: 800 }
.ag-primary:disabled { opacity: .5; cursor: not-allowed }
</style>
