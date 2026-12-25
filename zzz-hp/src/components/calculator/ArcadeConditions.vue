<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import InfoTip from '@/components/common/InfoTip.vue'
import ArcadeIcon from './ArcadeIcon.vue'
import ArcadeEnemyAvatar from './ArcadeEnemyAvatar.vue'
import ArcadeLayer from './ArcadeLayer.vue'
import ArcadeFlowBuffTable from './ArcadeFlowBuffTable.vue'
import ArcadeMonsterPicker from './ArcadeMonsterPicker.vue'
import ExtraBuffGainEditor from './ExtraBuffGainEditor.vue'
import CalculatorAvatar from './CalculatorAvatar.vue'
import type { CalculatorWorkspace } from './calculatorWorkspace'
import type { TeamSlot } from './DamageCalcPage.vue'
import type { AgentBuffDoc } from '@/types/calculator'
import type { ExtraBuffGain } from '@/types/extraBuff'
import type { BattleContext, BattleSelection } from '@/utils/battleTargets'
import type { FlowBuffBoard } from '@/utils/flowBuffEditing'
import { listActiveResistanceElements } from '@/utils/enemyResistance'
import { buffStatDisplayLabel } from '@/utils/buffStatZones'

const props = defineProps<{
  workspace: CalculatorWorkspace
  context: BattleContext
  agents: AgentBuffDoc[]
  team: TeamSlot[]
  active: number
  board?: FlowBuffBoard
  overlay?: boolean
  startRow?: string
}>()
const emit = defineEmits<{ apply: [selection: BattleSelection]; reload: []; viewEffect: [id: string]; close: [] }>()
const gains = defineModel<ExtraBuffGain[]>('gains', { required: true })
const flow = defineModel<boolean>('flow', { required: true })
const layer = ref<'manual' | 'picker' | 'summary' | 'extra' | null>(null)
const editor = ref<InstanceType<typeof ExtraBuffGainEditor>>()
const members = computed(() => props.team.map(slot => {
  const agent = props.agents.find(a => a.id === slot.agentId)
  return { name: agent?.name ?? '未选择角色', avatar: agent?.avatar_image }
}))
const role = computed(() => members.value[props.active])
const enemy = computed(() => props.context.enemy)
const title = computed(() => enemy.value.bossName || '自定义怪物')
const flowTitle = computed(() => props.workspace.flows.find(f => f.id === props.workspace.flowId)?.name ?? '暂无流程')
const resist = computed(() => {
  const elements = listActiveResistanceElements(enemy.value)
  return ['weak', 'res20', 'res40'].map((type,i) => {
    const list = elements.filter(el => enemy.value.elementResistance?.[el] === type)
    return list.length ? ['弱','抗','高抗'][i] + ' ' + list.join('、') : ''
  }).filter(Boolean)
})
const effect = ref('')
const row = ref(props.startRow)
watch([() => props.active, () => props.workspace.flowId], () => { effect.value = ''; row.value = undefined })
function showFlow(id = '') {
  effect.value = id
  row.value = undefined
  flow.value = true
}
function showDefaults(id = '') {
  emit('viewEffect', id)
  effect.value = id
  flow.value = false
}
async function extras(id?: string) {
  layer.value = 'extra'
  await nextTick()
  if (id === undefined) editor.value?.addGain()
  else if (id) editor.value?.selectGain(id)
}
function apply(selection: BattleSelection) {
  layer.value = null
  emit('apply', selection)
}
</script>

<template>
  <section id="damage-combat-buff" class="arc-conditions" :class="{ 'af-board-host': overlay }" aria-label="战斗条件">
    <header v-if="!overlay" class="arc-toolbar bc-toolbar">
      <div class="bc-heading">
        <h2>战斗条件</h2>
        <InfoTip label="战斗条件说明" title="战斗条件">
          <dl class="arc-tip-guide">
            <dt>方案默认</dt><dd>敌方、场地、局内增益和额外增益由同一方案的所有流程共用。</dd>
            <dt>流程增益表</dt><dd>按出招顺序查看增益覆盖。单击直接开关，拖动选取一段。只影响当前流程。</dd>
          </dl>
        </InfoTip>
      </div>
      <div class="bc-segment">
        <button type="button" :aria-pressed="!flow" @click="flow && showDefaults()">方案默认</button>
        <button type="button" :aria-pressed="flow" @click="!flow && showFlow()">流程增益表</button>
      </div>
      <div class="bc-actions">
        <button type="button" class="arc-btn bc-choose" :title="title" @click="layer='picker'">
          <ArcadeIcon name="enemy" /><span>{{ title }}</span>选择怪物<ArcadeIcon name="go" :size="13" />
        </button>
        <label class="arc-btn bc-flow-picker">
          <ArcadeIcon name="flow" />
          <select aria-label="切换增益流程" :disabled="workspace.switching || !workspace.flows.length" :value="workspace.flowId"
            @change="workspace.selectFlow(($event.target as HTMLSelectElement).value)">
            <option v-if="!workspace.flows.length" value="">暂无流程</option>
            <option v-for="f in workspace.flows" :key="f.id" :value="f.id">{{ f.name }}</option>
          </select>
        </label>
      </div>
      <div v-if="workspace.switching || workspace.notice" class="bc-notice" role="status">{{ workspace.switching ? '正在切换流程…' : workspace.notice }}</div>
    </header>
    <div class="bc-body" :class="{ 'bc-full': flow }">
      <template v-if="!flow">
        <div class="bc-side">
          <section id="damage-enemy" class="bc-card bc-enemy">
            <header class="bc-head">
              <span class="bc-icon"><ArcadeIcon name="enemy" /></span><h3>敌方与环境</h3>
              <InfoTip label="敌方与环境说明" title="敌方与环境">
                <dl class="arc-tip-guide">
                  <dt>选择怪物</dt><dd>防卫战按房间、危局按首领自动带入场地。危局每期另选一项增益。</dd>
                  <dt>自定义</dt><dd>手动设置敌方参数和代理人等级。切回自定义或基础怪物会移除期数增益。</dd>
                  <dt>其他效果</dt><dd>由额外增益补充。换怪物和换期不会清除这些配置。</dd>
                </dl>
              </InfoTip>
              <button type="button" class="bc-text" @click="layer='manual'">自定义 ›</button>
            </header>
            <div class="bc-enemy-content">
              <button type="button" class="bc-boss" @click="layer = enemy.bossName ? 'picker' : 'manual'">
                <ArcadeEnemyAvatar :image="enemy.bossImage" />
                <span><strong>{{ title }}</strong><small><em v-for="r in resist" :key="r">{{ r }}</em>{{ !resist.length ? '无弱点与抗性' : '' }}</small></span>
              </button>
              <div class="bc-stats">
                <span>敌方防御<b>{{ enemy.defense }}</b></span><span>失衡易伤<b>×{{ enemy.staggerMultiplier }}</b></span>
              </div>
              <button type="button" class="bc-field" @click="layer='picker'">
                <ArcadeIcon name="buff" /><span><b>{{ context.description }}</b>
                  <small :title="context.warning || context.location">{{ context.warning || context.location }}</small>
                </span><i>{{ context.warning ? '查看' : context.periodId ? '自动' : '选怪' }}</i>
              </button>
            </div>
          </section>
          <section class="bc-card bc-extra">
            <header class="bc-head">
              <span class="bc-icon"><ArcadeIcon name="plus" /></span><h3>额外增益</h3>
              <InfoTip label="额外增益说明" title="额外增益">
                <dl class="arc-tip-guide"><dt>作用对象</dt><dd>全队或固定槽位。切换编辑角色不会改变增益的目标。</dd><dt>编辑</dt><dd>可以添加固定、叠层和转模效果。修改即时生效。</dd></dl>
              </InfoTip>
              <small>{{ gains.length }} 项</small>
              <button type="button" class="bc-add" aria-label="添加额外增益" @click="extras()"><ArcadeIcon name="plus" /></button>
            </header>
            <div class="bc-extra-list">
              <button v-for="g in gains" :key="g.id" type="button" @click="extras(g.id)">
                <ArcadeIcon name="buff" /><span><b>{{ g.name || '自定义增益' }}</b>
                  <small>{{ g.applySlot === 'team' ? '全队' : '槽位 ' + (g.applySlot + 1) }} · {{ g.effects[0] ? buffStatDisplayLabel(g.effects[0].stat) : '未配置' }}</small></span>
                <strong v-if="g.effects[0]">{{ g.effects[0].kind === 'stacked' ? g.effects[0].defaultStacks + ' 层' : g.effects[0].kind === 'convert' ? '转模' : g.effects[0].value }}</strong>
                <ArcadeIcon name="go" />
              </button>
              <button v-if="!gains.length" class="bc-empty-add" type="button" @click="extras()"><ArcadeIcon name="plus" />添加额外增益</button>
            </div>
          </section>
          <button type="button" class="bc-card bc-summary" @click="layer='summary'">
            <CalculatorAvatar :avatar-image="role?.avatar" :name="role?.name || '未选择'" />
            <span><b>增益汇总</b><small>{{ role?.name }} · 局内面板</small></span><ArcadeIcon name="go" />
          </button>
        </div>
        <slot :locate="showFlow" :effect="effect" />
      </template>
      <ArcadeLayer v-else-if="board" :inline="!overlay" open kind="sheet" class="af-board"
        icon="grid" title="流程增益表" @close="emit('close')">
        <ArcadeFlowBuffTable :key="[workspace.schemeId, workspace.flowId, active].join(':')"
          :board="board" :title="role?.name + ' · ' + flowTitle" :members="members" :active="active"
          :start-effect="effect" :start-row="row" @defaults="showDefaults"
          @environment="layer = 'picker'" @extra="extras(board.effects.get($event)?.sourceKey.slice('extra-'.length) ?? '')"
          @edit-flow="overlay ? emit('close') : workspace.navigate('flow')" />
        <template v-if="overlay" #footer>
          <button type="button" class="arc-btn arc-primary" @click="emit('close')">← 返回编排</button>
        </template>
      </ArcadeLayer>
    </div>
    <ArcadeMonsterPicker v-if="layer === 'picker' || layer === 'manual'" :manual="layer === 'manual'" :context="context"
      @close="layer=null" @apply="apply" @reload="emit('reload')" />
    <ArcadeLayer v-if="layer === 'extra'" open kind="sheet" class="bc-extra-dialog" icon="buff" title="额外增益" @close="layer=null">
      <ExtraBuffGainEditor ref="editor" v-model="gains" :team-slots="team" :agents="agents" />
      <template #footer><span>共 {{ gains.length }} 条 · 更改即时生效</span>
        <button type="button" class="arc-btn arc-primary" @click="layer=null">完成</button>
      </template>
    </ArcadeLayer>
    <ArcadeLayer v-if="layer === 'summary'" open class="bc-summary-dialog" icon="list" :title="role?.name + ' · 增益汇总'" @close="layer=null">
      <slot name="summary" />
    </ArcadeLayer>
  </section>
</template>
