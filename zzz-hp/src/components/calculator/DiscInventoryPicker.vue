<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { TeamSlot } from './DamageCalcPage.vue'
import { discBuildError, type DiscBuild, type DriveDiscPiece } from '@/utils/driveDiscBuild'
import { discSignature, equipDisc, mergeInventory, occupiedBy } from '@/utils/discInventory'
import { useDiscInventory } from '@/utils/useDiscInventory'
import DiscInventoryGrid from './DiscInventoryGrid.vue'
import type { DiscSetItem } from '@/components/calculator/discDisplay'
import ArcadeLayer from './ArcadeLayer.vue'
const props = defineProps<{
  arcade?: boolean
  fixedPosition?: number
  team: TeamSlot[]
  active: number
  sets: DiscSetItem[]
  profession?: string
  agents: { id: string; name: string }[]
}>()
const draft = defineModel<DiscBuild>({ required: true })
const { current, message, run, busy } = useDiscInventory()
const chosenPosition = ref(1)
const position = computed(() => props.fixedPosition ?? chosenPosition.value)
const show = ref(false)
const pieces = computed(() => props.fixedPosition
  ? draft.value.pieces.filter(piece => piece.slot === props.fixedPosition)
  : draft.value.pieces)
watch(position, () => { if (props.fixedPosition && current.value) message.value = '' })
const records = computed(() => new Map(current.value?.items.map((item) => [item.piece.id, item])))
function owner(id: string) {
  const i = occupiedBy(props.team, props.active, id)
  if (i < 0) return ''
  return props.agents.find((a) => a.id === props.team[i]?.agentId)?.name || '角色 ' + (i + 1)
}
function select(piece: DriveDiscPiece) {
  if (owner(piece.id)) return
  draft.value = equipDisc(draft.value, piece)
  show.value = false
  message.value = piece.slot + (props.arcade ? ' 号位已放入草稿，确认角色配置后生效' : ' 号位已放入草稿，确定导入后生效')
}
function changed(piece: DriveDiscPiece) {
  const saved = records.value.get(piece.id)
  return !!saved && discSignature(saved.piece) !== discSignature(piece)
}
const pending = ref<DriveDiscPiece | null>(null)
async function collect(piece: DriveDiscPiece, confirmed = false) {
  pending.value = null
  const error = discBuildError({ individual: true, pieces: [piece], extraPairs: [] })
  if (error) {
    message.value = error
    return
  }
  if (!props.sets.some((d) => d.id === piece.setId)) {
    message.value = '请先补全套装'
    return
  }
  if (owner(piece.id)) {
    message.value = '该盘正在由队友使用'
    return
  }
  const copy: DriveDiscPiece = JSON.parse(JSON.stringify(piece))
  const signature = discSignature(copy)
  if (props.arcade && !confirmed && current.value?.items.some(item =>
    item.piece.id !== copy.id && discSignature(item.piece) === signature)) {
    pending.value = copy
    return
  }
  const ok = await run((items) => {
    const merged = mergeInventory(items, [{ piece: copy, locked: false }])
    if (merged.similar && !props.arcade && !window.confirm('存在属性相同的其他盘，仍作为新盘入库？'))
      throw Error('已取消入库')
    return merged.items
  })
  if (ok) {
    if (
      draft.value.individual &&
      draft.value.pieces.some((p) => p.id === copy.id && discSignature(p) === signature)
    )
      select(copy)
    message.value = '已收录到仓库，关闭弹窗不会撤销入库'
  }
}
</script>
<template>
  <section class="inventory-picker" :class="{ 'inventory-position': fixedPosition }">
    <div class="bar">
      <strong>驱动盘仓库</strong>
      <select v-if="!fixedPosition" v-model="chosenPosition" aria-label="仓库位置">
        <option v-for="n in 6" :key="n" :value="n">{{ n }} 号位</option>
      </select>
      <button type="button" :disabled="!current || busy" @click="show = !show">
        {{ show ? '收起仓库' : '从仓库选盘' }}
      </button>
      <template v-if="!fixedPosition || (!busy && !current)">
        <button type="button" :disabled="busy" @click="run()">刷新</button>
        <a href="/drive-disc-inventory" target="_blank" rel="noopener">管理仓库 ↗</a>
      </template>
    </div>
    <p v-if="arcade || message" role="status">{{ message || '选盘先放入草稿，收录到仓库会立即保存。' }}</p>
    <ArcadeLayer v-if="pending" open kind="confirm" icon="grid" title="确认收录" @close="pending = null">
      仓库已有属性相同的驱动盘，仍要作为新盘入库吗？
      <template #footer>
        <button type="button" @click="pending = null">取消</button>
        <button type="button" class="primary" @click="collect(pending, true)">确认收录</button>
      </template>
    </ArcadeLayer>
    <template v-if="current">
      <div class="bar piece-record" v-for="p in pieces" :key="p.id">
        <span>{{ p.slot }} 号位</span>
        <template v-if="!p.inventory">
          <button v-if="!records.has(p.id)" type="button" :disabled="busy" @click="collect(p)">
            收录到仓库
          </button>
          <button
            v-else
            type="button"
            :disabled="!!owner(p.id)"
            @click="select(records.get(p.id)!.piece)"
          >
            使用已收录的仓库版本
          </button>
        </template>
        <template v-else-if="!records.has(p.id)">仓库中未找到，沿用方案快照</template>
        <template v-else-if="changed(p)"
          >仓库属性已变，沿用方案快照
          <button type="button" :disabled="!!owner(p.id)" @click="select(records.get(p.id)!.piece)">
            更新到草稿
          </button>
        </template>
        <span v-else>与仓库一致</span>
        <small :title="p.id">{{ p.id }}</small>
      </div>
      <ArcadeLayer v-if="show" open :inline="!arcade" kind="sheet" icon="grid"
        :title="position + ' 号位 · 驱动盘仓库'" @close="show = false">
        <div v-if="fixedPosition" class="bar">
          <button type="button" :disabled="busy" @click="run()">刷新</button>
          <a href="/drive-disc-inventory" target="_blank" rel="noopener">管理仓库 ↗</a>
          <span role="status">{{ message }}</span>
        </div>
        <p>选盘只替换草稿中的同一位置。队友占用时请先在队友配置里卸下并确认。</p>
        <DiscInventoryGrid :items="current.items" :sets="sets" :position="position" :arcade="arcade" :profession="profession" v-slot="{ item }">
          <button
            type="button"
            :disabled="!!owner(item.piece.id) || !sets.some((d) => d.id === item.piece.setId)"
            @click="select(item.piece)"
          >
            {{
              owner(item.piece.id)
                ? owner(item.piece.id) + ' 已穿戴'
                : !sets.some((d) => d.id === item.piece.setId)
                  ? '套装资料缺失'
                  : '放入草稿'
            }}
          </button>
        </DiscInventoryGrid>
      </ArcadeLayer>
    </template>
  </section>
</template>
<style scoped>
.inventory-picker {
  padding: 14px;
  border-radius: 12px;
  background: #65bd9d12;
  border: 1px solid #65bd9d66;
  font-size: 14px;
}
.bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin: 6px 0;
}
button,
select {
  color: inherit;
  background: transparent;
  border: 1px solid #8888;
  border-radius: 7px;
  padding: 6px 10px;
  cursor: pointer;
}
option {
  background: Canvas;
  color: CanvasText;
}
a {
  color: inherit;
  margin-left: auto;
}
button:disabled,
small {
  opacity: 0.65;
}
small {
  overflow-wrap: anywhere;
}
</style>
