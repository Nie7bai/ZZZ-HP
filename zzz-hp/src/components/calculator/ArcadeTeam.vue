<script setup lang="ts">
import { computed, ref } from 'vue'
import InfoTip from '@/components/common/InfoTip.vue'
import ArcadeIcon from './ArcadeIcon.vue'
import ArcadeBangboo from './ArcadeBangboo.vue'
import ArcadeTeamCard from './ArcadeTeamCard.vue'
import ArcadeTeamPanels from './ArcadeTeamPanels.vue'
import type { TeamSlot } from './DamageCalcPage.vue'
import type { SlotPanelPreview } from './TeamSlotSwitcher.vue'
import type { PresetTab } from './UnifiedPresetPicker.vue'
import type { AgentPanelSourceKind } from '@/types/damageCalcHistory'
import type { AgentBuffDoc, BangbooBuffDoc, DriveDiscBuffDoc, WengineBuffDoc } from '@/types/calculator'

const props = defineProps<{
  slots: TeamSlot[]
  active: number
  agents: AgentBuffDoc[]
  wengines: WengineBuffDoc[]
  discs: DriveDiscBuffDoc[]
  sources: (AgentPanelSourceKind | null)[]
  previews: (SlotPanelPreview | null)[]
  bangboos: BangbooBuffDoc[]
  bangbooId: string
}>()
const refine = defineModel<number>('refine', { required: true })
const emit = defineEmits<{
  select: [index: number]
  edit: [index: number, tab: PresetTab, set?: 'four' | 'two']
  remove: [index: number]
  bangboo: [id: string]
}>()
const members = computed(() => props.slots.map(member => props.agents.find(a => a.id === member.agentId)))
const panel = ref<number | 'all' | null>(null)

function editPanel(index: number) {
  panel.value = null
  emit('edit', index, 'panel')
}
</script>

<template>
  <section id="damage-team" class="arc-lineup" aria-label="队伍编组">
    <header class="arc-toolbar lineup-tools">
      <h2>队伍编组</h2>
      <InfoTip label="队伍编组说明" title="队伍编组">
        <dl class="arc-tip-guide">
          <dt>选人</dt><dd>点击头像切换当前角色。空位点「添加」，已有角色点「编辑」即可换人或录入面板。</dd>
          <dt>装备</dt><dd>点击音擎或套装直接进入对应的编辑页。影画与精炼可在卡片上直接调整。</dd>
          <dt>面板</dt><dd>「面板」查看该角色的局外与局内属性。「全队面板」横向对照三人当前配置。</dd>
          <dt>邦布</dt><dd>全队共用一只。再点已选的邦布即可卸下，星星用来设置精炼等级。</dd>
        </dl>
      </InfoTip>
      <span class="lineup-count">代理人 {{ members.filter(Boolean).length }} / {{ slots.length }}</span>
      <button type="button" class="arc-btn" @click="panel = 'all'"><ArcadeIcon name="grid" />全队面板</button>
    </header>
    <div class="lineup-body">
      <div class="lineup-members">
        <ArcadeTeamCard v-for="(member, index) in slots" :key="index"
          :member="member" :index="index" :active="active === index" :agent="members[index]"
          :wengine="wengines.find(w => w.id !== 'none' && w.id === member.wengineId)"
          :discs="discs" :source="sources[index]"
          @select="emit('select', index)" @panel="panel = index" @remove="emit('remove', index)"
          @edit="(tab, set) => emit('edit', index, tab, set)" />
      </div>
      <ArcadeBangboo v-model:refine="refine" :items="bangboos" :selected-id="bangbooId" @select="emit('bangboo', $event)" />
    </div>
    <ArcadeTeamPanels v-if="panel !== null" :subject="panel" :members="members" :previews="previews"
      :active="active" :sources="sources" @close="panel = null" @edit="editPanel" />
  </section>
</template>
