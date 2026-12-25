<script setup lang="ts">
import { computed, ref } from 'vue'
import type { BangbooBuffDoc } from '@/types/calculator'
import ArcadeIcon from './ArcadeIcon.vue'
import ArcadeLayer from './ArcadeLayer.vue'
import ArcadeBangbooRefine from './ArcadeBangbooRefine.vue'
import CalculatorAvatar from './CalculatorAvatar.vue'

const props = defineProps<{ items: BangbooBuffDoc[]; selectedId: string }>()
const refine = defineModel<number>('refine', { required: true })
const emit = defineEmits<{ select: [id: string] }>()
const open = ref(false)
const search = ref('')
const selected = computed(() => choices.value.find(item => item.id === props.selectedId && item.id !== 'none'))
const choices = computed(() => [
  ...props.items.filter(item => item.id !== 'none'),
  { id: 'none', name: '不佩戴', avatar_image: null },
])
const filtered = computed(() => choices.value.filter(item => item.id === 'none' || item.name.includes(search.value.trim())))
</script>

<template>
  <section id="damage-bangboo" class="lineup-bangboo" aria-label="邦布">
    <button type="button" class="bangboo-current" aria-haspopup="dialog" @click="search = ''; open = true">
      <CalculatorAvatar v-if="selected" :avatar-image="selected.avatar_image" :name="selected.name" />
      <ArcadeIcon v-else name="empty" :size="38" />
      <span>邦布 <ArcadeIcon name="down" :size="14" /></span>
      <strong :title="selected?.name">{{ selected?.name || '不佩戴' }}</strong>
    </button>
    <div class="bangboo-choices" role="group" aria-label="快捷选择邦布">
      <button v-for="item in choices" :key="item.id" type="button" :aria-label="item.name" :title="item.name"
        :aria-pressed="selectedId === item.id" @click="emit('select', item.id)">
        <CalculatorAvatar v-if="item.id !== 'none'" :avatar-image="item.avatar_image" :name="item.name" />
        <ArcadeIcon v-else name="empty" />
        <i v-if="selectedId === item.id"><ArcadeIcon name="check" :size="14" /></i>
      </button>
    </div>
    <ArcadeBangbooRefine v-model="refine" :disabled="!selected" />
    <ArcadeLayer v-if="open" open kind="sheet" title="选择邦布" icon="team" @close="open = false">
      <div class="bangboo-picker">
        <input v-model="search" type="search" placeholder="搜索邦布…" aria-label="搜索邦布" />
        <div class="bangboo-grid">
          <button v-for="item in filtered" :key="item.id" type="button" :aria-pressed="selectedId === item.id"
            @click="emit('select', item.id)">
            <CalculatorAvatar v-if="item.id !== 'none'" :avatar-image="item.avatar_image" :name="item.name" />
            <ArcadeIcon v-else name="empty" :size="40" />
            <b>{{ item.name }}</b>
            <ArcadeIcon v-if="selectedId === item.id" name="check" />
          </button>
          <p v-if="search.trim() && filtered.length === 1">没有匹配的邦布</p>
        </div>
      </div>
      <template #footer>
        <strong>{{ selected?.name || '不佩戴' }}</strong>
        <ArcadeBangbooRefine v-model="refine" :disabled="!selected" />
        <button type="button" class="arc-btn arc-primary" @click="open = false">完成</button>
      </template>
    </ArcadeLayer>
  </section>
</template>
