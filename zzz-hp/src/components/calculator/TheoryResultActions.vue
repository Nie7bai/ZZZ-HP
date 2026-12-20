<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { PrepareTheory, TheorySelection } from '@/utils/theoryEquipment'
import { theoryModeNames } from '@/utils/theoryLoadout'
import ArcadeLayer from './ArcadeLayer.vue'

const props = defineProps<{
  selection: TheorySelection | null
  prepare: PrepareTheory
  agentName: string
  arcade: boolean
}>()
const emit = defineEmits<{ applied: [] }>()
const pending = shallowRef<{
  copy: boolean
  source: TheorySelection
  action: ReturnType<PrepareTheory>
}>()
const name = ref('')
const nameInput = ref<HTMLInputElement>()
const busy = ref(false)
const error = ref('')
const notice = ref('')
let timer: ReturnType<typeof setTimeout> | undefined
function notify(text: string) {
  clearTimeout(timer)
  notice.value = text
  timer = setTimeout(() => { notice.value = '' }, 4200)
}
onBeforeUnmount(() => clearTimeout(timer))
function open(copy: boolean) {
  const source = props.selection
  if (!source || busy.value) return
  error.value = notice.value = ''
  try {
    const action = props.prepare(source)
    name.value = action.suggestedName
    pending.value = { copy, source, action }
    if (copy) nextTick(() => nameInput.value?.select())
  } catch (e) {
    notify(e instanceof Error ? e.message : String(e))
  }
}
function close() {
  if (!busy.value) pending.value = undefined
}
watch(() => props.selection, () => {
  if (!pending.value || busy.value) return
  close()
  notify('求解条件已变化，请重新求解。')
})
async function confirm() {
  const request = pending.value
  if (!request || request.source !== props.selection || busy.value) return
  if (request.copy && !name.value.trim()) return
  busy.value = true
  error.value = ''
  try {
    if (request.copy) {
      notify(await request.action.saveAs(name.value.trim()))
    } else {
      request.action.apply()
      emit('applied')
      notify('已应用到' + props.agentName + '，未覆盖方案库中的方案')
    }
    pending.value = undefined
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="ag-theory-tools" :class="{ 'classic-theory': !arcade }">
    <button type="button" :disabled="!selection || busy" title="另存为新方案" aria-label="另存为新方案"
      @click="open(true)">另存<span>为新方案</span></button>
    <button type="button" class="ag-primary" :disabled="!selection || busy" title="应用到当前角色" aria-label="应用到当前角色"
      @click="open(false)">应用<span>到当前角色</span></button>
  </div>
  <ArcadeLayer v-if="pending" open kind="confirm" icon="gear" :class="{ 'classic-theory-dialog': !arcade }"
    :title="pending.copy ? '另存为新方案' : '应用到当前角色'" @close="close">
    <div class="theory-confirm">
      <strong>{{ agentName }} · {{ theoryModeNames[pending.source.mode] }}</strong>
      <p>{{ pending.action.description }}</p>
      <template v-if="pending.copy">
        <p>保存整队副本，当前编辑内容和原方案保持不变。</p>
        <label>方案名称
          <input ref="nameInput" v-model="name" type="text" autofocus :disabled="busy" maxlength="40"
            @input="error = ''" @keydown.enter="!$event.isComposing && confirm()" />
        </label>
        <div class="theory-location" aria-live="polite">
          <span v-if="error" role="alert">{{ error }}</span>
          <span v-else :title="pending.action.folder || '根目录'">保存位置　{{ pending.action.folder || '根目录' }}</span>
        </div>
      </template>
      <template v-else>
        <p>只修改当前编辑的角色，方案库中的原方案保持不变。</p>
        <div v-if="error" role="alert">{{ error }}</div>
      </template>
    </div>
    <template #footer>
      <button type="button" :disabled="busy" @click="close">取消</button>
      <button type="button" class="ag-primary" :disabled="busy || (pending.copy && !name.trim())" @click="confirm">
        {{ pending.copy ? '确认另存' : '确认应用' }}
      </button>
    </template>
  </ArcadeLayer>
  <div v-if="notice" class="theory-notice" role="status">{{ notice }}</div>
</template>

<style scoped>
.ag-theory-tools { display: flex; align-items: center; gap: 8px; flex: none }
.classic-theory { justify-content: end; padding-block: 6px }
.classic-theory-dialog {
  position: fixed; inset: 0; width: min(450px, 94vw); max-height: 90dvh; margin: auto; padding: 18px;
  border: 1px solid var(--calc-border, #777); border-radius: 14px;
  background: var(--calc-surface, #222); color: var(--calc-text, white);
}
.classic-theory-dialog :deep(.arc-layer-head), .classic-theory-dialog :deep(.arc-layer-foot) {
  display: flex; gap: 8px; align-items: center; justify-content: flex-end;
}
.classic-theory-dialog :deep(h3) { margin: 0 auto 0 0; font-size: 17px }
.classic-theory-dialog :deep(h3 > span) { display: none }
.classic-theory-dialog .theory-confirm { margin-block: 14px }
.classic-theory button, .classic-theory-dialog :deep(button), .classic-theory-dialog input {
  background: var(--calc-surface-2, #333); color: var(--calc-text, white);
  font-size: 13px; border: 1px solid var(--calc-border, #777); padding: 7px 12px; border-radius: 8px;
}
.classic-theory .ag-primary, .classic-theory-dialog .ag-primary {
  background: var(--calc-accent-bg, #574628); border-color: var(--calc-accent, #cfac64); font-weight: 700;
}
.classic-theory button:disabled, .classic-theory-dialog button:disabled { opacity: .5 }
.classic-theory button:enabled, .classic-theory-dialog button:enabled { cursor: pointer }
.classic-theory-dialog::backdrop { background: #0008 }
.theory-confirm { display: grid; gap: 10px; font-size: 14px; font-weight: 550; line-height: 1.6; overflow-wrap: anywhere; white-space: normal }
.theory-confirm p { margin: 0 }
.theory-confirm label { display: grid; gap: 4px }
.theory-confirm input { width: 100%; min-width: 0; box-sizing: border-box }
.theory-location { color: var(--calc-muted); font-size: 13px; line-height: 1.4; height: 2.8em; overflow-y: auto }
.theory-confirm [role=alert] { color: var(--analysis-loss, #cf4127) }
.theory-notice {
  position: fixed; z-index: 100; top: 14px; left: 50%; transform: translateX(-50%);
  box-sizing: border-box; width: max-content; max-width: min(460px, 92vw); white-space: normal;
  padding: 10px 16px; background: #202124; color: white; font: 700 14px/1.5 var(--arc-body, sans-serif);
  border: var(--arc-popup-border, 2px solid #ffe01c); border-radius: 14px; pointer-events: none;
  box-shadow: var(--arc-popup-shadow, 0 4px 14px #0004); overflow-wrap: anywhere;
}
</style>
