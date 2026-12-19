export const calculatorSections = [
  { id: 'team', label: '队伍', title: '队伍与邦布' },
  { id: 'enemy', label: '条件', title: '战斗条件' },
  { id: 'flow', label: '流程', title: '招式流程' },
  { id: 'stat', label: '统计', title: '伤害统计' },
  { id: 'gear', label: '配装', title: '配装分析' },
  { id: 'book', label: '资料', title: '增益资料库' },
] as const

export type CalculatorSection = (typeof calculatorSections)[number]['id']

/** 只传导航和现有操作入口。方案、流程、记录的读写仍由各自的组件负责。 */
export interface CalculatorWorkspace {
  section: CalculatorSection
  schemeId: string
  flowId: string
  flows: readonly { id: string; name: string }[]
  switching: boolean
  notice: string
  selectFlow: (id: string) => void
  openLibrary: () => void
  navigate: (section: CalculatorSection) => void
  scrollTop: () => void
}
