<script setup lang="ts">
import { computed } from 'vue'
import BuffRichText from './BuffRichText.vue'
import { splitBuffNoteParagraphs } from '@/utils/buffRichText'

const props = defineProps<{
  text?: string | null
  /** 需要在正文里用 <mark> 标出的片段（如管理端当前效果对应的数值） */
  highlight?: string | null
}>()

type NotePart = { text: string; mark: boolean }

const paragraphs = computed<NotePart[][]>(() =>
  splitBuffNoteParagraphs(props.text).map((paragraph) => {
    const highlight = props.highlight
    if (!highlight) return [{ text: paragraph, mark: false }]
    const index = paragraph.indexOf(highlight)
    if (index < 0) return [{ text: paragraph, mark: false }]
    const parts: NotePart[] = []
    if (index > 0) parts.push({ text: paragraph.slice(0, index), mark: false })
    parts.push({ text: highlight, mark: true })
    const rest = paragraph.slice(index + highlight.length)
    if (rest) parts.push({ text: rest, mark: false })
    return parts
  }),
)
</script>

<template>
  <span class="buff-note-paragraphs">
    <span v-for="(parts, index) in paragraphs" :key="index" class="buff-note-paragraph">
      <template v-for="(part, partIndex) in parts" :key="partIndex">
        <mark v-if="part.mark"><BuffRichText :text="part.text" /></mark>
        <BuffRichText v-else :text="part.text" />
      </template>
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
