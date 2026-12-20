<script setup lang="ts">
import { computed } from 'vue'
import CalculatorAvatar from './CalculatorAvatar.vue'
import ArcadeIcon from './ArcadeIcon.vue'
import type { TeamSlot } from './DamageCalcPage.vue'
import type { PresetTab } from './UnifiedPresetPicker.vue'
import type { AgentPanelSourceKind } from '@/types/damageCalcHistory'
import type { AgentBuffDoc, DriveDiscBuffDoc, WengineBuffDoc } from '@/types/calculator'
import { AGENT_PANEL_SOURCE_LABELS } from '@/utils/agentPanelSources'
import { additionalPairs } from '@/utils/driveDiscBuild'
import { isWengineProfessionMatch } from '@/utils/calculatorUi'

const props = defineProps<{
  member: TeamSlot
  index: number
  active: boolean
  agent?: AgentBuffDoc
  wengine?: WengineBuffDoc
  discs: DriveDiscBuffDoc[]
  source?: AgentPanelSourceKind | null
}>()
const emit = defineEmits<{
  select: []
  panel: []
  remove: []
  edit: [tab: PresetTab, set?: 'four' | 'two']
}>()
const offSpec = computed(() => !!props.agent && !!props.wengine &&
  !isWengineProfessionMatch(props.agent.profession, props.wengine.profession))

// 两行始终占位。散搭、逐盘和多组两件套也能从卡片回到正确的编辑入口。
const sets = computed(() => {
  const { fourPieceDriveDiscId: four, twoPieceDriveDiscId: two, discBuild } = props.member
  const more = additionalPairs(discBuild)
  const byId = (id: string) => props.discs.find(d => d.id !== 'none' && d.id === id)
  const fourSet = byId(four)
  const extras = more.map(byId).filter(d => !!d)
  const pieces = discBuild?.pieces.length ?? 0
  return [
    { key: 'four', label: fourSet || !extras.length ? '4 件套' : '2 件套', set: fourSet ?? extras[0],
      extra: fourSet ? undefined : extras[1],
      text: fourSet?.name || extras.map(d => d.name).join(' / ') || (pieces ? '散搭 ' + pieces + ' 件' : '未选') },
    { key: 'two', label: '2 件套', set: byId(two), text: byId(two)?.name || '未选' },
  ] as const
})
function changeLevel(key: 'rank' | 'wengineRefine', e: Event) {
  const member = props.member
  member[key] = (e.target as HTMLInputElement).valueAsNumber
}
</script>

<template>
  <article class="lineup-card" :class="{ 'is-editing': active }" :data-element="agent?.element"
    :aria-label="'槽位 ' + (index + 1) + ' · ' + (agent?.name || '空')">
    <template v-if="agent">
      <button type="button" class="lineup-portrait" :aria-label="'编辑' + agent.name" :aria-pressed="active" @click="emit('select')">
        <span class="lineup-number" aria-hidden="true">0{{ index + 1 }}</span>
        <CalculatorAvatar class="lineup-portrait-img" :avatar-image="agent.avatar_image" :name="agent.name" />
        <span class="lineup-identity"><strong :title="agent.name">{{ agent.name }}</strong>
          <span>{{ agent.element }} <i></i> {{ agent.profession }}</span>
        </span>
        <b v-if="active" class="lineup-badge">选中</b>
      </button>
      <div class="lineup-kit">
        <label class="lineup-range">
          影画
          <input type="range" min="0" max="6" :aria-label="agent.name + '影画'" :value="member.rank"
            :style="{ '--fill': member.rank / 6 * 100 + '%' }" @input="changeLevel('rank', $event)" />
          <b>{{ member.rank }}影</b>
        </label>
        <div class="lineup-engine">
          <button type="button" class="lineup-item" :aria-label="'选择音擎，当前' + (wengine?.name || '未佩戴')" @click="emit('edit', 'wengine')">
            <CalculatorAvatar v-if="wengine" class="lineup-engine-img" :avatar-image="wengine.avatar_image" :name="wengine.name" />
            <ArcadeIcon v-else name="plus" class="lineup-engine-img" />
            <b :title="wengine?.name">{{ wengine?.name || '未佩戴音擎' }}</b>
            <ArcadeIcon name="go" />
          </button>
          <span v-if="offSpec" class="lineup-offspec">异职 · 仅基础属性</span>
          <label v-else class="lineup-range">
            精炼
            <input type="range" min="1" max="5" :disabled="!wengine" :value="member.wengineRefine"
              :aria-label="agent.name + '音擎精炼'" :style="{ '--fill': wengine ? (member.wengineRefine - 1) * 25 + '%' : '0%' }"
              @input="changeLevel('wengineRefine', $event)" />
            <b>{{ wengine ? '精' + member.wengineRefine : '—' }}</b>
          </label>
        </div>
        <div class="lineup-discs">
          <button v-for="row in sets" :key="row.key" type="button" class="lineup-item" :title="row.label + ' · ' + row.text"
            @click="member.discBuild?.individual || (row.key === 'four' && row.label === '2 件套') ?
              emit('edit', 'panel') : emit('edit', 'disc', row.key)">
            <CalculatorAvatar v-if="row.set" :avatar-image="row.set.avatar_image" :name="row.set.name" aria-hidden="true" />
            <ArcadeIcon v-else name="plus" />
            <span>{{ row.label }}</span>
            <b>{{ row.set?.name || row.text }}<template v-if="row.key === 'four' && row.extra">
              / <CalculatorAvatar class="extra-pair" :avatar-image="row.extra.avatar_image" :name="row.extra.name" aria-hidden="true" />
              {{ row.extra.name }}
            </template></b>
            <ArcadeIcon name="go" />
          </button>
        </div>
        <footer class="lineup-actions">
          <span>{{ source ? AGENT_PANEL_SOURCE_LABELS[source] : '未导入面板' }}</span>
          <button type="button" class="arc-btn" @click="emit('panel')">面板</button>
          <button type="button" class="arc-btn" :class="{ 'arc-primary': active }" @click="emit('edit', 'agent')">编辑</button>
          <button type="button" class="lineup-remove" :aria-label="'移除' + agent.name" title="移除角色" @click="emit('remove')">
            <ArcadeIcon name="x" :size="16" />
          </button>
        </footer>
      </div>
    </template>
    <template v-else>
      <button type="button" class="lineup-vacant" :aria-pressed="active" @click="emit('select')">
        <ArcadeIcon name="plus" :size="36" />槽位 0{{ index + 1 }}<small>{{ active ? '已选中此槽位' : '未选择角色' }}</small>
      </button>
      <button type="button" class="arc-btn arc-primary" @click="emit('edit', 'agent')">添加</button>
    </template>
  </article>
</template>
