<script setup lang="ts">
import { computed } from 'vue'
import { newLocalId } from '@/utils/resolvedHit'
import { AGENT_ELEMENTS } from '@/constants/agentElements'
import { AFFIX_COUNT_FIELDS } from '@/utils/affixPanelCalc'
import { commonDiscStat, discChoiceStyle, type DiscSetItem } from '@/components/calculator/discDisplay'
import {
  discOptions,
  discMainValue,
  rankLevels,
  type DiscBuild,
  type DriveDiscPiece,
} from '@/utils/driveDiscBuild'

const props = defineProps<{
  arcade?: boolean
  single?: boolean
  position?: number
  sets: DiscSetItem[]
  profession?: string
  four: string
  two: string
  elemental: boolean
}>()
const draft = defineModel<DiscBuild>({ required: true })
const visiblePieces = computed(() => props.position
  ? draft.value.pieces.filter(p => p.slot === props.position)
  : draft.value.pieces)

function detach(piece:DriveDiscPiece) {
  piece.id=newLocalId('disc')
  delete piece.inventory
}
function replace(slot: number, add: boolean) {
  const pieces = draft.value.pieces.filter((p) => p.slot !== slot)
  if (add)
    pieces.push({
      id: newLocalId('disc'),
      slot,
      setId: '',
      rank: 'S',
      level: 15,
      main: discOptions(slot, 'S')[0]!.id,
      subs: [],
    })
  draft.value = { ...draft.value, pieces: pieces.sort((a, b) => a.slot - b.slot) }
}
function changeRank(p: DriveDiscPiece) {
  p.level = rankLevels[p.rank]
  resetMain(p)
}
function resetMain(p: DriveDiscPiece) {
  delete p.mainValue
  if (p.main !== 'dmgBonus') delete p.element
}
function addSub(p: DriveDiscPiece) {
  const stat = AFFIX_COUNT_FIELDS.find((f) => !p.subs.some((s) => s.key === f.key) && f.key !== p.main)
  if (stat) p.subs.push({ key: stat.key, upgrades: 0 })
}
</script>

<template>
  <section class="disc-editor panel-block" :class="{ 'disc-editor-position': position }">
    <div v-if="!single && !position" class="line disc-modes">
      <strong>驱动盘</strong>
      <div class="disc-mode-switch" role="group" aria-label="驱动盘录入方式">
        <button type="button" :aria-pressed="!draft.individual" @click="draft.individual = false">
          汇总词条
        </button>
        <button type="button" :aria-pressed="draft.individual" @click="draft.individual = true">
          逐盘录入
        </button>
      </div>
      <slot v-if="draft.individual" name="actions" />
    </div>
    <template v-if="!draft.individual">
      <p>在驱动盘页选套装。无四件套时可再选两组两件套。</p>
      <div class="line">
        <template v-if="four === 'none'">
          <label v-for="i in [0, 1]" :key="i" class="extra-pair-field"
            >追加两件套 {{ i + 1 }}
            <select v-model="draft.extraPairs[i]" :aria-label="'追加两件套' + (i + 1)"
              :style="arcade ? discChoiceStyle(sets.find(d => d.id === draft.extraPairs[i])) : undefined">
              <option :value="undefined">无</option>
              <option
                v-for="item in sets.filter((d) => d.id !== 'none')"
                :key="item.id"
                :value="item.id"
                :style="arcade ? discChoiceStyle(item) : undefined"
                :disabled="item.id === two || item.id === draft.extraPairs[1 - i]"
              >
                {{ item.name }}
              </option>
            </select>
          </label>
        </template>
        <label v-if="elemental"
          >5 号位增伤
          <select v-model="draft.element">
            <option :value="undefined">通用</option>
            <option v-for="el in AGENT_ELEMENTS" :key="el">{{ el }}</option>
          </select>
        </label>
      </div>
    </template>
    <slot v-else-if="arcade && !single && !position" name="overview" />
    <template v-else>
      <p v-if="!single && !position">
        空位不计属性。副属性填强化次数，初始为
        0。未满级请照盘面填写主属性，百分比填百分数。换盘会清空该位置的草稿，{{ arcade ? '点「取消」' : '取消导入' }}可放弃本次改动。
      </p>
      <div v-if="!single && !position" class="line">
        <button
          v-for="slot in 6"
          :key="slot"
          type="button"
          :disabled="draft.pieces.some((p) => p.slot === slot)"
          @click="replace(slot, true)"
        >
          {{ draft.pieces.some((p) => p.slot === slot) ? '已装' : '＋' }} {{ slot }} 号
        </button>
      </div>
      <slot name="inventory" />
      <div v-if="position && !visiblePieces.length" class="empty-position">
        <strong>{{ position }} 号位未装备</strong>
        <span>从仓库选择一张盘，或手动填写盘面属性。</span>
        <button type="button" class="ghost" @click="replace(position, true)">手动录入</button>
      </div>
      <article v-for="p in visiblePieces" :key="p.id">
        <div v-if="position" class="line piece-heading">
          <strong>{{ p.slot }} 号位 · {{ p.inventory ? '仓库快照' : '临时盘' }}</strong>
          <button v-if="p.inventory" type="button" @click="detach(p)">转为临时盘</button>
          <button v-else type="button" @click="replace(p.slot, true)">重新录入</button>
          <button type="button" class="unequip" @click="replace(p.slot, false)">卸下</button>
        </div>
        <div v-else-if="p.inventory" class="line">
          <strong>仓库快照</strong>
          <button type="button" @click="detach(p)">转为临时盘</button>
          <button type="button" @click="replace(p.slot, false)">卸下</button>
        </div>
        <fieldset :disabled="p.inventory" style="border:0;padding:0;margin:0;min-width:0;display:grid;gap:10px">
        <div class="line piece-basics">
          <span v-if="position">套装</span>
          <strong v-else>{{ p.slot }} 号位</strong>
          <select v-model="p.setId" aria-label="套装" :style="arcade ? discChoiceStyle(sets.find(d => d.id === p.setId)) : undefined">
            <option value="">选择套装</option>
            <option v-for="set in sets.filter((d) => d.id !== 'none')" :key="set.id" :value="set.id"
              :style="arcade ? discChoiceStyle(set) : undefined">
              {{ set.name }}
            </option>
          </select>
          <span v-if="position">品质</span>
          <select
            v-model="p.rank"
            aria-label="品质"
            @change="changeRank(p)"
          >
            <option v-for="(_, r) in rankLevels" :key="r">{{ r }}</option>
          </select>
          <label
            >等级
            <input
              v-model.number="p.level"
              type="number"
              min="0"
              :max="rankLevels[p.rank]"
              @input="resetMain(p)"
          /></label>
          <button v-if="!single && !position && !p.inventory" type="button" @click="replace(p.slot, true)">换盘</button>
          <button v-if="!single && !position && !p.inventory" type="button" @click="replace(p.slot, false)">卸下</button>
        </div>
        <div class="line piece-main">
          <label
            >主属性
            <select v-model="p.main" :disabled="p.slot <= 3" @change="resetMain(p)">
              <option v-for="o in discOptions(p.slot, p.rank)" :key="o.id" :value="o.id">
                {{ o.label }}
              </option>
            </select>
          </label>
          <select v-if="p.main === 'dmgBonus'" v-model="p.element" aria-label="增伤元素">
            <option :value="undefined" disabled>选择元素</option>
            <option v-for="el in AGENT_ELEMENTS" :key="el">{{ el }}</option>
          </select>
          <strong v-if="p.level === rankLevels[p.rank]">{{ discMainValue(p) }}</strong>
          <input
            v-else
            v-model.number="p.mainValue"
            aria-label="当前主属性"
            type="number"
            min="0"
            step="any"
          />
          <span v-if="p.slot > 3 && p.main !== 'mastery'">%</span>
          <button v-if="!position || (!p.inventory && p.subs.length < 4)" type="button" :disabled="p.subs.length >= 4" @click="addSub(p)">＋ 副属性</button>
        </div>
        <div class="line piece-subs">
          <div v-for="(s, i) in p.subs" :key="i" class="sub" :class="{ 'common-stat': arcade && commonDiscStat(profession, s.key) }">
            <select v-model="s.key" aria-label="副属性">
              <option v-for="field in AFFIX_COUNT_FIELDS" :key="field.key" :value="field.key">
                {{ field.label }}
              </option>
            </select>
            +
            <input
              v-model.number="s.upgrades"
              aria-label="强化次数"
              type="number"
              min="0"
              :max="Math.floor(p.level / 3)"
            />
            <button v-if="!position || !p.inventory" type="button" aria-label="删除副属性" @click="p.subs.splice(i, 1)">×</button>
          </div>
        </div>
        </fieldset>
      </article>
    </template>
    <p v-if="!single && !arcade">确定导入只保存当前方式。关闭后另一种方式的草稿会清空。</p>
  </section>
</template>

<style scoped>
.disc-mode-switch { display: contents }
.disc-editor {
  display: grid;
  gap: 12px;
  font-size: 14px;
  min-width: 0;
}
p {
  margin: 0;
  opacity: 0.8;
}
.line,
.sub,
label {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
article {
  display: grid;
  gap: 10px;
  padding: 12px;
  border: 1px solid color-mix(in srgb, currentColor 18%, transparent);
  border-radius: 10px;
}
button,
input,
select {
  color: inherit;
  font: inherit;
  border: 1px solid color-mix(in srgb, currentColor 22%, transparent);
  background: transparent;
  border-radius: 7px;
  padding: 6px 9px;
  max-width: 100%;
}
input {
  width: 5.4em;
}
.sub input {
  width: 3.8em;
}
button,
select {
  cursor: pointer;
}
button[aria-pressed='true'] {
  background: #26bf8d24;
  border-color: #26bf8d;
  font-weight: 700;
}
:disabled {
  opacity: 0.6;
  cursor: default;
}
option {
  color: CanvasText;
  background: Canvas;
}
</style>
