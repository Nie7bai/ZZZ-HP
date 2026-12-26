<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { clearConfirmedLegacyArchive } from '@/utils/calculatorStorageMigration'

defineProps<{ notice: string; source: string; dismissible?: boolean }>()
const emit = defineEmits<{ cleared: []; dismiss: [] }>()
const state = ref<'idle' | 'confirm' | 'deleting' | 'blocked'>('idle')
const error = ref('')
const cancelButton = ref<HTMLButtonElement>()
const openButton = ref<HTMLButtonElement>()

async function toggleConfirmation(open: boolean) {
  if (state.value !== 'idle' && state.value !== 'confirm') return
  state.value = open ? 'confirm' : 'idle'
  await nextTick()
  const target = open ? cancelButton : openButton
  target.value?.focus()
}

async function confirmDeletion() {
  if (state.value !== 'confirm') return
  state.value = 'deleting'
  error.value = ''
  try {
    await clearConfirmedLegacyArchive({ onBlocked: () => { state.value = 'blocked' } })
    emit('cleared')
  } catch (cause) {
    error.value = '旧档清理未完成。' + String(cause)
    state.value = 'idle'
  }
}
</script>

<template>
  <section class="legacy-notice" aria-label="旧版存档" @keydown.esc="toggleConfirmation(false)">
    <div class="legacy-copy" role="status">
      <template v-if="state === 'idle'">
        {{ notice }}
        <details v-if="source">
          <summary>存储位置</summary>
          {{ source }}
        </details>
      </template>
      <template v-else-if="state === 'confirm'">
        <strong>确认已保存旧版原件？</strong>
        将删除本站的旧版方案、草稿、自建招式和技能组。无法撤销，新版数据不受影响。
      </template>
      <template v-else-if="state === 'blocked'">
        旧档正被其他页面占用。请关闭使用旧档的标签页，关闭后将自动继续清理。
      </template>
      <template v-else>正在清理并核对旧档…</template>
      <strong v-if="error" role="alert">{{ error }}</strong>
    </div>
    <button v-if="source && state === 'idle'" ref="openButton" type="button" class="archive-action"
      @click="toggleConfirmation(true)">清理旧档</button>
    <button v-if="dismissible && state === 'idle'" type="button" class="archive-dismiss"
      aria-label="关闭提示" title="关闭提示" @click="emit('dismiss')">×</button>
    <div v-else-if="state === 'confirm'" class="legacy-actions">
      <button type="button" class="archive-action danger" @click="confirmDeletion">我已保存原件，确认删除</button>
      <button ref="cancelButton" type="button" class="archive-action" @click="toggleConfirmation(false)">取消</button>
    </div>
  </section>
</template>

<style scoped>
.legacy-notice, .legacy-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .75rem;
}
.legacy-copy {
  flex: 1 1 20rem;
  min-width: 0;
  overflow-wrap: anywhere;
  line-height: 1.55;
}
.legacy-copy strong { display: block; }
.legacy-copy details { margin-top: .2rem; font-size: .82rem; }
.legacy-copy summary { width: fit-content; cursor: pointer; font-weight: 600; }
.legacy-actions { margin-inline-start: auto; }
.archive-action {
  min-height: 2.25rem;
  padding: .45rem 1rem;
  border: 1px solid currentColor;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.archive-action:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
.archive-dismiss {
  flex: none;
  display: grid;
  place-items: center;
  width: 2.1rem;
  height: 2.1rem;
  margin-inline-start: auto;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 1.25rem;
  line-height: 1;
  cursor: pointer;
  opacity: 0.75;
}
.archive-dismiss:hover { opacity: 1; background: color-mix(in srgb, currentColor 10%, transparent); }
.calc-arcade .archive-action { border-radius: 999px; font-weight: 800; }
.calc-arcade .archive-action:not(.danger) {
  border-color: currentColor;
  color: var(--arc-yellow, #ffe425);
}
.archive-action.danger {
  background: #a82e26;
  border-color: #a82e26;
  color: white;
}
.archive-action.danger:hover { background: #88221d; }
@media (max-width: 640px) {
  .legacy-actions { flex-direction: row-reverse; margin-inline-start: 0; }
}
</style>
