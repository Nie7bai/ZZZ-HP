<script setup lang="ts">
import { computed, ref } from 'vue'
import CalculatorAvatar from '@/components/calculator/CalculatorAvatar.vue'

/** 「当前编辑 ▾」下拉里的可选对象（代理人 / 音擎） */
interface OwnerOption {
  id: string
  name: string
  /** 次要信息，如「强攻 · 电」 */
  meta?: string
  avatar_image?: string | null
  /** 用于职业筛选 */
  profession?: string
}

const props = defineProps<{
  items: OwnerOption[]
  selectedId?: string
  placeholder?: string
  /** 需要职业筛选时传职业列表 */
  roleOptions?: readonly string[]
  /** 传了才显示「＋ 新增」按钮 */
  createLabel?: string
}>()

const emit = defineEmits<{
  select: [id: string]
  create: []
}>()

const search = ref('')
const roleFilter = ref('')

const filtered = computed(() => {
  const keyword = search.value.trim().toLowerCase()
  return props.items.filter((item) => {
    if (roleFilter.value && item.profession !== roleFilter.value) return false
    if (!keyword) return true
    return `${item.name} ${item.meta ?? ''} ${item.profession ?? ''} ${item.id}`
      .toLowerCase()
      .includes(keyword)
  })
})
</script>

<template>
  <div class="buff-owner-switcher">
    <input
      v-model="search" autofocus aria-label="搜索对象"
      class="os-input"
      type="search"
      :placeholder="placeholder ?? '搜索名称'"
      autocomplete="off"
    />
    <select aria-label="筛选职业" v-if="roleOptions?.length" v-model="roleFilter" class="os-input">
      <option value="">全部职业</option>
      <option v-for="role in roleOptions" :key="role" :value="role">{{ role }}</option>
    </select>

    <div class="os-list">
      <button
        v-for="item in filtered"
        :key="item.id"
        type="button"
        class="os-item"
        :class="{ 'is-active': item.id === selectedId }"
        @click="emit('select', item.id)"
      >
        <CalculatorAvatar :name="item.name" :avatar-image="item.avatar_image ?? undefined" />
        <span class="os-info"><strong>{{ item.name }}</strong><small>{{ item.meta || item.id }}</small></span>
      </button>
      <p v-if="!filtered.length" class="os-empty">没有匹配项</p>
    </div>

    <button v-if="createLabel" type="button" class="os-create" @click="emit('create')">
      {{ createLabel }}
    </button>
  </div>
</template>
