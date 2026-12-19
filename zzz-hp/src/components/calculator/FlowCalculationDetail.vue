<script setup lang="ts">
import { isDirectSkillType } from '@shared/skillDefinition.js'
import { skillZonesForDisplay } from '@/utils/skillCalcZones'
import { buildEventValueTips, describeEventSkillMultiplier } from '@/utils/eventDamageSourceTips'
import { computed, ref } from 'vue'
import DamageResultDetail from '@/components/calculator/DamageResultDetail.vue'
import FlowZoneCalculation from '@/components/calculator/FlowZoneCalculation.vue'
import type { SkillFlowCalculationDetail } from '@/utils/skillFlowCalculation'
import { DAMAGE_EVENT_CRIT_MODE_OPTIONS } from '@/utils/damageEvent'
import { buildSkillBaseMultNote } from '@/utils/skillTalentLevels'
import { buildPipelineStageRows } from '@/zones/display'
import { STAGE_KIND_LABELS } from '@/zones/pipeline'
import { getDamageChainLabel } from '@/zones/chainSource'

const props = defineProps<{ calculation: SkillFlowCalculationDetail; arcade?: boolean }>()
const section = ref('zones')
const sourceTips = computed(() => buildEventValueTips(props.calculation))
const multiplier = computed(() => describeEventSkillMultiplier(props.calculation))
const detail = computed(() => props.calculation.evaluation)
const critModeLabel = computed(() =>
  DAMAGE_EVENT_CRIT_MODE_OPTIONS.find((mode) => mode.id === detail.value.hit.critMode)?.label,
)
const skillMultLevelNote = computed(() =>
  buildSkillBaseMultNote(
    detail.value.hit.skill,
    detail.value.hit.skillTalentLevel,
    detail.value.hit.effectiveBaseMult,
  ),
)
/** 计算合计：与招式流程详情同一套「期望 × 次数 = 合计」 */
const isAnomalyLine = computed(
  () => !isDirectSkillType(detail.value.kind),
)
const damageSummary = computed(() => ({
  perHit: detail.value.perHit,
  count: detail.value.hit.count,
  total: detail.value.total,
}))

/** Phase 4d/4f：完整计算链路（只读阶段视图；链路名与阶段集合跟随运行时配置，编辑仅在管理端） */
const pipelineStageRows = computed(() => buildPipelineStageRows(detail.value.result))
const pipelineChainLabel = computed(
  () => getDamageChainLabel(detail.value.result.pipeline?.chainId) || '完整计算链路',
)
</script>

<template>
  <section class="flow-calculation-detail" aria-label="本条流程计算过程">
    <p class="calculation-context">
      {{ detail.displayName }} · {{ detail.hit.staggerPhase === 'stagger' ? '失衡期' : '非失衡期' }}
      · {{ critModeLabel }}
      · 事件元素 {{ detail.eventElement ?? '待选择' }}
    </p>
    <nav v-if="arcade" class="arc-tabs" aria-label="计算过程视图">
      <button type="button" :aria-pressed="section === 'zones'" @click="section = 'zones'">乘区与合计</button>
      <button type="button" :aria-pressed="section === 'pipeline'" @click="section = 'pipeline'">计算链路</button>
      <button type="button" :aria-pressed="section === 'formula'" @click="section = 'formula'">完整公式与来源</button>
    </nav>
    <dl v-if="multiplier && (!arcade || section === 'zones')" class="calculation-multiplier">
      <div><dt>倍率来源</dt><dd>{{ multiplier.source }}</dd></div>
      <div><dt>实际倍率</dt><dd>{{ multiplier.effectivePercent }}</dd></div>
      <div><dt>招式倍率修正</dt><dd>{{ multiplier.correctionPercent }}</dd></div>
    </dl>
    <FlowZoneCalculation
      v-if="!arcade || section === 'zones'"
      :calculation="calculation"
      :summary="damageSummary"
      :group-by-actor="isAnomalyLine"
      :producer-label="detail.producerAgentLabel"
      :trigger-label="detail.defenseTriggerAgentLabel"
      empty-hint="本段计算过程暂不可用，请检查当前面板来源。"
    />
    <component :is="arcade ? 'section' : 'details'" v-if="!arcade || section === 'pipeline'" class="pipeline-stages" :open="!arcade || undefined">
      <summary v-if="!arcade">{{ pipelineChainLabel }}</summary>
      <h4 v-else>{{ pipelineChainLabel }}</h4>
      <ol class="pipeline-stage-list">
        <li
          v-for="stage in pipelineStageRows"
          :key="stage.id"
          class="pipeline-stage"
          :class="`pipeline-stage--${stage.kind}`"
        >
          <span class="pipeline-stage-kind">{{ STAGE_KIND_LABELS[stage.kind] ?? stage.kind }}</span>
          <span class="pipeline-stage-label">{{ stage.label }}</span>
          <span class="pipeline-stage-value">
            {{ stage.valueText }}
            <span v-if="stage.note" class="pipeline-stage-note">{{ stage.note }}</span>
          </span>
        </li>
      </ol>
    </component>
    <component :is="arcade ? 'section' : 'details'" v-if="!arcade || section === 'formula'" class="calculation-more">
      <summary v-if="!arcade">完整公式与来源</summary>
      <p class="calculation-hint">悬停、聚焦或轻触公式中的数值，可查看计算组成与增益来源。</p>
      <DamageResultDetail
      :arcade="arcade"
      :source-tips="sourceTips"
      :calc-parts="skillZonesForDisplay(detail.result)"
      :damage-input-usages="detail.damageInputUsages"
      :final-panel="detail.finalPanel"
      :external-panel="detail.external"
      :sources="detail.breakdown.sources"
      :pierce-mod="detail.breakdown.totalMods.pierce"
      :pierce-power="detail.piercePower"
      :enemy-input="calculation.enemyInput"
      :is-mb="calculation.isMb"
      :show="isDirectSkillType(detail.kind) ? 'direct' : 'anomaly'"
      :crit-mode="detail.hit.critMode"
      :anomaly-sub-kind="detail.anomalySubKind"
      :producer-final-panel="detail.producerFinalPanel"
      :producer-external-panel="detail.producerExternalPanel"
      :producer-sources="detail.producerBreakdown?.sources"
      :producer-agent-label="detail.producerAgentLabel"
      :bonus-final-panel="detail.bonusFinalPanel"
      :bonus-external-panel="detail.bonusExternalPanel"
      :bonus-sources="detail.bonusBreakdown?.sources"
      :skill-mult-level-note="skillMultLevelNote"
      :defense-trigger-final-panel="detail.defenseTriggerFinalPanel"
      :defense-trigger-external-panel="detail.defenseTriggerExternalPanel"
      :defense-trigger-sources="detail.defenseTriggerBreakdown?.sources"
      :defense-trigger-agent-label="detail.defenseTriggerAgentLabel"
      :base-agent-label="detail.baseAgentLabel"
      :bonus-agent-label="detail.bonusAgentLabel"
      :mutation-agent-label="detail.mutationAgentLabel"
      :mutation-final-panel="detail.mutationFinalPanel"
      :mutation-external-panel="detail.mutationExternalPanel"
      :mutation-sources="detail.mutationSources"
      :remiel-self-atk-source-items="detail.remielSelfAtkSourceItems"
      :remiel-self-mastery-source-items="detail.remielSelfMasterySourceItems"
      :remiel-self-external-panel="detail.remielSelfExternalPanel"
      :remiel-self-sources="detail.remielSelfSources"
      :remiel-self-final-panel="detail.remielSelfFinalPanel"
        :remiel-is-mb="detail.remielIsMb"
      />
    </component>
  </section>
</template>

<style scoped>
.flow-calculation-detail {
  --calc-border: #d5dae3;
  --calc-text: #1c212a;
  --calc-muted: #697588;
  --calc-surface: #f8fafc;
  --calc-surface-2: #f1efe9;
  min-width: 0;
  padding: 0.85rem;
  border: 1px solid var(--calc-border, var(--color-border));
  border-radius: 8px;
  color: var(--calc-text, var(--color-text));
  background: var(--calc-surface, var(--color-background));
  font-weight: 400;
}
.flow-calculation-detail :deep(.formula-aligned-body) {
  flex-wrap: wrap;
  overflow-x: visible;
}
:global([data-theme='dark'] .flow-calculation-detail) {
  --calc-border: #2a2f37;
  --calc-text: #e8eaed;
  --calc-muted: #9aa3b0;
  --calc-surface: #171c26;
  --calc-surface-2: rgba(0, 0, 0, 0.25);
}
.calculation-context,
.calculation-hint {
  margin: 0 0 0.5rem;
  color: var(--calc-muted, var(--color-text));
  font-size: 0.8rem;
  line-height: 1.6;
}
.calculation-total {
  margin: 0 0 0.55rem;
  font-size: 0.9rem;
  font-variant-numeric: tabular-nums;
}
.calculation-multiplier {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem 1.2rem;
  margin: 0 0 0.75rem;
  font-size: 0.82rem;
}
.calculation-multiplier div { display: flex; flex-wrap: wrap; gap: 0.35rem; }
.calculation-multiplier dt { color: var(--calc-muted); }
.calculation-multiplier dd { margin: 0; font-variant-numeric: tabular-nums; }
.calculation-more {
  margin-top: 0.6rem;
  border-top: 1px dashed color-mix(in srgb, var(--color-border) 60%, transparent);
  padding-top: 0.45rem;
}
.calculation-more > summary {
  cursor: pointer;
  font-size: 0.74rem;
  color: var(--color-text-muted, #9aa3b0);
  list-style: none;
}
.calculation-more > summary::before {
  content: '▸ ';
}
.calculation-more[open] > summary::before {
  content: '▾ ';
}
.pipeline-stages {
  margin-top: 0.6rem;
  border-top: 1px dashed color-mix(in srgb, var(--color-border) 60%, transparent);
  padding-top: 0.45rem;
}
.pipeline-stages > summary {
  cursor: pointer;
  font-size: 0.74rem;
  color: var(--color-text-muted, #9aa3b0);
  list-style: none;
}
.pipeline-stages > summary::before {
  content: '▾ 完整计算链路 · ';
}
.pipeline-stage-list {
  margin: 0.4rem 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}
.pipeline-stage {
  display: grid;
  grid-template-columns: 3.4rem minmax(0, 1fr) auto;
  gap: 0.45rem;
  align-items: baseline;
  font-size: 0.72rem;
  font-variant-numeric: tabular-nums;
}
.pipeline-stage-kind {
  color: var(--color-text-muted, #9aa3b0);
  font-size: 0.64rem;
}
.pipeline-stage-note {
  margin-left: 0.35rem;
  color: var(--color-text-muted, #9aa3b0);
  font-size: 0.64rem;
}
.pipeline-stage--final {
  font-weight: 700;
}
.pipeline-stage--final .pipeline-stage-value {
  color: var(--color-accent, #7cc4ff);
}
</style>
