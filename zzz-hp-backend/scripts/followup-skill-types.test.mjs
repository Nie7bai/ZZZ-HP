/**
 * 追加攻击招式类型：快照不变量与迁移幂等。
 *
 * 背景：#141 下线 followUpSkillRules 后，结算只认招式 `skillTypes` 里的 followUp；
 * 若库里没有任何招式带这个类型，「追加攻击」限定 Buff 会静默空转（不报错、不生效）。
 * 这里把「哪些招式该带 followUp」钉成断言，避免再次退化。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { RETIRED_FOLLOW_UP_RULES, applyFollowUpSkillTypes } from './migrate-followup-skill-types.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const snapshot = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'data', 'zzz-hp-calculator-buffs.json'), 'utf8'),
)
const skills = Array.isArray(snapshot.skills) ? snapshot.skills : []

function skillTypes(skill) {
  return Array.isArray(skill.skillTypes) ? skill.skillTypes : []
}

function isFollowUp(skill) {
  return skillTypes(skill).includes('followUp')
}

test('下线前的追加攻击规则已折算到招式类型', () => {
  assert.ok(RETIRED_FOLLOW_UP_RULES.length > 0, '规则清单不应为空')
  for (const rule of RETIRED_FOLLOW_UP_RULES) {
    const matched = skills.filter(
      (skill) => skill.agentId === rule.agentId && skillTypes(skill).includes(rule.categoryId),
    )
    assert.ok(
      matched.length > 0,
      `${rule.agentId} 找不到 ${rule.categoryId} 招式，规则与数据已脱节`,
    )
    for (const skill of matched) {
      assert.ok(
        isFollowUp(skill),
        `${skill.name}（${skill.id}）应带 followUp：规则 ${rule.agentId}/${rule.categoryId} 覆盖整类`,
      )
    }
  }
})

test('没有规则之外的招式被标成追加攻击', () => {
  const extra = skills.filter(
    (skill) =>
      isFollowUp(skill) &&
      !RETIRED_FOLLOW_UP_RULES.some(
        (rule) => rule.agentId === skill.agentId && skillTypes(skill).includes(rule.categoryId),
      ),
  )
  assert.equal(
    extra.length,
    0,
    `出现规则外的 followUp 招式：${extra.map((skill) => `${skill.name}(${skill.agentId})`).join(' | ')}`,
  )
})

test('迁移幂等：二次执行不再产生改动', () => {
  const first = applyFollowUpSkillTypes(snapshot)
  assert.equal(first.changes.length, 0, '快照已迁移过，不应再有待改招式')
  const second = applyFollowUpSkillTypes(first.snapshot)
  assert.equal(second.changes.length, 0)
  assert.deepEqual(second.snapshot.skills, first.snapshot.skills)
})

test('快照不再携带已下线的追加攻击字段', () => {
  const rules = snapshot.followUpSkillRules ?? []
  assert.equal(rules.length, 0, 'followUpSkillRules 已下线，快照应为空')
  const legacySubcategories = (snapshot.skillSubcategories ?? []).filter(
    (item) => item?.countsAsFollowUp != null,
  )
  assert.equal(legacySubcategories.length, 0, '招式小类已下线，不应残留 countsAsFollowUp')
})
