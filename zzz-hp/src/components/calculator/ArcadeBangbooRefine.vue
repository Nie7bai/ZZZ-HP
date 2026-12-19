<script setup lang="ts">
import ArcadeIcon from './ArcadeIcon.vue'

defineProps<{ disabled: boolean }>()
const level = defineModel<number>({ required: true })
</script>

<template>
  <div class="bangboo-stars" role="group" aria-label="邦布精炼">
    <span>精炼</span>
    <button v-for="n in 5" :key="n" type="button" :aria-label="'邦布精炼 ' + n + ' 级'"
      :aria-pressed="!disabled && n === level" :disabled="disabled" :class="{ filled: !disabled && n <= level }"
      @click="level = n">
      <ArcadeIcon name="star" :size="18" />
    </button>
    <b>{{ disabled ? '—' : '精' + level }}</b>
  </div>
</template>
