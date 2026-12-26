import type { Skill, SkillGroup } from '@/types/calculator'
import type { DamageCalcHistoryEntry, DamageCalcHistoryExport, DamageCalcWorkingDraft } from '@/types/damageCalcHistory'
import { convertV6Entry, convertV6SchemePack } from '@shared/schemeV6Conversion.js'
import { buildSkillDirectory } from '@shared/skillFlowArchive.js'
import { convertV7SchemePack } from '@shared/schemeV7Conversion.js'
import { DirectoryTree, decodeBody, type StoredBody, type StoredList } from './calculatorDirectory'
import { getDefaultCalculatorStorage, type CalculatorStorage, type CalculatorV4BatchCommitInput } from './calculatorStorage'
import { V7_DATABASE, V6_DATABASE, readOriginalStores, serializeOriginalArchive } from './calculatorStorageMigration'
import { previewSchemeImport, importDamageCalcHistoryIntoStorage } from './damageCalcHistory'
import { schemeStorageKey } from './schemePack'
import type { SchemeQuarantineRecord } from './schemeQuarantine'

export interface V6FlowChoice {
  name: string
  options: { id: string; name: string }[]
}

export function chooseV6Flow({ name, options }: V6FlowChoice) {
  const list = options.map((item, i) => (i + 1) + '. ' + item.name + '（' + item.id + '）')
  const value = window.prompt([name + ' 的原活动流程不可用。请输入要打开的流程序号，取消则停止升级。', ...list].join('\n'))
  const choice = value && /^[1-9]\d*$/.test(value) && options[Number(value) - 1]
  if (!choice) throw new DOMException('未选择有效流程，升级已停止', 'AbortError')
  return choice.id
}

type OldPack = DamageCalcHistoryExport & { customSkills?: Skill[]; skillGroups?: SkillGroup[] }
interface UpgradeOptions {
  version?: 6 | 7
  chooseFlow?: typeof chooseV6Flow
  storage?: CalculatorStorage
  factory?: IDBFactory
  presetSkills: Skill[]
}

async function readOriginal(factory: IDBFactory, version: 6 | 7) {
  const name = version === 7 ? V7_DATABASE : V6_DATABASE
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
  const required = ['schemes', 'schemeList', 'directories', 'customSkills', 'customGroups', 'schemeQuarantine', 'draft', 'meta']
  if (database.version !== 1 || required.some(key => !stores[key])) throw new Error('旧版原库结构不完整，请取回原件核对')
  if (stores.meta!.values.find(row => row.key === 'schemePackVersion')?.value !== version) {
    throw new Error('原库未明确标注方案包版本 ' + version + '，请取回原件核对')
  }
  const tree = new DirectoryTree(stores.directories!.values)
  if (tree.errors.size) throw new Error('旧版原库目录损坏 ' + [...tree.errors.keys()].join('、'))
  const dirs = Object.fromEntries([...tree.paths].filter(([, path]) => path).map(([id, path]) => {
    const { createdAt, order } = tree.nodes.get(id)!
    return [path, { createdAt, order }]
  }))
  const schemes: Record<string, DamageCalcHistoryEntry> = Object.create(null)
  const sources = new Map<string, { key: string; revision: number }>()
  const summaries = new Map((stores.schemeList!.values as StoredList[]).map(row => [row.id, row]))
  for (const row of stores.schemes!.values as StoredBody[]) {
    const { entry, revision } = decodeBody(tree, row)
    const key = schemeStorageKey(entry.folder, entry.name)
    if (schemes[key] || row.id !== entry.id || summaries.get(row.id)?.parentId !== row.parentId) {
      throw new Error('原库方案位置重复或身份冲突 ' + row.id)
    }
    sources.set(row.id, { key, revision })
    schemes[key] = { ...entry, id: key }
  }
  if (sources.size !== summaries.size) throw new Error('旧版原库方案列表和正文数量不一致')
  const current = stores.meta!.values.find(row => row.key === 'currentSchemeId')?.value
  const parts = new Map(stores.draft!.values.map(row => [row.part, row]))
  const body = parts.get('body')?.body
  const slots = parts.get('slots')
  const draft = body || slots ? {
    ...body, savedAt: parts.get('meta')?.savedAt ?? 0,
    ...(slots?.present && (slots.flowVariants !== undefined ? { flowVariants: slots.flowVariants } : { slots: slots.slots })),
  } as DamageCalcWorkingDraft : null
  if (current && !sources.has(current)) throw new Error('旧版当前方案不存在 ' + current)
  const pack: OldPack = {
    type: 'zzz-hp-schemes', version, exportedAt: Date.now(), dirs, schemes,
    customSkills: stores.customSkills!.values, skillGroups: stores.customGroups!.values,
    currentId: sources.get(current)?.key ?? null,
  }
  return { pack, draft, sources, quarantine: stores.schemeQuarantine!.values as SchemeQuarantineRecord[] }
}

export function convertV6File(pack: OldPack, presetSkills: Skill[], chooseFlow?: typeof chooseV6Flow) {
  const notices: string[] = []
  if (pack?.version !== 6 || (pack.customSkills !== undefined && !Array.isArray(pack.customSkills))) {
    throw new Error('请提供明确标注版本 6 且依赖完整的方案包')
  }
  const directory = buildSkillDirectory(presetSkills, pack.customSkills ?? [])
  const converted = convertV6SchemePack(pack, { directory, notices, chooseFlow }) as OldPack
  return { converted, notices, directory, chooseFlow }
}

export async function readUpgradeHistory(version: 6 | 7, storage = getDefaultCalculatorStorage()) {
  const archive = await storage.readUpgradeArchive(version)
  if (!archive) throw new Error('没有该版本的升级记录，请先取回原件')
  return archive.history
}

export async function originalForDownload(version: 6 | 7, storage = getDefaultCalculatorStorage(), factory = globalThis.indexedDB) {
  return (await storage.readUpgradeArchive(version))?.backup ?? (await readOriginal(factory, version)).backup
}

export function upgradeFile(pack: OldPack, presetSkills: Skill[], chooseFlow?: typeof chooseV6Flow) {
  const intermediate = pack.version === 6 ? convertV6File(pack, presetSkills, chooseFlow) : { converted: pack, notices: [] }
  const result = convertV7SchemePack(intermediate.converted, { presetSkills })
  const { unassigned, skillGroups, rejected } = result
  if (rejected.length && !Object.keys(result.pack.schemes).length) {
    throw new Error('没有可用方案，不生成空白覆盖文件。请保留原文件。' + result.notices.join('；'))
  }
  return { converted: result.pack as DamageCalcHistoryExport, notices: [...intermediate.notices, ...result.notices],
    history: unassigned.length || skillGroups.length || rejected.length
      ? serializeOriginalArchive({ type:'zzz-hp-scheme-recovery', unassigned, skillGroups, rejected, original:pack })
      : null }
}

export async function previewBrowserUpgrade({
  version = 7, chooseFlow, storage = getDefaultCalculatorStorage(), factory = globalThis.indexedDB,
  presetSkills,
}: UpgradeOptions) {
  const original = await readOriginal(factory, version)
  const previous = await storage.readUpgradeArchive(version)
  if (previous) throw new Error('该来源已执行过升级，请从历史记录取回原件或转换文件副本，避免重复导入')
  const source = decodeSource(original)
  const input = version === 6 ? convertV6File(source.pack, presetSkills, chooseFlow)
    : { converted:source.pack, notices:[] as string[], directory:buildSkillDirectory(presetSkills,source.pack.customSkills ?? []) }
  const notices = input.notices
  const basis = source.draft && source.sources.get(source.draft.loadedSchemeId)
  let link = basis && basis.revision > 0 && basis.revision === source.draft?.loadedSchemeRevision ? basis.key : undefined
  let draft = source.draft
  if (draft) {
    if (version === 6) draft = convertV6Entry(draft, { notices, directory:input.directory, chooseFlow }) as DamageCalcWorkingDraft
    const saved = link ? input.converted.schemes[link] : undefined
    if (saved && draft.slots === undefined && draft.flowVariants === undefined) {
      draft.preparation = saved.preparation
      draft.slots = saved.slots
      draft.flowVariants = saved.flowVariants
    }
    if (draft.panelState == null && saved) draft.panelState = saved.panelState
    if (!draft.panelState || !Array.isArray(draft.teamSlots)) {
      draft = null
      notices.push('草稿资料不完整，仅保留原件')
    }
  }
  const result = convertV7SchemePack(input.converted, { presetSkills, draft })
  const converted = result.pack as DamageCalcHistoryExport
  const recovered = result.draft as DamageCalcWorkingDraft | null
  if (link && !converted.schemes[link]) link = undefined
  if (recovered) {
    if (recovered.loadedSchemeId && !link) notices.push('无法确认草稿来源，按独立草稿保留')
    recovered.loadedSchemeId = ''
    delete recovered.loadedSchemeRevision
  }
  const target = await storage.readFullSnapshot()
  const catalog = await storage.readCatalogSnapshot()
  if (catalog.issues.length) throw new Error('目标目录存在异常，请先核对本机方案库')
  const merge = Boolean(target.draft || target.currentSchemeId || target.schemeList.length ||
    Object.keys(target.directories).length || catalog.quarantinedSchemes.length)
  notices.push(...result.notices, '待处理方案 ' + result.rejected.length + '，原隔离记录 ' + source.quarantine.length,
    recovered ? (merge ? '旧草稿仅保存至升级历史，可单独取回' : '恢复旧草稿') : '无可恢复草稿')
  const summary = '待处理方案 ' + result.rejected.length + '，仅留档招式 ' + result.unassigned.length +
    '，历史组 ' + result.skillGroups.length + '，原隔离记录 ' + source.quarantine.length
  const history = serializeOriginalArchive({ type:'zzz-hp-scheme-recovery', version,
    unassigned:result.unassigned, skillGroups:result.skillGroups, rejected:result.rejected,
    quarantine:source.quarantine, draft:merge ? recovered : null, notices,
    draftSkillIds:recovered?.customSkills.map(s=>s.id) ?? [],
    assignments:Object.entries(converted.schemes).map(([key,e])=>({ key, skillIds:e.customSkills.map(s=>s.id) })),
  })
  function transformBatch(changes: CalculatorV4BatchCommitInput): CalculatorV4BatchCommitInput {
    const next = { ...changes, upgradeArchive:{ key:'upgrade-v' + version, backup:original.backup, history },
      expected:{...changes.expected, draftRevision:target.draftRevision, storeRevision:target.storeRevision} }
    if (!merge) {
      next.currentSchemeClientKey = converted.currentId ?? undefined
      next.currentSchemeId = converted.currentId ? undefined : null
      if (recovered) {
        next.draft = {draft:recovered}
        next.draftSchemeClientKey = link
      }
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
      if ((await readOriginal(factory,version)).backup !== original.backup) throw new Error('原库已变化，请重新预检')
      const report = await importDamageCalcHistoryIntoStorage(json,{...options,expected:preview.expected})
      if (report.errors.length) throw new Error(report.errors.join('；'))
      return report
    },
  }
}
