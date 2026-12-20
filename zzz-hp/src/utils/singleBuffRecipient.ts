import type { BuffEffect } from '@/types/calculator'

type Team = readonly { agentId?: string | null }[]

export interface RecipientChoice {
  slot: number
  agentId: string
  providerSlot: number | null
  providerId: string | null
}

/** 只放在方案勾选状态内。旧方案没有字段时保持未指定。 */
export interface RecipientSelection {
  singleRecipients?: Record<string, RecipientChoice>
}

// 独立于展示分组。角色的同名状态可跨影画共用，未命名的单角色增益按来源效果块共用。
export function recipientKey(effect: BuffEffect): string {
  const [source, block] = effect.id.split('::')
  if (effect.singleGroup) {
    const owner = source?.replace(/^(agent-\d+)-\d+$/, '$1')
    return JSON.stringify([owner, 'state', effect.singleGroup])
  }
  return JSON.stringify([source, 'block', block || effect.id])
}

function validChoice(choice: RecipientChoice | undefined, team: Team) {
  if (!choice || !Number.isInteger(choice.slot) || !choice.agentId || team[choice.slot]?.agentId !== choice.agentId) return false
  if (choice.providerSlot === null) return choice.providerId === null
  return Number.isInteger(choice.providerSlot) && !!choice.providerId && team[choice.providerSlot]?.agentId === choice.providerId
}

// 同一项已同时给自身时，另一份只能选择队友。读取旧方案也要校验归属。
export function canChooseRecipient(effect: BuffEffect, team: Team, providerSlot: number | null, slot: number) {
  if (effect.applyTarget !== 'single' || !Number.isInteger(slot) || !team[slot]?.agentId) return false
  if (!effect.singleTeammateOnly) return true
  return providerSlot !== null && !!team[providerSlot]?.agentId && team[slot]?.agentId !== team[providerSlot]?.agentId
}

export function recipientSlot(
  effect: BuffEffect,
  selection: RecipientSelection | null | undefined,
  team: Team,
  providerSlot: number | null,
): number | null {
  const choice = selection?.singleRecipients?.[recipientKey(effect)]
  return choice && choice.providerSlot === providerSlot && validChoice(choice, team) &&
    canChooseRecipient(effect, team, providerSlot, choice.slot) ? choice.slot : null
}

export function chooseRecipient(
  selection: RecipientSelection,
  effect: BuffEffect,
  team: Team,
  providerSlot: number | null,
  slot: number | null,
) {
  if (effect.applyTarget !== 'single') return
  const key = recipientKey(effect)
  const choices = { ...selection.singleRecipients }
  const agentId = slot != null ? team[slot]?.agentId : null
  const providerId = providerSlot != null ? team[providerSlot]?.agentId ?? null : null
  if (slot != null && canChooseRecipient(effect, team, providerSlot, slot) && agentId && (providerSlot === null || providerId)) {
    choices[key] = { slot, agentId, providerSlot, providerId }
  } else delete choices[key]
  selection.singleRecipients = choices
}

export function pruneRecipients(selection: RecipientSelection, team: Team) {
  if (!selection.singleRecipients) return
  for (const [key, choice] of Object.entries(selection.singleRecipients)) {
    if (!validChoice(choice, team)) delete selection.singleRecipients[key]
  }
}
