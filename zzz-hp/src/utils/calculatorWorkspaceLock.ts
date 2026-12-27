import type { Router } from 'vue-router'
import { getSidebarPanelRouteName } from '../router/sidebarPanelRoutes'
import { ref } from 'vue'

type Access = 'owned' | 'busy' | 'unsupported'

export function createWorkspaceLease(locks: LockManager | null) {
  const owned = ref(false)
  let request: Promise<void> | undefined
  let acquiring: Promise<Access> | undefined
  let releasing: Promise<void> | undefined
  let unlock: (() => void) | undefined

  function acquire(): Promise<Access> {
    if (releasing) return releasing.then(acquire)
    if (!locks) return Promise.resolve('unsupported')
    if (owned.value) return Promise.resolve('owned')
    if (acquiring) return acquiring

    const manager = locks
    acquiring = new Promise<Access>((resolve) => {
      request = Promise.resolve().then(() =>
        manager.request('zzz-hp-damage-workspace', { ifAvailable: true }, async (lock) => {
          if (!lock) return resolve('busy')
          const lifetime = new Promise<void>((done) => { unlock = done })
          owned.value = true
          resolve('owned')
          await lifetime
        }),
      ).catch(() => resolve('unsupported'))
    }).finally(() => { acquiring = undefined })
    return acquiring
  }

  function release() {
    releasing ??= finish().finally(() => { releasing = undefined })
    return releasing
  }
  async function finish() {
    if (acquiring) await acquiring
    owned.value = false
    unlock?.()
    unlock = undefined
    await request
  }
  return { acquire, release, owned }
}

function availableLocks() {
  try { return globalThis.navigator?.locks ?? null } catch { return null }
}

export const damageRoute = getSidebarPanelRouteName('character-calculator', 'damage')
export const calculatorLease = createWorkspaceLease(availableLocks())
export const workspaceNotice = ref('')
let timer: ReturnType<typeof setTimeout> | undefined
export function showWorkspaceNotice(message: string) {
  clearTimeout(timer)
  workspaceNotice.value = message
  timer = setTimeout(() => { workspaceNotice.value = '' }, 7200)
}

export function installWorkspaceGuard(router: Router, lease = calculatorLease, notify = showWorkspaceNotice) {
  let pendingEntry: object | undefined
  router.beforeResolve(async (to, from) => {
    if (to.name !== damageRoute || (lease.owned.value && !pendingEntry)) return
    pendingEntry = to
    const access = await lease.acquire()
    if (to !== pendingEntry) return false
    if (access === 'owned') return
    if (access === 'busy') {
      notify('伤害计算器已在其他标签页打开，请关闭原标签页后重试。')
      if (from.matched.length) return false
    } else {
      notify('当前浏览器或访问环境不支持独占使用，请使用支持 Web Locks 的浏览器并通过 HTTPS 或 localhost 访问。')
    }
    return { name: 'home', replace: true }
  })

  router.afterEach((to, _from, failure) => {
    if (pendingEntry && (to === pendingEntry || (!failure && to.name !== damageRoute))) {
      pendingEntry = undefined
      if (failure || to.name !== damageRoute) void lease.release()
    }
  })
}
