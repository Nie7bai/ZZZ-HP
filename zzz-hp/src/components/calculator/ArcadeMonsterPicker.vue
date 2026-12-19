<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { fetchBossInfoList, type BossInfoRecord } from '@/api/bossInfo'
import { baseTargets, crisisChoices, crisisTargets, defenseTargets, phaseNumber, targetParameters,
  type BattleContext, type BattleSelection, type TargetMode } from '@/utils/battleTargets'
import { ENEMY_RESISTANCE_ELEMENTS, ENEMY_RESISTANCE_OPTIONS, RESISTANCE_VALUE_MAP,
  createDefaultDamageEnemyInput, normalizeDamageEnemyInput } from '@/utils/enemyResistance'
import { ENEMY_DEFENSE_PRESETS, STAGGER_MULTIPLIER_PRESETS } from '@/utils/enemyInputPresets'
import ArcadeIcon from './ArcadeIcon.vue'
import ArcadeLayer from './ArcadeLayer.vue'
import ArcadeEnemyAvatar from './ArcadeEnemyAvatar.vue'
import EnemyPresetCombo from './EnemyPresetCombo.vue'
import BuffRichText from './BuffRichText.vue'

const props = defineProps<{ context: BattleContext; manual: boolean }>()
const emit = defineEmits<{ close: []; apply: [value: BattleSelection]; reload: [] }>()
const current = props.context
const manual = ref(props.manual)
const custom = ref(normalizeDamageEnemyInput(current.enemy))
const modes = { base: '基础怪物', defense: '式舆防卫战', crisis: '危局强袭战' }
const mode = ref<TargetMode>(current.mode === 'crisis' || current.mode === 'defense' ? current.mode : 'base')
const base = shallowRef<BossInfoRecord[]>([])
const loading = ref(false)
const error = ref('')
const query = ref('')
const periodId = ref(current.periodId)
const frontierId = ref(current.frontierId)
const targetKey = ref(current.enemy.battleTarget?.key ?? '')
const choiceId = ref(current.choiceId)
const periods = computed(() => {
  if (mode.value === 'base') return []
  const list = mode.value === 'defense' ? props.context.defense : props.context.crisis
  return list.map(p => ({
    id: 'seasonId' in p ? p.seasonId : p.id, hidden: p.isHidden,
    label: p.version + ' · 第 ' + phaseNumber(p.phase) + ' 期' + (p.isHidden ? '（未公开）' : ''),
  })).sort((a, b) => b.label.localeCompare(a.label, 'zh-CN', { numeric: true }))
})
const crisis = computed(() => mode.value === 'crisis' ? props.context.crisis.find(p => p.id === periodId.value) : null)
const defense = computed(() => mode.value === 'defense' ? props.context.defense.find(s => s.seasonId === periodId.value) : null)
const frontiers = computed(() => defense.value?.frontiers ?? [])
const choices = computed(() => crisis.value ? crisisChoices(crisis.value) : [])
const selected = computed(() => choices.value.find(b => b && b.recordId === choiceId.value) ?? undefined)
const targets = computed(() => {
  if (crisis.value) return crisisTargets(crisis.value)
  if (defense.value) return defenseTargets(defense.value, frontierId.value)
  if (mode.value !== 'base') return []
  return baseTargets(base.value.filter(b => b.boss_name.toLowerCase().includes(query.value.trim().toLowerCase())))
})
const target = computed(() => {
  const list = targets.value
  const same = mode.value === 'base' ? current.enemy.bossSource === 'boss_info'
    : mode.value === current.mode && periodId.value === current.periodId && frontierId.value === current.frontierId
  return list.find(t => t.key === targetKey.value)
    ?? (same && current.enemy.bossRecordId != null ? list.find(t => t.record.id === current.enemy.bossRecordId) : null)
    ?? (same ? list.find(t => t.record.boss_name === current.enemy.bossName) : null)
    ?? list[0]
})
const preview = computed(() => {
  const t = target.value
  if (!t) return null
  return targetParameters(mode.value, t, current.enemy, base.value.find(b => b.boss_name === t.record.boss_name))
})
const needsChoice = computed(() => mode.value === 'crisis' && !selected.value)
const field = computed(() => target.value?.field)
const hint = computed(() => {
  if (manual.value) return '自定义怪物不带场地，已添加的额外增益保留'
  if (!target.value) return '暂无可用目标'
  if (needsChoice.value) return choices.value.some(Boolean) ? '请选择一项本期危局增益' : '本期危局增益待录入'
  if (field.value && !field.value.ready) return '场地效果待录入，仅带入已有数据'
  if (selected.value && !selected.value.ready) return '所选增益效果待录入，仅带入已有数据'
  return [modes[mode.value], periods.value.find(p => p.id === periodId.value)?.label, target.value.record.boss_name].filter(Boolean).join(' · ')
})
const roster = ref<HTMLElement>()
const form = ref<HTMLFormElement>()

async function loadBase() {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    const rows: BossInfoRecord[] = []
    let total = 1
    while (rows.length < total) {
      const response = await fetchBossInfoList({ limit: 500, offset: rows.length })
      total = response.total
      if (!response.items.length) break
      rows.push(...response.items)
    }
    base.value = rows
  } catch {
    error.value = '基础怪物加载失败'
  } finally {
    loading.value = false
  }
}
watch(manual, value => { if (!value && !base.value.length) void loadBase() }, { immediate: true })
watch(periods, list => {
  if (!list.some(p => p.id === periodId.value) && list.length) {
    periodId.value = (list.find(p => !p.hidden) ?? list[0])!.id
    choiceId.value = undefined
  }
}, { immediate: true })
watch(frontiers, list => {
  if (!list.some(f => f.id === frontierId.value)) {
    frontierId.value = (list.find(f => f.title.includes('第五防线') || f.id.endsWith('05')) ?? list[0])?.id ?? ''
  }
}, { immediate: true })
watch([targets, manual], async () => {
  await nextTick()
  const list = roster.value
  if (!list) return
  const row = list.querySelector<HTMLElement>('[aria-pressed=true]')
  list.scrollTop = row ? row.offsetTop - (list.clientHeight - row.offsetHeight) / 2 : 0
}, { immediate: true })

function selectMode(next: TargetMode) {
  if (mode.value === next) return
  mode.value = next
  query.value = ''
  const same = current.mode === next
  periodId.value = same ? current.periodId : ''
  frontierId.value = same ? current.frontierId : ''
  targetKey.value = same ? current.enemy.battleTarget?.key ?? '' : ''
  choiceId.value = same ? current.choiceId : undefined
}
function apply() {
  if (manual.value) {
    if (!form.value?.reportValidity()) return
    const enemy = normalizeDamageEnemyInput({ ...custom.value, bossSource: 'manual',
      bossName: undefined, bossImage: null, bossRecordId: undefined, bossRecordLabel: undefined })
    emit('apply', { mode: 'none', periodId: '', frontierId: '', version: '', enemy })
    return
  }
  if (!preview.value || !target.value || needsChoice.value || loading.value) return
  const kind = mode.value === 'base' ? 'none' : mode.value
  const period = kind === 'none' ? '' : periodId.value
  const frontier = kind === 'defense' ? frontierId.value : ''
  const enemy = { ...preview.value, battleTarget: kind === 'none' ? undefined : {
    mode: kind, periodId: period, frontierId: frontier, key: target.value.key, choiceId: selected.value?.recordId,
  } }
  emit('apply', { enemy, mode: kind, periodId: period, frontierId: frontier, version: target.value.record.version ?? '',
    target: target.value, choice: selected.value })
}
function rate(element: typeof ENEMY_RESISTANCE_ELEMENTS[number]) {
  return Math.round(100 * RESISTANCE_VALUE_MAP[preview.value?.elementResistance?.[element] ?? 'normal'])
}
</script>

<template>
  <ArcadeLayer open kind="sheet" class="bc-picker" icon="enemy" :title="manual ? '自定义怪物' : '选择怪物'" @close="emit('close')">
    <template #actions>
      <button type="button" class="arc-btn" @click="manual = !manual">{{ manual ? '选择怪物' : '自定义怪物' }}</button>
    </template>
    <form v-if="manual" ref="form" class="bc-custom" @submit.prevent="apply">
      <h4>敌方参数<button type="button" class="arc-btn" @click="custom = createDefaultDamageEnemyInput()">恢复默认</button></h4>
      <div class="bc-inputs">
        <label>敌方防御<EnemyPresetCombo v-model="custom.defense" :presets="ENEMY_DEFENSE_PRESETS" step="0.1" aria-label="敌方防御预设" /></label>
        <label>失衡易伤（基础）<EnemyPresetCombo v-model="custom.staggerMultiplier" :presets="STAGGER_MULTIPLIER_PRESETS" step="0.01" aria-label="失衡易伤预设" /></label>
        <label>易伤（基础）<input v-model.number="custom.vulnerableMultiplier" type="number" step="any" required /></label>
        <label>特殊乘区（基础）<input v-model.number="custom.specialMultiplier" type="number" step="any" required /></label>
        <label>代理人等级<input v-model.number="custom.level" type="number" min="1" max="60" required /></label>
      </div>
      <h4>属性抗性</h4>
      <div class="bc-inputs">
        <label v-for="el in ENEMY_RESISTANCE_ELEMENTS" :key="el">{{ el }}
          <select v-if="custom.elementResistance" v-model="custom.elementResistance[el]">
            <option v-for="o in ENEMY_RESISTANCE_OPTIONS" :key="o.id" :value="o.id">{{ o.label }}</option>
          </select>
        </label>
      </div>
    </form>
    <template v-else>
      <div class="bc-picker-tools">
        <div class="bc-segment" aria-label="怪物来源">
          <button v-for="(label, key) in modes" :key="key" type="button" :aria-pressed="key === mode" @click="selectMode(key)">{{ label }}</button>
        </div>
        <input v-if="mode === 'base'" v-model="query" aria-label="搜索基础怪物" type="search" placeholder="搜索基础怪物" />
        <div v-else class="bc-period">
          <select v-model="periodId" aria-label="版本与期数" @change="choiceId = undefined; targetKey = ''; frontierId = ''">
            <option v-for="p in periods" :key="p.id" :value="p.id">{{ p.label }}</option>
          </select>
          <select v-if="frontiers.length" v-model="frontierId" aria-label="防线" @change="targetKey = ''">
            <option v-for="f in frontiers" :key="f.id" :value="f.id">{{ f.title }}</option>
          </select>
        </div>
      </div>
      <div class="bc-picker-body">
        <div ref="roster" class="bc-roster">
          <button v-for="t in targets" :key="t.key" type="button" :aria-pressed="target?.key === t.key"
            @click="targetKey = t.key">
            <ArcadeEnemyAvatar :image="t.record.boss_image" />
            <span><b>{{ t.record.boss_name }}</b><small>{{ t.label }}</small></span>
            <ArcadeIcon :name="target?.key === t.key ? 'check' : 'go'" />
          </button>
          <p v-if="!targets.length" class="bc-empty">
            {{ mode === 'base' ? (error || (loading ? '正在加载…' : '没有匹配的怪物')) : context.error || '本期暂无怪物数据' }}
            <button v-if="mode !== 'base' || error" class="arc-btn" type="button" @click="mode === 'base' ? loadBase() : emit('reload')">重新加载</button>
          </p>
        </div>
        <div v-if="preview && target" class="bc-preview">
          <div class="bc-opponent">
            <ArcadeEnemyAvatar :image="preview.bossImage" />
            <div><strong>{{ target.record.boss_name }}</strong><small>{{ target.label }}</small></div>
            <div><span>防御 <b>{{ preview.defense }}</b></span><span>失衡 <b>×{{ preview.staggerMultiplier }}</b></span></div>
          </div>
          <div class="bc-resist">
            <span v-for="el in ENEMY_RESISTANCE_ELEMENTS" :key="el" :data-type="Math.sign(rate(el))">
              {{ el }} <b>{{ rate(el) > 0 ? '+' : '' }}{{ rate(el) }}%</b>
            </span>
          </div>
          <section v-if="field" class="bc-auto" :key="target.key">
            <h4><span :title="field.name">{{ field.name }}</span><small>{{ field.ready ? '自动带入' : '效果待录入' }}</small></h4>
            <div><p v-for="(line, i) in (field.text || '场地说明待录入').split(/\n|(?<=。)/).filter(Boolean)" :key="i"><BuffRichText :text="line" /></p></div>
          </section>
          <p v-else class="bc-empty">基础怪物不带场地，其他效果可在「额外增益」中添加。</p>
          <section v-if="mode === 'crisis'" class="bc-choices">
            <h4>本期危局增益 <small>三选一</small></h4>
            <div class="bc-three">
              <button v-for="(item, i) in choices" :key="i" type="button" :disabled="!item"
                :aria-pressed="!!item && selected === item" @click="choiceId = item?.recordId">
                {{ item?.name || '待录入' }}<ArcadeIcon v-if="item && selected === item" name="check" />
              </button>
            </div>
            <div :key="choiceId" class="bc-choice-text">
              <p v-if="!choices.some(Boolean)">本期危局增益待录入，补齐选项后可应用。</p>
              <p v-else-if="!selected">同一期换首领保留选择，换期后重选。</p>
              <p v-else-if="!selected.text">增益说明待录入</p>
              <p v-for="(line, i) in selected?.text.split(/\n|(?<=。)/).filter(Boolean)" :key="i"><BuffRichText :text="line" /></p>
            </div>
          </section>
        </div>
      </div>
    </template>
    <template #footer>
      <span role="status" :title="hint">{{ hint }}</span>
      <button type="button" class="arc-btn" @click="emit('close')">取消</button>
      <button type="button" class="arc-btn arc-primary" :disabled="!manual && (!target || needsChoice || loading)" @click="apply">应用</button>
    </template>
  </ArcadeLayer>
</template>
