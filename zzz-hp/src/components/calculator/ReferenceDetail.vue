<script setup lang="ts">
import DiscSetText from './DiscSetText.vue'
import { computed, nextTick, ref, watch } from 'vue'
import ArcadeIcon from './ArcadeIcon.vue'
import ArcadeLayer from './ArcadeLayer.vue'
import CalculatorAvatar from './CalculatorAvatar.vue'
import BuffRichText from './BuffRichText.vue'
import SkillTypeIcon from './SkillTypeIcon.vue'
import type { SkillTypeIconInfo } from '@/utils/skillTypeIcons'
import {
  rankText, referenceRows, sourceTypes, visibleGroups, type ReferenceEntry,
} from '@/components/calculator/calculatorReference'

const props = defineProps<{
  entry: ReferenceEntry
  equipped?: number
  focusKey?: string
}>()
const rank = defineModel<number>('rank', { required: true })
const cumulative = defineModel<boolean>('cumulative', { required: true })
const emit = defineEmits<{ lookup: [stat: string] }>()
const list = ref<HTMLElement>()
const skillList = ref<{ source: string; skills: { key: string; label: string; icon?: SkillTypeIconInfo }[] } | null>(null)
const noteIndex = ref<number | null>(null)
const groups = computed(() => visibleGroups(props.entry, rank.value, cumulative.value))
const ranks = computed(() => {
  const values = props.entry.groups.map(group => group.rank)
  return props.entry.kind === 'disc' ? [0, ...values] : values
})
const title = computed(() => {
  if (props.entry.kind === 'agent') return '影画'
  return props.entry.kind === 'disc' ? '套装' : '精炼'
})
const blocks = computed(() => groups.value.flatMap(group => {
  const rows = referenceRows(props.entry, [group])
  return group.blocks.map((block, index) => ({
    key: group.rank + '/' + index, block, rank: group.rank,
    rows: rows.filter(row => row.block === block),
  }))
}))
const overview = computed(() => {
  if (props.entry.kind === 'agent') return '辅助需求　' + props.entry.summary
  if (props.entry.kind === 'wengine') return props.entry.summary
  const labels = [...new Set(blocks.value.flatMap(block => block.rows.map(row => row.label)))]
  return '增益属性　' + (labels.join('、') || '暂无数值条目')
})
function blockName(name: string, level: number) {
  const label = rankText(props.entry.kind, level).replaceAll(' ', '')
  return !name || name.replaceAll(' ', '') === label || name === '影画' + level ? props.entry.name : name
}
function paragraphs(text: string) {
  // 不拆分跨行的游戏富文本标签。
  return text.includes('<color=') ? [text] : text.split(/\r?\n+/).filter(line => line.trim())
}
const notes = computed(() => {
  const entry = props.entry
  const sections = []
  if (entry.note?.trim()) sections.push({ title: sourceTypes[entry.kind] + '注释', text: entry.note })
  if (entry.summary && entry.summary !== '未设置') {
    sections.push({ title: entry.kind === 'agent' ? '辅助需求' : '基础属性', text: entry.summary })
  }
  if (entry.kind === 'wengine') {
    sections.push({ title: '佩戴限制', text: '基础属性计入局外面板。异职佩戴时，固定增益和精炼增益不生效。' })
  }
  for (const group of groups.value) {
    const level = rankText(entry.kind, group.rank)
    if (group.note?.trim()) sections.push({ title: level + '注释', text: group.note })
    for (const block of group.blocks) {
      if (block.note?.trim()) sections.push({ title: level + ' · ' + (block.name || '增益'), text: block.note, block })
    }
  }
  return sections
})
const notesBody = ref<HTMLElement>()
async function openNotes(index: number) {
  noteIndex.value = index
  await nextTick()
  const body = notesBody.value
  const target = body?.children[index]
  if (body && target) body.scrollTop += target.getBoundingClientRect().top - body.getBoundingClientRect().top - 12
}

// 仅滚动内部列表，避免查阅命中项时带动全局栏或弹窗背后的结果。
watch([() => props.entry, rank, cumulative, () => props.focusKey], async () => {
  noteIndex.value = null
  skillList.value = null
  await nextTick()
  const body = list.value
  if (!body) return
  const hit = body.querySelector('.ref-match')
  if (!hit) {
    body.scrollTop = 0
    return
  }
  // 优先把招式名和命中效果一起展示。超长效果组则以命中行为中心。
  const row = hit.getBoundingClientRect()
  const headerTop = hit.closest('.ref-block')?.getBoundingClientRect().top ?? row.top
  const start = row.bottom - headerTop <= body.clientHeight
    ? headerTop : row.top - Math.max(0, (body.clientHeight - row.height) / 2)
  body.scrollTop += start - body.getBoundingClientRect().top
}, { immediate: true, flush: 'post' })
</script>

<template>
  <div class="ref-reader" :data-kind="entry.kind">
    <header class="ref-hero">
      <CalculatorAvatar v-if="entry.avatar" class="ref-poster" :avatar-image="entry.avatar" :name="entry.name" aria-hidden="true" />
      <CalculatorAvatar class="ref-portrait" :avatar-image="entry.avatar" :name="entry.name" />
      <div class="ref-id">
        <h3 :title="entry.name">{{ entry.name }}</h3>
        <span>{{ entry.meta }}</span>
        <small><ArcadeIcon :name="equipped == null ? 'book' : 'team'" :size="14" />
          <template v-if="equipped == null">未编入队伍</template>
          <template v-else><span class="ref-equipped-label">队内配置 ·</span>{{ rankText(entry.kind, equipped) }}</template>
        </small>
      </div>
      <slot name="directory" />
    </header>
    <div class="ref-ranks">
      <b><span v-if="entry.kind !== 'disc'">预览</span>{{ title }}</b>
      <div class="ref-track" :aria-label="title">
        <button v-for="value in ranks" :key="value" type="button" :aria-pressed="rank === value"
          :aria-label="'预览' + rankText(entry.kind, value)" @click="rank = value">
          {{ entry.kind === 'agent' ? value : rankText(entry.kind, value) }}
        </button>
      </div>
      <label v-if="entry.kind === 'agent'"><input v-model="cumulative" type="checkbox" />含低阶<span>叠加</span></label>
    </div>
    <div class="ref-overview" :title="overview">
      <span>{{ overview }}</span>
      <small v-if="entry.kind === 'wengine'">异职佩戴仅基础属性生效</small>
    </div>
    <div class="ref-subhead">
      <h4>增益效果</h4><span class="ref-count">{{ blocks.length }}</span>
      <button type="button" class="ref-note-btn" :disabled="!notes.length" @click="openNotes(0)">
        <ArcadeIcon name="book" :size="16" />{{ notes.length ? '查看注释' : '暂无注释' }}
      </button>
    </div>
    <div ref="list" class="ref-body ref-effects">
      <article v-for="{ block, rows, rank: sourceRank, key } in blocks" :key="key" class="ref-block">
        <div class="ref-block-title">
          <span>{{ rankText(entry.kind, sourceRank) }}</span>
          <strong>{{ blockName(block.name, sourceRank) }}</strong>
          <button v-if="block.note?.trim()" type="button" class="ref-note-btn"
            :aria-label="'查看' + (block.name || entry.name) + '注释'" @click="openNotes(notes.findIndex(n => n.block === block))">
            <ArcadeIcon name="book" :size="15" />注释
          </button>
        </div>
        <div v-for="row in rows" :key="row.key" class="ref-effect" :class="{ 'ref-match': focusKey === row.key }">
          <b class="ref-target"><ArcadeIcon :name="row.effect.applyTarget === 'self' ? 'enemy' : 'team'" :size="15" />{{ row.target }}</b>
          <button type="button" class="ref-value" :title="'检索提供「' + row.label + '」的来源'" @click="emit('lookup', row.effect.stat)">
            <span>{{ row.label }}</span><strong>{{ row.amount }}</strong>
          </button>
          <div class="ref-criteria">
            <template v-if="row.skillItems.length > 1">
              <button type="button" class="ref-range"
                @click="skillList = { source: blockName(block.name, sourceRank), skills: row.skillItems }">
                适用 {{ row.skillItems.length }} 项<ArcadeIcon name="go" :size="14" />
              </button>
              <span>{{ row.limits }}</span>
            </template>
            <span v-else>{{ row.condition }}</span>
          </div>
          <small v-if="row.explanation">{{ row.explanation }}</small>
        </div>
        <div v-if="!rows.length" class="ref-only-note">仅有说明，暂无数值条目</div>
      </article>
      <div v-if="!blocks.length" class="ref-empty">
        <ArcadeIcon name="book" :size="31" />
        <b>该{{ title }}暂无增益效果</b>
        <button v-if="entry.kind === 'agent' && rank && !cumulative" type="button" class="arc-btn" @click="cumulative = true">查看含低阶增益</button>
      </div>
    </div>
    <ArcadeLayer v-if="skillList" open kind="sheet" icon="list" class="ref-skill-list"
      title="适用招式与类型" @close="skillList = null">
      <h4><DiscSetText v-if="entry.kind === 'disc'" :text="entry.name" /><template v-else>{{ entry.name }}</template> · {{ skillList.source }}</h4>
      <ol><li v-for="item in skillList.skills" :key="item.key">
        <SkillTypeIcon v-if="item.icon" :icon="item.icon" />{{ item.label.slice(1, -1) }}
      </li></ol>
    </ArcadeLayer>
    <ArcadeLayer v-if="noteIndex !== null" class="ref-notes" open kind="sheet" icon="list"
      title="资料注释" @close="noteIndex = null">
      <template #actions>
        <strong class="ref-notes-name">
          <DiscSetText v-if="entry.kind === 'disc'" :text="entry.name" />
          <template v-else>{{ entry.name }}</template>
        </strong>
      </template>
      <div ref="notesBody" class="ref-body ref-notes-body">
        <article v-for="(note, index) in notes" :key="index">
          <h4>{{ note.title }}</h4>
          <p v-for="(line, lineIndex) in paragraphs(note.text)" :key="lineIndex"><BuffRichText :text="line" /></p>
        </article>
      </div>
    </ArcadeLayer>
  </div>
</template>
