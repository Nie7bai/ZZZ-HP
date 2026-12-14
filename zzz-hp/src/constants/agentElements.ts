export const AGENT_ELEMENTS = ['风', '火', '电', '物理', '以太', '冰', '流明'] as const
export type AgentElement = (typeof AGENT_ELEMENTS)[number]
