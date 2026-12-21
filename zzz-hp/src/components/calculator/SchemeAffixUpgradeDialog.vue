<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import type { AgentBuffDoc, DriveDiscBuffDoc, WengineBuffDoc } from '@/types/calculator'
import type { PanelStats } from '@/types/calculatorPanel'
import { getDefaultCalculatorStorage, StorageVersionConflictError } from '@/utils/calculatorStorage'
import { previewAffixUpgrades, saveAffixUpgrades, type AffixUpgradePreview } from '@/utils/schemeAffixUpgrade'
import { FINAL_PREVIEW_FIELDS } from '@/utils/teamPanelPreview'
import { buffStatLabelOf } from '@/utils/buffStatZones'
import { formatCalcDecimal } from '@/utils/calcNumberFormat'

const props = defineProps<{ agents: AgentBuffDoc[]; wengines: WengineBuffDoc[]; driveDiscs: DriveDiscBuffDoc[] }>()
const emit = defineEmits<{ close: [count: number] }>()
const dialog = ref<HTMLDialogElement>()
const preview = shallowRef<AffixUpgradePreview>()
const selected = ref<string[]>([])
const busy = ref(false)
const error = ref('')
const labels = new Map(FINAL_PREVIEW_FIELDS.map(field => [field.key, field.label]))
const label = (key: keyof PanelStats) => labels.get(key) ?? buffStatLabelOf(key)
const show = (n: number | null) => n == null ? '未知' : formatCalcDecimal(n)
const groups = computed(() => [true, false].map(review => ({
  title: review ? '请逐份核对' : '常规转换',
  rows: preview.value?.candidates.filter(row => row.review === review) ?? [],
})))

onMounted(async () => {
  dialog.value?.showModal()
  try {
    const plan = await previewAffixUpgrades(getDefaultCalculatorStorage(), props)
    preview.value = plan
    selected.value = plan.candidates.filter(row => !row.review).map(row => row.id)
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '读取方案失败，请重新打开。'
  }
})

async function save() {
  if (busy.value || !preview.value || !selected.value.length) return
  busy.value = true
  try {
    const result = await saveAffixUpgrades(getDefaultCalculatorStorage(), preview.value, selected.value)
    emit('close', result.created.length)
  } catch (reason) {
    const message = reason instanceof StorageVersionConflictError ? '方案库已发生变化'
      : reason instanceof Error ? reason.message : '存储失败'
    error.value = message + '。本批未写入，请关闭并重新预览。'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="affix-upgrade" aria-labelledby="affix-upgrade-title"
      @keydown.stop @cancel.prevent="!busy && emit('close', 0)">
      <header>
        <h2 id="affix-upgrade-title">转换旧配装</h2>
        <p>按已保存的角色装备和词条重算全队词条面板，伤害可能变化。仅在原目录另存带「新配装」的副本，原方案、手填面板和当前编辑不变。</p>
      </header>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-else-if="!preview" role="status">正在核对方案库…</p>
      <div v-else class="upgrade-list">
        <p v-if="!preview.candidates.length">没有需要转换的方案。</p>
        <template v-for="group in groups" :key="group.title">
          <section v-if="group.rows.length">
            <h3>{{ group.title }} · {{ group.rows.length }}</h3>
            <article v-for="row in group.rows" :key="row.id">
              <label>
                <input v-model="selected" type="checkbox" :disabled="busy" :value="row.id" />
                {{ row.entry.folder ? row.entry.folder + ' / ' : '' }}{{ row.entry.name }}
              </label>
              <details>
                <summary>查看 {{ row.changes.length + row.notes.length }} 项变化</summary>
                <p v-for="note in row.notes" :key="note">{{ note }}</p>
                <p v-for="change in row.changes" :key="change.owner + change.key">
                  {{ change.owner }} · {{ label(change.key) }}　{{ show(change.before) }} → {{ show(change.after) }}
                </p>
              </details>
            </article>
          </section>
        </template>
        <details v-if="preview.skipped.length">
          <summary>未列入转换 · {{ preview.skipped.length }}</summary>
          <p v-for="item in preview.skipped" :key="item.name">{{ item.name }}　{{ item.reason }}</p>
        </details>
      </div>
      <footer>
        <button type="button" :disabled="busy" @click="emit('close', 0)">关闭</button>
        <button type="button" class="primary" :disabled="busy || !selected.length || !!error" @click="save">
          {{ busy ? '正在另存…' : '另存 ' + selected.length + ' 份新版方案' }}
        </button>
      </footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.affix-upgrade {
  width: min(44rem, 94vw); max-height: 86dvh; margin: auto; padding: 1.15rem;
  background: var(--color-background); color: var(--color-heading);
  border: 1px solid var(--color-border); border-radius: 1rem; box-shadow: 0 1rem 4rem #0004;
}
.affix-upgrade[open] { display: flex; flex-direction: column; gap: .9rem; }
.affix-upgrade::backdrop { background: #10162380; }
h2, h3 { margin: 0; font-size: 1.1rem; font-weight: 650; }
h3 { padding: .45rem .7rem; font-size: .9rem; background: var(--color-background-soft); border-radius: .45rem; }
p { margin: .3rem 0 0; font-size: .85rem; line-height: 1.5; color: var(--color-text); overflow-wrap: anywhere; }
.upgrade-list { overflow: auto; overscroll-behavior: contain; font-size: .9rem; }
article { padding: .6rem .7rem; border-bottom: 1px solid var(--color-border); }
label { display: flex; align-items: center; gap: .6rem; overflow-wrap: anywhere; cursor: pointer; }
input { accent-color: #b28136; flex: none; width: 1rem; height: 1rem; }
details { margin: .35rem 0 0 1.6rem; color: var(--color-text); font-size: .83rem; }
summary { cursor: pointer; }
footer { display: flex; gap: .65rem; justify-content: flex-end; }
button { font: inherit; font-size: .9rem; color: inherit; border: 1px solid var(--color-border);
  border-radius: .5rem; padding: .55rem .85rem; background: var(--color-background-soft); cursor: pointer; }
.primary { background: #d6a5432b; border-color: #c99a4b; font-weight: 600; }
button:disabled { opacity: .55; cursor: default; }
</style>
