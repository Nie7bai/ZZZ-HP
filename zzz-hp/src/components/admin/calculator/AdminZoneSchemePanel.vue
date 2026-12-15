<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import { DAMAGE_EVENT_KIND_OPTIONS } from '@/utils/damageEvent'
import AdminDamageChainSection from './AdminDamageChainSection.vue'

const store = useCalculatorBuffStore()
onMounted(() => store.loadAll())
const agent = ref('')
const skill = ref('')
const type = ref('normal')
const skills = computed(() =>
  store.skills.filter((s) => !agent.value || !s.agentId || s.agentId === agent.value),
)
const selected = computed(() => skills.value.find((s) => s.id === skill.value))
function selectType(event: Event) {
  type.value = (event.target as HTMLSelectElement).value
  skill.value = ''
}
</script>

<template>
  <section class="directory">
    <h2>伤害公式与乘区</h2>
    <p>只读规则 · 选择招式查看适用公式。实际命中值与增益来源请在计算页的伤害详情中查看。</p>
    <div class="filters">
      <label
        >角色
        <select v-model="agent" @change="skill = ''">
          <option value="">全部角色</option>
          <option v-for="a in store.agents" :key="a.id" :value="a.id">{{ a.name }}</option>
        </select>
      </label>
      <label
        >招式
        <select v-model="skill">
          <option value="">按伤害类型查看</option>
          <option v-for="s in skills" :key="s.id" :value="s.id">{{ s.name }} · {{ s.id }}</option>
        </select>
      </label>
      <label
        >伤害类型
        <select
          :value="selected?.damageType ?? type"
          @change="selectType"
        >
          <option v-for="t in DAMAGE_EVENT_KIND_OPTIONS" :key="t.id" :value="t.id">{{ t.label }}</option>
        </select>
      </label>
    </div>
    <AdminDamageChainSection :key="selected?.damageType ?? type" :type="selected?.damageType ?? type" />
  </section>
</template>

<style scoped>
.directory {
  padding: 1.2rem;
  min-width: 0;
}
h2 {
  margin: 0;
  font-size: 1.3rem;
}
p {
  opacity: 0.74;
  font-size: 0.9rem;
  margin: 0.5rem 0 1.2rem;
}
.filters {
  display: grid;
  grid-template-columns: 1fr 2fr 1fr;
  gap: 0.9rem;
}
label {
  min-width: 0;
  font-size: 0.9rem;
}
select {
  display: block;
  margin-top: 0.4rem;
  width: 100%;
}
.directory :is(select, :deep(button), :deep(input)) {
  font: inherit;
  color: inherit;
  background: transparent;
  padding: 0.55rem 0.7rem;
  border-radius: 0.55rem;
  border: 1px solid color-mix(in srgb, currentColor 18%, transparent);
}
@media (max-width: 680px) {
  .filters {
    grid-template-columns: 1fr;
  }
}
</style>
