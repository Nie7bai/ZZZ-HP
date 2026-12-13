/**
 * 旧版浏览器存档（localStorage 键值）纯解码入口的公共部分。
 *
 * 三个旧存档模块（方案库 / 草稿、自建招式、自建技能组）的公开读取入口都改由各自的
 * `decodeLegacy*` 纯函数承担转换与校验；这里只提供统一的「来源可定位」错误类型和
 * 原始字符串解析，不读写 localStorage、不接触 IndexedDB。
 */

/**
 * 解码模式：`strict` 供迁移入口使用（坏值一律抛可定位错误）；
 * `lenient` 只供旧公开读取入口复用同一套核心规则并保留原有的跳过容错。
 */
export type LegacyDecodeMode = 'strict' | 'lenient'

/** 旧存档类别；同时决定错误信息里显示的浏览器键名 */
export type LegacyStorageSource = 'schemes' | 'draft' | 'customSkills' | 'customSkillGroups'

const LEGACY_SOURCE_KEYS: Record<LegacyStorageSource, string> = {
  schemes: 'zzz-hp-damage-calc-history',
  draft: 'zzz-hp-damage-calc-draft',
  customSkills: 'zzz-hp-skill-library-custom',
  customSkillGroups: 'zzz-hp-skill-groups-custom',
}

/** 一条可定位到记录的解码问题：序号、记录 ID（能取到才有）、说明 */
export interface LegacyStorageDecodeIssue {
  index?: number
  id?: string
  message: string
}

/** 旧存档解码失败。携带来源键、来源类别与逐条问题，便于迁移报告定位。 */
export class LegacyStorageDecodeError extends Error {
  readonly source: LegacyStorageSource
  readonly sourceKey: string
  readonly issues: LegacyStorageDecodeIssue[]
  /** 出问题的记录 ID（去重、非空），没有可定位 ID 时为空数组 */
  readonly ids: string[]

  constructor(
    source: LegacyStorageSource,
    message: string,
    issues: LegacyStorageDecodeIssue[] = [],
  ) {
    super(`读取旧存档 ${LEGACY_SOURCE_KEYS[source]} 失败：${message}`)
    this.name = 'LegacyStorageDecodeError'
    this.source = source
    this.sourceKey = LEGACY_SOURCE_KEYS[source]
    this.issues = issues
    this.ids = Array.from(
      new Set(issues.map((issue) => (issue.id ?? '').trim()).filter((id) => id !== '')),
    )
  }
}

/** 逐条问题的可读文本（形如「第 1 条（id）：说明」），供错误信息与界面提示复用 */
export function formatLegacyDecodeIssues(issues: LegacyStorageDecodeIssue[]): string {
  return issues
    .map((issue) => {
      const position = issue.index == null ? '' : `第 ${issue.index + 1} 条`
      const id = issue.id ? `（${issue.id}）` : ''
      return `${position}${id}${issue.message}`
    })
    .join('；')
}

/**
 * 解析旧键原始字符串。调用方已区分「键缺失」（仅 null）后再进入这里，
 * 因此这里的任何失败都代表已有值不可读取。
 */
export function parseLegacyStorageJson(raw: string, source: LegacyStorageSource): unknown {
  try {
    return JSON.parse(raw) as unknown
  } catch (error) {
    throw new LegacyStorageDecodeError(source, '不是合法 JSON', [
      { message: error instanceof Error ? error.message : 'JSON 解析失败' },
    ])
  }
}