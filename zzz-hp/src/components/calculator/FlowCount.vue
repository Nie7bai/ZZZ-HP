<script setup lang="ts">
defineProps<{ count: number; stagger?: boolean; label: string; readonly?: boolean }>()
const emit = defineEmits<{ count: [value: number]; stagger: [value: boolean] }>()
function setCount(event: Event) {
  const input = event.target as HTMLInputElement
  const value = Math.max(0, Math.floor(input.valueAsNumber || 0))
  if (input.value !== String(value)) input.value = String(value)
  emit('count', value)
}
</script>

<template>
  <template v-if="readonly">
    <span class="af-step af-step--readonly" :aria-label="label + '次数 ' + count">×{{ count }}</span>
    <span class="af-phase" :aria-label="label + (stagger ? '失衡' : '常态')" :aria-pressed="stagger ? 'true' : 'false'">
      <i aria-hidden="true" />{{ stagger ? '失衡' : '常态' }}
    </span>
  </template>
  <template v-else>
    <span class="af-step" @click.stop>
      <button type="button" :aria-label="'减少' + label + '次数'" :disabled="!count" @click="emit('count', count - 1)">−</button>
      <input class="sf-count" type="number" min="0" :value="count" :aria-label="label + '次数'"
        @change="setCount" @keydown.enter="($event.target as HTMLInputElement).blur()" />
      <button type="button" :aria-label="'增加' + label + '次数'" @click="emit('count', count + 1)">+</button>
    </span>
    <slot />
    <button type="button" class="af-phase" :aria-label="label + '失衡'" :aria-pressed="!!stagger"
      @click.stop="emit('stagger', !stagger)">
      <i aria-hidden="true" />{{ stagger ? '失衡' : '常态' }}
    </button>
  </template>
</template>
