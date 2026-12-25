<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'
import { ADMIN_CALCULATOR_PANELS } from '@/constants/sidebarPanelIds'
import { getSidebarPanelLocation } from '@/router/sidebarPanelRoutes'
import type { AdminCalculatorPanel } from '@/types/calculator'

const props = defineProps<{ title: string; backLabel?: string; backTo: string; activePanel: AdminCalculatorPanel }>()
const route = useRoute()
const panelLabels: Record<AdminCalculatorPanel, string> = {
  agent: '编辑角色增益',
  wengine: '编辑音擎增益',
  bangboo: '编辑邦布增益',
  'drive-disc': '编辑驱动盘增益',
  'skill-library': '招式库',
  'affix-preset': '官方预设词条库',
  'shared-schemes': '共用方案',
  zones: '乘区方案',
  'import-export': '导入 / 导出',
  nanoka: 'Nanoka 采集',
  'nanoka-buffs': 'Nanoka 增益',
}

const icons: Record<AdminCalculatorPanel, InstanceType<typeof ArcadeIcon>['$props']['name']> = {
  agent: 'team', wengine: 'pulse', bangboo: 'star', 'drive-disc': 'pie',
  'skill-library': 'flow', 'affix-preset': 'book', 'shared-schemes': 'folder',
  zones: 'grid', 'import-export': 'swap', nanoka: 'history', 'nanoka-buffs': 'buff',
}

const nav = ref<HTMLElement>()
function revealCurrentPage() {
  nav.value?.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
onMounted(revealCurrentPage)
watch(() => props.activePanel, revealCurrentPage, { flush: 'post' })

function locationFor(panel: AdminCalculatorPanel) {
  const path = route.meta.sidebarPanelBasePath
  return getSidebarPanelLocation(typeof path === 'string' && path ? path : '/admin/character-calculator', panel, route)
}
</script>

<template>
  <aside class="sidebar">
    <RouterLink :to="backTo" class="back">{{ backLabel ?? '← 返回' }}</RouterLink>
    <h2 class="sidebar-title">{{ title }}</h2>
    <nav ref="nav" class="sidebar-nav" aria-label="计算器管理">
      <RouterLink v-for="id in ADMIN_CALCULATOR_PANELS" :key="id" class="nav-btn"
        :to="locationFor(id)" :class="{ active: activePanel === id, 'group-start': id === 'skill-library' || id === 'import-export' }">
        <ArcadeIcon :name="icons[id]" :size="18" />
        {{ panelLabels[id] }}
      </RouterLink>
    </nav>
  </aside>
</template>
