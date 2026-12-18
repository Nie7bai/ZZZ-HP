<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { ConvertPanelSource } from '@/types/calculator'
import { attributeTiming, attributeTimings, groupsForTiming, filterAttributes, type AttributeCategory } from '@/utils/attributeCategories'
import { useMaskClose } from '@/composables/useMaskClose'

const props = defineProps<{
  groups: readonly AttributeCategory[]
  modelValue: string
  title: string
  disabled?: boolean
  allowCustom?: boolean
  summary?: string
  convertSource?: ConvertPanelSource
}>()
const emit = defineEmits<{ pick: [id: string]; custom: []; convert: [id: string, source: ConvertPanelSource] }>()
const selected = computed(() => props.groups.find(group => group.options.some(o => o.id === props.modelValue)))
const current = computed(() => selected.value?.options.find(o => o.id === props.modelValue))
const manual = { id: 'manual', label: '自行设置', source: 'manual' } as const
const timings = computed(() => props.convertSource ? [...attributeTimings, manual] : attributeTimings)
const selectedTiming = computed(() => props.convertSource
  ? timings.value.find(t => t.source === props.convertSource)?.id ?? 'panel'
  : attributeTiming(props.modelValue))
const displayLabel = computed(() => {
  if (props.summary) return props.summary
  const label = current.value?.label
  if (!label) return '选择属性'
  const prefix = timings.value.find(t => t.id === selectedTiming.value)?.label
  return prefix && !label.startsWith(prefix) ? [prefix, label].join(' · ') : label
})
const timing = ref(selectedTiming.value)
const visibleGroups = computed(() => props.convertSource || timing.value === 'manual'
  ? props.groups : groupsForTiming(props.groups, timing.value))
const dialog = ref<HTMLDialogElement>()
const search = ref<HTMLInputElement>()
const category = ref('')
const query = ref('')
const open = ref(false)
const results = computed(() => query.value.trim()
  ? filterAttributes(visibleGroups.value, query.value)
  : visibleGroups.value.filter(group => !category.value || group.id === category.value))

async function show() {
  if (props.disabled) return
  query.value = ''
  category.value = ''
  timing.value = selectedTiming.value
  open.value = true
  await nextTick()
  dialog.value?.showModal()
  search.value?.focus()
}
function close() {
  dialog.value?.close()
  open.value = false
}
function pick(id: string) {
  close()
  if (props.convertSource) {
    const source = timings.value.find(t => t.id === timing.value)?.source
    if (source && (source !== props.convertSource || id !== props.modelValue)) emit('convert', id, source)
  } else if (id !== props.modelValue) emit('pick', id)
}
function browse(id: string) {
  query.value = ''
  category.value = id
}
watch([timing, () => props.groups], () => { category.value = '' })
watch(() => [props.modelValue, props.disabled, props.convertSource], close)
const { onMaskPointerDown, onMaskClick } = useMaskClose(close)
</script>

<template>
  <div class="attribute-picker">
    <button type="button" class="attribute-trigger" :value="modelValue" :disabled="disabled"
      :aria-label="title + ' · ' + displayLabel"
      aria-haspopup="dialog" :aria-expanded="open" @click="show">
      <span>{{ displayLabel }}</span>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" />
      </svg>
    </button>
    <Teleport v-if="open" to="body">
      <dialog ref="dialog" class="attribute-dialog" :aria-label="title"
        @keydown.stop @keydown.esc.prevent="close" @cancel.prevent="close" @pointerdown="onMaskPointerDown" @click="onMaskClick">
        <div class="picker-body">
          <header><strong>{{ title }}</strong><button type="button" aria-label="关闭" @click="close">×</button></header>
          <div class="timings" role="group" :aria-label="convertSource ? '面板来源' : '生效时机'">
            <button v-for="item in timings" :key="item.id" type="button"
              :value="item.id" :aria-pressed="timing === item.id"
              @click="timing = item.id">{{ item.label }}</button>
          </div>
          <p v-if="timing === 'panel' && groups.some(g => g.options.some(o => o.id.startsWith('zone:')))">
            这三项用于局外配装计算，作为局内增益时不会加算。
          </p>
          <input ref="search" autofocus v-model="query" type="search" aria-label="搜索属性" placeholder="搜索全部类别中的属性，如 暴击、穿透" />
          <div class="columns">
            <div class="categories">
              <button type="button" :aria-pressed="!category || !!query.trim()" @click="browse('')">全部属性</button>
              <button v-for="group in visibleGroups" :key="group.id" type="button"
                :aria-pressed="!query.trim() && category === group.id" @click="browse(group.id)">{{ group.label }}</button>
            </div>
            <div :key="timing + category + '/' + query" class="properties">
              <p v-if="!results.length">没有匹配的属性，请换个关键词。</p>
              <section v-for="group in results" :key="group.id">
                <h4>{{ group.label }}</h4>
                <button v-for="item in group.options" :key="item.id" :value="item.id" type="button"
                  :aria-pressed="selectedTiming === timing && modelValue === item.id" @click="pick(item.id)">{{ item.label }}</button>
              </section>
            </div>
          </div>
          <button v-if="allowCustom" type="button" class="custom" @click="close(); emit('custom')">自定义字段名…</button>
        </div>
      </dialog>
    </Teleport>
  </div>
</template>

<style scoped>
.attribute-picker { min-width: 0; width: 100%; }
button { font: inherit; color: inherit; background: none; cursor: pointer; border: 0; padding: 0; }
button:disabled { opacity: .55; cursor: default; }
.attribute-trigger {
  width: 100%; gap: .65rem; text-align: left; box-sizing: border-box;
  display: flex; align-items: center; justify-content: space-between; min-height: var(--pick-height, 2rem);
  padding: .25rem .5rem; border: 1px solid var(--library-line, var(--color-border)); border-radius: .5rem;
  background: var(--library-field, var(--color-background-soft)); color: var(--color-heading);
  font-size: var(--pick-size, .84rem); font-weight: 500; overflow-wrap: anywhere;
}
.attribute-trigger svg { flex: none; opacity: .7; }
.attribute-trigger:hover:not(:disabled), input:focus { border-color: #c99a4b; }
input:focus-visible { outline: 2px solid #c99a4b55; }
.attribute-dialog {
  width: min(38rem, 94vw); margin: auto; padding: 0; background: var(--color-background);
  color: var(--color-heading); border: 1px solid var(--color-border); border-radius: 1rem;
  box-shadow: 0 1rem 4rem #0004;
}
.attribute-dialog::backdrop { background: #10162370; }
.picker-body { display: flex; flex-direction: column; max-height: 88dvh; padding: 1rem; gap: .85rem; }
header { display: flex; align-items: center; justify-content: space-between; }
header button { font-size: 1.35rem; width: 2rem; }
strong { font-size: 1.05rem; font-weight: 650; }
input { padding: .65rem .8rem; font: inherit; font-size: .9rem; color: inherit; background: var(--color-background-soft); border: 1px solid var(--color-border); border-radius: .55rem; }
.columns { display: grid; grid-template-columns: min(9rem, 32%) 1fr; min-height: 0; height: min(26rem, 58dvh); gap: .8rem; }
.categories, .properties { overflow: auto; overscroll-behavior: contain; }
.categories { border-right: 1px solid var(--color-border); padding-right: .45rem; }
.columns button, .custom { text-align: left; border-radius: .45rem; font-size: .88rem; padding: .5rem .55rem; }
.categories button { width: 100%; }
.columns button:hover { background: var(--color-background-soft); }
.properties button { border: 1px solid var(--color-border); margin: 0 .4rem .45rem 0; }
.columns button[aria-pressed=true] { background: #d6a5432b; box-shadow: inset 0 0 0 1px #c99a4b; font-weight: 650; }
h4, p { margin: .3rem 0 .45rem; font-size: .8rem; color: var(--color-text); }

.timings {
  display: flex; gap: .25rem; background: var(--color-background-soft);
  border-radius: .6rem; padding: .22rem;
}
.timings button {
  flex: 1; padding: .45rem; font: inherit; font-size: .9rem; color: inherit;
  border: 1px solid transparent; background: transparent; border-radius: .45rem; cursor: pointer;
}
.timings button[aria-pressed=true] {
  background: #d6a5432b; border-color: #c99a4b; font-weight: 650;
}
</style>
