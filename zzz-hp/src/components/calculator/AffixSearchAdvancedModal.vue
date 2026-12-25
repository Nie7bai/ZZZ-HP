<script setup lang="ts">
import InfoTip from '@/components/common/InfoTip.vue'
import { theoryModeNames, type TheoryMode } from '@/utils/theoryLoadout'
import { AFFIX_SEARCH_PRESET_LABELS, searchDepthBounds, type AffixSearchParams, type AffixSearchPresetId } from '@/utils/affixOptimizer'

const props = defineProps<{
  open: boolean
  inline?: boolean
  mode: TheoryMode
  preset: AffixSearchPresetId
  params: AffixSearchParams
}>()
const emit = defineEmits<{ close: []; update: [patch: Partial<AffixSearchParams>] }>()

type Field = readonly [keyof AffixSearchParams, string, number, number, string?]
const sections: { title: string; notes: string[]; fields: Field[]; sets?: boolean }[] = [
  {
    title: '候选词条筛选',
    notes: ['按组内最佳单档收益筛选，低于门槛仍保留前几名正收益条目。', '防御区、主属性和影响约束的条目另行保留。'],
    fields: [
      ['initialCandidateThreshold', '单档收益门槛', 0, 100, '%'],
      ['initialCandidateFloor', '每组保底条目数', 0, 64],
    ],
  },
  {
    title: '词条组合求解',
    notes: ['每轮按预测提升筛选组合，再用实际流程复算。', '逐档搜索每加一档就实算，保留的路线越多，耗时越长。保留 2 条及以上时，还会在固定穿透临界档重配双暴。填 0 关闭逐档搜索。', '精修时逐档试换，重建配装还会一起调整主副词条。填 0 跳过精修。'],
    fields: [
      ['fitRounds', '最多预测轮数', ...searchDepthBounds.fitRounds],
      ['routeRetentionRatio', '复算门槛', 0, 100, '%'],
      ['minRetainedRoutes', '每轮最少复算数', 1, 64],
      ['maxRetainedRoutes', '每轮最多复算数', 1, 64],
      ['polishPasses', '最多精修轮数', ...searchDepthBounds.polishPasses],
      ['beamWidth', '逐档搜索保留路线数', ...searchDepthBounds.beamWidth],
    ],
  },
  {
    title: '套装联合求解', sets: true,
    notes: ['四件套和两件套分别取前几名交叉比较。', '再给领先的挑战组合各试分配一次词条，胜出后完整求解。'],
    fields: [
      ['setTop', '每类套装入围数', ...searchDepthBounds.setTop],
      ['setRefits', '每轮试分配组合数', ...searchDepthBounds.setRefits],
      ['setRounds', '最多优化轮数', ...searchDepthBounds.setRounds],
    ],
  },
]

function displayValue([key, , , , unit]: Field) {
  const value = props.params[key]
  return unit === '%' ? Math.round(value * 1000) / 10 : value
}

function change(field: Field, event: Event) {
  const input = event.target as HTMLInputElement
  const [key, , min, max, unit] = field
  if (!Number.isFinite(input.valueAsNumber)) {
    input.value = String(displayValue(field))
    return
  }
  const value = Math.min(max, Math.max(min, input.valueAsNumber))
  const next = unit === '%' ? Math.round(value * 10) / 1000 : Math.round(value)
  input.value = String(key === 'minRetainedRoutes' ? Math.min(next, props.params.maxRetainedRoutes)
    : unit === '%' ? Math.round(next * 1000) / 10 : next)
  if (next !== props.params[key]) emit('update', { [key]: next })
}
</script>

<template>
  <Teleport to="body" :disabled="inline">
    <div v-if="open" :class="inline ? 'arc-search-fields' : 'search-advanced-overlay'" role="presentation" @mousedown.self="emit('close')">
      <div :class="{ 'search-advanced-modal': !inline }" :role="inline ? 'group' : 'dialog'" :aria-modal="inline ? undefined : true" aria-label="理论求解 · 高级设置">
        <header v-if="!inline" class="modal-header">
          <h2>理论求解 · 高级设置</h2>
          <strong>{{ theoryModeNames[mode] }} · {{ AFFIX_SEARCH_PRESET_LABELS[preset] }}</strong>
          <button type="button" class="close-btn" aria-label="关闭" @click="emit('close')">×</button>
        </header>

        <div class="modal-body">
          <section v-for="section in sections.filter(s => !s.sets || mode === 'rebuild')" :key="section.title">
            <h3>{{ section.title }}<InfoTip v-if="inline" :label="section.title + '说明'"
              :title="section.title" :items="section.notes" /></h3>
            <p v-if="!inline" class="modal-note">{{ section.notes.join('') }}</p>
            <div class="field-grid">
              <label v-for="field in section.fields" :key="field[0]" class="field">
                <span>{{ field[1] }}</span>
                <span class="field-input-with-suffix">
                  <input type="number" :name="field[0]" :value="displayValue(field)" :min="field[2]"
                    :max="field[3]" :step="field[4] ? 0.1 : 1" @change="change(field, $event)" />
                  <span v-if="field[4]" class="field-suffix">{{ field[4] }}</span>
                </span>
              </label>
            </div>
          </section>
          <p v-if="!inline" class="modal-note">修改后自动保存为自定义。候选不足、没有进一步提升或预算耗尽时会提前结束。</p>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.search-advanced-overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgba(0, 0, 0, 0.55);
  display: grid;
  place-items: center;
  padding: 1rem;
}

.search-advanced-modal {
  width: min(740px, 100%);
  max-width: calc(100vw - 2rem);
  max-height: calc(100vh - 2rem);
  border: 1px solid #2d323a;
  border-radius: 14px;
  background: linear-gradient(180deg, #171a1f 0%, #12151a 100%);
  color: #e4e8ef;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.85rem 1rem;
  border-bottom: 1px solid #2d323a;
  flex-shrink: 0;
}

.modal-header h2 {
  margin: 0;
  font-size: 1rem;
}

.close-btn {
  border: 0;
  background: transparent;
  color: #cfd6e0;
  font-size: 1.4rem;
  cursor: pointer;
  line-height: 1;
}

.modal-body {
  padding: 0.9rem 1rem 1.1rem;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}

.field-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 165px), 1fr));
  gap: 0.7rem 1rem;
  margin-top: 0.5rem;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  font-size: 0.78rem;
  color: #9aa3b0;
}

.field input {
  box-sizing: border-box;
  width: 100%;
  padding: 0.3rem 0.45rem;
  border: 1px solid #3a4049;
  border-radius: 7px;
  background: #10131a;
  color: #e4e8ef;
  font: inherit;
}

.field-input-with-suffix {
  position: relative;
  display: block;
}

/* `%` 放进框内右侧：所有输入框因此都是整格宽，不会一个长一个短 */
.field-input-with-suffix input {
  padding-right: 1.5rem;
}

.field-suffix {
  position: absolute;
  right: 0.5rem;
  top: 50%;
  transform: translateY(-50%);
  color: #9aa3b0;
  pointer-events: none;
}

.modal-header strong {
  margin: 0 auto 0 1rem;
  font-size: 0.8rem;
  color: inherit;
}

section + section {
  border-top: 1px solid #8884;
  padding-top: 0.75rem;
}

h3 {
  font-size: 0.92rem;
  margin: 0 0 0.25rem;
}
.arc-search-fields h3 .info-tip-host { margin-left: 8px; vertical-align: middle; font-style: normal }

.modal-note {
  margin: 0;
  font-size: 0.76rem;
  line-height: 1.6;
  color: #9aa3b0;
}

</style>
