<script setup lang="ts">
import { computed, ref } from 'vue'
import AdminWorkDialog from './AdminWorkDialog.vue'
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
  name: string
  saving: boolean
  error: string
  message: string
}>()
const tab = defineModel<string>({ required: true })
const emit = defineEmits<{ select: [string]; create: []; save: []; remove: [] }>()
const pickerOpen = ref(false)
const removalId = ref('')
const selected = computed(() => props.items.find(x => x.id === props.selectedId))

function confirmRemoval() {
  if (removalId.value && removalId.value === props.selectedId && !props.saving) emit('remove')
  removalId.value = ''
}

function choose(id?: string) {
  pickerOpen.value = false
  if (id !== undefined) {
    if (props.selectedId !== id) emit('select', id)
  } else {
    emit('create')
    tab.value = '基础资料'
  }
}
</script>

<template>
  <section class="editor-panel admin-buffs">
    <form class="admin-buff-form" @submit.prevent="emit('save')">
      <AdminPageHeading :title="subject + '增益'" icon="buff" :description="description">
        <button v-for="value in tabs" :key="value" type="button" :aria-pressed="tab === value"
          @click="tab = value">{{ value }}</button>
        <template #actions>
          <slot name="actions" />
          <button type="button" class="danger-btn" :disabled="!selectedId || saving" aria-haspopup="dialog"
            @click="removalId = selectedId">删除</button>
          <button type="submit" class="submit-btn" :disabled="saving">{{ saving ? '保存中' : '保存' }}</button>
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
      <div class="admin-buff-body"><slot /></div>
      <footer class="admin-feedback" :class="{ failed: error }" role="status">
        <span v-if="error">{{ error }}</span>
        <span v-else-if="message">{{ message }}</span>
        <span v-else>{{ selected?.meta || subject }} · {{ selectedId || '新建' }}</span>
        <slot name="feedback" />
      </footer>
    </form>
    <AdminWorkDialog v-if="removalId" class="buff-confirm" :title="'删除' + subject" @close="removalId = ''">
      <p>确定从资料库删除{{ subject }}「{{ selected?.name || name || removalId }}」及其增益配置吗？</p>
      <footer>
        <button type="button" class="secondary-btn" @click="removalId = ''">取消</button>
        <button type="button" class="danger-btn" :disabled="removalId !== selectedId || saving" @click="confirmRemoval">确认删除</button>
      </footer>
    </AdminWorkDialog>
    <AdminWorkDialog v-if="pickerOpen" class="admin-owner-dialog" :title="'选择' + subject" @close="pickerOpen = false">
      <AdminBuffOwnerSwitcher :items="items" :selected-id="selectedId" :role-options="roleOptions"
        :placeholder="'搜索' + subject + '名称或 ID'" :create-label="'＋ 新增' + subject"
        @select="choose" @create="choose()" />
    </AdminWorkDialog>
  </section>
</template>
