<script setup lang="ts">
import { useMaskClose } from '@/composables/useMaskClose'

const props = defineProps<{
  open: boolean
  arcade?: boolean
  busy?: boolean
  status: { hasV6: boolean; hasLegacy: boolean; legacySource: string } | null
}>()
const emit = defineEmits<{
  close: []
  'upgrade-browser': []
  'pick-file': [file: File]
}>()
const { onMaskPointerDown, onMaskClick } = useMaskClose(() => emit('close'))

function onFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) emit('pick-file', file)
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="props.open"
      class="legacy-upgrade-overlay"
      :class="{ 'arc-scheme-library': props.arcade }"
      @pointerdown="onMaskPointerDown"
      @click="onMaskClick"
    >
      <section class="legacy-upgrade" role="dialog" aria-modal="true" aria-label="旧版方案升级">
        <header class="legacy-upgrade-head">
          <h3>旧版方案升级</h3>
          <button type="button" class="legacy-upgrade-close" :disabled="props.busy" @click="emit('close')">关闭</button>
        </header>
        <p class="legacy-upgrade-desc">
          新版方案库为空时，打开计算页会自动升级浏览器里的旧方案。需要手动处理时在这里操作；原库和旧文件都不会删除或改写。
        </p>

        <section class="legacy-upgrade-section">
          <h4>浏览器里的旧方案</h4>
          <p v-if="props.status && (props.status.hasV6 || props.status.hasLegacy)">
            检测到：{{ [props.status.hasV6 ? 'v6 方案库' : '', props.status.hasLegacy ? '更早的旧版浏览器原件' : ''].filter(Boolean).join('与') }}
          </p>
          <p v-else-if="props.status">未检测到浏览器里的旧方案库。</p>
          <p v-else class="hint">正在检查浏览器里的旧方案…</p>
          <p v-if="props.status?.legacySource" class="hint">
            旧档位置：{{ props.status.legacySource }}
          </p>
          <button
            type="button"
            class="legacy-upgrade-primary"
            :disabled="props.busy || !props.status || !(props.status.hasV6 || props.status.hasLegacy)"
            @click="emit('upgrade-browser')"
          >
            升级浏览器旧方案
          </button>
          <p class="hint">升级前会自动下载原件备份；升级不会删除原库和旧数据。</p>
        </section>

        <section class="legacy-upgrade-section">
          <h4>已有旧版文件</h4>
          <p>支持 v6 方案文件、更早的旧版方案包或浏览器原件 JSON。</p>
          <label class="legacy-upgrade-file" :class="{ disabled: props.busy }">
            选择旧版文件并导入
            <input type="file" accept=".json,application/json" :disabled="props.busy" @change="onFile" />
          </label>
          <p class="hint">转换后按合并方式导入，不会删除已有方案。</p>
        </section>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.legacy-upgrade-overlay {
  position: fixed;
  inset: 0;
  /* 方案库弹窗为 1400，确认框为 1500：升级弹窗需盖住方案库、位于确认框之下 */
  z-index: 1450;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: rgba(0, 0, 0, 0.55);
}

.legacy-upgrade {
  width: min(32rem, 100%);
  max-height: min(42rem, calc(100vh - 2rem));
  overflow: auto;
  padding: 1.1rem 1.2rem 1.2rem;
  border: 1px solid #3a4048;
  border-radius: 14px;
  background: #1b1f25;
  color: #e8eaed;
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.45);
}

.legacy-upgrade-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

.legacy-upgrade-head h3 {
  margin: 0;
  font-size: 1.05rem;
}

.legacy-upgrade-close {
  border: 0;
  background: transparent;
  color: #9aa3b0;
  font: inherit;
  font-size: 0.8rem;
  cursor: pointer;
}

.legacy-upgrade-close:hover {
  color: #fff;
}

.legacy-upgrade-desc {
  margin: 0.45rem 0 0.9rem;
  font-size: 0.8rem;
  line-height: 1.55;
  color: #aeb6c6;
}

.legacy-upgrade-section {
  padding: 0.75rem 0.85rem;
  border: 1px solid #2f353d;
  border-radius: 10px;
  background: #15181d;
}

.legacy-upgrade-section + .legacy-upgrade-section {
  margin-top: 0.75rem;
}

.legacy-upgrade-section h4 {
  margin: 0 0 0.35rem;
  font-size: 0.86rem;
  color: #f0f2f6;
}

.legacy-upgrade-section p {
  margin: 0 0 0.5rem;
  font-size: 0.8rem;
  line-height: 1.5;
}

.legacy-upgrade-section .hint {
  margin: 0.4rem 0 0;
  color: #8b93a1;
  font-size: 0.75rem;
  overflow-wrap: anywhere;
}

.legacy-upgrade-primary,
.legacy-upgrade-file {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 2.1rem;
  padding: 0.35rem 0.85rem;
  border: 1px solid #d9a91d;
  border-radius: 999px;
  background: #e5ad00;
  color: #17181a;
  font: inherit;
  font-size: 0.82rem;
  font-weight: 800;
  cursor: pointer;
}

.legacy-upgrade-file {
  position: relative;
  overflow: hidden;
}

.legacy-upgrade-file input {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}

.legacy-upgrade-primary:disabled,
.legacy-upgrade-file.disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

[data-theme='light'] .legacy-upgrade {
  border-color: #c5ccd6;
  background: #f7f5ef;
  color: #1c212a;
}

[data-theme='light'] .legacy-upgrade-section {
  border-color: #d5dae3;
  background: #ffffff;
}

[data-theme='light'] .legacy-upgrade-section h4 {
  color: #1c212a;
}

[data-theme='light'] .legacy-upgrade-desc,
[data-theme='light'] .legacy-upgrade-section .hint {
  color: #6b7280;
}
</style>
