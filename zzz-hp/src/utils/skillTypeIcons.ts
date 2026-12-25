import type { Skill } from '@/types/calculator'
import { AGENT_ELEMENTS, type AgentElement } from '@/constants/agentElements'
import { compositionLabel, skillCompositionKey, type SkillCompositionKey } from '@/utils/skillFlowDamageAnalysis'

export interface SkillTypeIconInfo {
  key: SkillCompositionKey | 'group'
  label: string
  src?: string
  /** 原图中单枚按键的显示区域。独立素材不需要裁切。 */
  viewBox?: string
}

// 按饼图类型 ID 命名，如 skill-icons/specialEnhanced.webp。仅引用实际存在的文件。
const files = import.meta.glob<string>('../assets/skill-icons/*.{webp,png,svg}', {
  eager: true, import: 'default', query: '?url',
})

// 原始按键图第三枚为支援技，第五枚金色旋涡为终结技。连携技使用独立图标。
const controlFrames: Partial<Record<SkillTypeIconInfo['key'], string>> = {
  basic: '30 166 384 392',
  dodge: '458 166 390 394',
  assist: '892 166 388 394',
  specialEnhanced: '1322 166 389 394',
  ultimate: '1753 166 388 394',
}

const anomalyIcons: Record<AgentElement, string> = {
  火: 'anomalyFire', 冰: 'anomalyIce', 电: 'anomalyElectric', 物理: 'anomalyPhysical',
  风: 'anomalyWind', 以太: 'anomalyEther', 流明: 'anomalyLumen',
}

function individualIcon(key: string) {
  const path = `../assets/skill-icons/${key}`
  return files[`${path}.webp`] ?? files[`${path}.png`] ?? files[`${path}.svg`]
}

function artwork(key: SkillTypeIconInfo['key']) {
  // 只共用图案，保留各自的饼图类型和文案。后续同名独立素材优先。
  const family = key === 'dash' || key === 'dodgeCounter' ? 'dodge' : key === 'special' ? 'specialBasic' : key
  const src = individualIcon(key) ?? (family !== key ? individualIcon(family) : undefined)
  if (src) return { src }
  const viewBox = controlFrames[family]
  if (viewBox) return { src: files['../assets/skill-icons/controls.png'], viewBox }
}

export function skillTypeIcon(
  skill: Pick<Skill, 'damageType' | 'skillTypes' | 'element'> | 'group' | null | undefined,
): SkillTypeIconInfo | undefined {
  if (!skill) return
  // 技能组可能含多种类型，只给组本身留独立入口，成员按各自的招式分类。
  const key = skill === 'group' ? 'group' : skillCompositionKey(skill.damageType, skill.skillTypes)
  // 用招式本身的元素认图，切换触发者或事件元素不会把「火属性异常」画成别的招式。
  if (key === 'attributeAnomaly' && skill !== 'group') {
    const element = AGENT_ELEMENTS.find(value => value === skill.element)
    if (element) return { key, label: element + compositionLabel(key), src: individualIcon(anomalyIcons[element]) }
  }
  // 同时记录「特殊技」和子类型时，饼图可能归在父类，只在选图时细分普通和强化。
  const artKey = key === 'special' && skill !== 'group'
    ? skill.skillTypes?.find(type => type === 'specialBasic' || type === 'specialEnhanced') ?? key
    : key
  return {
    key,
    label: key === 'group' ? '技能组' : compositionLabel(key),
    ...artwork(artKey),
  }
}
