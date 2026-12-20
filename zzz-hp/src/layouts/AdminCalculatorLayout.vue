<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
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
import type { AgentBuffEditActionId, AgentBuffEditSectionId } from '@/constants/agentBuffEditNav'
import type { BangbooBuffEditActionId, BangbooBuffEditSectionId } from '@/constants/bangbooBuffEditNav'
import type { DriveDiscBuffEditActionId, DriveDiscBuffEditSectionId } from '@/constants/driveDiscBuffEditNav'
import type { WengineBuffEditActionId, WengineBuffEditSectionId } from '@/constants/wengineBuffEditNav'
import { isAdminCalculatorPanelId } from '@/constants/sidebarPanelIds'
import { getSidebarPanelLocation } from '@/router/sidebarPanelRoutes'
import { useCalculatorBuffStore } from '@/stores/calculatorBuffs'
import type { AdminCalculatorPanel } from '@/types/calculator'

const route = useRoute()
const router = useRouter()

const activePanel = computed<AdminCalculatorPanel>(() => {
  const fromRoute = route.meta.sidebarPanelId
  if (isAdminCalculatorPanelId(fromRoute)) return fromRoute
  return 'agent'
})

const agentPanelRef = ref<InstanceType<typeof AdminAgentBuffPanel> | null>(null)
const wenginePanelRef = ref<InstanceType<typeof AdminWengineBuffPanel> | null>(null)
const bangbooPanelRef = ref<InstanceType<typeof AdminBangbooBuffPanel> | null>(null)
const driveDiscPanelRef = ref<InstanceType<typeof AdminDriveDiscBuffPanel> | null>(null)
const skillLibraryPanelRef = ref<InstanceType<typeof AdminSkillLibraryPanel> | null>(null)

const calculatorBuffStore = useCalculatorBuffStore()
const { loading, loaded, error } = storeToRefs(calculatorBuffStore)

const agentSaving = computed(() => agentPanelRef.value?.saving ?? false)
const agentCanDelete = computed(() => Boolean(agentPanelRef.value?.selectedId))
const wengineSaving = computed(() => wenginePanelRef.value?.saving ?? false)
const wengineCanDelete = computed(() => Boolean(wenginePanelRef.value?.selectedId))
const bangbooSaving = computed(() => bangbooPanelRef.value?.saving ?? false)
const bangbooCanDelete = computed(() => Boolean(bangbooPanelRef.value?.selectedId))
const driveDiscSaving = computed(() => driveDiscPanelRef.value?.saving ?? false)
const driveDiscCanDelete = computed(() => Boolean(driveDiscPanelRef.value?.selectedId))
const skillLibrarySaving = computed(() => skillLibraryPanelRef.value?.saving ?? false)
const skillLibraryCanDelete = computed(() => Boolean(skillLibraryPanelRef.value?.selectedId))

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

async function ensurePanel(panelId: AdminCalculatorPanel): Promise<boolean> {
  if (activePanel.value === panelId) return false
  const basePath =
    typeof route.meta.sidebarPanelBasePath === 'string' && route.meta.sidebarPanelBasePath
      ? route.meta.sidebarPanelBasePath
      : '/admin/character-calculator'
  await router.push(getSidebarPanelLocation(basePath, panelId, route))
  await nextTick()
  return true
}

async function scrollToAgentSection(sectionId: AgentBuffEditSectionId) {
  const switched = await ensurePanel('agent')
  await nextTick()
  if (switched) await nextTick()
  await agentPanelRef.value?.scrollToSection(sectionId)
}

async function handleAgentAction(actionId: AgentBuffEditActionId) {
  await ensurePanel('agent')
  await nextTick()
  if (actionId === 'save') {
    await agentPanelRef.value?.saveAgent()
    return
  }
  await agentPanelRef.value?.removeAgent()
}

async function scrollToWengineSection(sectionId: WengineBuffEditSectionId) {
  const switched = await ensurePanel('wengine')
  await nextTick()
  if (switched) await nextTick()
  await wenginePanelRef.value?.scrollToSection(sectionId)
}

async function handleWengineAction(actionId: WengineBuffEditActionId) {
  await ensurePanel('wengine')
  await nextTick()
  if (actionId === 'save') {
    await wenginePanelRef.value?.saveItem()
    return
  }
  await wenginePanelRef.value?.removeItem()
}

async function scrollToBangbooSection(sectionId: BangbooBuffEditSectionId) {
  const switched = await ensurePanel('bangboo')
  await nextTick()
  if (switched) await nextTick()
  await bangbooPanelRef.value?.scrollToSection(sectionId)
}

async function handleBangbooAction(actionId: BangbooBuffEditActionId) {
  await ensurePanel('bangboo')
  await nextTick()
  if (actionId === 'save') {
    await bangbooPanelRef.value?.saveItem()
    return
  }
  await bangbooPanelRef.value?.removeItem()
}

async function scrollToDriveDiscSection(sectionId: DriveDiscBuffEditSectionId) {
  const switched = await ensurePanel('drive-disc')
  await nextTick()
  if (switched) await nextTick()
  await driveDiscPanelRef.value?.scrollToSection(sectionId)
}

async function handleDriveDiscAction(actionId: DriveDiscBuffEditActionId) {
  await ensurePanel('drive-disc')
  await nextTick()
  if (actionId === 'save') {
    await driveDiscPanelRef.value?.saveItem()
    return
  }
  await driveDiscPanelRef.value?.removeItem()
}

async function handleSkillLibraryAction(actionId: 'save' | 'delete') {
  await ensurePanel('skill-library')
  await nextTick()
  if (actionId === 'save') {
    await skillLibraryPanelRef.value?.saveItem()
    return
  }
  await skillLibraryPanelRef.value?.removeItem()
}
</script>

<template>
  <div class="admin-layout" :class="{ 'nanoka-workspace': activePanel === 'nanoka-buffs' }">
    <AdminCalculatorSidebar
      :active-panel="activePanel"
      title="角色计算器"
      back-to="/admin"
      back-label="← 返回管理员入口"
      :agent-saving="agentSaving"
      :agent-can-delete="agentCanDelete"
      :wengine-saving="wengineSaving"
      :wengine-can-delete="wengineCanDelete"
      :bangboo-saving="bangbooSaving"
      :bangboo-can-delete="bangbooCanDelete"
      :drive-disc-saving="driveDiscSaving"
      :drive-disc-can-delete="driveDiscCanDelete"
      :skill-library-saving="skillLibrarySaving"
      :skill-library-can-delete="skillLibraryCanDelete"
      @scroll-agent-section="scrollToAgentSection"
      @agent-action="handleAgentAction"
      @scroll-wengine-section="scrollToWengineSection"
      @wengine-action="handleWengineAction"
      @scroll-bangboo-section="scrollToBangbooSection"
      @bangboo-action="handleBangbooAction"
      @scroll-drive-disc-section="scrollToDriveDiscSection"
      @drive-disc-action="handleDriveDiscAction"
      @skill-library-action="handleSkillLibraryAction"
    />

    <main class="admin-content">
      <p v-if="loading && !loaded" class="load-hint">正在从数据库加载...</p>
      <p v-else-if="error && !loaded" class="load-error">{{ error }}</p>
      <template v-else>
        <p v-if="error" class="load-error">{{ error }}（显示缓存数据）</p>
        <AdminAgentBuffPanel v-show="activePanel === 'agent'" ref="agentPanelRef" />
        <AdminWengineBuffPanel v-show="activePanel === 'wengine'" ref="wenginePanelRef" />
        <AdminBangbooBuffPanel v-show="activePanel === 'bangboo'" ref="bangbooPanelRef" />
        <AdminDriveDiscBuffPanel v-show="activePanel === 'drive-disc'" ref="driveDiscPanelRef" />
        <AdminSkillLibraryPanel v-show="activePanel === 'skill-library'" ref="skillLibraryPanelRef" />
        <AdminAffixPresetPanel v-show="activePanel === 'affix-preset'" />
        <AdminSharedSchemePanel v-if="activePanel === 'shared-schemes'" />
        <AdminZoneSchemePanel v-if="activePanel === 'zones'" />
        <AdminBuffImportExportPanel v-show="activePanel === 'import-export'" />
        <AdminNanokaCollectPanel v-show="activePanel === 'nanoka'" />
        <AdminNanokaBuffPanel v-show="activePanel === 'nanoka-buffs'" />
      </template>
    </main>
  </div>
</template>

<style scoped>
.admin-layout {
  display: flex;
  height: 100vh;
  width: 100%;
  overflow: hidden;
}

.admin-content {
  flex: 1;
  min-height: 0;
  padding: 1.5rem 1rem;
  overflow-y: auto;
}

/* 仅在 Nanoka 增益页让列表和编辑器各自滚动。 */
.nanoka-workspace {
  height: 100dvh;
  background: radial-gradient(#ffffff09 1px, transparent 1.4px) 0 0 / 5px 5px, #232527;
}
.nanoka-workspace .admin-content { min-width: 0; display: flex; flex-direction: column; padding: 0 }
.nanoka-workspace :deep(.sidebar) {
  width: clamp(172px, 14vw, 224px);
  padding: 20px 12px 78px;
  gap: 18px;
  background: linear-gradient(165deg, #303235, #131416 80%);
  border-color: #060708;
  scrollbar-width: thin;
  --color-heading: white;
  --color-text: #f1f2f4;
}
.nanoka-workspace :deep(.sidebar-title) { padding-left: 7px; font-weight: 900; font-style: italic; border-color: #ffffff28 }
.nanoka-workspace :deep(.sidebar-nav) { gap: 4px; overflow-y: auto; min-height: 0; scrollbar-width: thin; padding-bottom: 4px }
.nanoka-workspace :deep(.sidebar-nav-group) { flex: none }
.nanoka-workspace :deep(.nav-btn) {
  border: 1px solid transparent; border-radius: 12px; color: #cacccf; background: none;
  font-size: .9rem; font-weight: 650; padding: .64rem .74rem;
}
.nanoka-workspace :deep(.nav-btn:hover) { color: #fff; background: #ffffff12 }
.nanoka-workspace :deep(.nav-btn.active) {
  color: #131416; font-weight: 900;
  background: linear-gradient(169deg,#fff68a 18%,#ffe529 19% 81%,#ffc904 82%);
  border-color: #090a0b; box-shadow: 0 2px #08090a;
}
@media (min-width: 901px) and (max-height: 795px) {
  .nanoka-workspace :deep(.sidebar) { gap: 10px; padding-top: 12px; padding-bottom: 65px }
  .nanoka-workspace :deep(.nav-btn) { padding-block: .42rem }
}
@media (max-width: 900px) {
  .nanoka-workspace { flex-direction: column }
  .nanoka-workspace :deep(.sidebar) {
    flex-direction: row; align-items: center; width: 100%; height: 48px;
    padding: 5px 10px; gap: 10px; border-bottom: 1px solid #070809;
  }
  .nanoka-workspace :deep(.sidebar-title), .nanoka-workspace :deep(.panel-subnav-wrap) { display: none }
  .nanoka-workspace :deep(.back) { flex: none; font-size: .75rem }
  .nanoka-workspace :deep(.sidebar-nav) { flex-direction: row; overflow: auto; scrollbar-width: none }
  .nanoka-workspace :deep(.sidebar-nav-group:has(.active)) { order: -1 }
  .nanoka-workspace :deep(.nav-btn) { font-size: .79rem; padding: 5px 8px }
  :global(body:has(.nanoka-workspace) .theme-toggle) { left: 6px; bottom: 6px; padding: 5px }
  :global(body:has(.nanoka-workspace) .theme-toggle-text) { display: none }
}

.load-hint,
.load-error {
  margin: 0;
  padding: 0.85rem 1rem;
  border-radius: 10px;
  font-size: 0.9rem;
}

.load-hint {
  border: 1px solid var(--color-border);
  background: var(--color-background-soft);
  color: var(--color-heading);
}

.load-error {
  border: 1px solid #5a2f2f;
  background: #241515;
  color: #ffb4b4;
}
</style>
