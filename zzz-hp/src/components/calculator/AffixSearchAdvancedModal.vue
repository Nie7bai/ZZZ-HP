<script setup lang="ts">
import { computed } from 'vue'
import type { AffixSearchParams } from '@/utils/affixOptimizer'

/**
 * 词条「求最优分配」高级设置弹窗（2026-09-16；2026-09-17 定稿「比例 + 最小/最大保留路线」三件套）。
 *
 * 五件事：初始候选门槛（%）、候选兜底（每组前 N 名）、路线保留比例（%）、保留路线（最小 / 最大成对）。
 * 只负责编辑与回传，存盘在主区块（`affixSearchSettings`）——这里不碰 localStorage。
 */
const props = defineProps<{
  open: boolean
  params: AffixSearchParams
}>()

const emit = defineEmits<{
  close: []
  update: [patch: Partial<AffixSearchParams>]
}>()

/** 百分比输入：存盘值 0..1 ↔ 界面 %（保留一位小数） */
const thresholdPercent = computed({
  get: () => Math.round(props.params.initialCandidateThreshold * 1000) / 10,
  set: (value: number) => emit('update', { initialCandidateThreshold: (Number(value) || 0) / 100 }),
})
const retentionPercent = computed({
  get: () => Math.round(props.params.routeRetentionRatio * 1000) / 10,
  set: (value: number) => emit('update', { routeRetentionRatio: (Number(value) || 0) / 100 }),
})
const floorCount = computed({
  get: () => props.params.initialCandidateFloor,
  set: (value: number) => emit('update', { initialCandidateFloor: Math.max(0, Math.round(Number(value) || 0)) }),
})
const minRoutes = computed({
  get: () => props.params.minRetainedRoutes,
  set: (value: number) => emit('update', { minRetainedRoutes: Math.max(1, Math.round(Number(value) || 1)) }),
})
const maxRoutes = computed({
  get: () => props.params.maxRetainedRoutes,
  set: (value: number) => emit('update', { maxRetainedRoutes: Math.max(1, Math.round(Number(value) || 1)) }),
})
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="search-advanced-overlay" role="presentation" @mousedown.self="emit('close')">
      <div class="search-advanced-modal" role="dialog" aria-modal="true" aria-label="求最优分配 · 高级设置">
        <header class="modal-header">
          <h2>求最优分配 · 高级设置</h2>
          <button type="button" class="close-btn" aria-label="关闭" @click="emit('close')">×</button>
        </header>

        <div class="modal-body">
          <div class="field-grid">
            <label class="field">
              <span>初始候选门槛</span>
              <span class="field-input-with-suffix">
                <input v-model.lazy.number="thresholdPercent" type="number" min="0" max="100" step="1" />
                <span class="field-suffix">%</span>
              </span>
            </label>
            <label class="field">
              <span>候选兜底（每组前 N 名）</span>
              <input v-model.lazy.number="floorCount" type="number" min="0" max="64" step="1" />
            </label>
            <label class="field">
              <span>路线保留比例</span>
              <span class="field-input-with-suffix">
                <input v-model.lazy.number="retentionPercent" type="number" min="0" max="100" step="1" />
                <span class="field-suffix">%</span>
              </span>
            </label>
            <div class="field">
              <span>保留路线（最小 / 最大）</span>
              <div class="field-pair">
                <input
                  v-model.lazy.number="minRoutes"
                  type="number"
                  min="1"
                  max="64"
                  step="1"
                  aria-label="最小保留路线"
                  title="最小保留路线：比例筛完不足这么多条时按累计提升补足"
                />
                <input
                  v-model.lazy.number="maxRoutes"
                  type="number"
                  min="1"
                  max="64"
                  step="1"
                  aria-label="最大保留路线"
                  title="最大保留路线：比例筛完超过这么多条时按累计提升截顶"
                />
              </div>
            </div>
          </div>

          <p class="modal-note">初始门槛按组内单档收益筛选，兜底保留前 N 名正收益条目。主属性、套装和防御区条目参与联合比较。</p>
          <p class="modal-note">每轮按预测提升排序，达到最佳提升指定比例的组合进入实际复算。候选过少时补到下限，过多时截到上限。最后实际交换词条，核对能否继续提升。</p>
          <p class="modal-note dim">
            空组（临时）条目不参与最优计算，也不显示收益表。
          </p>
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
  width: 640px;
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
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.7rem 1rem;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  font-size: 0.78rem;
  color: #9aa3b0;
}

.field input {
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

/* 最小 / 最大成对出现，两格等宽 */
.field-pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.5rem;
}

.modal-note {
  margin: 0;
  font-size: 0.76rem;
  line-height: 1.6;
  color: #9aa3b0;
}

.modal-note strong {
  color: #d7dde7;
}

.modal-note.dim {
  color: #7b838f;
}
</style>
