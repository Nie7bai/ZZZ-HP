<script setup lang="ts">
import { computed, ref } from 'vue'
import ArcadeLayer from './ArcadeLayer.vue'
import BuffRichText from './BuffRichText.vue'
import { splitBuffNoteParagraphs } from '@/utils/buffRichText'

const props = defineProps<{ title: string; note: string }>()
const paragraphs = computed(() => splitBuffNoteParagraphs(props.note))
const reading = ref(false)
</script>

<template>
  <button class="arc-note-trigger" type="button" aria-haspopup="dialog" :aria-label="title + ' · 查看说明'"
    @click="reading = true">说明</button>
  <ArcadeLayer v-if="reading" open class="arc-note" kind="sheet" icon="buff" title="增益说明" @close="reading = false">
    <h4>{{ title }}</h4>
    <p v-for="(paragraph, index) in paragraphs" :key="index"><BuffRichText :text="paragraph" /></p>
  </ArcadeLayer>
</template>

<style scoped>
.arc-note-trigger {
  flex: none;
  align-self: center;
  padding: 6px 12px;
  border: 1px solid var(--arc-control-border);
  border-radius: 20px;
  color: var(--arc-ink);
  background: var(--arc-control);
  font-weight: 750;
  font-size: 13px;
  line-height: 1.4;
  cursor: pointer;
}
.arc-note-trigger:hover { border-color: #a1810c; background: var(--arc-selected) }
.arc-note h4 { font-size: var(--arc-heading-size); margin: 0 0 10px; overflow-wrap: anywhere }
.arc-note p { margin: 0 0 12px }
.arc-note p:last-child { margin-bottom: 0 }
.arc-note .buff-rich-text { color: var(--arc-ink); font-size: 14px; line-height: 1.9 }
</style>
