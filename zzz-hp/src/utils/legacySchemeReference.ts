/** 旧 ID / 旧路径键 → 规范化路径（兼容多层 `s:` 前缀污染） */
export function legacySchemePathFromKey(value: string): string {
  let path = String(value ?? '').trim()
  while (path.startsWith('s:')) path = path.slice(2)
  path = path.replace(/\/?s:\/?/g, '/')
  if (!path.startsWith('/')) path = `/${path}`
  return path.replace(/\/{2,}/g, '/')
}

/** 旧目录字段规范化：统一斜杠并带前导 `/`，根目录为空串 */
function normalizeLegacyFolder(folder: string): string {
  const trimmed = String(folder ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  return trimmed ? `/${trimmed}` : ''
}

/** v3 记录的存储键：`s:` + 路径；与 `schemeKey()` 保持同一口径（不反向依赖业务模块） */
export function legacySchemePathKey(folder: string, name: string): string {
  const normalizedFolder = normalizeLegacyFolder(folder)
  const trimmedName = String(name ?? '').trim()
  return normalizedFolder === '' ? `s:/${trimmedName}` : `s:${normalizedFolder}/${trimmedName}`
}

export function legacySchemeMatches<T extends { legacyId: string; entry: { folder: string; name: string } }>(
  healthy: readonly T[], reference: string,
): T[] {
  if (!reference) return []
  const exact = healthy.find(row => row.legacyId === reference)
  if (exact) return [exact]
  const path = legacySchemePathFromKey(reference)
  return healthy.filter(({ entry }) => legacySchemePathFromKey(legacySchemePathKey(entry.folder, entry.name)) === path)
}

/** 只允许原始健康主键越过损坏路径。重新分配出来的同名键不算原始主键。 */
export function damagedSchemeReferenceGuard(damaged: ReadonlySet<string>, healthyKeys: Iterable<string>) {
  const paths = new Set(Array.from(damaged, legacySchemePathFromKey))
  const exact = new Set(healthyKeys)
  return (key: string) => !exact.has(key) && paths.has(legacySchemePathFromKey(key))
}
