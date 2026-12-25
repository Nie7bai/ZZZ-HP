<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'
import { damageZoneRegistry } from '@shared/damageZoneRegistry.js'
import { getZoneFormulaNote } from '@/zones/formulaNotes'

const props = defineProps<{ type: string }>()
const { formulas, nodes, stats } = damageZoneRegistry
const formula = computed(() => formulas[props.type]!)
const own = ref(false)
const query = ref('')
const key = ref(formula.value.finals[0]!)
const active = computed(() => nodes[key.value]!)
const note = computed(() => getZoneFormulaNote(key.value))
const finals = computed(() => (own.value && formula.value.self) || formula.value.finals)
const matches = (item: { label: string; key: string }) =>
  (item.label + ' ' + item.key).toLowerCase().includes(query.value.trim().toLowerCase())
const matchedNodes = computed(() => Object.values(nodes).filter(matches))
const visited = ref<string[]>([])
const definition = ref<HTMLElement>()
const trail = computed(() => [...visited.value.slice(-3), key.value].map(id => label(id)).join(' › '))
function inspect(id: string) {
  if (key.value === id) return
  visited.value.push(key.value)
  key.value = id
}
function goBack() {
  const previous = visited.value.pop()
  if (previous) key.value = previous
}
watch(key, () => {
  if (definition.value) definition.value.scrollTop = 0
})
const matchingStats = computed(() => Object.values(stats).filter(matches))
function effects(id: string, kind: 'node' | 'stat') {
  return Object.values(nodes).filter((n) =>
    Object.values(n.inputs).some((i) => i.kind === kind && i.key === id),
  )
}
function label(id: string) {
  return id === 'custom:finalDamage' ? '最终伤害区（最终伤害比例）' : nodes[id]!.label
}
const inputs = computed(() =>
  Object.values(active.value.inputs).filter(
    (i) =>
      key.value !== 'baseDamage' ||
      i.kind !== 'node' ||
      i.key ===
        (formula.value.baseDamageSource === 'pierce'
          ? 'piercePower'
          : formula.value.baseDamageSource === 'def'
            ? 'defence'
            : 'attack'),
  ),
)
</script>

<template>
  <div class="admin-page-body inspector">
    <aside class="admin-sheet zone-list">
      <header class="admin-card-title"><ArcadeIcon name="list" />{{ query.trim() ? '检索结果' : '最终乘区' }}</header>
      <div class="zone-query">
        <input v-model="query" class="search-input" type="search" placeholder="检索条目、节点或键" aria-label="检索条目、节点或键" />
      </div>
      <div class="zone-scroll">
        <template v-if="!query.trim()">
          <label v-if="formula.self" class="self-toggle">
            <input v-model="own" type="checkbox" @change="inspect(finals[0]!)" />本人耀变
          </label>
          <nav class="preset-nav" aria-label="最终乘区">
            <button v-for="(id, index) in finals" :key="id" type="button" :aria-pressed="key === id" @click="inspect(id)">
              <b>{{ String(index + 1).padStart(2, '0') }}</b>
              <span><strong>{{ label(id) }}</strong><small>{{ id }}</small></span>
              <ArcadeIcon name="go" :size="16" />
            </button>
          </nav>
          <p class="zone-caption">{{ finals.includes('settlementDmgMultZone') ? '直伤与已启用的决算分别计算后相加，其余乘区共用。' : '各项相乘，按事件取对应暴击档位。' }}</p>
        </template>
        <template v-else>
          <h3>全部公式 · 节点 {{ matchedNodes.length }}</h3>
          <nav class="preset-nav" aria-label="节点匹配结果">
            <button v-for="n in matchedNodes" :key="n.key" type="button" :aria-pressed="key === n.key" @click="inspect(n.key)">
              <span><strong>{{ label(n.key) }}</strong><small>{{ n.key }}</small></span>
              <ArcadeIcon name="go" :size="16" />
            </button>
          </nav>
          <h3>条目影响的节点 · {{ matchingStats.length }}</h3>
          <div v-for="stat in matchingStats" :key="stat.key" class="zone-stat">
            <strong>{{ stat.label }}</strong> · 默认 {{ stat.defaultValue }}{{ stat.unit === 'percent' ? '%' : '' }}
            <div class="zone-links">
              <button v-for="n in effects(stat.key, 'stat')" :key="n.key" type="button" :aria-pressed="key === n.key"
                @click="inspect(n.key)">{{ label(n.key) }} <ArcadeIcon name="go" :size="14" /></button>
              <span v-if="!effects(stat.key, 'stat').length">{{ stat.hint }}</span>
            </div>
          </div>
          <p v-if="!matchedNodes.length && !matchingStats.length" class="zone-caption">未找到匹配的节点或条目</p>
        </template>
      </div>
    </aside>
    <article class="admin-sheet zone-detail">
      <header class="admin-card-title">
        <ArcadeIcon name="grid" /><h2 :title="label(key)">{{ label(key) }}</h2>
        <small class="zone-trail" :title="trail">{{ visited.length ? trail : finals.includes(key) ? '当前公式 · 最终乘区' : '节点定义' }}</small>
        <div class="admin-actions">
          <button type="button" class="secondary-btn" :disabled="!visited.length" :title="trail" @click="goBack">返回上一步</button>
        </div>
      </header>
      <div ref="definition" class="zone-scroll">
        <section class="formula-card">
          <code>{{ key }}</code>
          <p v-if="note">{{ note.formula }}</p>
            <p v-else-if="active.algorithm === 'scaledPercentSum'">1 + 比例 × (1 + 积攒量提升)</p>
            <p v-else-if="active.algorithm === 'percentSum'">1 + 各条目百分比之和</p>
            <p v-else-if="key === 'piercePower'">{{ getZoneFormulaNote('baseDamage')?.formula.split('\n')[1] }}</p>
            <p v-else-if="key === 'additionalBase'">触发者精通 × 招式倍率 × 修正，取整。</p>
            <p v-else-if="key === 'control' || key === 'energy'">面板属性，不单独乘入伤害。</p>
            <p v-else>局外面板与局内生效的条目共同决定。</p>
            <p v-if="note?.appliesWhen">{{ note.appliesWhen }}</p>
            <p v-if="active.curtain">
              叶瞬光 · 名称含「{{ active.curtain.keyword }}」或属于{{
                active.curtain.names.join('、')
              }}时使用帷幕。{{ active.curtain.threshold }} 影前上限 {{ active.curtain.lowCap }}，之后上限
              {{ active.curtain.highCap }}。
            </p>
            <p v-if="note?.note">{{ note.note }}</p>
        </section>
        <h3>计算输入 <small>{{ inputs.length }} 项</small></h3>
        <div v-for="i in inputs" :key="i.key" class="zone-input">
          <button v-if="i.kind === 'node'" type="button" @click="inspect(i.key)">
            <strong>{{ label(i.key) }}</strong><code>{{ i.key }}</code><ArcadeIcon name="go" :size="16" />
          </button>
          <div v-else-if="i.kind === 'stat'">
            <strong>{{ stats[i.key]!.label }}</strong>
            <span>默认 {{ stats[i.key]!.defaultValue }}{{ { percent: '%', flat: '点', factor: '倍' }[stats[i.key]!.unit] }}</span>
            <p>{{ stats[i.key]!.hint }}</p>
          </div>
          <span v-else>事件输入 · {{ i.key }}</span>
        </div>
        <template v-if="effects(key, 'node').length">
          <h3>影响下游</h3>
          <div class="zone-links">
            <button v-for="n in effects(key, 'node')" :key="n.key" type="button" @click="inspect(n.key)">
              {{ label(n.key) }}<ArcadeIcon name="go" :size="15" />
            </button>
          </div>
        </template>
      </div>
    </article>
  </div>
</template>
