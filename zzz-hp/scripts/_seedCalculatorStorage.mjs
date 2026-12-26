const defaultPreset = { id: 'fixture-skill', source: 'preset', name: '预设招式', damageType: 'normal',
  skillTypes: ['basic'], multiplierMode: 'fixed', baseMult: 100 }

export function withFixtureCatalog(storage, skill = defaultPreset, customRevision = 0) {
  storage.attachSkillCatalog(() => ({ ready: true, presetSkills: [skill], customRevision }))
  return storage
}

export function fixtureSlot(...rowIds) {
  return {
    prepared: [{ id: 'p', skillId: defaultPreset.id, skillSource: 'preset' }],
    flow: rowIds.map(id => ({ id, count: 1, preparedId: 'p' })),
  }
}

/** 用正式事务构造当前版本的本机测试数据。 */
export async function seedCalculatorStorage(storage, { data }) {
  const {store, loadedSchemeId, draft, customSkills, customGroups} = data
  const dirs = new Map(Object.entries(store.dirs ?? {}))
  const createSchemes = Object.entries(store.schemes ?? {}).map(([clientKey,entry]) => {
    for (let path=entry.folder; path; path=path.slice(0, path.lastIndexOf('/'))) {
      if (!dirs.has(path)) dirs.set(path,{createdAt:1,order:0})
    }
    return {clientKey,entry}
  })
  const snapshot = await storage.readVersion()
  const result = await storage.commitSchemeIdentityBatchV4({
    createSchemes,
    directories: {put: Array.from(dirs, ([path,meta])=>({path, ...meta}))},
    ...(loadedSchemeId ? { currentSchemeClientKey: loadedSchemeId } : {}),
    expected: snapshot,
    customSkills: {put:customSkills ?? []},
    customGroups: {put:customGroups ?? []},
  })
  if (draft) {
    const match=result.created.find(item=>item.clientKey===draft.loadedSchemeId)
    await storage.saveWorkingDraftV4({expectedDraftRevision:result.draftRevision, draft: {
      ...draft,loadedSchemeId:match?.entry.id ?? '',loadedSchemeRevision:match?.schemeRevision,
    }})
  }
  return result
}
