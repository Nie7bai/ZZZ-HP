import assert from 'node:assert/strict'
import { extractDamageSegments, planAgentSkillImport } from '../../src/services/nanoka/nanokaSkillMapper.js'

const round = value => Math.round(value * 1000) / 1000
const fields = {
  stunRatio: 'stun_ratio', stunRatioGrowth: 'stun_ratio_growth',
  spRecovery: 'sp_recovery', spRecoveryGrowth: 'sp_recovery_growth',
  rpRecovery: 'rp_recovery', rpRecoveryGrowth: 'rp_recovery_growth',
}

// 从响应枚举候选，防止只遍历已解析结果而漏掉整段。以分类、招式和段名区分同 ID 的多档。
function rows(detail, review) {
  const result = new Map()
  for (const [category, block] of Object.entries(detail.skill)) {
    assert.ok(Array.isArray(block.description), `${category} 缺少 description`)
    for (const entry of block.description) {
      for (const param of entry.param ?? []) {
        if (!param.name?.includes('倍率') || param.name.includes('失衡')) continue
        const key = [category, entry.name, param.name].join(' · ')
        if (result.has(key)) review(`${key} 重复，需要核对去重规则`)
        else result.set(key, param)
      }
    }
  }
  assert.ok(result.size, '原始技能倍率为空')
  return result
}

function expected(param, label) {
  assert.ok(typeof param.desc === 'string' && param.desc.trim(), `${label} 缺少倍率描述`)
  // 仅自动验算已知的线性异放模板，绝不执行响应里的表达式。
  if (param.name === '异放倍率') {
    const match = /^\{CAL:([\d.]+)\+([\d.]+)\*\(AvatarSkillLevel\(\d+\)-1\),1,2\}%$/.exec(param.desc)
    if (!match) return null
    const base = Number(match[1]), growth = Number(match[2])
    return { damagePercentage: round(base * 100), damagePercentageGrowth: round(growth * 100),
      baseMult: round(base + 11 * growth) }
  }
  if (!param.name.includes('伤害倍率')) return null
  const ids = Object.keys(param.param ?? {})
  assert.ok(ids.length, `${label} 缺少倍率参数`)
  if (ids.length > 1) return null
  const match = /^\{Skill:(\d+),\s*Prop:1001\}%?$/.exec(param.desc) ??
    /^\{\{Skill:(\d+),\s*Prop:1001\}\/(\d+(?:\.\d+)?)\}%?$/.exec(param.desc)
  if (!match) return null
  assert.equal(ids[0], match[1], `${label} 描述与参数 ID 不一致`)
  const divisor = Number(match[2] ?? 1)
  assert.ok(divisor > 0, `${label} 倍率除数无效`)
  const raw = param.param[ids[0]]
  const base = raw.damage_percentage, growth = raw.damage_percentage_growth
  assert.ok(Number.isFinite(base) && Number.isFinite(growth), `${label} 倍率或成长值缺失、无效`)
  return {
    damagePercentage: round(base / divisor), damagePercentageGrowth: round(growth / divisor),
    baseMult: round((base + growth * 11) / (100 * divisor)),
    ...Object.fromEntries(Object.entries(fields).map(([key, source]) => [key, raw[source]])),
  }
}

export function checkSkills(id, base, detail, { review, verified }) {
  const original = rows(base, review), target = rows(detail, review)
  const segments = extractDamageSegments(detail, { level: 12 })
  const parsed = new Map(segments.map(s => [[s.category, s.skillName, s.paramName].join(' · '), s]))
  assert.equal(parsed.size, segments.length, '解析后存在重复技能段')
  for (const name of original.keys()) if (!target.has(name)) review(`移除或改名：${name}`)
  for (const name of parsed.keys()) assert.ok(target.has(name), `${name} 解析结果没有对应原文`)
  for (const [name, param] of target) {
    const old = original.get(name)
    if (!old) review(`新增或改名：${name}`)
    const current = expected(param, name)
    if (!current) {
      review(`${name} 公式或参数结构需确认`)
      continue
    }
    const segment = parsed.get(name)
    assert.ok(segment, `${name} 原文存在但未解析出技能段`)
    assert.equal(segment.damageType, param.name === '异放倍率' ? 'anomalyRelease' : 'direct', `${name} 伤害类型错误`)
    if (param.name !== '异放倍率') {
      const skillId = Object.keys(param.param)[0]
      assert.equal(segment.nanokaSkillId, skillId, `${name} 技能 ID 解析错误`)
      if (old && !old.param?.[skillId]) review(`${name} 技能 ID 已变更为 ${skillId}`)
      assert.equal(segment.skillParameters.status, 'collected', `${name} 参数采集不完整`)
    }
    const previous = old ? expected(old, name) : current
    for (const [key, value] of Object.entries(current)) {
      const actual = key in fields ? segment.skillParameters[key] : segment[key]
      const label = { baseMult: 'Lv12 倍率(%)', damagePercentage: '初始倍率(万分比)', damagePercentageGrowth: '每级成长(万分比)' }[key] ?? key
      verified(`${name} ${label}`, previous?.[key], value, actual)
    }
  }

  const plan = planAgentSkillImport({ agent: { id }, detail, existingSkills: [] })
  assert.equal(plan.create.length, segments.length, '导入计划与解析出的技能段数量不符')
  assert.equal(new Set(plan.create.map(doc => doc.id)).size, plan.create.length, '导入计划有重复 ID')
  for (const [i, doc] of plan.create.entries()) {
    const segment = segments[i]
    assert.ok(doc.name === segment.displayName && doc.baseMult === segment.baseMult &&
      !Object.hasOwn(doc, 'buffAnchorId'), `${segment.displayName} 导入名称、倍率或小类异常`)
  }
}
