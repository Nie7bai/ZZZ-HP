<script setup lang="ts">
import { computed, ref } from 'vue'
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
  <div class="inspector">
    <div>
      <input v-model="query" type="search" placeholder="检索条目、节点或键" aria-label="检索条目、节点或键" />
      <template v-if="!query.trim()">
        <h3>最终乘区</h3>
        <label v-if="formula.self"
          ><input v-model="own" type="checkbox" @change="key = finals[0]!" /> 本人耀变</label
        >
        <p v-if="finals.includes('settlementDmgMultZone')">
          直伤与已启用的决算分别计算后相加，其余乘区共用。
        </p>
        <p v-else>各项相乘，按事件取对应暴击档位。</p>
        <div class="links">
          <button v-for="id in finals" :key="id" :aria-pressed="key === id" @click="key = id">
            {{ label(id) }}
          </button>
        </div>
      </template>
      <template v-else>
        <h3>全部公式 · 节点</h3>
        <div class="links">
          <button
            v-for="n in Object.values(nodes).filter(matches)"
            :key="n.key"
            :aria-pressed="key === n.key"
            @click="key = n.key"
          >
            {{ label(n.key) }}
          </button>
        </div>
        <h3>条目影响的节点</h3>
        <p v-for="s in matchingStats" :key="s.key">
          {{ s.label }} · 默认 {{ s.defaultValue }}{{ s.unit === 'percent' ? '%' : '' }}
          <button v-for="n in effects(s.key, 'stat')" :key="n.key" @click="key = n.key">
            {{ label(n.key) }}
          </button>
          <span v-if="!effects(s.key, 'stat').length">{{ s.hint }}</span>
        </p>
      </template>
    </div>
    <article>
      <small>{{ finals.includes(key) ? '当前公式 · 最终乘区' : '节点定义' }}</small>
      <h3>{{ label(key) }}</h3>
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
      <h4>计算输入</h4>
      <div v-for="i in inputs" :key="i.key" class="line">
        <button v-if="i.kind === 'node'" @click="key = i.key">{{ label(i.key) }}</button>
        <template v-else-if="i.kind === 'stat'">
          <strong>{{ stats[i.key]!.label }}</strong> · 默认 {{ stats[i.key]!.defaultValue }}
          {{ { percent: '%', flat: '点', factor: '倍' }[stats[i.key]!.unit] }}
          <div>{{ stats[i.key]!.hint }}</div>
        </template>
        <span v-else>事件输入 · {{ i.key }}</span>
      </div>
      <h4 v-if="effects(key, 'node').length">影响下游</h4>
      <button v-for="n in effects(key, 'node')" :key="n.key" @click="key = n.key">{{ label(n.key) }}</button>
    </article>
  </div>
</template>

<style scoped>
.inspector {
  margin-top: 1.4rem;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
  gap: 1.3rem;
  line-height: 1.6;
}
article {
  padding: 1.15rem;
  border-radius: 0.75rem;
  background: color-mix(in srgb, currentColor 4%, transparent);
  overflow-wrap: anywhere;
}
.links {
  display: flex;
  gap: 0.45rem;
  flex-wrap: wrap;
}
h3,
h4 {
  margin: 0.7rem 0 0.4rem;
}
small,
code {
  opacity: 0.72;
}
input[type='search'] {
  width: 100%;
}
button {
  cursor: pointer;
}
.inspector button:is(:hover, [aria-pressed='true']) {
  background: color-mix(in srgb, #32c88e 16%, transparent);
  border-color: #32b486;
}
.line {
  padding: 0.5rem 0;
  border-top: 1px solid color-mix(in srgb, currentColor 12%, transparent);
}
.line div {
  font-size: 0.9rem;
  opacity: 0.78;
}
@media (max-width: 760px) {
  .inspector {
    grid-template-columns: 1fr;
  }
}
</style>
