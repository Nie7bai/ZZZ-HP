<script setup lang="ts">
import { calculatorLease, workspaceNotice } from '@/utils/calculatorWorkspaceLock'
import { RouterView } from 'vue-router'
import ThemeToggle from '@/components/ThemeToggle.vue'
// 浏览器历史缓存可能已失去独占资格，重新经路由申请并读取。
window.addEventListener('pageshow', event => {
  if (event.persisted && calculatorLease.owned.value) window.location.reload()
})
</script>

<template>
  <RouterView v-slot="{ Component }">
    <!-- 计算器离开再返回时保持内存态，避免 Buff / 怪物被重挂载冲掉 -->
    <KeepAlive :include="['CharacterCalculatorView']">
      <component :is="Component" />
    </KeepAlive>
  </RouterView>
  <ThemeToggle />
  <div v-if="workspaceNotice" class="workspace-toast" role="status">{{ workspaceNotice }}</div>
</template>

<style scoped>
.workspace-toast {
  position: fixed;
  z-index: 100000;
  top: 1.25rem;
  left: 50%;
  transform: translateX(-50%);
  max-width: min(90vw, 40rem);
  padding: .8rem 1.2rem;
  color: #fff;
  background: #242424;
  border-inline-start: 5px solid #ffe329;
  border-radius: .8rem;
  box-shadow: 0 6px 24px #0003;
  pointer-events: none;
}
</style>
