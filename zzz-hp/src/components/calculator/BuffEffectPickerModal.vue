<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import InfoTip from '@/components/common/InfoTip.vue'
import ArcadeLayer from './ArcadeLayer.vue'
import ArcadeBuffNote from './ArcadeBuffNote.vue'
import { useArcadeDialog } from '@/composables/useArcadeDialog'
import ArcadeIcon from './ArcadeIcon.vue'
import CalculatorAvatar from '@/components/calculator/CalculatorAvatar.vue'
import BuffRichText from '@/components/calculator/BuffRichText.vue'
import NumberStepper from '@/components/common/NumberStepper.vue'
import { useMaskClose } from '@/composables/useMaskClose'
import type { CharacterAttrKey } from '@/types/calculator'
import type {
  CollectedEffect,
  MultiSlotBuffSelection,
  PanelSourceValues,
  ResolvedEffectParameters,
} from '@/utils/panelBuffCalc'
import { availableBuffGroupTabs, getBuffEffectConvertInput, getBuffEffectEnabled, isEnvironmentBuffGroup, isEnvironmentBuffSourceKey, resolveEnvironmentBlockItemEnabled, setBuffEffectConvertInput, setBuffEffectEnabled, setBuffEffectStacks, isTeamBuffApplyTarget } from '@/utils/panelBuffCalc'
import { formatBuffEffectResultText, formatApplySituationLabel } from '@/utils/buffEffect'

import { formatCalcSigned } from '@/utils/calcNumberFormat'
import type { SkillTalentLevels } from '@/utils/skillTalentLevels'
import { buffStatFieldLabel, BUFF_STAT_FIELDS } from '@/utils/calculatorUi'
import { buffStatLabelOf } from '@/utils/buffStatZones'
import { CONVERT_FROM_OPTIONS } from '@/types/calculator'

const props = defineProps<{
  arcade?: boolean
  embedded?: boolean
  locateEffect?: string
  effects: CollectedEffect[]
  attrDefaults?: Partial<Record<CharacterAttrKey, number>>
  panelSourceValues?: PanelSourceValues
  /** 按队伍槽位的局外/局内转模取值（队友转模来源） */
  panelSourceValuesBySlot?: Record<number, PanelSourceValues>
  /** 可选角色槽位（Buff 勾选视角） */
  slotOptions?: { index: number; label: string }[]
  /** 强制显示的分组（如场地，即使当前无效果） */
  forceGroups?: string[]
  /** 队伍槽位（场地效果块按职业人数条件勾选） */
  teamSlots?: Array<{ agentId?: string | null }>
  /** 代理人列表（读取 profession） */
  agents?: Array<{ id: string; profession?: string | null }>
  /** 技能等级转模来源：按角色 id 的五大类技能等级 */
  skillTalentLevelsByAgent?: Record<string, Partial<SkillTalentLevels> | null>
  /**
   * 共享效果参数解析结果（Spec §2.3 第 6 项 / §5.1）：按显式查看槽位的全局上下文解析。
   * 提供时基数与折算值都读它 —— 未启用的效果同样能显示待选参数，且与结算同一套算法。
   */
  configurationParameters?: Record<string, ResolvedEffectParameters>
}>()

const emit = defineEmits<{ locate: [effectId: string]; editEnvironment: [] }>()
const open = defineModel<boolean>('open', { default: false })
const mask = useArcadeDialog(open)
const multiSelection = defineModel<MultiSlotBuffSelection>('multiSelection', { required: true })
const viewSlotIndex = defineModel<number>('viewSlotIndex', { default: 0 })

const search = ref('')
const activeGroup = ref('全部')

interface BuffCardGroup {
  key: string
  providerName: string
  providerAvatar: string | null
  blockName: string
  note: string
  group: string
  items: CollectedEffect[]
}

const availableGroups = computed(() =>
  availableBuffGroupTabs(
    props.effects.map((item) => item.group),
    props.forceGroups,
  ),
)

watch(availableGroups, (groups) => {
  if (!groups.includes(activeGroup.value)) activeGroup.value = '全部'
})

function statLabel(stat: string) {
  const field = BUFF_STAT_FIELDS.find((item) => item.key === stat)
  // 自定义乘区键回落到乘区定义登记的 label
  return field ? buffStatFieldLabel(field) : buffStatLabelOf(stat)
}

function attrLabel(from: string) {
  return CONVERT_FROM_OPTIONS.find((item) => item.id === from)?.label ?? from
}

function panelSourceLabel(item: CollectedEffect) {
  const source = item.effect.convert?.panelSource ?? 'external'
  if (source === 'final') return '局内'
  if (source === 'manual') return '自行'
  return '局外'
}

function isManualConvert(item: CollectedEffect) {
  return item.effect.convert?.panelSource === 'manual'
}

function isEnabled(item: CollectedEffect) {
  // 环境 Buff：未写入勾选时一律视为未选（与危局/防卫一致，勿用 enabledDefault）
  const fallback =
    isEnvironmentBuffSourceKey(item.sourceKey) || item.effect.teamProfession?.trim()
      ? false
      : item.effect.enabledDefault !== false
  return getBuffEffectEnabled(
    multiSelection.value,
    viewSlotIndex.value,
    item.effect.id,
    item.effect.applyTarget,
    fallback,
  )
}

function setEnabled(
  item: CollectedEffect,
  enabled: boolean,
  options?: { manual?: boolean },
) {
  if (isEnvironmentBuffSourceKey(item.sourceKey)) emit('editEnvironment')
  setBuffEffectEnabled(
    multiSelection.value,
    viewSlotIndex.value,
    item.effect.id,
    item.effect.applyTarget,
    enabled,
    options,
  )
}

function stacksModel(item: CollectedEffect) { return props.configurationParameters?.[item.effect.id]?.stacks }

function setStacks(item: CollectedEffect, value: number) {
  setBuffEffectStacks(
    multiSelection.value,
    viewSlotIndex.value,
    item.effect.id,
    item.effect.applyTarget,
    Math.max(0, value),
  )
}

/**
 * 转模基数（Spec §5.1 第 5–6 项 / §2.3 第 6 项）：**只读共享参数解析的 `convertBase`**。
 *
 * 改造前这里自己按 `panelSource` 选面板、按技能等级查表、按 `defaultBase` 回落 —— 同一件事在
 * 选择器、行级弹窗、结算三处各写一遍。面板/等级/默认值的解析已收进
 * `resolveCollectedEffectParameters`，这里只读共享有效参数。调用方未给参数时显示未解析占位，
 * 不自行读取默认基数、面板或技能等级。
 */
function convertBase(item: CollectedEffect) { return props.configurationParameters?.[item.effect.id]?.convertBase?.value }
function hasConvertOverride(item: CollectedEffect) {
  return (
    getBuffEffectConvertInput(
      multiSelection.value,
      viewSlotIndex.value,
      item.effect.id,
      item.effect.applyTarget,
    ) != null
  )
}

function convertOverrideModel(item: CollectedEffect) { return convertBase(item) }

function setConvert(item: CollectedEffect, value: number | undefined) {
  if (value == null) return
  setBuffEffectConvertInput(
    multiSelection.value,
    viewSlotIndex.value,
    item.effect.id,
    item.effect.applyTarget,
    Math.max(0, value),
  )
}

function clearConvertOverride(item: CollectedEffect) {
  const id = item.effect.id
  if (isManualConvert(item)) {
    const base = convertBase(item)
    if (base == null) return
    setBuffEffectConvertInput(
      multiSelection.value,
      viewSlotIndex.value,
      id,
      item.effect.applyTarget,
      base,
    )
    return
  }
  const store = isTeamBuffApplyTarget(item.effect.applyTarget)
    ? multiSelection.value.team
    : multiSelection.value.bySlot[viewSlotIndex.value]
  if (store) delete store.convertInputs[id]
}

/**
 * 转模折算值（Spec §5.1 第 5–6 项）：**只读共享参数解析的 `amount`**。
 *
 * 改造前这里自己读面板/等级表再算一遍 —— 那正是「界面算 150、结算按 100」这类分叉的来源。
 * 没有共享参数时返回 undefined，由格式化函数显示未解析占位。
 */
function convertResult(item: CollectedEffect) {
  return props.configurationParameters?.[item.effect.id]?.amount
}
function blockNameText(item: CollectedEffect) {
  return item.blockName?.trim() || '增益'
}

function situationLabel(item: CollectedEffect) {
  return formatApplySituationLabel(item.effect)
}

function noteText(item: CollectedEffect) {
  return item.blockNote?.trim() || ''
}

function formatSigned(value: number | undefined) {
  return value == null ? '—' : formatCalcSigned(value)
}

/** 参考站效果行：招式前缀 + 属性名 + 数值（叠层按当前层数出总值、转模出解析值）；非全局作用情况紧随 [强攻] 之后 */
function effectResultText(item: CollectedEffect) {
  const amountText = formatSigned(props.configurationParameters?.[item.effect.id]?.amount)
  return formatBuffEffectResultText(item.effect, amountText, {
    statLabelFn: (stat) => statLabel(stat),
    applySituation: true,
  })
}

function cardSituationLabels(card: BuffCardGroup) {
  const labels = [
    ...new Set(card.items.map((item) => situationLabel(item)).filter((label) => label !== '全局')),
  ]
  return labels
}

function isStackable(item: CollectedEffect) {
  return item.effect.kind === 'stacked' || Boolean(item.effect.stackable)
}

function isConvert(item: CollectedEffect) {
  return item.effect.kind === 'convert' && Boolean(item.effect.convert)
}

function desiredEnvironmentOn(item: CollectedEffect) {
  return resolveEnvironmentBlockItemEnabled(
    item.effect,
    props.teamSlots ?? [],
    props.agents ?? [],
  )
}

function cardSelected(card: BuffCardGroup) {
  if (isEnvironmentBuffGroup(card.group)) {
    const anyDesired = card.items.some((item) => desiredEnvironmentOn(item))
    if (!anyDesired) return card.items.some((item) => isEnabled(item))
    return (
      card.items.some((item) => isEnabled(item)) &&
      card.items.every((item) => isEnabled(item) === desiredEnvironmentOn(item))
    )
  }
  return card.items.every((item) => isEnabled(item))
}

function cardPartial(card: BuffCardGroup) {
  if (isEnvironmentBuffGroup(card.group)) {
    const states = card.items.map((item) => isEnabled(item))
    const on = states.filter(Boolean).length
    if (on === 0) return false
    return !cardSelected(card)
  }
  const states = card.items.map((item) => isEnabled(item))
  const on = states.filter(Boolean).length
  return on > 0 && on < states.length
}

function disableOtherCardsInGroup(group: string, keepKey: string) {
  for (const other of filteredCards.value) {
    if (other.group !== group || other.key === keepKey) continue
    for (const item of other.items) setEnabled(item, false, { manual: false })
  }
}

function toggleCard(card: BuffCardGroup) {
  // 危局 / Boss 场地 / 防线 / 临界：按「默认启用」+ 队内职业人数条件开启；无任何应开项则点选不生效
  if (isEnvironmentBuffGroup(card.group)) {
    const anyOn = card.items.some((item) => isEnabled(item))
    if (anyOn) {
      for (const item of card.items) setEnabled(item, false, { manual: false })
      return
    }
    const toEnable = card.items.filter((item) => desiredEnvironmentOn(item))
    if (!toEnable.length) return
    // 临界 Buff：单选；Boss 场地：单选（后点覆盖）
    if (card.group === '临界 Buff' || card.group === 'Boss 场地 Buff') {
      disableOtherCardsInGroup(card.group, card.key)
    }
    for (const item of card.items) {
      setEnabled(item, desiredEnvironmentOn(item), { manual: false })
    }
    return
  }
  const next = !cardSelected(card)
  for (const item of card.items) {
    setEnabled(item, next)
  }
}

function toggleEffect(item: CollectedEffect) {
  const next = !isEnabled(item)
  // 临界 Buff 单项开启时，关掉其他临界卡片（保持单选）
  if (next && item.group === '临界 Buff') {
    const card = filteredCards.value.find((c) => c.items.some((x) => x.effect.id === item.effect.id))
    if (card) disableOtherCardsInGroup('临界 Buff', card.key)
  }
  if (next && item.group === 'Boss 场地 Buff') {
    const card = filteredCards.value.find((c) => c.items.some((x) => x.effect.id === item.effect.id))
    if (card) disableOtherCardsInGroup('Boss 场地 Buff', card.key)
  }
  setEnabled(item, next)
}

const filtered = computed(() => {
  const keyword = search.value.trim().toLowerCase()
  return props.effects.filter((item) => {
    if (activeGroup.value !== '全部' && item.group !== activeGroup.value) return false
    if (!keyword) return true
    const hay = [
      item.providerName,
      blockNameText(item),
      item.group,
      noteText(item),
      effectResultText(item),
      statLabel(item.effect.stat),
      item.sourceLabel,
    ]
      .join(' ')
      .toLowerCase()
    return hay.includes(keyword)
  })
})

/** 按来源块分组，一张卡多条效果（对齐参考站；块内不同作用情况不拆卡） */
function groupBuffCards(items: CollectedEffect[]) {
  const map = new Map<string, BuffCardGroup>()
  for (const item of items) {
    const blockName = blockNameText(item)
    const key = `${item.sourceKey}::${item.blockId}::${blockName}`
    let card = map.get(key)
    if (!card) {
      card = {
        key,
        providerName: item.providerName || item.sourceLabel,
        providerAvatar: item.providerAvatar ?? null,
        blockName,
        note: noteText(item),
        group: item.group,
        items: [],
      }
      map.set(key, card)
    }
    card.items.push(item)
    if (!card.note) card.note = noteText(item)
  }
  return [...map.values()]
}
const filteredCards = computed(() => groupBuffCards(filtered.value))

const selectedCount = computed(
  () => props.effects.filter((item) => isEnabled(item)).length,
)

function addCurrentList() {
  for (const item of filtered.value) {
    setEnabled(item, true)
  }
}

function removeCurrentList() {
  for (const item of filtered.value) {
    setEnabled(item, false)
  }
}

function close() {
  open.value = false
}

// 遮罩点击关闭：只有「按下 + 松开都在遮罩上」才关，拖选文字/拖滑块出界松手不误关
const { onMaskPointerDown, onMaskClick } = useMaskClose(close)

const detailId = ref('')
// 搜索限制批量操作的范围。点名称仍打开完整增益组。
const detail = computed(() => detailId.value
  ? groupBuffCards(props.effects).find(c => c.items.some(i => i.effect.id === detailId.value))
  : undefined)
const list = ref<HTMLElement>()
const availableCount = computed(() => filtered.value.filter(isEnabled).length)
function runBatch(event: Event) {
  const el = event.target as HTMLSelectElement
  if (el.value === 'enable') addCurrentList()
  if (el.value === 'disable') removeCurrentList()
  el.value = ''
}
function targetLabel(item: CollectedEffect) {
  if (item.effect.applyTarget === 'team') return '全队'
  if (item.effect.applyTarget === 'teammates') return '仅队友'
  return props.slotOptions?.find(opt => opt.index === viewSlotIndex.value)?.label.split(' · ')[0] ?? '自身'
}
function locate(effectId: string) {
  detailId.value = ''
  emit('locate', effectId)
}
watch([activeGroup, search, viewSlotIndex], () => {
  if (list.value) list.value.scrollTop = 0
})
watch(() => props.locateEffect, async id => {
  if (!id || !props.embedded) return
  search.value = ''
  activeGroup.value = '全部'
  await nextTick()
  const index = filtered.value.findIndex(item => item.effect.id === id)
  const row = list.value?.children[index] as HTMLElement | undefined
  if (row && list.value) {
    list.value.scrollTop = row.offsetTop - (list.value.clientHeight - row.offsetHeight) / 2
    detailId.value = id
  }
}, { immediate: true })
</script>

<template>
  <section v-if="embedded" class="bc-card bc-catalog">
    <header class="bc-head">
      <span class="bc-icon"><ArcadeIcon name="buff" /></span><h3>局内增益</h3>
      <InfoTip label="局内增益说明" title="局内增益">
        <dl class="arc-tip-guide">
          <dt>查看角色</dt><dd>按受益角色查看。全队效果同步，个人效果独立。切换视角不改变顶部编辑角色。</dd>
          <dt>默认值</dt><dd>同一方案下的流程共用。点名称可查看整组效果、修改层数或设置转模基数。</dd>
          <dt>定位</dt><dd>点「流程」查看当前编辑角色的覆盖情况。批量操作只作用于筛选结果。</dd>
        </dl>
      </InfoTip>
      <small>当前方案 · 所有流程</small>
    </header>
    <div class="bc-filters">
      <select v-model="viewSlotIndex" aria-label="受益角色">
        <option v-if="!slotOptions?.length" :value="viewSlotIndex">未编队</option>
        <option v-for="o in slotOptions" :key="o.index" :value="o.index">{{ o.label }}</option>
      </select>
      <input v-model="search" type="search" placeholder="搜索来源、名称或效果" aria-label="搜索增益" />
      <select v-model="activeGroup" aria-label="筛选来源"><option v-for="group in availableGroups" :key="group">{{ group }}</option></select>
      <select aria-label="批量操作" :disabled="!filtered.length" @change="runBatch">
        <option value="" disabled selected>批量</option><option value="enable">启用当前列表</option><option value="disable">关闭当前列表</option>
      </select>
    </div>
    <div class="bc-effect bc-label"><span>已启用 {{ availableCount }} / {{ filtered.length }} 项</span><span>受益对象</span><span>默认值</span><span>启用</span><span>定位</span></div>
    <div ref="list" class="bc-list">
      <div v-for="item in filtered" :key="item.effect.id" class="bc-effect" :class="{ 'bc-revealed': item.effect.id === locateEffect }">
        <button class="bc-effect-name" type="button" @click="detailId = item.effect.id">
          <CalculatorAvatar :avatar-image="item.providerAvatar" :name="item.providerName || item.sourceLabel" />
          <span><b :title="blockNameText(item)">{{ blockNameText(item) }}</b>
            <small :title="effectResultText(item)">{{ item.providerName || item.sourceLabel }} · {{ effectResultText(item) }}</small>
          </span>
        </button>
        <span class="bc-recipient">{{ targetLabel(item) }}</span>
        <button type="button" class="bc-parameter" :class="{ adjustable: isStackable(item) || isConvert(item) }" @click="detailId = item.effect.id">
          <template v-if="isStackable(item)">{{ stacksModel(item) ?? '—' }} 层</template>
          <template v-else-if="isConvert(item)">基数 {{ convertBase(item) ?? '—' }}</template>
          <template v-else>{{ formatSigned(configurationParameters?.[item.effect.id]?.amount) }}</template>
        </button>
        <button type="button" class="bc-toggle" role="switch" :aria-label="blockNameText(item) + ' · ' + statLabel(item.effect.stat)" :aria-checked="isEnabled(item)" @click="toggleEffect(item)" />
        <button type="button" class="bc-locate" @click="locate(item.effect.id)">流程<ArcadeIcon name="go" :size="13" /></button>
      </div>
      <div v-if="!filtered.length" class="bc-empty">
        {{ !slotOptions?.length ? '请先在队伍中选择角色' : '当前筛选下没有增益' }}
        <button v-if="search || activeGroup !== '全部'" class="arc-btn" type="button" @click="search=''; activeGroup='全部'">清除筛选</button>
      </div>
    </div>
    <footer class="bc-catalog-foot">✓ 2 件套已自动配置 <span>全队效果同步设置</span></footer>
    <ArcadeLayer v-if="detail" :open="true" class="bc-detail" icon="buff" kind="sheet" title="方案默认增益" @close="detailId = ''">
      <div class="bc-detail-title">
        <CalculatorAvatar :avatar-image="detail.providerAvatar" :name="detail.providerName" />
        <div><h4>{{ detail.blockName }}</h4><small>{{ detail.providerName }} · {{ detail.group }}</small>
          <ArcadeBuffNote v-if="detail.note && detail.note.length > 80" :title="detail.blockName" :note="detail.note" />
        </div>
        <button type="button" class="arc-btn" @click="toggleCard(detail)">{{ cardSelected(detail) ? '整组关闭' : '整组启用' }}</button>
      </div>
      <p v-if="detail.note && detail.note.length <= 80" class="bt-note"><BuffRichText :text="detail.note" /></p>
      <article v-for="item in detail.items" :key="item.effect.id" class="bc-edit" :class="{ 'bc-revealed': item.effect.id === detailId }">
        <div><strong><BuffRichText :text="effectResultText(item)" /></strong>
          <button type="button" class="bc-toggle" role="switch" :aria-checked="isEnabled(item)" :aria-label="statLabel(item.effect.stat)" @click="toggleEffect(item)" />
        </div>
        <div v-if="isStackable(item)">
          <span>层数 · 上限 {{ item.effect.maxStacks ?? 99 }}</span>
          <NumberStepper v-if="stacksModel(item) != null" :model-value="stacksModel(item)!" :min="0" :max="item.effect.maxStacks ?? 99" :step="0.01" :button-step="1" :disabled="!isEnabled(item)" @update:model-value="setStacks(item, $event)" />
        </div>
        <div v-else-if="isConvert(item) && item.effect.convert">
          <span>{{ panelSourceLabel(item) }} · {{ attrLabel(item.effect.convert.from) }} → {{ configurationParameters?.[item.effect.id]?.convertBase?.source === 'unknown' ? '基数未知，未生效' : formatSigned(convertResult(item)) }}</span>
          <template v-if="isManualConvert(item) || hasConvertOverride(item)">
            <NumberStepper v-if="convertOverrideModel(item) != null" :model-value="convertOverrideModel(item)!" :min="0" :max="999999" :step="isManualConvert(item) && item.effect.convert.from === 'level' ? 1 : 10" :disabled="!isEnabled(item)" @update:model-value="setConvert(item, $event)" />
            <button type="button" class="arc-btn" @click="clearConvertOverride(item)">{{ isManualConvert(item) ? '复位' : '实时' }}</button>
          </template>
          <button v-else type="button" class="arc-btn" :disabled="!isEnabled(item)" @click="setConvert(item, convertBase(item) ?? 0)">覆盖</button>
        </div>
      </article>
      <template #footer>
        <button class="arc-btn" type="button" @click="locate(detailId)">定位到流程</button>
        <button type="button" class="arc-btn arc-primary" @click="detailId=''">完成</button>
      </template>
    </ArcadeLayer>
  </section>
  <Teleport v-else to="body">
    <component
      :is="arcade ? 'dialog' : 'div'"
      v-if="open"
      ref="mask"
      class="buff-picker-overlay"
      :class="{ 'arc-team-effects': arcade }"
      :role="arcade ? 'dialog' : 'presentation'"
      :aria-label="arcade ? '高级设置 · 自身增益' : undefined"
      @cancel.prevent="close"
      @pointerdown="onMaskPointerDown"
      @click="onMaskClick"
    >
      <div class="buff-picker-modal" :role="arcade ? undefined : 'dialog'" :aria-modal="arcade ? undefined : true" aria-label="选择 Buff">
        <header class="buff-picker-header">
          <div class="buff-picker-header-main">
            <div class="buff-picker-title-row">
              <h3 v-if="arcade"><ArcadeIcon name="buff" :size="22" />高级设置 · 自身增益</h3>
              <h3 v-else>选择 Buff</h3>
              <button type="button" class="close-btn" aria-label="关闭" @click="close">×</button>
            </div>
            <p v-if="arcade">只显示当前页对自身生效的增益。勾选即时生效，取消角色编辑不会撤销这些调整。</p>
            <p v-else>按增益块或块内单条效果勾选；全队增益在一处取消后所有角色同步取消。</p>
            <div v-if="slotOptions?.length" class="slot-tabs">
              <button
                v-for="opt in slotOptions"
                :key="opt.index"
                type="button"
                class="slot-tab"
                :class="{ active: viewSlotIndex === opt.index }"
                @click="viewSlotIndex = opt.index"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>
        </header>

        <div class="toolbar">
          <input
            v-model="search"
            type="search"
            class="search"
            placeholder="搜索来源、名称、效果"
          />
          <span class="count">已选 {{ selectedCount }} 项</span>
          <button type="button" class="ghost" @click="addCurrentList">添加当前列表</button>
          <button type="button" class="ghost" @click="removeCurrentList">移除当前列表</button>
        </div>

        <div class="group-tabs">
          <button
            v-for="group in availableGroups"
            :key="group"
            type="button"
            class="group-tab"
            :class="{ active: activeGroup === group }"
            @click="activeGroup = group"
          >
            {{ group }}
          </button>
        </div>

        <div
          v-if="
            $slots['environment-filter'] &&
            (activeGroup === '全部' || isEnvironmentBuffGroup(activeGroup))
          "
          class="env-filter-slot"
        >
          <slot name="environment-filter" :active-group="activeGroup" />
        </div>

        <div v-if="!filteredCards.length" class="empty">当前筛选下无可选增益</div>
        <div v-else class="list">
          <article
            v-for="card in filteredCards"
            :key="card.key"
            class="buff-row"
            :class="{
              selected: cardSelected(card),
              partial: cardPartial(card),
            }"
          >
            <div class="buff-row-main">
              <input
                type="checkbox"
                class="buff-check"
                :checked="cardSelected(card)"
                :indeterminate.prop="cardPartial(card)"
                @change="toggleCard(card)"
              />
              <button type="button" class="buff-row-toggle" @click="toggleCard(card)">
                <CalculatorAvatar
                  class="buff-avatar"
                  :avatar-image="card.providerAvatar"
                  :name="card.providerName"
                />
                <span class="buff-copy">
                  <strong :title="`${card.providerName} | ${card.blockName}`">
                    {{ card.providerName }}
                    <span class="title-sep">|</span>
                    {{ card.blockName }}
                  </strong>
                  <small v-if="card.note && (!arcade || card.note.length <= 80)" :title="card.note">
                    <BuffRichText :text="card.note" />
                  </small>
                </span>
              </button>
              <ArcadeBuffNote v-if="arcade && card.note && card.note.length > 80" :title="card.blockName" :note="card.note" />
            </div>

            <div class="buff-effect-lines">
              <div v-for="item in card.items" :key="item.effect.id" class="buff-effect-row">
                <label class="buff-effect-check" @click.stop>
                  <input
                    type="checkbox"
                    class="buff-check buff-check--inline"
                    :checked="isEnabled(item)"
                    @change="toggleEffect(item)"
                  />
                  <span class="buff-effect-text">
                    <BuffRichText :text="effectResultText(item)" />
                  </span>
                </label>
                <label
                  v-if="isStackable(item)"
                  class="rule-coverage-control"
                  @click.stop
                >
                  <span>层数</span>
                  <NumberStepper
                    v-if="stacksModel(item) != null"
                    :model-value="stacksModel(item)!"
                    :min="0"
                    :max="item.effect.maxStacks ?? 99"
                    :step="0.01"
                    :button-step="1"
                    :disabled="!isEnabled(item)"
                    @update:model-value="setStacks(item, $event)"
                  />
                  <span v-else>—</span>
                </label>
                <label
                  v-else-if="isConvert(item) && item.effect.convert"
                  class="rule-coverage-control convert"
                  @click.stop
                >
                  <span>
                    {{ panelSourceLabel(item) }}·{{ attrLabel(item.effect.convert.from) }}
                    → {{ configurationParameters?.[item.effect.id]?.convertBase?.source === 'unknown' ? '基数未知，未生效' : formatSigned(convertResult(item)) }}
                  </span>
                  <template
                    v-if="isManualConvert(item) || hasConvertOverride(item)"
                  >
                    <NumberStepper
                      v-if="convertOverrideModel(item) != null"
                      :model-value="convertOverrideModel(item)!"
                      :min="0"
                      :max="999999"
                      :step="isManualConvert(item) && item.effect.convert.from === 'level' ? 1 : 10"
                      :disabled="!isEnabled(item)"
                      @update:model-value="setConvert(item, $event)"
                    />
                    <span v-else>—</span>
                    <button
                      v-if="!isManualConvert(item)"
                      type="button"
                      class="convert-clear"
                      @click="clearConvertOverride(item)"
                    >
                      实时
                    </button>
                    <button
                      v-else
                      type="button"
                      class="convert-clear"
                      @click="clearConvertOverride(item)"
                    >
                      复位
                    </button>
                  </template>
                  <button
                    v-else
                    type="button"
                    class="convert-clear"
                    :disabled="!isEnabled(item)"
                    @click="setConvert(item, convertBase(item) ?? 0)"
                  >
                    覆盖
                  </button>
                </label>
              </div>
            </div>

            <div class="chip-row">
              <span
                v-for="stat in [...new Set(card.items.map((item) => item.effect.stat))]"
                :key="stat"
                class="chip"
              >
                {{ statLabel(stat) }}
              </span>
              <span
                v-for="label in cardSituationLabels(card)"
                :key="label"
                class="chip muted"
              >
                {{ label }}
              </span>
            </div>
          </article>
        </div>

        <footer class="buff-picker-footer">
          <span class="muted">勾选即时生效</span>
          <button type="button" class="primary" @click="close">完成</button>
        </footer>
      </div>
    </component>
  </Teleport>
</template>

<style scoped>
.buff-picker-overlay {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  background: rgba(8, 12, 20, 0.72);
}

.buff-picker-modal {
  width: min(1080px, calc(100vw - 16px));
  max-height: min(88vh, 900px);
  display: flex;
  flex-direction: column;
  border: 1px solid #4a5563;
  border-radius: 14px;
  background: #141922;
  color: #e8ecf4;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
}

.buff-picker-header {
  padding: 1rem 1.1rem 0.85rem;
  border-bottom: 1px solid #2d3646;
}

.buff-picker-header-main {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}

.buff-picker-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

.slot-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  padding: 0.15rem 0 0;
}

.slot-tab {
  border: 1px solid #3a4455;
  border-radius: 8px;
  background: #151a24;
  color: #c8d0dc;
  padding: 0.28rem 0.7rem;
  font-size: 0.82rem;
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    background 0.15s ease,
    color 0.15s ease;
}

.slot-tab:hover {
  border-color: #4f5d72;
  background: #1c2432;
}

.slot-tab.active {
  border-color: #6b8f4e;
  background: #243018;
  color: #e8f0dc;
}

.buff-picker-header h3 {
  margin: 0;
  font-size: 1.05rem;
  color: #f4f7fc;
}

.buff-picker-header p {
  margin: 0.25rem 0 0;
  font-size: 0.78rem;
  color: #9aa3b5;
}

.close-btn {
  border: none;
  background: transparent;
  font-size: 1.45rem;
  line-height: 1;
  cursor: pointer;
  color: #c5ccd8;
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.55rem;
  align-items: center;
  padding: 0.85rem 1.1rem 0.35rem;
}

.search {
  flex: 1 1 12rem;
  min-width: 10rem;
  border: 1px solid #4a5563;
  border-radius: 8px;
  background: #1a1f2a;
  color: #e8ecf4;
  padding: 0.45rem 0.65rem;
}

.count {
  font-size: 0.8rem;
  padding: 0.25rem 0.65rem;
  border-radius: 999px;
  border: 1px solid #4a5563;
  background: #1b2230;
  color: #c9a55c;
}

.ghost,
.group-tab,
.primary {
  border: 1px solid #4a5563;
  border-radius: 8px;
  background: #1b2230;
  color: #e8ecf4;
  padding: 0.35rem 0.7rem;
  font-size: 0.8rem;
  cursor: pointer;
}

.primary {
  border-color: rgba(63, 140, 255, 0.55);
  background: rgba(63, 140, 255, 0.16);
  color: #8cbcff;
}

.group-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  margin: 0.45rem 1.1rem 0.75rem;
  padding: 0.55rem;
  border-radius: 10px;
  background: #1a2030;
}

.env-filter-slot {
  margin: 0 1.1rem 0.55rem;
  padding: 0.4rem 0.55rem;
  border-radius: 8px;
  border: 1px solid #3a4456;
  background: #151b28;
}

.group-tab.active {
  border-color: #3f8cff;
  color: #8cbcff;
  background: rgba(63, 140, 255, 0.12);
}

.list {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  padding: 0 1.1rem 0.85rem;
  overflow: auto;
  min-height: 0;
  flex: 1;
}

.buff-row {
  display: grid;
  gap: 0.65rem;
  padding: 0.85rem 0.95rem;
  border: 1px solid #3a4456;
  border-radius: 12px;
  background: #181e2a;
}

.buff-row.selected {
  border-color: rgba(63, 140, 255, 0.7);
  background: rgba(63, 140, 255, 0.08);
}

.buff-row.partial {
  border-color: rgba(63, 140, 255, 0.45);
}

.buff-row-main {
  display: flex;
  gap: 0.55rem;
  align-items: flex-start;
}

.buff-check {
  width: 1.15rem;
  height: 1.15rem;
  flex: 0 0 auto;
  margin-top: 0.55rem;
  accent-color: #2f7df6;
}

.buff-row-toggle {
  flex: 1;
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
  min-width: 0;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  padding: 0.35rem 0.4rem;
}

.buff-row-toggle:hover {
  border-color: rgba(63, 140, 255, 0.25);
  background: rgba(63, 140, 255, 0.05);
}

.buff-avatar {
  width: 40px;
  height: 40px;
  margin-top: 0.1rem;
}

.buff-copy {
  flex: 1;
  display: grid;
  gap: 0.2rem;
  min-width: 0;
}

.buff-copy strong {
  font-size: 0.95rem;
  color: #f2f5fb;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.title-sep {
  margin: 0 0.28rem;
  font-weight: 600;
  color: #9aa3b5;
}

.buff-copy small {
  color: #9aa3b5;
  font-size: 0.76rem;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.buff-effect-lines {
  display: grid;
  gap: 0;
}

.buff-effect-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 0.65rem;
  align-items: center;
  padding: 0.45rem 0;
  border-bottom: 1px solid #2d3646;
}

.buff-effect-check {
  display: flex;
  align-items: flex-start;
  gap: 0.45rem;
  min-width: 0;
  cursor: pointer;
}

.buff-check--inline {
  margin-top: 0.15rem;
}

.buff-effect-row:last-child {
  border-bottom: none;
  padding-bottom: 0;
}

.buff-effect-text {
  min-width: 0;
  font-size: 0.9rem;
  font-weight: 700;
  color: #f2f5fb;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.rule-coverage-control {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  color: #9aa3b5;
  font-size: 0.74rem;
  font-weight: 650;
  white-space: nowrap;
}

.rule-coverage-control :deep(.num-stepper) {
  max-width: 9.5rem;
  min-width: 8rem;
}

.convert-clear {
  border: 1px solid #4a5563;
  border-radius: 6px;
  background: #1b2230;
  color: #9aa3b5;
  padding: 0.2rem 0.45rem;
  font-size: 0.72rem;
  cursor: pointer;
}

.chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.chip {
  display: inline-flex;
  padding: 0.12rem 0.5rem;
  border-radius: 999px;
  border: 1px solid #4a5563;
  background: #1b2230;
  font-size: 0.72rem;
  color: #d5dae4;
}

.empty {
  opacity: 0.65;
  font-size: 0.85rem;
  padding: 1.5rem 1.1rem;
}

.buff-picker-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
  padding: 0.75rem 1.1rem 1rem;
  border-top: 1px solid #2d3646;
}

.muted {
  font-size: 0.78rem;
  color: #8b93a3;
}
</style>
