import { getDamageChain } from './pipeline'

export function getDamageChainLabel(chainId: string | null | undefined): string | null {
  return chainId ? getDamageChain(chainId)?.label ?? null : null
}
