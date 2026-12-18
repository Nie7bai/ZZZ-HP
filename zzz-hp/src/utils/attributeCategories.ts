export interface AttributeOption { id: string; label: string }
export interface AttributeCategory<T extends AttributeOption = AttributeOption> {
  id: string
  label: string
  options: T[]
}

// 只定义展示分类。选项是否可用由调用方提供的清单决定。
const categories: [string, string, string[]][] = [
  ['hp', '生命', ['hpPercent', 'hpFlat', 'inCombatHpPercent', 'externalHpPercent', 'hp']],
  ['atk', '攻击', ['atkPercent', 'atkFlat', 'inCombatAtkPercent', 'externalAtkPercent', 'atk']],
  ['def', '防御', ['defPercent', 'defFlat', 'inCombatDefPercent', 'externalDefPercent', 'def']],
  ['crit', '暴击', ['critRate', 'critDmg']],
  ['damage', '增伤', ['dmgBonus', 'skillDmgBonus', 'finalDmgBonus', 'custom:finalDamageRatio']],
  ['defenseZone', '防御区', ['penRate', 'pen', 'reduceDefense', 'ignoreDefense']],
  ['resistance', '抗性区', ['resPen', 'radianceResPen']],
  ['vulnerability', '易伤与减伤', ['vulnerable', 'directVulnerable', 'anomalyVulnerable', 'dmgReduction',
    'directDmgReduction', 'anomalyDmgReduction', 'dmgPenalty', 'globalStaggerVulnerable', 'staggerVulnerable', 'staggerVulnerableOnly']],
  ['anomalyStats', '异常属性', ['mastery', 'anomalyControl', 'anomalyControlPercent']],
  ['resources', '冲击与能量', ['impact', 'impactPercent', 'energyRegen', 'energyRegenFlat']],
  ['directMult', '直伤倍率', ['directDmgMult', 'directDmgMultFactor', 'settlementDmgMult', 'skillMultiplierBonus']],
  ['anomalyClass', '异常类伤害', ['anomalyDmg', 'attributeAnomalyCritRate', 'attributeAnomalyCritDmg']],
  ['anomaly', '属性异常', ['attributeAnomalyDmgBonus', 'attributeAnomalyMult', 'attributeAnomalyMultFactor', 'anomalyDuration']],
  ['anomalyRelease', '异放', ['anomalyReleaseDmgBonus', 'anomalyReleaseCritRate', 'anomalyReleaseCritDmg', 'anomalyReleaseMult', 'anomalyReleaseMultFactor']],
  ['disorder', '紊乱', ['disorderDmgBonus', 'disorderCritRate', 'disorderCritDmg', 'disorderBaseMult', 'disorderBaseMultFactor', 'disorderCompMult', 'disorderStaggerFloor']],
  ['turbulence', '乱流', ['turbulenceDmgBonus', 'turbulenceCritRate', 'turbulenceCritDmg', 'turbulenceBaseMult', 'turbulenceBaseMultFactor', 'turbulenceCompMult']],
  ['radiance', '耀变', ['radianceDmgBonus', 'radianceCritRate', 'radianceCritDmg', 'radianceMult', 'radianceMultFactor']],
  ['profession', '职业专属', ['pierce', 'pierceDmgBonus', 'sharpenDmgBonus', 'sharpenCritDmgBonus', 'imbueDmgBonus']],
  ['level', '等级', ['level', 'skillLevelBasic', 'skillLevelAssist', 'skillLevelDodge', 'skillLevelSpecial', 'skillLevelChainUltimate']],
  ['special', '特殊机制', ['mutationCoeff', 'mutationCoeffFactor', 'special', 'specialMult', 'specialMultFactor',
    'custom:emberMarkRatio', 'custom:emberMarkAccumulationBonus', 'custom:bangbooMightRatio']],
]
const fieldOf = (id: string) => id.replace(/^(zone|gain|panel):/, '')

export function groupAttributes<T extends AttributeOption>(options: readonly T[]): AttributeCategory<T>[] {
  const remaining = new Set(options)
  const result: AttributeCategory<T>[] = []
  for (const [id, label, fields] of categories) {
    const members = [...remaining].filter(item => fields.includes(fieldOf(item.id)))
    if (!members.length) continue
    for (const member of members) remaining.delete(member)
    members.sort((a, b) => fields.indexOf(fieldOf(a.id)) - fields.indexOf(fieldOf(b.id)))
    result.push({ id, label, options: members })
  }
  if (remaining.size) result.push({ id: 'other', label: '其他', options: [...remaining] })
  return result
}

function searchable(text: string) {
  return text.toLowerCase().replace(/[\s%％]/g, '').replace(/暴击伤害|暴伤/g, '爆伤')
    .replace(/暴击率/g, '暴击').replace(/回复/g, '恢复').replace(/伤害加成/g, '增伤')
}

export function filterAttributes(groups: readonly AttributeCategory[], query: string) {
  const words = query.trim().split(/\s+/).map(searchable)
  return groups.map(group => ({
    ...group,
    options: group.options.filter(item => {
      const text = searchable(group.label + ' ' + item.label)
      return words.every(word => text.includes(word))
    }),
  })).filter(group => group.options.length)
}
