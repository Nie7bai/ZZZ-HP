// 仅在读取旧录入时推断面板。数字、角色名和满额点都不能作为来源依据。
const ATTR = {
  atk: '攻击力', def: '防御力', hp: '(?:最大)?生命(?:值|上限)', impact: '冲击力',
  energyRegen: '能量自动回复', penRate: '穿透率', critRate: '暴击率', critDmg: '暴击伤害',
  mastery: '异常精通', anomalyControl: '异常掌控', pierce: '贯穿力',
}

/** @returns {'external' | 'final'} */
export function convertPanelSource(source, from, note = '', fallback = 'external') {
  if (source === 'external' || source === 'final') return source
  if (source !== 'manual') return fallback === 'final' ? 'final' : 'external'
  if (from === 'level') return 'external'
  const attr = ATTR[from]
  const text = String(note ?? '').replace(/\s/g, '')
  if (attr && new RegExp(`(?:初始|局外)(?:面板)?(?:的)?${attr}`).test(text)) return 'external'
  return 'final'
}
