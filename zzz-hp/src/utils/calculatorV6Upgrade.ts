import type { Skill, SkillGroup } from '@/types/calculator'
import type { DamageCalcHistoryEntry, DamageCalcHistoryExport } from '@/types/damageCalcHistory'
import { convertV6SchemePack } from '@shared/schemeV6Conversion.js'
import { buildSkillDirectory } from '@shared/skillFlowArchive.js'
import { convertV8SchemePack } from '@shared/schemeV8Conversion.js'
import { convertV7SchemePack } from '@shared/schemeV7Conversion.js'
import { DirectoryTree, decodeBody, type StoredBody, type StoredList } from './calculatorDirectory'
import { getDefaultCalculatorStorage, type CalculatorStorage, type CalculatorV4BatchCommitInput } from './calculatorStorage'
import { UPGRADE_DATABASES, type UpgradeVersion, earlierUpgradeFromMeta, readSavedUpgrade, readOriginalStores, serializeOriginalArchive } from './calculatorStorageMigration'
import { previewSchemeImport, importDamageCalcHistoryIntoStorage } from './damageCalcHistory'
import { schemeStorageKey } from './schemePack'
import type { SchemeQuarantineRecord } from './schemeQuarantine'

export interface UpgradeFlowChoice {
  name: string
  options: { id: string; name: string }[]
}

export function chooseUpgradeFlow({ name, options }: UpgradeFlowChoice) {
  const list = options.map((item, i) => (i + 1) + '. ' + item.name + '（' + item.id + '）')
  const value = window.prompt([name + ' 的原活动流程不可用。请输入要打开的流程序号，取消则停止升级。', ...list].join('\n'))
  const choice = value && /^[1-9]\d*$/.test(value) && options[Number(value) - 1]
  if (!choice) throw new DOMException('未选择有效流程，升级已停止', 'AbortError')
  return choice.id
}

type OldPack = DamageCalcHistoryExport & { customSkills?: Skill[]; skillGroups?: SkillGroup[] }
interface UpgradeOptions {
  version?: UpgradeVersion
  chooseFlow?: typeof chooseUpgradeFlow
  storage?: CalculatorStorage
  factory?: IDBFactory
  presetSkills: Skill[]
}

async function readOriginal(factory: IDBFactory, version: UpgradeVersion) {
  const name = UPGRADE_DATABASES[version]
  if (typeof factory.databases === 'function' && !(await factory.databases()).some(db => db.name === name)) {
    throw new Error('未找到 v' + version + ' 方案库，请核对浏览器和站点')
  }
  const database = await readOriginalStores(factory, undefined, name)
  return {
    database, version,
    backup: serializeOriginalArchive({ type: 'zzz-hp-scheme-recovery', source: name, version, database }),
  }
}

export async function exportV6Original(factory = globalThis.indexedDB) {
  return (await readOriginal(factory, 6)).backup
}

function decodeSource({ database, version }: Awaited<ReturnType<typeof readOriginal>>) {
  const stores = database.stores
  const required = ['schemes', 'schemeList', 'directories', 'schemeQuarantine', 'draft', 'meta']
  if (version < 8) required.push('customSkills', 'customGroups')
  if (database.version !== 1 || required.some(key => !stores[key])) throw new Error('旧版原库结构不完整，请取回原件核对')
  if (stores.meta!.values.find(row => row.key === 'schemePackVersion')?.value !== version) {
    throw new Error('原库未明确标注方案包版本 ' + version + '，请取回原件核对')
  }
  if (version === 8 && stores.draft!.keys.some(key => key !== 'meta')) {
    throw new Error('v8 库中仍有草稿。请先在旧版另存正式方案，或导出正式方案文件独立转换。原件仍可取回。')
  }
  const tree = new DirectoryTree(stores.directories!.values)
  if (tree.errors.size) throw new Error('旧版原库目录损坏 ' + [...tree.errors.keys()].join('、'))
  const dirs = Object.fromEntries([...tree.paths].filter(([, path]) => path).map(([id, path]) => {
    const { createdAt, order } = tree.nodes.get(id)!
    return [path, { createdAt, order }]
  }))
  const schemes: Record<string, DamageCalcHistoryEntry> = Object.create(null)
  const sources = new Map<string, string>()
  const summaries = new Map((stores.schemeList!.values as StoredList[]).map(row => [row.id, row]))
  for (const row of stores.schemes!.values as StoredBody[]) {
    const { entry } = decodeBody(tree, row)
    const key = schemeStorageKey(entry.folder, entry.name)
    if (schemes[key] || row.id !== entry.id || summaries.get(row.id)?.parentId !== row.parentId) {
      throw new Error('原库方案位置重复或身份冲突 ' + row.id)
    }
    sources.set(row.id, key)
    schemes[key] = { ...entry, id: key }
  }
  if (sources.size !== summaries.size) throw new Error('旧版原库方案列表和正文数量不一致')
  const current = stores.meta!.values.find(row => row.key === 'currentSchemeId')?.value
  if (current && !sources.has(current)) throw new Error('旧版当前方案不存在 ' + current)
  const pack: OldPack = {
    type: 'zzz-hp-schemes', version, exportedAt: Date.now(), dirs, schemes,
    ...(version < 8 && { customSkills: stores.customSkills!.values, skillGroups: stores.customGroups!.values }),
    currentId: sources.get(current) ?? null,
  }
  return { pack, quarantine: stores.schemeQuarantine!.values as SchemeQuarantineRecord[] }
}

export function convertV6File(pack: OldPack, presetSkills: Skill[], chooseFlow?: typeof chooseUpgradeFlow) {
  const notices: string[] = []
  if (pack?.version !== 6 || (pack.customSkills !== undefined && !Array.isArray(pack.customSkills))) {
    throw new Error('请提供明确标注版本 6 且依赖完整的方案包')
  }
  const directory = buildSkillDirectory(presetSkills, [])
  const converted = convertV6SchemePack(pack, { directory, notices, chooseFlow }) as OldPack
  return { converted, notices }
}

export async function readUpgradeHistory(version: UpgradeVersion, storage = getDefaultCalculatorStorage(), factory = globalThis.indexedDB) {
  const archive = await readSavedUpgrade(version, storage, factory)
  if (!archive) throw new Error('没有该版本的升级记录，请先取回原件')
  return archive.history
}

export async function originalForDownload(version: UpgradeVersion, storage = getDefaultCalculatorStorage(), factory = globalThis.indexedDB) {
  return (await readSavedUpgrade(version, storage, factory))?.backup ?? (await readOriginal(factory, version)).backup
}

async function convertSavedSchemes(pack: OldPack, presetSkills: Skill[], chooseFlow?: typeof chooseUpgradeFlow) {
  const source = pack?.version === 6 ? convertV6File(pack, presetSkills, chooseFlow) : { converted:pack, notices:[] }
  const v8 = source.converted?.version === 8
    ? { pack: source.converted, notices: [], unassigned: [], skillGroups: [], rejected: [] }
    : convertV7SchemePack(source.converted, { presetSkills })
  const result = await convertV8SchemePack(v8.pack, { presetSkills, chooseFlow, sourceVersion: pack.version })
  return {
    pack: result.pack, unassigned: v8.unassigned, skillGroups: v8.skillGroups,
    rejected: [...v8.rejected, ...result.rejected],
    notices: [...source.notices, ...v8.notices, ...result.notices],
  }
}

export async function upgradeFile(pack: OldPack, presetSkills: Skill[], chooseFlow?: typeof chooseUpgradeFlow) {
  const result = await convertSavedSchemes(pack, presetSkills, chooseFlow)
  const { unassigned, skillGroups, rejected } = result
  if (rejected.length && !Object.keys(result.pack.schemes).length) {
    throw new Error('没有可用方案，不生成空白覆盖文件。请保留原文件。' + result.notices.join('；'))
  }
  return { converted: result.pack as DamageCalcHistoryExport, notices: result.notices,
    history: unassigned.length || skillGroups.length || rejected.length
      ? serializeOriginalArchive({ type:'zzz-hp-scheme-recovery', unassigned, skillGroups, rejected, original:pack })
      : null }
}

export async function previewBrowserUpgrade({
  version = 8, chooseFlow, storage = getDefaultCalculatorStorage(), factory = globalThis.indexedDB,
  presetSkills,
}: UpgradeOptions) {
  const previous = await readSavedUpgrade(version, storage, factory)
  if (previous) throw new Error('该来源已执行过升级，请从历史记录取回原件或转换文件副本，避免重复导入')
  const original = await readOriginal(factory, version)
  const source = decodeSource(original)
  const result = await convertSavedSchemes(source.pack, presetSkills, chooseFlow)
  const converted = result.pack as DamageCalcHistoryExport
  if (result.rejected.length && !Object.keys(converted.schemes).length) {
    throw new Error('没有可用方案，原库保留。' + result.notices.join('；'))
  }
  // v8 中可能已保存过升级时冻结的原件。保留目标已有的历史，缺少的随本次升级原子写入。
  const earlierArchives: import('./calculatorStorage').UpgradeArchive[] = []
  if (version === 8) {
    for (const prior of [6, 7] as const) {
      const old = earlierUpgradeFromMeta(original.database.stores.meta!.values, prior)
      if (old && !await storage.hasUpgradeArchive(prior)) earlierArchives.push(old)
    }
  }
  const notices = ['只升级正式方案，不升级旧草稿。未保存的修改请先在旧版另存为方案。', ...result.notices]
  const target = await storage.readSchemeSnapshot({ checkDraftPresence: true })
  const catalog = await storage.readCatalogSnapshot()
  if (catalog.issues.length) throw new Error('目标目录存在异常，请先核对本机方案库')
  const merge = Boolean(target.hasDraft || target.currentSchemeId || target.schemeList.length ||
    Object.keys(target.directories).length || catalog.quarantinedSchemes.length)
  const summary = '待处理方案 ' + result.rejected.length + '，仅留档招式 ' + result.unassigned.length +
    '，历史组 ' + result.skillGroups.length + '，原隔离记录 ' + source.quarantine.length
  const history = serializeOriginalArchive({ type:'zzz-hp-scheme-recovery', version,
    unassigned:result.unassigned, skillGroups:result.skillGroups, rejected:result.rejected,
    quarantine:source.quarantine, notices,
  })
  function transformBatch(changes: CalculatorV4BatchCommitInput): CalculatorV4BatchCommitInput {
    const next = { ...changes, earlierArchives, upgradeArchive:{ key:'upgrade-v' + version, backup:original.backup, history },
      expected:{...changes.expected, draftRevision:target.draftRevision, storeRevision:target.storeRevision} }
    if (!merge) {
      next.currentSchemeClientKey = converted.currentId ?? undefined
      next.currentSchemeId = converted.currentId ? undefined : null
    }
    return next
  }
  const json = JSON.stringify(converted)
  const options = { storage, mode:merge ? 'merge' as const : 'replace' as const, presetSkills,transformBatch }
  const preview = await previewSchemeImport(json,{...options,expected:target})
  if (preview.errors.length) throw new Error([...notices,...preview.errors].join('；'))
  notices.push(...preview.notices)
  return { backup:original.backup, merge, notices, summary, count:Object.keys(converted.schemes).length, history,
    async commit() {
      if (version !== 8 && await readSavedUpgrade(version, storage, factory)) {
        throw new Error('该来源已执行过升级，请重新预检')
      }
      if ((await readOriginal(factory,version)).backup !== original.backup) throw new Error('原库已变化，请重新预检')
      const report = await importDamageCalcHistoryIntoStorage(json,{...options,expected:preview.expected})
      if (report.errors.length) throw new Error(report.errors.join('；'))
      return report
    },
  }
}
