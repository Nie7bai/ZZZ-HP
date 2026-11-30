<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'

export interface BannerDetailAgent {
  name: string
  label: string
  image?: string
}

export interface BannerDetailRosterItem {
  name: string
  image?: string
}

export interface BannerDetail {
  heading: string
  range: string
  duration: string
  live: boolean
  /** 本期 UP */
  agents: BannerDetailAgent[]
  /** 截至本期已登场的限定 S 级（含本期） */
  roster: BannerDetailRosterItem[]
}

const props = defineProps<{
  visible: boolean
  banner: BannerDetail | null
}>()

const emit = defineEmits<{ close: [] }>()

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && props.visible) emit('close')
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Transition name="banner-detail">
    <div v-if="visible && banner" class="banner-detail" @click.self="emit('close')">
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
        <ul class="banner-detail__agents">
          <li v-for="agent in banner.agents" :key="agent.name" class="banner-detail__agent">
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
        <section v-if="banner.roster.length" class="banner-detail__roster">
          <h3>截至本期已登场限定 S 级 · {{ banner.roster.length }}</h3>
          <ul>
            <li v-for="item in banner.roster" :key="item.name" :title="item.name">
              <img v-if="item.image" :src="item.image" :alt="item.name" />
              <span v-else class="banner-detail__roster-empty" />
            </li>
          </ul>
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
  padding: 1.5rem;
  background: rgb(0 0 0 / 55%);
}

.banner-detail__card {
  position: relative;
  width: min(420px, 100%);
  max-height: 80vh;
  overflow-y: auto;
  padding: 1rem 1.1rem 1.15rem;
  border: 1px solid var(--color-border-hover);
  border-radius: 12px;
  background: var(--color-background-soft);
  box-shadow: 0 18px 48px rgb(0 0 0 / 45%);
}

.banner-detail__close {
  position: absolute;
  top: 0.5rem;
  right: 0.6rem;
  border: none;
  background: transparent;
  color: var(--color-text);
  font-size: 1.15rem;
  line-height: 1;
  cursor: pointer;
}

.banner-detail__head h2 {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 0.45rem;
  font-size: 1rem;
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

.banner-detail__agents {
  margin: 0.85rem 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.banner-detail__agent {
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

.banner-detail__roster {
  margin-top: 0.9rem;
  border-top: 1px solid var(--color-border);
  padding-top: 0.7rem;
}

.banner-detail__roster h3 {
  margin: 0 0 0.5rem;
  font-size: 0.8rem;
  font-weight: 700;
  color: var(--color-text);
}

.banner-detail__roster ul {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.banner-detail__roster img,
.banner-detail__roster-empty {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  object-fit: cover;
  display: block;
}

.banner-detail__roster-empty {
  background: var(--color-background-mute);
}

.banner-detail__tag {
  color: #e8b53c;
  font-size: 0.78rem;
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
