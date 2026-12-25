import assert from 'node:assert/strict'
import pool from '../../zzz-hp-backend/src/config/db.js'
import { extractWengineBuffItems, extractAgentBuffItems } from '../../zzz-hp-backend/src/services/nanoka/nanokaBuffExtractor.js'
import { simplifyBuffTexts, planBuffApply } from '../../zzz-hp-backend/src/services/nanokaBuffService.js'
import { simplifySources } from '../src/utils/nanokaBuffReview.ts'

const agent = { id: 'owner', name: '佩洛伊斯（影画6待补充）' }
const query = pool.query
pool.query = async sql => {
  assert.match(sql, /^SELECT /)
  return [sql.includes('FROM `character`') ? [agent] : []]
}

const weapon = extractWengineBuffItems({
  detail: { name: '星徽引擎', talents: { 1: { desc: '发动[闪避反击]或[快速支援]时，装备者的攻击力提升12%，持续12秒。' } } },
})
const passive = name => extractAgentBuffItems({
  agent,
  detail: { name, code_name: '佩洛伊斯', passive: { level: [{ level: 1, desc: [
    '[阳炎]状态下，佩洛伊斯发动[终结技]对处于失衡状态下的敌人造成的暴击伤害提升40%。', '全队攻击力提升10%。',
  ] }] } },
})
const effects = item => item.effects.map(e => [e.layerC?.stat, e.layerC?.applyTarget, e.layerC?.value, e.layerC?.enabledDefault])
try {
  assert.deepEqual(effects(weapon.items[0])[0].slice(0, 3), ['inCombatAtkPercent', 'self', 12])
  for (const first of [passive('佩洛伊斯'), passive('角色本名'), weapon]) {
    const { kind } = first
    const payload = JSON.parse(JSON.stringify(simplifySources(first.items, '1', kind === 'agent' ? agent.id : '')))
    const item = first.items[0]
    if (kind === 'agent') assert.deepEqual(effects(item)[0].slice(0, 3), ['critDmg', 'self', 40])
    for (const focusSlot of [item.slot, undefined]) {
      const fresh = await simplifyBuffTexts({ kind, items: payload, focusSlot })
      assert.deepEqual(fresh.items.map(effects), (focusSlot ? [item] : first.items).map(effects))
      assert.deepEqual(fresh.items[0].selfNames, item.selfNames)
      if (kind === 'wengine') {
        const plan = planBuffApply({ kind, local: { id: 'w', name: first.name, refinementBuffs: [] },
          rows: fresh.items[0].effects.map(e => ({ source: item.source, slotLabel: item.slotLabel,
            containerIndex: item.containerIndex, key: e.id, effect: e.layerC, rawText: item.rawText })) })
        const effect = plan.groups[0].blocks.at(-1).effects[0]
        assert.deepEqual([effect.stat, effect.enabledDefault], ['inCombatAtkPercent', false])
      }
    }
  }
  const legacy = await simplifyBuffTexts({ kind: 'wengine', items: [{ rawText: weapon.items[0].rawText }] })
  assert.deepEqual(effects(legacy.items[0]), effects(weapon.items[0]))
} finally {
  pool.query = query
}
console.log('Nanoka 原文经单条、全量化简后保留装备者、角色名与代号')
