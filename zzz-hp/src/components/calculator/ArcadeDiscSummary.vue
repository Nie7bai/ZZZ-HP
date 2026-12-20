<script setup lang="ts">
import { computed } from 'vue'
import InfoTip from '@/components/common/InfoTip.vue'
import CalculatorAvatar from './CalculatorAvatar.vue'
import { commonDiscStat } from '@/components/calculator/discDisplay'
import type { DriveDiscBuffDoc } from '@/types/calculator'
import type { summarizeDiscAffixes } from '@/utils/teamPanelPreview'
import { AFFIX_COUNT_FIELDS } from '@/utils/affixPanelCalc'
import { formatCalcDecimal } from '@/utils/calcNumberFormat'
import { discMainValue, discOptions, discRollValues, type DriveDiscPiece } from '@/utils/driveDiscBuild'

const props = defineProps<{
  pieces: DriveDiscPiece[]
  sets: DriveDiscBuffDoc[]
  summary: ReturnType<typeof summarizeDiscAffixes>
  profession?: string
}>()
const labels = new Map(AFFIX_COUNT_FIELDS.map(field => [field.key, field.label]))

function bonus(key: string, value: number) {
  const unit = key.endsWith('Flat') || key === 'mastery' || key === 'pen' ? '' : '%'
  return '+' + formatCalcDecimal(value) + unit
}

const slots = computed(() => Array.from({ length: 6 }, (_, i) => {
  const piece = props.pieces.find(p => p.slot === i + 1)
  if (!piece) return { position: i + 1 }
  const set = props.sets.find(item => item.id === piece.setId)
  const main = discOptions(piece.slot, piece.rank).find(o => o.id === piece.main)
  return {
    position: piece.slot, piece, set, name: set?.name || piece.setId || '未选套装',
    main: (piece.element ?? '') + (main?.label ?? piece.main),
    value: bonus(piece.main, discMainValue(piece)),
  }
}))
</script>

<template>
  <div class="disc-overview">
    <ol class="equipped-discs" aria-label="已选驱动盘">
      <li v-for="item in slots" :key="item.position" :class="{ vacant: !item.piece }">
        <span class="position">{{ item.position }} 号</span>
        <template v-if="item.piece">
          <CalculatorAvatar :avatar-image="item.set?.avatar_image" :name="item.name" aria-hidden="true" />
          <strong :title="item.name">{{ item.name }}</strong>
          <small>{{ item.piece.rank }} · Lv.{{ item.piece.level }} · {{ item.piece.inventory ? '仓库' : '临时' }}</small>
          <InfoTip :label="item.position + ' 号盘详情'" :title="item.position + ' 号盘详情'">
            <dl class="arc-tip-guide">
              <dt>套装</dt><dd><CalculatorAvatar class="tip-disc" :avatar-image="item.set?.avatar_image" :name="item.name" aria-hidden="true" />{{ item.name }}</dd>
              <dt>{{ item.piece.inventory ? '仓库盘' : '临时盘' }}</dt><dd>{{ item.piece.id }}</dd>
              <dt>主属性</dt><dd>{{ item.main }} {{ item.value }}</dd>
              <template v-for="sub in item.piece.subs" :key="sub.key">
                <dt>{{ labels.get(sub.key) }}</dt>
                <dd>{{ bonus(sub.key, (sub.upgrades + 1) * discRollValues[item.piece.rank][sub.key]) }} · {{ sub.upgrades + 1 }} 条</dd>
              </template>
            </dl>
          </InfoTip>
          <div class="main-stat"><span>{{ item.main }}</span><b>{{ item.value }}</b></div>
        </template>
        <span v-else class="empty-slot">未装备</span>
      </li>
    </ol>
    <section aria-label="副词条汇总">
      <header class="panel-block-header">
        <h3>副词条汇总
          <InfoTip label="副词条汇总说明" title="副词条汇总">
            <dl class="arc-tip-guide">
              <dt>深色</dt><dd>当前职业常用的副词条。仅按职业标记，实际收益视角色和配装而定。</dd>
              <dt>条数</dt><dd>每项副属性初始算 1 条，每强化一次多算 1 条。主属性不计入。</dd>
              <dt>加成</dt><dd>按每张盘的实际品质汇总副属性数值。</dd>
            </dl>
          </InfoTip>
          <small>只读</small>
        </h3>
      </header>
      <dl class="disc-rolls">
        <div v-for="{ key, label } in AFFIX_COUNT_FIELDS" :key="key"
          :class="{ zero: !summary.counts[key], 'common-stat': commonDiscStat(profession, key) }">
          <dt>{{ label }}</dt>
          <dd><b>{{ summary.counts[key] }}</b> 条 <span>{{ summary.counts[key] ? bonus(key, summary.bonuses[key]) : '—' }}</span></dd>
        </div>
      </dl>
    </section>
  </div>
</template>

<style scoped>
.disc-overview {
  min-width: 0; display: grid; gap: 12px; container-type: inline-size; isolation: isolate;
  font-variant-numeric: tabular-nums;
}
.panel-block-header, h3, .main-stat, .disc-rolls dd {
  display: flex; align-items: center; gap: 6px; margin: 0;
}
.panel-block-header, .main-stat { justify-content: space-between }
small, dt, .main-stat span, .disc-rolls dd span, .empty-slot {
  color: var(--arc-secondary); font-weight: 650; font-size: 12px;
}
.tip-disc { width: 20px; height: 20px; vertical-align: middle; margin-right: 5px }
.equipped-discs, .disc-rolls {
  display: grid; margin: 0; padding: 0; gap: 8px; list-style: none;
  grid-template-columns: repeat(3, minmax(0,1fr));
}
.equipped-discs li, .disc-rolls > div {
  min-width: 0; border: 1px solid var(--arc-rule); background: #f3f3ef; border-radius: 11px; padding: 8px 10px;
}
.equipped-discs li {
  display: grid; grid-template-columns: 34px minmax(0,1fr) auto; align-items: center;
  grid-template-rows: 20px 19px 27px; column-gap: 8px;
}
.position {
  grid-area: 1/1/3/2; align-self: end; z-index: 1; text-align: center;
  font-size: 11px; font-weight: 900; color: var(--arc-ink); background: var(--arc-yellow);
  border-radius: 8px; line-height: 15px; border: 1px solid var(--arc-ink);
}
.equipped-discs .calculator-avatar { grid-area: 1/1/3/2; align-self: start; justify-self: center }
.equipped-discs strong { grid-area: 1/2; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.equipped-discs small { grid-area: 2/2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
.equipped-discs :deep(.info-tip-host) { grid-area: 1/3/3/4 }
.main-stat { grid-area: 3/1/4/-1; align-self: end; font-size: 14px }
.equipped-discs .vacant { background: transparent; border-style: dashed }
.vacant .position { background: #e8e9e5; border-color: transparent; align-self: center; grid-row: 1/4 }
.empty-slot { grid-area: 1/2/4/-1 }
.disc-rolls { grid-template-columns: repeat(5,minmax(0,1fr)) }
.disc-rolls > div { padding: 7px 8px }
.disc-rolls dd { font-size: 12px; gap: 3px; white-space: nowrap }
.disc-rolls dd b { font-size: 16px }
.disc-rolls dd span { margin-left: auto }
.disc-rolls .zero { color: var(--arc-secondary); background: transparent }
.disc-rolls .common-stat { color: #f9f9f6; background: #292b2e; border-color: var(--arc-ink) }
.disc-rolls .common-stat dt { color: var(--arc-yellow); font-weight: 850 }
.disc-rolls .common-stat dd span { color: #f5f5f2 }
.disc-rolls .common-stat.zero { background: #e0e1dc; color: var(--arc-ink); border-color: #abada6 }
.disc-rolls .common-stat.zero :is(dt,dd span) { color: inherit }
@container (max-width: 668px) {
  .disc-rolls { grid-template-columns: repeat(3,minmax(0,1fr)) }
  .equipped-discs { grid-template-columns: repeat(2,minmax(0,1fr)) }
}
@container (max-width: 458px) {
  .disc-rolls { grid-template-columns: repeat(2,minmax(0,1fr)) }
  .equipped-discs { grid-template-columns: 1fr }
  .equipped-discs li { grid-template-columns: 34px minmax(0,1fr) auto auto; grid-template-rows: 20px 19px }
  .vacant .position, .empty-slot { grid-row: 1/3 }
  .main-stat { grid-area: 1/3/3/4; flex-direction: column; gap: 0; align-items: end; align-self: center }
  .equipped-discs :deep(.info-tip-host) { grid-column: 4 }
}
</style>
