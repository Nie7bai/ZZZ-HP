export function assertCurrentCalculatorSnapshot(data) {
  for (const key of ['zoneDefinitions', 'zoneSchemes', 'damageChains']) {
    if (Object.hasOwn(data, key)) {
      throw new Error(key + ' 已退役，请先使用 scripts/migrate-damage-zone-config.mjs --file 原文件 新文件')
    }
  }
}
