import type { Skill, SkillGroup } from '@/types/calculator'
import type { DamageCalcHistoryEntry, DamageCalcHistoryExport, DamageCalcWorkingDraft } from '@/types/damageCalcHistory'
import { convertV6Entry, convertV6SchemePack } from '@shared/schemeV6Conversion.js'
import { buildSkillDirectory, inspectSchemeFlows } from '@shared/skillFlowArchive.js'
import { schemeStructureIssue } from '@shared/schemeValidation.js'
import { DirectoryTree, decodeBody, type StoredBody, type StoredList } from './calculatorDirectory'
import { getDefaultCalculatorStorage, type CalculatorStorage, type CalculatorV4BatchCommitInput } from './calculatorStorage'
import { V6_DATABASE, readOriginalStores, serializeOriginalArchive } from './calculatorStorageMigration'
import { previewSchemeImport, importDamageCalcHistoryIntoStorage } from './damageCalcHistory'
import { stableJson } from '@shared/personalSkill.js'
import { schemeStorageKey, rewriteScheme } from './schemePack'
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

interface UpgradeOptions {
  chooseFlow?: typeof chooseV6Flow
  storage?: CalculatorStorage
  factory?: IDBFactory
  presetSkills: Skill[]
  presetGroups: SkillGroup[]
}

async function readV6(factory: IDBFactory) {
  if (typeof factory.databases === 'function' && !(await factory.databases()).some(db => db.name === V6_DATABASE)) {
    throw new Error('未找到 v6 方案库，请核对浏览器和站点')
  }
  const database = await readOriginalStores(factory, undefined, V6_DATABASE)
  return {
    database,
    backup: serializeOriginalArchive({ type: 'zzz-hp-scheme-recovery', source: V6_DATABASE, version: 6, database }),
  }
}

export async function exportV6Original(factory = globalThis.indexedDB) {
  return (await readV6(factory)).backup
}

function decodeSource({ database }: Awaited<ReturnType<typeof readV6>>) {
  const stores = database.stores
  const required = ['schemes', 'schemeList', 'directories', 'customSkills', 'customGroups', 'schemeQuarantine', 'draft', 'meta']
  if (database.version !== 1 || required.some(key => !stores[key])) throw new Error('v6 原库结构不完整，请取回原件核对')
  if (stores.meta!.values.find(row => row.key === 'schemePackVersion')?.value !== 6) {
    throw new Error('原库未明确标注方案包版本 6，请取回原件核对')
  }
  const tree = new DirectoryTree(stores.directories!.values)
  if (tree.errors.size) throw new Error('v6 原库目录损坏 ' + [...tree.errors.keys()].join('、'))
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
  if (sources.size !== summaries.size) throw new Error('v6 原库方案列表和正文数量不一致')
  const current = stores.meta!.values.find(row => row.key === 'currentSchemeId')?.value
  const parts = new Map(stores.draft!.values.map(row => [row.part, row]))
  const body = parts.get('body')?.body
  const slots = parts.get('slots')
  const draft = body || slots ? {
    ...body, savedAt: parts.get('meta')?.savedAt ?? 0,
    ...(slots?.present && (slots.flowVariants !== undefined ? { flowVariants: slots.flowVariants } : { slots: slots.slots })),
  } as DamageCalcWorkingDraft : null
  if (current && !sources.has(current)) throw new Error('v6 当前方案不存在 ' + current)
  const pack: DamageCalcHistoryExport = {
    type: 'zzz-hp-schemes', version: 6, exportedAt: Date.now(), dirs, schemes,
    customSkills: stores.customSkills!.values, skillGroups: stores.customGroups!.values,
    currentId: sources.get(current)?.key ?? null,
  }
  return { pack, draft, sources, quarantine: stores.schemeQuarantine!.values as SchemeQuarantineRecord[] }
}

export function convertV6File(pack: DamageCalcHistoryExport, presetSkills: Skill[], chooseFlow?: typeof chooseV6Flow) {
  const notices: string[] = []
  if (pack?.version !== 6 || (pack.customSkills !== undefined && !Array.isArray(pack.customSkills))) {
    throw new Error('请提供明确标注版本 6 且依赖完整的方案包')
  }
  const directory = buildSkillDirectory(presetSkills, pack.customSkills ?? [])
  const converted = convertV6SchemePack(pack, { directory, notices, chooseFlow }) as DamageCalcHistoryExport
  return { converted, notices, directory, chooseFlow }
}

function recoverDraft(source: ReturnType<typeof decodeSource>, conversion: ReturnType<typeof convertV6File>) {
  const { draft, sources } = source
  const { converted, notices, directory } = conversion
  if (!draft) return null
  try {
    const original = sources.get(draft.loadedSchemeId)
    const basis = original && converted.schemes[original.key]
    if (original && (!Number.isSafeInteger(original.revision) || original.revision < 1 || draft.loadedSchemeRevision !== original.revision)) {
      throw new Error('关联方案修订缺失或已变化，无法确认原编辑依据')
    }
    const next = convertV6Entry(draft, { notices, directory, chooseFlow: conversion.chooseFlow }) as DamageCalcWorkingDraft
    const { loadedSchemeId, loadedSchemeRevision: _revision, ...content } = next
    if (loadedSchemeId && !basis && (content.panelState == null || (content.slots === undefined && content.flowVariants === undefined))) {
      throw new Error('缺少草稿关联方案 ' + loadedSchemeId)
    }
    if (basis && content.slots === undefined && content.flowVariants === undefined) {
      content.preparation = basis.preparation
      if (basis.flowVariants !== undefined) content.flowVariants = basis.flowVariants
      else content.slots = basis.slots
    }
    const folder = '/v6 草稿恢复'
    const name = '工作草稿-' + draft.savedAt
    const id = schemeStorageKey(folder, name)
    const entry = { ...content, panelState: content.panelState ?? basis?.panelState, id, name, folder, order: 0 }
    const issue = schemeStructureIssue(entry) || inspectSchemeFlows(entry, directory).blockingReason
    if (issue || !Array.isArray(content.teamSlots)) throw new Error(issue || '队伍信息缺失')
    return {
      entry: entry as DamageCalcHistoryEntry,
      clientKey: original?.key,
      draft: { ...next, loadedSchemeId: '', loadedSchemeRevision: undefined },
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    notices.push('工作草稿保留在 v6 原件中，未自动恢复。' + String(error))
    return null
  }
}

/** 预检只读。确认后再核对原件和目标版本，草稿、当前项与依赖使用同一事务。 */
export async function previewV6Upgrade({
  chooseFlow, storage = getDefaultCalculatorStorage(), factory = globalThis.indexedDB, presetSkills, presetGroups,
}: UpgradeOptions) {
  const original = await readV6(factory)
  const source = decodeSource(original)
  const conversion = convertV6File(source.pack, presetSkills, chooseFlow)
  const { converted, notices } = conversion
  const recovery = recoverDraft(source, conversion)
  const target = await storage.readFullSnapshot()
  const catalog = await storage.readCatalogSnapshot()
  if (catalog.issues.length) throw new Error('目标目录存在异常，请先核对本机方案库')
  const existing = new Map<string, SchemeQuarantineRecord>()
  for (const item of catalog.quarantinedSchemes) {
    if (!item.id.startsWith('v6:') && !item.id.startsWith('v6-rejected:')) continue
    const previous = await storage.readQuarantineRecord(item.id)
    if (!previous) throw new Error('隔离区已变化，请重新预检')
    existing.set(item.id, previous)
  }
  const quarantine = source.quarantine.map(item => ({ ...item, id: 'v6:' + item.id }))
  const merge = Boolean(target.draft || target.currentSchemeId || target.schemeList.length ||
    Object.keys(target.directories).length || target.customSkills.length || target.customGroups.length || catalog.quarantinedSchemes.length)
  let candidate
  if (merge && recovery) {
    const { entry, clientKey, draft } = recovery
    let key = entry.id
    for (let suffix = 2; Object.hasOwn(converted.schemes, key); suffix++) key = schemeStorageKey(entry.folder, entry.name + '-' + suffix)
    converted.schemes[key] = { ...entry, id: key, name: key.slice(key.lastIndexOf('/') + 1) }
    const previous = target.draft
    const linked = previous?.loadedSchemeId && target.store.schemes[previous.loadedSchemeId]
    candidate = {
      key,
      matches(map: Record<string, string>) {
        if (!previous) return false
        if (clientKey) {
          const basis = converted.schemes[clientKey]
          if (!linked || !basis || schemeStorageKey(linked.folder, linked.name) !== clientKey ||
            stableJson({ ...linked, id: clientKey }) !== stableJson(rewriteScheme(basis, map))) return false
        } else if (previous.loadedSchemeId) return false
        return stableJson({ ...previous, loadedSchemeId: '', loadedSchemeRevision: undefined }) === stableJson(rewriteScheme(draft, map))
      },
    }
  }
  const json = JSON.stringify(converted)
  const options = { storage, recovery: candidate, mode: merge ? 'merge' as const : 'replace' as const, presetSkills, presetGroups }
  const preview = await previewSchemeImport(json, { ...options, expected: target })
  if (preview.errors.length) throw new Error([...notices, ...preview.errors].join('；'))
  notices.push(...preview.notices)
  function transformBatch(changes: CalculatorV4BatchCommitInput) {
    const rejected = (changes.quarantine ?? []).map(item => ({ ...item, id: 'v6-rejected:' + item.sourceKey,
      raw: source.pack.schemes[item.sourceKey] ?? item.raw,
    }))
    const records = new Map(existing)
    const additions: SchemeQuarantineRecord[] = []
    for (const item of [...rejected, ...quarantine]) {
      let id = item.id
      for (let suffix = 2; records.has(id); suffix++) {
        const previous = records.get(id)!
        if (stableJson(previous) === stableJson({ ...item, id })) break
        id = item.id + '-' + suffix
      }
      if (records.has(id)) continue
      const addition = { ...item, id }
      records.set(id, addition)
      additions.push(addition)
    }
    const result = { ...changes, quarantine: additions }
    if (merge) return result
    const has = (key?: string | null) => key && changes.createSchemes?.some(row => row.clientKey === key)
    result.currentSchemeClientKey = has(converted.currentId) ? converted.currentId! : undefined
    result.currentSchemeId = result.currentSchemeClientKey ? undefined : null
    if (recovery) {
      if (recovery.clientKey && !has(recovery.clientKey)) throw new Error('草稿关联方案已隔离，请保留原件并单独恢复')
      result.draft = { draft: recovery.draft }
      result.draftSchemeClientKey = recovery.clientKey
    }
    return result
  }
  return {
    backup: original.backup, merge, notices, count: Object.keys(converted.schemes).length - Number(!!preview.recoverySkipped),
    async commit() {
      if (await exportV6Original(factory) !== original.backup) throw new Error('v6 原库已变化，请重新取回并核对')
      const report = await importDamageCalcHistoryIntoStorage(json, { ...options, expected: preview.expected, transformBatch })
      if (report.errors.length) throw new Error(report.errors.join('；'))
      return report
    },
  }
}
