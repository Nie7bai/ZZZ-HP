import { ref, shallowRef, onMounted } from 'vue'
import { inventoryStorage, type InventoryItem, type InventorySnapshot } from './discInventory'

export function useDiscInventory() {
  const current = shallowRef<InventorySnapshot>()
  const busy = ref(false),
    message = ref('')
  async function run(update?: (items: InventoryItem[]) => InventoryItem[]) {
    if (busy.value) return false
    busy.value = true
    message.value = ''
    try {
      const db = inventoryStorage()
      if (!update) current.value = await db.read()
      else {
        if (!current.value) throw Error('请先刷新仓库')
        current.value = await db.save(current.value.revision, update(current.value.items))
      }
      return true
    } catch (e) {
      message.value = e instanceof Error ? e.message : String(e)
      return false
    } finally {
      busy.value = false
    }
  }
  onMounted(() => run())
  return { current, busy, message, run }
}
