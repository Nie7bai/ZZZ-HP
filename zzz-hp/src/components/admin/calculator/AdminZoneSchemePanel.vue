<script setup lang="ts">
import AgentFuzzySelect from './AgentFuzzySelect.vue'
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
const skillOptions = computed(() => skills.value.map(({ name, id }) => ({ name, id, meta: id })))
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
      <div class="zone-filter">
        <label for="zone-agent">角色</label>
        <AgentFuzzySelect input-id="zone-agent" v-model="agent" :agents="store.agents" @update:model-value="skill = ''" />
      </div>
      <div class="zone-filter">
        <label for="zone-skill">招式</label>
        <AgentFuzzySelect input-id="zone-skill" v-model="skill" :agents="skillOptions" placeholder="搜索招式名称或 ID"
          empty-label="按伤害类型查看" no-match-label="没有匹配的招式" />
      </div>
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
