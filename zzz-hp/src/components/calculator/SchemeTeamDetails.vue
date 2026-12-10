<script setup lang="ts">
import CalculatorAvatar from '@/components/calculator/CalculatorAvatar.vue'
import type { SchemeTeamMember } from '@/utils/schemeTeamSummary'

defineProps<{ members: SchemeTeamMember[] }>()
</script>

<template>
  <ul v-if="members.length" class="scheme-detail-team" aria-label="队伍配装">
    <li v-for="member in members" :key="member.index" class="scheme-detail-member">
      <div class="scheme-detail-agent">
        <CalculatorAvatar :avatar-image="member.agent.avatar_image" :name="member.agent.name" aria-hidden="true" />
        <strong>{{ member.agent.name }}</strong>
        <span v-if="member.rank !== null" class="scheme-detail-count">{{ member.rank }}影</span>
      </div>
      <div class="scheme-detail-gear">
        <span class="scheme-detail-equipment">
          <CalculatorAvatar v-if="member.engine" :avatar-image="member.engine.avatar_image" :name="member.engine.name" aria-hidden="true" />
          <span>音擎：{{ member.engine?.name ?? (member.equipped ? '资料缺失' : '未装备') }}</span>
          <span v-if="member.refine !== null" class="scheme-detail-count">精{{ member.refine }}</span>
        </span>
        <div v-if="member.sets" class="scheme-detail-sets" aria-label="驱动盘 4+2">
          <span class="scheme-detail-equipment">
            <CalculatorAvatar :avatar-image="member.sets.four.avatar_image" :name="member.sets.four.name" aria-hidden="true" />
            <span class="scheme-detail-count">4件套</span><span>{{ member.sets.four.name }}</span>
          </span>
          <span class="scheme-detail-equipment">
            <CalculatorAvatar :avatar-image="member.sets.two.avatar_image" :name="member.sets.two.name" aria-hidden="true" />
            <span class="scheme-detail-count">2件套</span><span>{{ member.sets.two.name }}</span>
          </span>
        </div>
      </div>
    </li>
  </ul>
  <p v-else class="info-tip-text">未配置角色</p>
</template>

<style scoped>
.scheme-detail-team {
  display: grid;
  gap: 0.35rem;
  margin: 0;
  padding: 0 0.15rem 0 0;
  max-height: min(290px, 42vh);
  overflow: auto;
  list-style: none;
  overscroll-behavior: contain;
}

.scheme-detail-member {
  display: grid;
  gap: 0.2rem;
  padding: 0.35rem 0.45rem;
  border: 1px solid currentColor;
  border-color: color-mix(in srgb, currentColor 22%, transparent);
  border-radius: 6px;
  font-size: 0.77rem;
}

.scheme-detail-agent, .scheme-detail-equipment {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.22rem 0.35rem;
  min-width: 0;
  overflow-wrap: anywhere;
}

.scheme-detail-agent .calculator-avatar {
  width: 25px;
  height: 25px;
}

.scheme-detail-gear {
  display: grid;
  gap: 0.2rem;
}

.scheme-detail-sets {
  display: flex;
  flex-wrap: wrap;
  gap: 0.2rem 0.55rem;
}

.scheme-detail-equipment .calculator-avatar {
  width: 18px;
  height: 18px;
  border-radius: 4px;
}

.scheme-detail-count {
  flex: none;
  font-variant-numeric: tabular-nums;
  opacity: 0.9;
}
</style>
