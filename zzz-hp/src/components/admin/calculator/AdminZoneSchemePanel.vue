<script setup lang="ts">
import AdminPageHeading from './AdminPageHeading.vue'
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
  <section class="directory editor-panel">
    <AdminPageHeading title="伤害公式与乘区" icon="grid">
      <template #actions><span class="admin-readonly">只读规则</span></template>
    </AdminPageHeading>
    <div class="admin-tools filters">
      <label>角色
        <select v-model="agent" @change="skill = ''">
          <option value="">全部角色</option>
          <option v-for="a in store.agents" :key="a.id" :value="a.id">{{ a.name }}</option>
        </select>
      </label>
      <label>招式
        <select v-model="skill">
          <option value="">按伤害类型查看</option>
          <option v-for="s in skills" :key="s.id" :value="s.id">{{ s.name }} · {{ s.id }}</option>
        </select>
      </label>
      <label>伤害类型
        <select
          :value="selected?.damageType ?? type"
          @change="selectType"
        >
          <option v-for="t in DAMAGE_EVENT_KIND_OPTIONS" :key="t.id" :value="t.id">{{ t.label }}</option>
        </select>
      </label>
    </div>
    <AdminDamageChainSection :key="selected?.damageType ?? type" :type="selected?.damageType ?? type" />
    <footer class="admin-feedback">
      <span>选择招式查看适用公式。实际命中值与增益来源请在计算页的伤害详情中查看。</span>
    </footer>
  </section>
</template>
