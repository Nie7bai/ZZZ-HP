import { analysisLibraryStorage } from '@/utils/analysisLibrary'
import { ref, shallowRef, type InjectionKey } from 'vue'
import {
  commitAffixLibraryStore,
  readAffixLibraryStorageSnapshot,
  type AffixLibraryStore,
} from '@/utils/affixLibrary'

export function createAffixLibrarySession() {
  const snapshot = shallowRef(readAffixLibraryStorageSnapshot(analysisLibraryStorage))
  const error = ref('')
  const busy = ref(false)

  function reload(): boolean {
    if (busy.value) return false
    const fresh = readAffixLibraryStorageSnapshot(analysisLibraryStorage)
    snapshot.value = fresh
    if (!fresh.readable) {
      error.value = '词条库存档无法读取，原始存档未覆盖。'
      return false
    }
    error.value = ''
    return true
  }

  async function save(
    change: (store: AffixLibraryStore) => { store: AffixLibraryStore; error?: string | null },
  ): Promise<boolean> {
    if (busy.value) return false
    busy.value = true
    error.value = ''
    try {
      const result = await commitAffixLibraryStore(snapshot.value, change, analysisLibraryStorage)
      if (result.status === 'saved') {
        snapshot.value = result.snapshot
        return true
      }
      error.value = result.error
      return false
    } finally {
      busy.value = false
    }
  }

  return { snapshot, error, busy, reload, save }
}

export const affixLibrarySessionKey: InjectionKey<ReturnType<typeof createAffixLibrarySession>> =
  Symbol('affix-library-session')
