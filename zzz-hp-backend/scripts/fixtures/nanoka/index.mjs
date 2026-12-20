/**
 * 样本来自 https://static.nanoka.cc/zzz/3.4/ 下的 character.json、
 * zh/character/<id>.json 和 zh/weapon/<id>.json。只保留映射器读取的字段，
 * 包括完整角色列表、突破阶段、招式参数（含失衡项）、增益原文和精炼档位。
 * 升级时先用 npm run test:nanoka:replay -- <目录> <版本> 复核完整响应，
 * 分别核对数据变化和解析变化，不从解析结果生成期望值。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// 日常回归只读仓库样本。每次重新解析，避免用例改写其他用例的输入。
let source = (kind, id) => new URL(`./3.4/${kind}${id ? '-' + id : ''}.json`, import.meta.url)

// 仅由手动复核命令在加载用例前调用。按同一版本精确查找，缺文件时不回退。
export function useFullResponses(directory, version) {
  const tag = version.replaceAll('+', '_')
  source = (kind, id) => join(directory, `${kind}-${tag}${id ? '-' + id : ''}.json`)
}

export function readFixture(kind, id) {
  const file = source(kind, id)
  const data = JSON.parse(readFileSync(file, 'utf8'))
  if (id && String(data.id) !== id) throw new Error(`样本 ID 与文件名不符：${file}`)
  return data
}

export function readCharIndex() {
  return readFixture('character-index')
}
