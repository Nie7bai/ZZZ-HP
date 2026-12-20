<script setup lang="ts">
import { computed, onMounted, provide, watch } from 'vue'
import { useRoute } from 'vue-router'
import { storeToRefs } from 'pinia'
import AdminCalculatorSidebar from '@/components/admin/calculator/AdminCalculatorSidebar.vue'
import AdminAgentBuffPanel from '@/components/admin/calculator/AdminAgentBuffPanel.vue'
import AdminWengineBuffPanel from '@/components/admin/calculator/AdminWengineBuffPanel.vue'
import AdminBangbooBuffPanel from '@/components/admin/calculator/AdminBangbooBuffPanel.vue'
import AdminDriveDiscBuffPanel from '@/components/admin/calculator/AdminDriveDiscBuffPanel.vue'
import AdminSkillLibraryPanel from '@/components/admin/calculator/AdminSkillLibraryPanel.vue'
import AdminAffixPresetPanel from '@/components/admin/calculator/AdminAffixPresetPanel.vue'
import AdminSharedSchemePanel from '@/components/admin/calculator/AdminSharedSchemePanel.vue'
import AdminZoneSchemePanel from '@/components/admin/calculator/AdminZoneSchemePanel.vue'
import AdminBuffImportExportPanel from '@/components/admin/calculator/AdminBuffImportExportPanel.vue'
import AdminNanokaCollectPanel from '@/components/admin/calculator/AdminNanokaCollectPanel.vue'
import AdminNanokaBuffPanel from '@/components/admin/calculator/AdminNanokaBuffPanel.vue'
import NanokaSkillTypePicker from '@/components/admin/calculator/NanokaSkillTypePicker.vue'
import { isAdminCalculatorPanelId } from '@/constants/sidebarPanelIds'

import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import type { AdminCalculatorPanel } from '@/types/calculator'

const route = useRoute()
provide('adminSkillTypePicker', NanokaSkillTypePicker)

const activePanel = computed<AdminCalculatorPanel>(() => {
  const fromRoute = route.meta.sidebarPanelId
  if (isAdminCalculatorPanelId(fromRoute)) return fromRoute
  return 'agent'
})

const calculatorBuffStore = useCalculatorBuffStore()
const { loading, loaded, error } = storeToRefs(calculatorBuffStore)

onMounted(() => {
  void calculatorBuffStore.ensureLoaded().catch(() => {
    // error 已写入 store
  })
})

watch(
  () => calculatorBuffStore.loaded,
  (isLoaded) => {
    if (!isLoaded && !calculatorBuffStore.loading) {
      void calculatorBuffStore.loadAll(true)
    }
  },
)

</script>

<template>
  <div class="admin-layout calculator-admin" :data-panel="activePanel" :class="{ 'nanoka-workspace': activePanel === 'nanoka-buffs' }">
    <AdminCalculatorSidebar
      :active-panel="activePanel"
      title="角色计算器"
      back-to="/admin"
      back-label="← 返回管理员入口"
    />

    <main class="admin-content">
      <p v-if="loading && !loaded" class="load-hint">正在从数据库加载...</p>
      <p v-else-if="error && !loaded" class="load-error">{{ error }}</p>
      <template v-else>
        <p v-if="error" class="load-error">{{ error }}（显示缓存数据）</p>
        <AdminAgentBuffPanel v-show="activePanel === 'agent'" />
        <AdminWengineBuffPanel v-show="activePanel === 'wengine'" />
        <AdminBangbooBuffPanel v-show="activePanel === 'bangboo'" />
        <AdminDriveDiscBuffPanel v-show="activePanel === 'drive-disc'" />
        <AdminSkillLibraryPanel v-show="activePanel === 'skill-library'" />
        <AdminAffixPresetPanel v-show="activePanel === 'affix-preset'" />
        <KeepAlive>
          <AdminSharedSchemePanel v-if="activePanel === 'shared-schemes'" />
          <AdminZoneSchemePanel v-else-if="activePanel === 'zones'" />
        </KeepAlive>
        <AdminBuffImportExportPanel v-show="activePanel === 'import-export'" />
        <AdminNanokaCollectPanel v-show="activePanel === 'nanoka'" />
        <AdminNanokaBuffPanel v-show="activePanel === 'nanoka-buffs'" />
      </template>
    </main>
  </div>
</template>

<style src="@/components/admin/calculator/adminWorkspace.css"></style>
