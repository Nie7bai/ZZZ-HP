<script setup lang="ts">
import { computed } from 'vue'
import BuffRichText from './BuffRichText.vue'
import { splitBuffNoteParagraphs } from '@/utils/buffRichText'

const props = defineProps<{ text?: string | null }>()
const paragraphs = computed(() => splitBuffNoteParagraphs(props.text))
</script>

<template>
  <span class="buff-note-paragraphs">
    <span v-for="(paragraph, index) in paragraphs" :key="index" class="buff-note-paragraph">
      <BuffRichText :text="paragraph" />
    </span>
  </span>
</template>

<style scoped>
.buff-note-paragraph {
  display: block;
}

.buff-note-paragraph + .buff-note-paragraph {
  margin-top: 0.35em;
}
</style>
