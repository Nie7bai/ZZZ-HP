<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import AdminWorkDialog from './AdminWorkDialog.vue'
import AdminActionPrompt from './AdminActionPrompt.vue'
import CalculatorAvatar from '@/components/calculator/CalculatorAvatar.vue'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'
import AdminPageHeading from './AdminPageHeading.vue'
import AdminBuffOwnerSwitcher from './AdminBuffOwnerSwitcher.vue'

const props = defineProps<{
  subject: string
  description: string
  tabs: string[]
  items: Array<{ id: string; name: string; meta?: string; profession?: string; avatar_image?: string | null }>
  roleOptions?: readonly string[]
  selectedId: string
  draftId: string
  name: string
  saving: boolean
  removingId: string
  refreshing?: boolean
  save: () => Promise<void>
  saveState: 'clean' | 'dirty' | 'saving'
  changedTabs?: string[]
  error: string
  message: string
}>()
const tab = defineModel<string>()
const emit = defineEmits<{ select: [string]; create: []; remove: [] }>()
const pickerOpen = ref(false)
const removalId = ref('')
const selected = computed(() => props.items.find(x => x.id === props.selectedId))
const removingCurrent = computed(() => !!props.removingId && props.removingId === props.selectedId)
// 先在上传头像前提示大小写冲突。数据库主键还会处理列表加载后才出现的同名项。
const duplicateId = computed(() => {
  const id = props.draftId.trim().toLowerCase()
  return !!id && props.items.some(item => item.id !== props.selectedId && item.id.toLowerCase() === id)
})
const canSave = computed(() => !props.saving && !props.refreshing && !removingCurrent.value && !duplicateId.value)
const renamePrompt = ref<InstanceType<typeof AdminActionPrompt>>()

async function requestSave() {
  if (!canSave.value) return false
  const previous = props.selectedId
  const next = props.draftId.trim()
  if (previous && next && previous !== next) {
    const confirmed = await renamePrompt.value?.ask(
      '更改' + props.subject + ' ID',
      `将「${previous}」改为「${next}」。已引用旧 ID 的方案需要单独核对。`,
      '确认更改并保存',
    )
    if (!confirmed || props.selectedId !== previous || props.draftId.trim() !== next || !canSave.value) return false
  }
  await props.save()
  return true
}

function saveShortcut(event: KeyboardEvent) {
  // 编辑块、合并等弹窗有自己的草稿，完成前不能提交外层表单。
  if (event.repeat || event.isComposing || (event.target instanceof Element && event.target.closest('dialog'))) return
  void requestSave()
}

function confirmRemoval() {
  if (removalId.value && removalId.value === props.selectedId && !props.saving && !props.removingId && !props.refreshing) emit('remove')
  removalId.value = ''
}

const pending = ref<{ label: string; run: () => void }>()
function guard(label: string, run: () => void) {
  if (props.saving) return
  if (props.saveState === 'dirty' && !removingCurrent.value) pending.value = { label, run }
  else run()
}

async function proceed(saveFirst: boolean) {
  const action = pending.value
  if (!action || props.saving) return
  pending.value = undefined
  if (saveFirst) {
    if (!await requestSave()) return
    await nextTick()
    // 校验失败、写入失败或请求期间又编辑时停留在当前对象。
    if (props.error || props.saveState !== 'clean') return
  }
  action.run()
}

function choose(id?: string) {
  pickerOpen.value = false
  if (id !== undefined) {
    if (props.selectedId !== id) guard('切换' + props.subject, () => emit('select', id))
  } else {
    guard('新建' + props.subject, () => {
      emit('create')
      if (props.tabs.includes('基础资料')) tab.value = '基础资料'
    })
  }
}
</script>

<template>
  <section class="editor-panel admin-buffs">
    <form class="admin-buff-form" @submit.prevent @keydown.ctrl.s.prevent="saveShortcut">
      <AdminPageHeading :title="subject + '增益'" icon="buff" :description="description">
        <button v-for="value in tabs" :key="value" type="button" :aria-pressed="tab === value" :class="{ modified: changedTabs?.includes(value) }"
          @click="tab = value">{{ value }}</button>
        <slot name="sections" />
        <template #actions>
          <slot name="actions" :guard="guard" />
          <button type="button" class="danger-btn" :disabled="!selectedId || saving || !!removingId || refreshing" aria-haspopup="dialog"
            @click="removalId = selectedId">删除</button>
          <button type="button" class="submit-btn" :disabled="!canSave" :class="{ modified: saveState === 'dirty' }"
            :aria-label="saveState === 'dirty' ? '保存全部改动' : '保存'" title="保存全部档位（Ctrl+S）" @click="requestSave">{{ saving ? '保存中' : '保存' }}</button>
        </template>
      </AdminPageHeading>
      <div class="admin-tools">
        <button type="button" class="admin-owner" :disabled="saving" aria-haspopup="dialog"
          :aria-label="'选择' + subject + '，当前' + (name || '新建')" @click="pickerOpen = true">
          <CalculatorAvatar :name="name || subject" :avatar-image="selected?.avatar_image ?? undefined" />
          <strong>{{ name || '新' + subject }}</strong>
          <ArcadeIcon name="down" :size="17" />
        </button>
        <div class="admin-ranks">
          <slot name="ranks">
            <span class="rank-context">{{ selected?.meta || selectedId || '新建' }} · {{ tab }}</span>
          </slot>
        </div>
        <slot name="extra" />
      </div>
      <div class="admin-buff-body" :inert="removingCurrent"><slot :duplicate-id="duplicateId" /></div>
      <footer class="admin-feedback" :class="{ failed: error || duplicateId }" role="status">
        <span v-if="removingCurrent">正在删除{{ subject }}「{{ name }}」…</span>
        <span v-else-if="duplicateId">该 ID 已被其他{{ subject }}占用，请使用不同的 ID（不区分大小写）。</span>
        <span v-else-if="error">{{ error }}</span>
        <span v-else-if="message">{{ message }}</span>
        <span v-else>{{ selected?.meta || subject }} · {{ selectedId || '新建' }}</span>
        <slot name="feedback" :guard="guard" />
      </footer>
    </form>
    <AdminActionPrompt ref="renamePrompt" />
    <AdminWorkDialog v-if="pending" title="有未保存的改动" class="buff-confirm draft-guard" @close="pending = undefined">
      <p>「{{ name || '新' + subject }}」还有改动。{{ pending.label }}前要保存吗？</p>
      <footer>
        <button type="button" class="secondary-btn" autofocus @click="pending = undefined">取消</button>
        <button type="button" class="danger-btn" @click="proceed(false)">放弃改动</button>
        <button type="button" class="primary-btn" :disabled="!canSave" @click="proceed(true)">保存并继续</button>
      </footer>
    </AdminWorkDialog>
    <AdminWorkDialog v-if="removalId" class="buff-confirm" :title="'删除' + subject" @close="removalId = ''">
      <p>确定从资料库删除{{ subject }}「{{ selected?.name || name || removalId }}」及其增益配置吗？</p>
      <footer>
        <button type="button" class="secondary-btn" @click="removalId = ''">取消</button>
        <button type="button" class="danger-btn" :disabled="removalId !== selectedId || saving" @click="confirmRemoval">确认删除</button>
      </footer>
    </AdminWorkDialog>
    <AdminWorkDialog v-if="pickerOpen" class="admin-owner-dialog" :title="'选择' + subject" @close="pickerOpen = false">
      <AdminBuffOwnerSwitcher :items="removingId ? items.filter(item => item.id !== removingId) : items" :selected-id="selectedId" :role-options="roleOptions"
        :placeholder="'搜索' + subject + '名称或 ID'" :create-label="'＋ 新增' + subject"
        @select="choose" @create="choose()" />
    </AdminWorkDialog>
  </section>
</template>
