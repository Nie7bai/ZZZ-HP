<script setup lang="ts">
import AdminActionPrompt from './AdminActionPrompt.vue'
import { computed, ref, watch } from 'vue'
import type { NanokaReviewBatch } from '@/api/nanokaBuffs'

const props = defineProps<{ batch: NanokaReviewBatch; entryKey: string; busy: boolean; blind: boolean }>()
const emit = defineEmits<{ send: [op: 'validate' | 'release', input: Record<string, unknown>] }>()
const cards = computed(() => props.batch.cards.filter((c) => c.key === props.entryKey))
const counts = computed(() => ['可启用', '缺少证据', '有冲突', '超出表达能力'].map((label) =>
  label + ' ' + props.batch.cards.filter((c) => c.status === label).length))
const actions = computed(() => props.batch.cards.flatMap((card) => card.history.filter((v) =>
  v.enabled || v.eligible).map((v) => ({ version: v, card }))))
const rationale = ref('')
const selected = ref<string[]>([])
const independent = ref(false)
const labels: Record<string, string> = {
  core: '核心被动', extra: '额外能力', fixed: '音擎基础', talent: '影画', refinement: '音擎精炼',
}
const attributes: Record<string, string> = {
  critRate: '暴击率', critDmg: '暴击伤害', penRate: '穿透率', mastery: '异常精通', anomalyControl: '异常掌控', pierce: '贯穿力',
}
const sample = (negative = false) => ({
  negative, objectId: '', name: '', origin: '', raw: '', reason: '', rank: 1, stat: '', value: '', unit: '', applyTarget: '',
})
const cases = ref([sample(), sample(), sample(true)])
const complete = computed(() => independent.value && cases.value.every((c) =>
  [c.objectId, c.name, c.raw, c.origin, c.reason].every((s) => s.trim()) &&
  (c.negative || c.stat && Number(c.value) > 0 && c.applyTarget && c.unit)))
const percentage = (n: number | null) => n === null ? '不可评估' : Math.round(n * 1000) / 10 + '%'

watch(() => props.batch.revision, () => {
  selected.value = []
  rationale.value = ''
})
watch(() => props.entryKey, () => {
  independent.value = false
  cases.value = [sample(), sample(), sample(true)]
})

function validate(card: NanokaReviewBatch['cards'][number]) {
  if (!complete.value || !props.blind) return
  emit('send', 'validate', {
    target: card.key, ruleVersion: card.version, slot: card.slot, blind: true,
    cases: cases.value.map((c) => ({
      objectId: c.objectId.trim(), name: c.name.trim(), origin: c.origin.trim(), raw: c.raw, reason: c.reason,
      slot: ['refinement', 'talent'].includes(card.slot) ? card.slot + '-' + c.rank : card.slot,
      expected: c.negative ? null : {
        kind: 'fixed', stat: c.stat, applyTarget: c.applyTarget, value: Number(c.value), unit: c.unit,
      },
    })),
  })
}
async function release(mode: string, ids: string[]) {
  if (!rationale.value.trim()) return
  const action = ({ enable: '启用', disable: '停用', rollback: '回退', close: '全部关闭' } as Record<string, string>)[mode]
  if (await actionPrompt.value?.ask('版本管理', '确认' + action + (ids.length ? ' ' + ids.length + ' 个版本' : '') + '？已有正式增益不会改写。', action)) {
    emit('send', 'release', { mode, ids: [...ids], reason: rationale.value.trim() })
  }
}

const actionPrompt = ref<InstanceType<typeof AdminActionPrompt>>()
</script>

<template>
  <section class="learning-validation">
    <p>当前启用 {{ batch.enabled }} 项 · 已失效 {{ batch.suspended.length }} 项 · {{ counts.join(' · ') }}</p>
    <p>只补齐原文和受益者明确、基础解析漏掉的单句固定效果。录入和启用都需要管理员确认。</p>
    <div v-for="card in cards" :key="card.key + card.slot">
      <p>{{ labels[card.slot] || '本条关系' }} · {{ card.status }} · 整条核实 {{ card.verified }} 个独立来源</p>
      <p v-if="!card.ready && card.status === '缺少证据'">需要同类来源中至少三次同时核实属性、类型、受益者和固定值。</p>
      <p v-if="card.ready && !blind">勾选「先隐藏预测」可登记独立验收样本。验收合格且复核通过后才能启用。</p>
      <details v-if="card.ready && blind && batch.writable">
        <summary>登记独立验收样本 · {{ labels[card.slot] }}</summary>
        <fieldset :disabled="busy">
          <p>请使用事先独立标注的真实材料。反例须含易混淆的属性词和数字，且不应自动补齐。提交后这批材料不能再充当新验收样本。</p>
          <div v-for="(c, i) in cases" :key="i" class="example">
            <b>{{ c.negative ? '反例' : '正例' }} {{ i + 1 }}</b>
            <input v-model="c.objectId" placeholder="对象 ID" />
            <input v-model="c.name" placeholder="名称" />
            <input v-model="c.origin" placeholder="独立出处编号" />
            <input v-if="card.slot === 'refinement' || card.slot === 'talent'" v-model.number="c.rank" type="number"
              min="1" :max="card.slot === 'talent' ? 6 : 5" aria-label="精炼或影画档位" />
            <textarea v-model="c.raw" placeholder="完整原文" maxlength="1500" />
            <template v-if="!c.negative">
              <select v-model="c.stat" aria-label="独立标注的属性">
                <option value="">选择属性</option>
                <option v-for="(label, key) in attributes" :key="key" :value="key">{{ label }}</option>
              </select>
              <input v-model="c.value" type="number" step="any" placeholder="固定值" />
              <select v-model="c.unit" aria-label="独立标注的单位">
                <option value="">单位</option><option>%</option><option>点</option>
              </select>
              <select v-model="c.applyTarget" aria-label="独立标注的受益者">
                <option value="">受益者</option><option value="self">自身</option><option value="team">全队</option>
              </select>
            </template>
            <input v-model="c.reason" placeholder="判断和结算依据" maxlength="500" />
            <button v-if="i >= 3" type="button" @click="cases.splice(i, 1)">移除</button>
          </div>
          <button type="button" :disabled="cases.length >= 30" @click="cases.push(sample())">加正例</button>
          <button type="button" :disabled="cases.length >= 30" @click="cases.push(sample(true))">加反例</button>
          <label><input v-model="independent" type="checkbox" />来源相互独立，未参与学习和调试，已先行标注</label>
          <button type="button" :disabled="!complete" @click="validate(card)">冻结样本并验收</button>
        </fieldset>
      </details>
      <template v-if="!blind">
        <details v-for="v in card.history" :key="v.id">
          <summary>{{ v.time }} · {{ v.stale ? '依据已变' : v.report.passed ? '验收通过' : '验收失败' }}
            · {{ v.report.positives }} 正例 · {{ v.report.negatives }} 反例</summary>
          <p>正确 {{ v.report.before.correct }} → {{ v.report.after.correct }}，
            误填 {{ v.report.after.wrong }}，漏提 {{ v.report.after.missing }}，待核 {{ v.report.after.pending }}，
            净结算符合 {{ v.report.after.net }}，需修正字段 {{ v.report.before.edits }} → {{ v.report.after.edits }}</p>
          <p>精确率 {{ percentage(v.report.after.precision) }}，召回率 {{ percentage(v.report.after.recall) }}，
            字段命中 {{ percentage(v.report.after.fieldRate) }}，整块正确 {{ percentage(v.report.after.blockRate) }}</p>
          <p v-for="c in v.report.changes" :key="c.object">{{ c.object }} · {{ c.change }} {{ c.through ? '' : '再次解析或规划失败' }}</p>
          <p>边界用例 {{ v.report.boundary.filter((b) => b.passed).length }}/{{ v.report.boundary.length }}
            {{ v.report.boundary.filter((b) => !b.passed).map((b) => b.risk).join('，') }} · 快照需复核 {{ v.report.changed.length }} 块 · 旧例未通过 {{ v.report.regressions.length }} 条</p>
        </details>
      </template>
    </div>
    <details v-if="!blind && batch.writable && (actions.length || batch.suspended.length)">
      <summary>批量启停和版本回退</summary>
      <fieldset :disabled="busy">
        <input v-model="rationale" placeholder="启停或回退依据" maxlength="500" />
        <div v-for="{ card, version: v } in actions" :key="v.id">
          <label><input v-model="selected" type="checkbox" :value="v.id" />
            {{ card.scope[1] }} · {{ labels[card.slot] }} · {{ v.time }} · {{ v.enabled ? '已启用' : '待启用' }}</label>
          <button v-if="v.rollback" type="button" :disabled="!rationale.trim()" @click="release('rollback', [v.id])">回退到此版</button>
        </div>
        <button type="button" :disabled="!selected.length || !rationale.trim()" @click="release('enable', selected)">启用所选</button>
        <button type="button" :disabled="!selected.length || !rationale.trim()" @click="release('disable', selected)">停用所选</button>
        <button type="button" :disabled="!rationale.trim()" @click="release('close', [])">全部关闭</button>
      </fieldset>
    </details>
    <details v-if="!blind && batch.impacts.length">
      <summary>当前进程的预览及确认记录（{{ batch.impacts.length }}）</summary>
      <p v-for="(impact, i) in batch.impacts" :key="i">{{ impact.object }} · {{ impact.slot }} · {{ impact.stat }}
        · {{ impact.confirmed ? '已确认' : '预览' }} · {{ impact.invalid ? '版本失效，请核对' : '有效' }}</p>
    </details>
    <AdminActionPrompt ref="actionPrompt" />
  </section>
</template>

<style scoped>
.example { display: flex; align-items: center; flex-wrap: wrap; gap: .4rem; margin: .6rem 0; }
fieldset { min-width: 0; }
input, button, select, textarea { max-width: 100%; padding: .4rem; background: inherit; color: inherit; border: 1px solid #8887; border-radius: 6px; }
button:not(:disabled), summary { cursor: pointer; }
button:disabled { opacity: .55; }
</style>
