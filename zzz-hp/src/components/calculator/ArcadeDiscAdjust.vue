<script setup lang="ts">
import { computed, ref } from 'vue'
import type { DriveDiscBuffDoc } from '@/types/calculator'
import type { DiscBuild } from '@/utils/driveDiscBuild'
import type { TeamSlot } from './DamageCalcPage.vue'
import ArcadeLayer from './ArcadeLayer.vue'
import DriveDiscEditor from './DriveDiscEditor.vue'
import DiscInventoryPicker from './DiscInventoryPicker.vue'
import CalculatorAvatar from './CalculatorAvatar.vue'

const props = defineProps<{
  sets: DriveDiscBuffDoc[]
  team: TeamSlot[]
  active: number
  agents: { id: string; name: string }[]
  profession?: string
  issue: string
  canCompare: boolean
  result: string
}>()
const draft = defineModel<DiscBuild>({ required: true })
const emit = defineEmits<{ close: []; compare: []; finish: [] }>()
const position = ref(1)
const slots = computed(() => Array.from({ length: 6 }, (_, i) => {
  const piece = draft.value.pieces.find(p => p.slot === i + 1)
  const set = piece && props.sets.find(s => s.id === piece.setId)
  return { set, name: piece ? set?.name || '未选套装' : '未装备' }
}))
</script>

<template>
  <ArcadeLayer open title="调整驱动盘" kind="sheet" icon="swap" class="disc-adjust" @close="emit('close')">
    <nav class="disc-positions" aria-label="驱动盘位置">
      <button v-for="({ name, set }, i) in slots" :key="i" type="button" :aria-pressed="position === i + 1"
        :aria-label="(i + 1) + ' 号位 · ' + name"
        :title="name" @click="position = i + 1">
        <b>{{ i + 1 }} 号位</b>
        <span class="position-set">
          <CalculatorAvatar v-if="set" :avatar-image="set.avatar_image" :name="name" aria-hidden="true" />
          <span>{{ name }}</span>
        </span>
      </button>
    </nav>
    <DriveDiscEditor v-model="draft" arcade :position="position" :sets="sets" four="none" two="none" :elemental="false"
      :profession="profession">
      <template #inventory>
        <DiscInventoryPicker v-model="draft" arcade :sets="sets" :team="team" :active="active" :agents="agents"
          :fixed-position="position" :profession="profession" />
      </template>
    </DriveDiscEditor>
    <p class="disc-adjust-note">副属性后的数字为强化次数，初始为 0。未满级盘填写当前主属性值。重新录入会清空该位置的草稿。</p>
    <template #footer>
      <div class="disc-adjust-status" role="status" :class="{ warning: issue }">
        {{ issue || result || '完成后返回角色草稿，确认角色配置后生效。' }}
      </div>
      <button v-if="canCompare" type="button" class="ghost" :disabled="!!issue" @click="emit('compare')">试算换盘</button>
      <button type="button" class="ghost" @click="emit('close')">取消</button>
      <button type="button" class="primary" :disabled="!!issue" @click="emit('finish')">完成调整</button>
    </template>
  </ArcadeLayer>
</template>

<style scoped>
.disc-adjust { --arc-sheet-height: min(635px,90dvh) }
.disc-adjust :deep(> .arc-layer-content) { scrollbar-gutter: stable }
.disc-positions {
  display: grid; grid-template-columns: repeat(6,minmax(0,1fr)); gap: 7px; margin: 0 0 12px;
}
.disc-positions button {
  display: grid; gap: 3px; text-align: left; font: inherit; padding: 7px 10px;
  cursor: pointer; background: var(--arc-control); box-shadow: var(--arc-control-shadow);
  color: var(--arc-ink); border: 1px solid var(--arc-control-border); border-radius: 12px;
}
.disc-positions button[aria-pressed="true"] {
  background: var(--arc-solid); border-color: #101112; box-shadow: 0 2px #101112;
}
.disc-positions button:hover { border-color: #775800 }
.position-set { display: flex; align-items: center; min-width: 0; gap: 4px; height: 20px }
.position-set .calculator-avatar { width: 19px; height: 19px; box-sizing: border-box }
.position-set > span:last-child {
  font-size: 12px; min-width: 0; white-space: nowrap; text-overflow: ellipsis; overflow: hidden;
}
.disc-adjust-note { font-size: 13px; color: var(--arc-secondary); margin: 12px 0 0 }
.disc-adjust-status {
  flex: 1; min-width: 0; height: 3em; overflow: auto; scrollbar-gutter: stable; align-content: center;
  font-size: 13px; color: var(--arc-ink); line-height: 1.5; font-weight: 700; font-variant-numeric: tabular-nums;
}
.disc-adjust-status.warning { color: #9b3600 }
@media (max-width: 720px) {
  .disc-positions { grid-template-columns: repeat(3,minmax(0,1fr)); gap: 5px }
  .disc-positions button { padding: 4px 7px; gap: 0 }
  dialog.disc-adjust :deep(> .arc-layer-content) { padding: 10px }
  dialog.disc-adjust :deep(> .arc-layer-foot) { flex-wrap: wrap; gap: 6px; justify-content: end; padding: 7px 9px 11px }
  .disc-adjust-status { flex: 1 0 100%; font-size: 12px }
  dialog.disc-adjust :deep(> .arc-layer-foot button) { font-size: 12px; padding-inline: 8px }
}
@media (max-width: 410px) {
  .disc-positions { grid-template-columns: repeat(2,minmax(0,1fr)) }
}
</style>
