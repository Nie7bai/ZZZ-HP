<script setup lang="ts">
import { computed } from 'vue'
import SkillIntrinsicMultipliersFields from '@/components/calculator/SkillIntrinsicMultipliersFields.vue'
import type {
  SkillDamageType,
  SkillIntrinsicMultipliers,
  SkillMultiplierMode,
  SkillTypeId,
} from '@/types/calculator'
import { DAMAGE_EVENT_KIND_OPTIONS } from '@/utils/damageEvent'
import { skillNeedsDualAgents } from '@/utils/resolvedHit'
import { unsetSkillMult } from '@/utils/skillIntrinsicMultipliers'
import { SKILL_MULTIPLIER_MODE_LABELS, skillEventMultiplierSource } from '@/utils/skillMultiplierDisplay'
import { SKILL_TYPE_OPTIONS } from '@/utils/skillTypes'

const draft = defineModel<{
  name: string
  damageType: SkillDamageType
  skillTypes: SkillTypeId[]
  intrinsicMultipliers?: SkillIntrinsicMultipliers
  baseMult: number
  multiplierMode?: SkillMultiplierMode
  multiplierCorrectionPercent: number | ''
  isPolarDisorder: boolean
  settlementMult: number
  note: string
}>({ required: true })

const props = withDefaults(
  defineProps<{
    readonly?: boolean
    /** 定义只读时仍可改备注（本机覆盖管理端） */
    noteEditable?: boolean
    /**
     * 已结算的最终倍率区展示（如异放倍率区 0.7120）。
     * 选完异常强度提供者后由外部传入，优先于「等待选择」提示。
     */
    resolvedMultDisplay?: string | null
    /** 管理端白底弹窗用 light；计算页默认 dark */
    appearance?: 'dark' | 'light'
  }>(),
  {
    appearance: 'dark',
    noteEditable: false,
  },
)

const noteFieldReadonly = computed(() => Boolean(props.readonly) && !props.noteEditable)

const damageTypeLabel = computed(
  () =>
    DAMAGE_EVENT_KIND_OPTIONS.find((item) => item.id === draft.value.damageType)?.label ??
    draft.value.damageType,
)

function onDamageTypeUserChange(event: Event) {
  if (props.readonly) return
  const next = (event.target as HTMLSelectElement).value as SkillDamageType
  draft.value.damageType = next
  if (skillNeedsDualAgents(next)) draft.value.skillTypes = []
  draft.value.baseMult = 0
  draft.value.multiplierMode = 'event'
  if (next !== 'disorder') draft.value.isPolarDisorder = false
  draft.value.settlementMult = 0
}

const multiplierMode = computed(() =>
  draft.value.multiplierMode ?? (unsetSkillMult(draft.value.baseMult) ? 'event' : 'fixed'),
)
const multiplierModeLabel = computed(() => SKILL_MULTIPLIER_MODE_LABELS[multiplierMode.value])

const multiplierSource = computed(() => skillEventMultiplierSource(draft.value.damageType))

function onMultiplierModeChange(event: Event) {
  const next = (event.target as HTMLSelectElement).value
  if (next !== 'fixed' && next !== 'event') return
  draft.value.multiplierMode = next
  if (next === 'event') draft.value.baseMult = 0
}

function restoreEventModeIfEmpty() {
  if (unsetSkillMult(draft.value.baseMult)) draft.value.multiplierMode = 'event'
}

const baseMultInput = computed({
  get: () => unsetSkillMult(draft.value.baseMult) ? '' : draft.value.baseMult,
  set: (value: string | number) => {
    if (value === '' || value == null) {
      draft.value.baseMult = 0
      return
    }
    const next = Number(value)
    draft.value.baseMult = Number.isFinite(next) ? next : 0
  },
})

const settlementMultInput = computed({
  get: () => (unsetSkillMult(draft.value.settlementMult) ? '' : draft.value.settlementMult),
  set: (value: string | number) => {
    if (value === '' || value == null) {
      draft.value.settlementMult = 0
      return
    }
    const next = Number(value)
    draft.value.settlementMult = Number.isFinite(next) ? next : 0
  },
})


const readonlySettlementDisplay = computed(() => {
  const value = draft.value.settlementMult
  if (!unsetSkillMult(value)) return String(value)
  return draft.value.intrinsicMultipliers?.settlementDmgMult ?? ''
})

const multFieldLabel = computed(() => {
  const type = draft.value.damageType
  if (type === 'disorder' || type === 'turbulence') return '最终倍率%'
  return '倍率%'
})

function toggleSkillType(id: SkillTypeId) {
  if (props.readonly) return
  const index = draft.value.skillTypes.indexOf(id)
  if (index >= 0) draft.value.skillTypes.splice(index, 1)
  else draft.value.skillTypes.push(id)
}
</script>

<template>
  <div
    class="custom-form"
    :class="{ 'is-readonly': readonly, 'is-light': appearance === 'light' }"
  >
    <label>
      <span>名称</span>
      <input v-if="readonly" :value="draft.name" type="text" readonly tabindex="-1" />
      <input v-else v-model="draft.name" placeholder="显示名称" />
    </label>
    <label>
      <span>伤害类型</span>
      <input v-if="readonly" :value="damageTypeLabel" type="text" readonly tabindex="-1" />
      <select v-else :value="draft.damageType" @change="onDamageTypeUserChange">
        <option v-for="opt in DAMAGE_EVENT_KIND_OPTIONS" :key="opt.id" :value="opt.id">
          {{ opt.label }}
        </option>
      </select>
    </label>
    <div v-if="!skillNeedsDualAgents(draft.damageType)" class="type-checks">
      <span>招式类型（可多选，可空）</span>
      <div v-if="readonly" class="chip-row">
        <span v-if="!draft.skillTypes.length" class="empty-hint">无</span>
        <span
          v-for="item in SKILL_TYPE_OPTIONS.filter((opt) => draft.skillTypes.includes(opt.id))"
          :key="item.id"
          class="chip active"
        >
          {{ item.label }}
        </span>
      </div>
      <div v-else class="chip-row">
        <button
          v-for="opt in SKILL_TYPE_OPTIONS"
          :key="opt.id"
          type="button"
          class="chip"
          :class="{ active: draft.skillTypes.includes(opt.id) }"
          @click="toggleSkillType(opt.id)"
        >
          {{ opt.label }}
        </button>
      </div>
    </div>
    <label>
      <span>倍率模式</span>
      <output v-if="readonly || multiplierMode === 'growth'" class="multiplier-readout">{{ multiplierModeLabel }}</output>
      <select v-else :value="multiplierMode" @change="onMultiplierModeChange">
        <option value="event">{{ SKILL_MULTIPLIER_MODE_LABELS.event }}</option>
        <option value="fixed">{{ SKILL_MULTIPLIER_MODE_LABELS.fixed }}</option>
      </select>
    </label>
    <label v-if="!readonly && multiplierMode === 'fixed'">
      <span>{{ multFieldLabel }}</span>
      <input v-model="baseMultInput" type="number" step="any" placeholder="留空时按事件计算" @blur="restoreEventModeIfEmpty" />
    </label>
    <label v-else-if="multiplierMode !== 'event'">
      <span>定义倍率%</span>
      <output class="multiplier-readout">{{ draft.baseMult }}</output>
    </label>
    <p v-if="multiplierMode === 'event'" class="multiplier-source">{{ multiplierSource }}</p>
    <label v-if="resolvedMultDisplay">
      <span>实际倍率%</span>
      <output class="multiplier-readout">{{ resolvedMultDisplay }}</output>
    </label>
    <label>
      <span>倍率修正%</span>
      <output v-if="readonly" class="multiplier-readout">{{ draft.multiplierCorrectionPercent }}</output>
      <input v-else v-model.number="draft.multiplierCorrectionPercent" type="number" step="any" placeholder="100" />
    </label>
    <label v-if="draft.damageType === 'disorder'" class="polar-disorder-field">
      <input v-if="!readonly" v-model="draft.isPolarDisorder" type="checkbox" />
      <span>{{ readonly ? (draft.isPolarDisorder ? '极性紊乱' : '普通紊乱') : '极性紊乱' }}</span>
    </label>
    <label v-if="draft.damageType === 'direct'">
      <span>决算倍率%</span>
      <input
        v-if="readonly"
        :value="readonlySettlementDisplay"
        type="text"
        readonly
        tabindex="-1"
      />
      <input
        v-else
        v-model="settlementMultInput"
        type="number"
        step="any"
        placeholder="可不填"
      />
    </label>
    <SkillIntrinsicMultipliersFields v-model="draft.intrinsicMultipliers" :readonly="readonly" />
    <label>
      <span>备注</span>
      <input
        v-if="noteFieldReadonly"
        :value="draft.note?.trim() || '—'"
        type="text"
        readonly
        tabindex="-1"
      />
      <input
        v-else
        v-model="draft.note"
        type="text"
        maxlength="80"
        :placeholder="
          noteEditable && readonly
            ? '本机可改；未改时用管理端备注'
            : '可选'
        "
      />
    </label>
  </div>
</template>

<style scoped>
.multiplier-readout {
  display: block;
  padding: 0.3rem 0.45rem;
  color: var(--color-text);
  border: 1px solid var(--color-border);
  border-radius: 6px;
  line-height: 1.35;
}
.multiplier-source {
  margin: 0;
  color: var(--color-text-muted, var(--color-text));
  font-size: 0.8rem;
}
.custom-form label.polar-disorder-field {
  display: flex;
  align-items: center;
  gap: 0.35rem;
}
.custom-form .polar-disorder-field input {
  width: auto;
}
.custom-form {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}
.custom-form.is-readonly {
  opacity: 0.92;
}
.custom-form label,
.type-checks {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  font-size: 0.76rem;
  color: #9aa3b0;
}
.custom-form input,
.custom-form select {
  border: 1px solid #2d323a;
  border-radius: 8px;
  background: #0f1217;
  color: #e8edf5;
  padding: 0.3rem 0.45rem;
}
.custom-form input[readonly] {
  cursor: default;
}
.is-readonly .chip {
  cursor: default;
}
.chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.chip {
  border: 1px solid #343a44;
  border-radius: 999px;
  background: #12161d;
  color: #d5dae4;
  padding: 0.22rem 0.6rem;
  font-size: 0.74rem;
  cursor: pointer;
}
.chip.active {
  border-color: #c9a55c;
  background: rgba(201, 165, 92, 0.14);
  color: #f0d7a2;
}
.empty-hint {
  margin: 0;
  color: #9aa3b0;
  font-size: 0.78rem;
}
:global([data-theme='light']) .custom-form label,
:global([data-theme='light']) .type-checks,
:global([data-theme='light']) .empty-hint {
  color: #5a6575;
}
:global([data-theme='light']) .custom-form input,
:global([data-theme='light']) .custom-form select {
  border-color: #d7dde6;
  background: #fff;
  color: #2b3038;
}
:global([data-theme='light']) .chip {
  border-color: #cfd6e0;
  background: #fff;
  color: #3a4250;
}
:global([data-theme='light']) .chip.active {
  border-color: #b8923f;
  background: #fff8ea;
  color: #2b3038;
}
/* 管理端白底弹窗：不依赖 data-theme */
.custom-form.is-light label,
.custom-form.is-light .type-checks,
.custom-form.is-light .empty-hint {
  color: #5a6575;
}
.custom-form.is-light input,
.custom-form.is-light select {
  border-color: #d7dde6;
  background: #fff;
  color: #2b3038;
}
.custom-form.is-light .chip {
  border-color: #cfd6e0;
  background: #fff;
  color: #3a4250;
}
.custom-form.is-light .chip.active {
  border-color: #b8923f;
  background: #fff8ea;
  color: #2b3038;
}
</style>
