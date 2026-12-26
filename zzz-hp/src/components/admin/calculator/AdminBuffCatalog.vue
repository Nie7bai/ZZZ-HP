<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { BuffEffectBlock } from '@/types/calculator'
import { BUFF_APPLY_TARGET_LABELS } from '@/types/calculator'
import { attributeName } from '@/utils/attributeCategories'
import { buffStatLabelOf, buffStatUnitOf } from '@/utils/buffStatZones'
import { convertSummaryLabel } from '@/utils/buffEffect'
import { mergeRows as checkMerge, type EffectRow } from '@/utils/buffEffectRows'
import { formatCalcDecimal } from '@/utils/calcNumberFormat'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'
import BuffNoteParagraphs from '@/components/calculator/BuffNoteParagraphs.vue'
import AdminWorkDialog from './AdminWorkDialog.vue'

type Catalog = { block: BuffEffectBlock; rows: EffectRow[]; modified?: boolean }[]
const props = defineProps<{
  catalog: Catalog
  block: BuffEffectBlock | null
  row?: EffectRow
  sections?: { label: string; active: boolean; removed: number; catalog: Catalog }[]
  staging?: boolean
  stateText: string
  state: string
  hint?: string
  mergeRows: (block: BuffEffectBlock, keys: string[]) => string
}>()
const emit = defineEmits<{
  choose: [block: BuffEffectBlock, row: EffectRow]
  'focus-block': [block: BuffEffectBlock]
  'switch-section': [index: number]
  'add-block': []
  'edit-block': [block: BuffEffectBlock, fields: { name: string; note: string }]
  'remove-block': [block: BuffEffectBlock]
  'add-effect': [block: BuffEffectBlock]
  'remove-row': [block: BuffEffectBlock, row: EffectRow]
}>()

const directory = ref<HTMLElement>()
const sheet = ref<HTMLElement>()
const note = ref<HTMLElement>()
const collapsed = ref(new Set<string>())
const dialog = ref<'edit' | 'merge' | 'remove-block' | 'remove-row' | 'notes' | null>(null)
const draft = ref({ name: '', note: '' })
const selected = ref<string[]>([])
const error = ref('')
const rows = computed(() => props.catalog.find(group => group.block.id === props.block?.id)?.rows ?? [])
const index = computed(() => rows.value.findIndex(row => row.key === props.row?.key))
const sectionLabel = computed(() => props.sections?.find(section => section.active)?.label)
const total = computed(() => groups.value.reduce((sum, group) =>
  sum + group.entries.reduce((n, entry) => n + entry.items.length, 0), 0))
const recorded = computed(() => props.catalog.filter(group => group.rows.length).length)
const effectCount = computed(() => props.catalog.reduce((n, group) => n + group.block.effects.length, 0))

function blockTitle(block: BuffEffectBlock, section?: string) {
  const full = block.name.trim() || '未命名块'
  if (section) {
    const isDefault = full.replaceAll(' ', '') === section.replaceAll(' ', '')
    return isDefault ? { name: section, category: undefined } : { name: full, category: section }
  }
  const match = /^([^：:]{1,9})[：:]\s*(.+)$/.exec(full)
  return { category: match?.[1], name: match?.[2] || full }
}
const title = computed(() => props.block && blockTitle(props.block, sectionLabel.value))

function describe(row: EffectRow) {
  const first = row.effects[0]!
  const stat = attributeName(row.zone ?? { id: 'gain:' + first.stat, label: buffStatLabelOf(first.stat) })
  const type = first.kind === 'stacked' ? '叠层' : first.kind === 'convert' ? '转模' : '固定'
  const unit = buffStatUnitOf(first.stat)
  const suffix = unit === 'percent' ? '%' : unit === 'factor' ? '×' : first.stat === 'anomalyDuration' ? '秒' : ''
  const fixed = first.value ?? 0
  const amount = first.kind === 'convert' ? formatCalcDecimal(first.convert?.ratioPercent ?? 0) + '%'
    : first.kind === 'stacked' ? formatCalcDecimal(first.valuePerStack ?? 0) + suffix + ' × ' + (first.maxStacks ?? 1)
    : (fixed > 0 && unit !== 'factor' ? '+' : '') + formatCalcDecimal(fixed) + suffix
  const situation = first.applySituation === 'stagger' ? ' · 失衡期' : first.applySituation === 'non_stagger' ? ' · 非失衡期' : ''
  const meta = type + ' · ' + BUFF_APPLY_TARGET_LABELS[first.applyTarget ?? 'self'] + situation
  const detail = first.kind === 'convert' ? convertSummaryLabel(first.convert) : amount
  return { stat, type, amount, meta, detail: [stat, meta, detail].join(' · ') }
}
const current = computed(() => props.row && describe(props.row))
const groups = computed(() => {
  const sections = props.sections ?? [{ label: '', active: true, removed: 0, catalog: props.catalog }]
  return sections.map(({ catalog, ...section }) => ({
    ...section,
    entries: catalog.map(({ block, rows, modified }) => ({
      key: section.label + '/' + block.id,
      block, modified, ...blockTitle(block, section.label),
      items: rows.map(row => ({ row, ...describe(row) })),
      warn: rows.some(row => row.issues.length > 0),
    })),
  }))
})

// 只提示原文中与当前行精确且唯一匹配的百分数，避免把同值、上限或层数当成依据。
const excerpt = computed(() => {
  const text = props.block?.note || ''
  const amount = current.value?.amount.replace(/^\+/, '')
  if (!amount?.endsWith('%') || amount === '0%' || !current.value) return { text }
  if (rows.value.filter(row => describe(row).amount.replace(/^\+/, '') === amount).length !== 1) return { text }
  const matches = [...text.matchAll(/[+-]?\d+(?:\.\d+)?%/g)].filter(m => m[0].replace(/^\+/, '') === amount)
  const match = matches[0]
  if (matches.length !== 1 || !match) return { text }
  const before = text.slice(0, match.index)
  const after = text.slice(match.index + match[0].length)
  const stat = current.value.stat.replace(/%$/, '')
  if (!before.slice(-10).includes(stat) && !after.startsWith(stat)) return { text }
  return { text: before, mark: match[0], after }
})

function step(direction: number) {
  const row = rows.value[(index.value + direction + rows.value.length) % rows.value.length]
  if (props.block && row) emit('choose', props.block, row)
}
function closeDirectory() {
  directory.value?.hidePopover?.()
}
function choose(sectionIndex: number, block: BuffEffectBlock, row?: EffectRow) {
  const section = groups.value[sectionIndex]!
  collapsed.value.delete(section.label + '/' + block.id)
  if (!section.active) emit('switch-section', sectionIndex)
  if (row) emit('choose', block, row)
  else emit('focus-block', block)
  closeDirectory()
}
async function addBlock(sectionIndex?: number) {
  closeDirectory()
  if (sectionIndex != null && !groups.value[sectionIndex]?.active) {
    emit('switch-section', sectionIndex)
    // 待右侧绑定到目标分区后再创建，避免追加到原分区。
    await nextTick()
  }
  emit('add-block')
}
function toggle(id: string) {
  if (collapsed.value.has(id)) collapsed.value.delete(id)
  else collapsed.value.add(id)
}
function editBlock() {
  if (!props.block) return
  draft.value = { name: props.block.name, note: props.block.note ?? '' }
  dialog.value = 'edit'
}
function applyBlock() {
  if (!props.block) return
  emit('edit-block', props.block, draft.value)
  dialog.value = null
}
function startMerge() {
  selected.value = props.row && !props.row.groupId && props.row.effects.length === 1 ? [props.row.key] : []
  error.value = ''
  dialog.value = 'merge'
}
// 预选与实际合并共用校验。不生成真实分组 ID，不写入表单。
const mergeWarnings = computed(() => {
  const warnings = new Map<string, string>()
  if (dialog.value !== 'merge') return warnings
  const first = rows.value.find(item => selected.value.includes(item.key))
  for (const item of rows.value) {
    if (selected.value.includes(item.key)) continue
    if (item.groupId || item.effects.length !== 1) warnings.set(item.key, '请先拆开已合并的效果')
    else if (first) {
      const result = checkMerge([], [first, item], () => 'preview')
      if (!result.ok) warnings.set(item.key, result.error || '当前行不能合并')
    }
  }
  return warnings
})
function merge() {
  if (!props.block) return
  error.value = props.mergeRows(props.block, selected.value)
  if (!error.value) dialog.value = null
}
function remove() {
  if (!props.block) return
  if (dialog.value === 'remove-block') emit('remove-block', props.block)
  else if (props.row) emit('remove-row', props.block, props.row)
  dialog.value = null
}

// 只移动目录本身，避免 scrollIntoView 带动外层工作区。
function revealCurrent() {
  const area = directory.value?.querySelector<HTMLElement>('.buff-entries')
  const target = area?.querySelector<HTMLElement>('[aria-current=true]') ?? area?.querySelector<HTMLElement>('.is-current')
  if (!area || !target) return
  const rect = target.getBoundingClientRect()
  const box = area.getBoundingClientRect()
  if (rect.top < box.top) area.scrollTop += rect.top - box.top - 6
  else if (rect.bottom > box.bottom) area.scrollTop += rect.bottom - box.bottom + 6
}
const blockKey = computed(() => props.block && (sectionLabel.value || '') + '/' + props.block.id)
watch([blockKey, index], ([id], [oldId]) => {
  if (id) collapsed.value.delete(id)
  if (id !== oldId) {
    dialog.value = null
    if (note.value) note.value.scrollTop = 0
  }
  if (sheet.value) sheet.value.scrollTop = 0
  void nextTick(revealCurrent)
})
</script>

<template>
  <div class="buff-catalog">
    <button type="button" class="buff-open-index" @click="directory?.showPopover()">
      <ArcadeIcon name="list" :size="17" />效果目录 · {{ total }}
      <span>{{ stateText }}</span><ArcadeIcon name="down" :size="16" />
    </button>
    <nav ref="directory" class="buff-directory" popover="auto" aria-label="效果目录" @toggle="revealCurrent">
      <header class="buff-heading">
        <ArcadeIcon name="list" :size="19" /><h2>效果目录</h2>
        <b class="buff-count">{{ total }}</b>
        <button type="button" class="buff-close-index" aria-label="关闭目录" @click="closeDirectory"><ArcadeIcon name="x" /></button>
      </header>
      <div class="buff-entries">
        <template v-for="(group, sectionIndex) in groups" :key="group.label">
          <section v-for="entry in group.entries" :key="entry.key" :class="{ 'is-current': group.active && entry.block.id === block?.id }">
            <div class="buff-branch">
              <button type="button" :aria-label="(collapsed.has(entry.key) ? '展开' : '折叠') + entry.name"
                :aria-expanded="!collapsed.has(entry.key)" @click="toggle(entry.key)">
                <ArcadeIcon :name="collapsed.has(entry.key) ? 'go' : 'down'" :size="15" />
              </button>
              <button type="button" class="buff-group-title" :class="{ 'set-block': sections }"
                :title="entry.block.name + (entry.modified ? ' · 未保存' : '')" @click="choose(sectionIndex, entry.block)">
                <span v-if="entry.category" class="buff-category">{{ entry.category }}</span>
                <strong>{{ entry.name }}</strong>
                <i v-if="entry.modified" class="buff-section-dirty" role="img" aria-label="该效果块未保存" />
                <small v-if="entry.warn" class="buff-warning" title="组内不一致">!</small>
                <small v-if="collapsed.has(entry.key)">{{ entry.items.length }}</small>
              </button>
            </div>
            <div v-if="!collapsed.has(entry.key)" class="buff-leaves">
              <button v-for="item in entry.items" :key="item.row.key" type="button" class="buff-leaf"
                :title="item.detail" :aria-current="group.active && item.row.key === row?.key && entry.block.id === block?.id"
                @click="choose(sectionIndex, entry.block, item.row)">
                <span><strong>{{ item.stat }}</strong><small>{{ item.meta }}
                  <em v-if="item.row.issues.length" class="buff-warning">不一致</em>
                  <em v-else-if="item.row.heuristic && !item.row.groupId">未分组</em>
                  <em v-else-if="item.row.effects.length > 1">{{ item.row.effects.length }} 条</em>
                </small></span>
                <b>{{ item.amount }}</b>
              </button>
              <button v-if="!entry.items.length" type="button" class="buff-leaf"
                :aria-current="group.active && entry.block.id === block?.id" @click="choose(sectionIndex, entry.block)">暂无效果</button>
            </div>
          </section>
          <button v-if="!group.entries.length && group.label" type="button" class="buff-empty-section"
            :aria-current="group.active" @click="emit('switch-section', sectionIndex); closeDirectory()">
            <strong>{{ group.label }}</strong><small>暂无效果块</small>
          </button>
          <p v-else-if="!group.entries.length" class="buff-empty">当前档位暂无效果块</p>
        </template>
      </div>
      <footer v-if="sections" class="buff-foot buff-section-actions">
        <button v-for="(group, i) in groups" :key="group.label" type="button" class="secondary-btn"
          :aria-label="'新增' + group.label + '效果块'" @click="addBlock(i)">＋ {{ group.label }}效果块
          <i v-if="group.removed" class="buff-section-dirty" role="img"
            :aria-label="group.label + '已删除 ' + group.removed + ' 个效果块，尚未保存'"
            :title="group.label + '已删除 ' + group.removed + ' 个效果块，尚未保存'" />
        </button>
      </footer>
      <footer v-else class="buff-foot">
        <span :title="'已录入 ' + recorded + ' 个块，共 ' + effectCount + ' 条原始效果'">{{ catalog.length }} 块 · 已录 {{ recorded }}</span>
        <button type="button" class="secondary-btn" @click="addBlock()">＋ 新增块</button>
      </footer>
    </nav>

    <section v-if="block && title" class="buff-detail">
      <header class="buff-heading">
        <span v-if="title.category" class="buff-category">{{ title.category }}</span>
        <h2 :title="block.name">{{ title.name }}</h2>
        <span class="buff-status" :class="state" role="status">{{ stateText }}</span>
        <button type="button" aria-haspopup="dialog" @click="editBlock">编辑块</button>
      </header>
      <div class="buff-description">
        <p ref="note"><template v-if="block.note">{{ excerpt.text }}<mark v-if="excerpt.mark">{{ excerpt.mark }}</mark>{{ excerpt.after }}</template><span v-else>暂无备注，可在「编辑块」中补充说明。</span></p>
        <button type="button" class="buff-expand" aria-haspopup="dialog" aria-label="查看完整备注与说明"
          @click="dialog = 'notes'"><ArcadeIcon name="expand" :size="16" /></button>
      </div>
      <header v-if="current" class="buff-selected">
        <h3 :title="current.stat">{{ current.stat }}</h3><span>{{ current.type }}</span>
        <div class="buff-step">
          <small>同块效果</small>
          <button type="button" :disabled="rows.length < 2" aria-label="同块上一条效果" @click="step(-1)"><ArcadeIcon name="go" :size="16" /></button>
          <b>{{ index + 1 }} / {{ rows.length }}</b>
          <button type="button" :disabled="rows.length < 2" aria-label="同块下一条效果" @click="step(1)"><ArcadeIcon name="go" :size="16" /></button>
        </div>
      </header>
      <div ref="sheet" class="buff-sheet">
        <!-- 单条与组之间切换时行 key 会变化，同一个位置的编辑器和多选弹窗应保持挂载。 -->
        <slot v-if="row" :key="blockKey + ':' + index" />
        <p v-else class="buff-empty">这个块还没有效果，点击「添加效果」开始编辑。</p>
      </div>
      <footer class="buff-foot">
        <span v-if="hint" class="buff-hint" :title="hint">{{ hint }}</span>
        <span v-else>本块共 {{ rows.length }} 条效果</span>
        <button v-if="row" type="button" class="danger-btn" aria-haspopup="dialog" @click="dialog = 'remove-row'">{{ staging ? '移除效果' : '删除效果' }}</button>
        <button type="button" class="secondary-btn" :disabled="rows.length < 2" aria-haspopup="dialog" @click="startMerge">合并行</button>
        <button type="button" class="primary-btn" @click="emit('add-effect', block)">＋ 添加效果</button>
      </footer>
    </section>
    <div v-else class="buff-detail buff-empty">
      <ArcadeIcon name="folder" :size="36" />
      <h3>{{ sectionLabel }}还没有效果块</h3>
      <button type="button" class="primary-btn" @click="emit('add-block')">＋ 新增效果块</button>
    </div>

    <AdminWorkDialog v-if="dialog === 'edit'" title="编辑效果块" class="buff-edit-dialog" @close="dialog = null">
      <label>效果块名称<input v-model="draft.name" autofocus class="field-input" autocomplete="off" placeholder="可自定义名称"
        @keydown.enter.prevent="!$event.isComposing && applyBlock()" /></label>
      <label>块备注 / 注释<textarea v-model="draft.note" class="field-textarea" placeholder="说明、触发条件等" rows="7" /></label>
      <footer>
        <button type="button" class="danger-btn" @click="dialog = 'remove-block'">{{ staging ? '移除块' : '删除块' }}</button>
        <button type="button" class="secondary-btn" @click="dialog = null">取消</button>
        <button type="button" class="primary-btn" @click="applyBlock">完成</button>
      </footer>
    </AdminWorkDialog>
    <AdminWorkDialog v-else-if="dialog === 'merge'" title="合并效果行" class="buff-edit-dialog" @close="dialog = null">
      <h3>{{ block?.name }}</h3>
      <p>选择同一块中同类、同值的行。合并后整组同步修改数值、目标和条件。</p>
      <div class="buff-merge-list">
        <label v-for="item in rows" :key="item.key">
          <input v-model="selected" type="checkbox" :value="item.key" :disabled="mergeWarnings.has(item.key)" @change="error = ''" />
          <strong>{{ describe(item).stat }}</strong><span>{{ describe(item).meta }}</span>
          <b>{{ describe(item).amount }}</b>
          <small v-if="mergeWarnings.has(item.key)">{{ mergeWarnings.get(item.key) }}</small>
        </label>
      </div>
      <p class="buff-warning" role="alert">{{ error }}</p>
      <footer>
        <button type="button" class="secondary-btn" @click="dialog = null">取消</button>
        <button type="button" class="primary-btn" :disabled="selected.length < 2" @click="merge">合并选中（{{ selected.length }}）</button>
      </footer>
    </AdminWorkDialog>
    <AdminWorkDialog v-else-if="dialog === 'notes'" title="效果块说明" class="buff-edit-dialog" @close="dialog = null">
      <h3>{{ block?.name }}</h3>
      <p class="buff-full-note"><BuffNoteParagraphs v-if="block?.note" :text="block.note" /><template v-else>暂无备注</template></p>
      <p v-if="hint">{{ hint }}</p>
    </AdminWorkDialog>
    <AdminWorkDialog v-else-if="dialog" class="buff-confirm" :title="staging ? '从本次录入移除' : dialog === 'remove-block' ? '删除效果块' : '删除效果'"
      @close="dialog = dialog === 'remove-block' ? 'edit' : null">
      <p v-if="staging">只移除本次草稿中的{{ dialog === 'remove-block' ? '效果块「' + block?.name + '」及全部效果' : '效果「' + current?.detail + '」' }}，已入库的增益会保留。</p>
      <p v-else-if="dialog === 'remove-block'">删除「{{ block?.name }}」及块内全部效果？</p>
      <p v-else>从「{{ block?.name }}」删除「{{ current?.detail }}」{{ (row?.effects.length ?? 0) > 1 ? '及组内全部效果' : '' }}？</p>
      <footer>
        <button type="button" class="secondary-btn" @click="dialog = dialog === 'remove-block' ? 'edit' : null">取消</button>
        <button type="button" class="danger-btn" @click="remove">{{ staging ? '确认移除' : '确认删除' }}</button>
      </footer>
    </AdminWorkDialog>
  </div>
</template>
