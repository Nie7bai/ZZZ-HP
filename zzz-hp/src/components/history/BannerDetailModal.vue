<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useMaskClose } from '@/composables/useMaskClose'

export interface BannerDetailAgent {
  name: string
  label: string
  image?: string
}

export interface BannerDetailRosterItem {
  name: string
  image?: string
  element?: string
  role?: string
  rarity?: 'S' | 'A'
  source: 'limited' | 'standard'
  /** 首次可获得日期 */
  debut: string
}

export interface BannerDetail {
  heading: string
  range: string
  duration: string
  live: boolean
  /** 本期 UP */
  agents: BannerDetailAgent[]
  /** 截至本期已登场角色（限定 + 开服常驻） */
  roster: BannerDetailRosterItem[]
}

const props = defineProps<{
  visible: boolean
  banner: BannerDetail | null
}>()

const emit = defineEmits<{ close: [] }>()

// 遮罩点击关闭：只有「按下 + 松开都在遮罩上」才关，拖选文字出界松手不误关
const { onMaskPointerDown, onMaskClick } = useMaskClose(() => emit('close'))

const sourceFilter = ref<'all' | 'limited' | 'standard'>('all')
const rarityFilter = ref<'all' | 'S' | 'A'>('all')
const elementFilter = ref('all')
const keyword = ref('')

function resetFilters() {
  sourceFilter.value = 'all'
  rarityFilter.value = 'all'
  elementFilter.value = 'all'
  keyword.value = ''
}

watch(
  () => props.banner?.heading,
  () => resetFilters(),
)

const elements = computed(() => {
  const seen = new Set<string>()
  for (const item of props.banner?.roster ?? []) {
    if (item.element) seen.add(item.element)
  }
  return [...seen]
})

const filteredRoster = computed(() => {
  const roster = props.banner?.roster ?? []
  const text = keyword.value.trim()
  return roster.filter((item) => {
    if (sourceFilter.value !== 'all' && item.source !== sourceFilter.value) return false
    if (rarityFilter.value !== 'all' && item.rarity !== rarityFilter.value) return false
    if (elementFilter.value !== 'all' && item.element !== elementFilter.value) return false
    if (text && !item.name.includes(text)) return false
    return true
  })
})

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && props.visible) emit('close')
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Transition name="banner-detail">
    <div
      v-if="visible && banner"
      class="banner-detail"
      role="presentation"
      @pointerdown="onMaskPointerDown"
      @click="onMaskClick"
    >
      <div class="banner-detail__card" role="dialog" aria-modal="true" :aria-label="banner.heading">
        <button type="button" class="banner-detail__close" aria-label="关闭" @click="emit('close')">
          ×
        </button>
        <header class="banner-detail__head">
          <h2>
            {{ banner.heading }}
            <span v-if="banner.live" class="banner-detail__live">进行中</span>
          </h2>
          <p>{{ banner.range }}（{{ banner.duration }}）</p>
        </header>

        <section class="banner-detail__ups">
          <h3>本期 UP</h3>
          <ul>
            <li v-for="agent in banner.agents" :key="agent.name" class="banner-detail__ups-item">
              <img
                v-if="agent.image"
                class="banner-detail__avatar"
                :src="agent.image"
                :alt="agent.name"
              />
              <span v-else class="banner-detail__avatar banner-detail__avatar--empty" />
              <span class="banner-detail__name">{{ agent.name }}</span>
              <span class="banner-detail__tag">{{ agent.label }}</span>
            </li>
          </ul>
        </section>

        <section v-if="banner.roster.length" class="banner-detail__roster">
          <h3>
            已登场角色 · 共 {{ banner.roster.length }} 名
            <span v-if="filteredRoster.length !== banner.roster.length" class="banner-detail__filtered">
              （筛选出 {{ filteredRoster.length }}）
            </span>
          </h3>

          <div class="banner-detail__filters">
            <div class="banner-detail__filter-group" role="group" aria-label="获取方式">
              <button
                v-for="option in [
                  { value: 'all', label: '全部' },
                  { value: 'limited', label: '限定' },
                  { value: 'standard', label: '常驻' },
                ]"
                :key="option.value"
                type="button"
                class="banner-detail__chip"
                :class="{ 'is-active': sourceFilter === option.value }"
                @click="sourceFilter = option.value as typeof sourceFilter"
              >
                {{ option.label }}
              </button>
            </div>
            <div class="banner-detail__filter-group" role="group" aria-label="稀有度">
              <button
                v-for="option in [
                  { value: 'all', label: '全部' },
                  { value: 'S', label: 'S 级' },
                  { value: 'A', label: 'A 级' },
                ]"
                :key="option.value"
                type="button"
                class="banner-detail__chip"
                :class="{ 'is-active': rarityFilter === option.value }"
                @click="rarityFilter = option.value as typeof rarityFilter"
              >
                {{ option.label }}
              </button>
            </div>
            <input v-model="keyword" class="banner-detail__search" type="search" placeholder="搜索角色" />
          </div>

          <div class="banner-detail__filters" role="group" aria-label="属性">
            <button
              type="button"
              class="banner-detail__chip"
              :class="{ 'is-active': elementFilter === 'all' }"
              @click="elementFilter = 'all'"
            >
              全部属性
            </button>
            <button
              v-for="element in elements"
              :key="element"
              type="button"
              class="banner-detail__chip"
              :class="{ 'is-active': elementFilter === element }"
              @click="elementFilter = element"
            >
              {{ element }}
            </button>
          </div>

          <ul v-if="filteredRoster.length" class="banner-detail__grid">
            <li
              v-for="item in filteredRoster"
              :key="`${item.source}-${item.name}`"
              class="banner-detail__grid-item"
              :class="`is-${item.rarity ?? 'S'}`"
              :title="`${item.name}${item.element ? ` · ${item.element}` : ''}${item.role ? ` · ${item.role}` : ''}${item.source === 'standard' ? ' · 常驻' : ' · 限定'} · ${item.debut}`"
            >
              <img v-if="item.image" :src="item.image" :alt="item.name" />
              <span v-else class="banner-detail__grid-empty" />
              <span class="banner-detail__grid-name">{{ item.name }}</span>
            </li>
          </ul>
          <p v-else class="banner-detail__empty">没有符合条件的角色</p>
        </section>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.banner-detail {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1.25rem;
  background: rgb(0 0 0 / 55%);
}

.banner-detail__card {
  position: relative;
  width: min(860px, 96vw);
  max-height: 88vh;
  overflow-y: auto;
  padding: 1.1rem 1.25rem 1.25rem;
  border: 1px solid var(--color-border-hover);
  border-radius: 12px;
  background: var(--color-background-soft);
  box-shadow: 0 18px 48px rgb(0 0 0 / 45%);
}

.banner-detail__close {
  position: absolute;
  top: 0.5rem;
  right: 0.7rem;
  border: none;
  background: transparent;
  color: var(--color-text);
  font-size: 1.2rem;
  line-height: 1;
  cursor: pointer;
}

.banner-detail__head h2 {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 0.45rem;
  font-size: 1.05rem;
  color: var(--color-heading);
}

.banner-detail__head p {
  margin: 0.3rem 0 0;
  font-size: 0.82rem;
  color: var(--color-text);
  opacity: 0.85;
}

.banner-detail__live {
  padding: 0 0.35rem;
  border-radius: 4px;
  background: #e8b53c;
  color: #1c1a14;
  font-size: 0.72rem;
  font-weight: 700;
}

.banner-detail__ups {
  margin-top: 0.9rem;
}

.banner-detail__ups h3,
.banner-detail__roster h3 {
  margin: 0 0 0.5rem;
  font-size: 0.82rem;
  font-weight: 700;
  color: var(--color-text);
}

.banner-detail__ups ul {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 0.5rem;
}

.banner-detail__ups-item {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.35rem 0.45rem;
  border: 1px solid var(--color-border);
  border-radius: 8px;
}

.banner-detail__avatar {
  width: 36px;
  height: 36px;
  border-radius: 8px;
  object-fit: cover;
  flex-shrink: 0;
}

.banner-detail__avatar--empty {
  background: var(--color-background-mute);
}

.banner-detail__name {
  flex: 1;
  color: var(--color-heading);
  font-size: 0.9rem;
}

.banner-detail__tag {
  color: #e8b53c;
  font-size: 0.78rem;
}

.banner-detail__roster {
  margin-top: 1rem;
  border-top: 1px solid var(--color-border);
  padding-top: 0.8rem;
}

.banner-detail__filtered {
  font-weight: 400;
  color: var(--color-text);
  opacity: 0.75;
}

.banner-detail__filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
  margin-bottom: 0.5rem;
}

.banner-detail__filter-group {
  display: flex;
  gap: 0.2rem;
  padding-right: 0.45rem;
  margin-right: 0.15rem;
  border-right: 1px solid var(--color-border);
}

.banner-detail__chip {
  padding: 0.15rem 0.5rem;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  background: transparent;
  color: var(--color-text);
  font-size: 0.76rem;
  cursor: pointer;
}

.banner-detail__chip.is-active {
  border-color: #e8b53c;
  background: color-mix(in srgb, #e8b53c 22%, transparent);
  color: var(--color-heading);
}

.banner-detail__search {
  margin-left: auto;
  min-width: 120px;
  padding: 0.18rem 0.5rem;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: transparent;
  color: var(--color-heading);
  font-size: 0.78rem;
}

.banner-detail__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(76px, 1fr));
  gap: 0.45rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.banner-detail__grid-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.2rem;
  padding: 0.3rem 0.2rem;
  border: 1px solid var(--color-border);
  border-radius: 8px;
}

.banner-detail__grid-item.is-S {
  border-color: color-mix(in srgb, #e8b53c 55%, transparent);
}

.banner-detail__grid-item img,
.banner-detail__grid-empty {
  width: 44px;
  height: 44px;
  border-radius: 8px;
  object-fit: cover;
  display: block;
}

.banner-detail__grid-empty {
  background: var(--color-background-mute);
}

.banner-detail__grid-name {
  font-size: 0.72rem;
  color: var(--color-heading);
  text-align: center;
  line-height: 1.2;
}

.banner-detail__empty {
  margin: 0.6rem 0 0;
  font-size: 0.8rem;
  color: var(--color-text);
  opacity: 0.7;
}

.banner-detail-enter-active,
.banner-detail-leave-active {
  transition: opacity 0.16s ease;
}

.banner-detail-enter-from,
.banner-detail-leave-to {
  opacity: 0;
}
</style>
