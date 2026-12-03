/**
 * 旧招式字段迁移：#141 下线招式小类后，库内记录仍可能带
 * skillCategory / skillSubcategoryId / 旧 skillTargets，读取即让导入导出 500。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  categoryFromSubcategory,
  convertLegacySkillFields,
  toSkillTargets,
} from './migrate-legacy-skill-fields.mjs'

test('公共小类前缀还原招式类型', () => {
  assert.equal(categoryFromSubcategory('all-special-ms0fcqv7'), 'special')
  assert.equal(categoryFromSubcategory('all-dodge-ms4e5xea'), 'dodge')
  assert.equal(categoryFromSubcategory('all-follow_up-mx1'), 'followUp')
  assert.equal(categoryFromSubcategory('basic-only-xyz'), null)
  assert.equal(categoryFromSubcategory(null), null)
})

test('旧 skillTargets 转成现行结构并去重', () => {
  const converted = toSkillTargets([
    { category: 'basic', subcategoryId: null },
    { category: 'follow_up', subcategoryId: null },
    { category: 'basic', subcategoryId: null },
    { kind: 'skill', skillId: 'sk-a' },
    { category: 'unknown', subcategoryId: null },
  ])
  assert.deepEqual(converted, [
    { kind: 'skillType', skillType: 'basic' },
    { kind: 'skillType', skillType: 'followUp' },
    { kind: 'skill', skillId: 'sk-a' },
  ])
})

test('skillCategory + skillSubcategoryId 折叠成 skillType', () => {
  const node = {
    effects: [{ id: 'e1', skillCategory: 'ultimate', skillSubcategoryId: null }],
  }
  assert.equal(convertLegacySkillFields(node), 1)
  assert.equal('skillCategory' in node.effects[0], false)
  assert.deepEqual(node.effects[0].skillTargets, [{ kind: 'skillType', skillType: 'ultimate' }])
})

test('只有公共 subcategoryId 的记录也能还原类型', () => {
  const node = { skillSubcategoryId: 'all-special-ms0fcqv7' }
  assert.equal(convertLegacySkillFields(node), 1)
  assert.deepEqual(node.skillTargets, [{ kind: 'skillType', skillType: 'special' }])
})

test('空 category 只清字段，不凭空造目标', () => {
  const node = { skillCategory: null, skillSubcategoryId: null }
  convertLegacySkillFields(node)
  assert.deepEqual(node, {})
})

test('已是现行结构时零改动（幂等）', () => {
  const node = {
    effects: [{ id: 'e1', skillTargets: [{ kind: 'skillType', skillType: 'basic' }] }],
  }
  const before = JSON.stringify(node)
  assert.equal(convertLegacySkillFields(node), 0)
  assert.equal(JSON.stringify(node), before)
})
