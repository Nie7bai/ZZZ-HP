<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, watch } from 'vue'
import ArcadeIcon from './ArcadeIcon.vue'
import ArcadeLayer from './ArcadeLayer.vue'
import InfoTip from '@/components/common/InfoTip.vue'

const props = defineProps<{
  arcade?: boolean
  title: string
  settings: string
  context?: string
  hint?: string
  busy?: boolean
  target?: 'inventory' | 'theory'
  summary?: string
}>()
defineEmits<{ switch: [target: 'inventory' | 'theory'] }>()

const open = defineModel<boolean>('drawer', { default: false })
function closeDrawer() {
  open.value = false
}
function closeAfterAction(event: MouseEvent) {
  if ((event.target as Element).closest('button:not(.info-tip-dot)')) open.value = false
}
const narrow = ref(false)
let media: MediaQueryList | undefined
function syncWidth() {
  narrow.value = !!media?.matches
  if (!narrow.value) open.value = false
}
onMounted(() => {
  media = window.matchMedia?.('(max-width: 880px)')
  media?.addEventListener?.('change', syncWidth)
  syncWidth()
})
onBeforeUnmount(() => media?.removeEventListener?.('change', syncWidth))
watch(
  () => props.busy,
  (value) => {
    if (value) open.value = false
  },
)
</script>

<template>
  <!-- 经典版保持原有顺序，条件、草稿与结果都由原组件持有。 -->
  <template v-if="!arcade">
    <slot name="help" /><slot name="settings" :close="closeDrawer" /><slot name="actions" /><slot name="tools" /><slot />
  </template>
  <div v-else class="ag-split">
    <div v-if="narrow" class="ag-mobile">
      <strong>{{ summary || settings }}</strong>
      <button type="button" class="ag-primary" @click="open = true">
        <ArcadeIcon name="gear" :size="16" />{{ busy ? '查看进度' : '调整条件' }}
      </button>
    </div>
    <ArcadeLayer :inline="!narrow" :open="open" :title="settings" icon="gear" @close="open = false">
      <template #actions>
        <InfoTip v-if="hint" :label="settings + '说明'" :text="hint" />
        <slot name="help" />
      </template>
      <aside
        class="ag-panel ag-settings"
        :aria-label="settings"
        :tabindex="narrow ? -1 : undefined"
        :autofocus="narrow"
      >
        <header v-if="!narrow" class="ag-head">
          <h3>
            <i><ArcadeIcon name="gear" :size="19" /></i>{{ settings }}
          </h3>
          <InfoTip v-if="hint" :label="settings + '说明'" :text="hint" />
          <slot name="help" />
        </header>
        <div class="ag-fields">
          <div v-if="target" class="ag-switch" aria-label="求解目标">
            <button
              type="button"
              :disabled="busy"
              :aria-pressed="target === 'theory'"
              @click="$emit('switch', 'theory')"
            >
              理论求解
            </button>
            <button
              type="button"
              :disabled="busy"
              :aria-pressed="target === 'inventory'"
              @click="$emit('switch', 'inventory')"
            >
              库存求解
            </button>
          </div>
          <slot name="settings" :close="closeDrawer" />
        </div>
        <footer v-if="$slots.actions" class="ag-actions" @click="closeAfterAction">
          <slot name="actions" />
        </footer>
      </aside>
    </ArcadeLayer>
    <section class="ag-panel ag-report">
      <header class="ag-head">
        <h3>
          <i><ArcadeIcon :name="target === 'inventory' ? 'grid' : 'stat'" :size="19" /></i>{{ title }}
        </h3>
        <slot name="status" />
        <span class="ag-context">{{ context }}</span>
        <slot name="tools" />
      </header>
      <div class="ag-content"><slot /></div>
    </section>
  </div>
</template>
