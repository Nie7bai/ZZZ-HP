import { SCHEME_PACK_VERSION } from '../src/types/damageCalcHistory.ts'
import { convertV6SchemePack } from '@shared/schemeV6Conversion.js'
/**
 * 校验含旧字段的隔离方案包如何读入，
 * 以及真正承载招式条件的旧数据是否仍被拒。运行：npx vite-node scripts/test-scheme-pack-retired-fields.mjs
 */

import { IDBFactory } from 'fake-indexeddb'
import { createCalculatorStorage } from '../src/utils/calculatorStorage.ts'
import { importDamageCalcHistoryIntoStorage, exportDamageCalcHistoryFromStorage } from '../src/utils/damageCalcHistory.ts'

const store = createCalculatorStorage({ factory: new IDBFactory(), databaseName: 'retired-fields-import-v4' })
const importDamageCalcHistory = (text, options = {}) => importDamageCalcHistoryIntoStorage(text, { storage: store, mode: 'replace', ...options })
const exportDamageCalcHistory = () => exportDamageCalcHistoryFromStorage({ storage: store })
const { containsRetiredSkillData } = await import('../src/utils/retiredSkillFormat.ts')

let failed = 0
const check = (name, ok, detail = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + detail}`)
}

// 1) 旧扁平额外增益里的退役字段不再整包拦截（读取时本就丢弃）
const flatPack = {
  type: 'zzz-hp-schemes',
  version: SCHEME_PACK_VERSION,
  exportedAt: 1,
  dirs: {},
  schemes: {
    's:/克拉蕾/克珂丽-模拟词条分析配置': {
      id: 's:/克拉蕾/克珂丽-模拟词条分析配置',
      name: '克珂丽-模拟词条分析配置',
      folder: '/克拉蕾',
      savedAt: 1,
      customSkills: [],
      teamSlots: [{ agentId: 'alice' }],
      activeSlot: 0,
      slots: [{ flow: [] }],
      panelState: {
        extraGains: [
          { id: 'extra-1', name: '自定义增益', stat: 'inCombatDefPercent', value: 15,
            applySituation: 'global', scope: 'skill', applySlot: 0, applyTarget: 'self',
            skillCategory: 'special', skillSubcategoryId: null },
        ],
      },
    },
  },
}
check('旧扁平额外增益的退役字段不再被当作旧招式数据', containsRetiredSkillData(flatPack) === false)
const flatResult = (await importDamageCalcHistory(JSON.stringify(flatPack), { mode: 'replace' }))
check('这样的包能正常导入', flatResult.errors.length === 0, JSON.stringify(flatResult.errors))
check('方案确实进来了', flatResult.added === 1, flatResult.added)

// 2) 导出后不再带出该字段，可往返
const out = JSON.parse((await exportDamageCalcHistory([])))
const gain = out.schemes['s:/克拉蕾/克珂丽-模拟词条分析配置']?.panelState?.extraGains?.[0]
check('导出剥掉 skillCategory', gain != null && !Object.hasOwn(gain, 'skillCategory'))
check('导出的包能再导回去', (await importDamageCalcHistory(JSON.stringify(out), { mode: 'merge' })).errors.length === 0)

// 3) 真正承载招式条件的旧数据仍必须拒绝
const live = {
  type: 'zzz-hp-schemes', version: SCHEME_PACK_VERSION, exportedAt: 1, dirs: {},
  schemes: {
    's:/真旧': {
      id: 's:/真旧', name: '真旧', folder: '', savedAt: 1,
      customSkills: [],
      teamSlots: [{ agentId: 'alice' }], activeSlot: 0, slots: [{ flow: [] }],
      panelState: {
        extraGains: [{ id: 'g', name: 'n', applySlot: 0, sourceSlot: 0,
          effects: [{ id: 'e', kind: 'fixed', stat: 'dmgBonus', value: 10, skillCategory: 'special' }] }],
      },
    },
  },
}
check('效果对象上的退役字段仍判为旧数据', containsRetiredSkillData(live), true)
check('含该字段的包仍被拒绝', (await importDamageCalcHistory(JSON.stringify(live))).errors.length > 0, true)

// 4) 词条条目上的退役字段仍必须拒绝
const affix = {
  type: 'zzz-hp-schemes', version: SCHEME_PACK_VERSION, exportedAt: 1, dirs: {},
  schemes: {
    's:/词条': {
      id: 's:/词条', name: '词条', folder: '', savedAt: 1,
      customSkills: [],
      teamSlots: [{ agentId: 'alice' }], activeSlot: 0, slots: [{ flow: [] }],
      panelState: { affixPresets: [{ id: 'a1', target: 'gain:dmgBonus', perRoll: 15, skillCategory: 'basic' }] },
    },
  },
}
check('词条条目上的退役字段仍判为旧数据', containsRetiredSkillData(affix), true)
check('含该字段的词条包仍被拒绝', (await importDamageCalcHistory(JSON.stringify(affix))).errors.length > 0, true)

// 5) 附加伤害旧方案按原流程读入，新类型按现行招式定义往返。
const mainSkillId = 'sk-yanagi-disorder-mv0l7pqa'
const newSkill = {
  id: 't38-fixed-zero', agentId: 'yanagi', name: 'T38 附加测试', source: 'custom',
  damageType: 'additionalDamage', skillTypes: [], baseMult: 0,
  multiplierMode: 'fixed', multiplierCorrectionPercent: 80,
}
const groupId = 't38-kept-group'
const schemeId = 's:/T38 隔离方案'
const prepared = [
  { id: 't38-main', skillId: mainSkillId, skillSource: 'preset' },
  { id: 't38-group', skillGroupId: groupId, skillSource: 'custom' },
]
const flow = prepared.map(({ id }, index) => ({
  id: 't38-flow-' + index, preparedId: id, ownerAgentId: 'yanagi',
  count: index + 1, staggerPhase: 'normal', critMode: 'expected',
}))
const oldPack = {
  type: flatPack.type, version: 6, dirs: {},
  customSkills: [newSkill],
  skillGroups: [{
    id: groupId, agentId: 'yanagi', name: 'T38 旧组', source: 'custom',
    members: [{ skillId: mainSkillId, order: 0, count: 1, includeInFlow: true }],
  }],
  schemes: {
    [schemeId]: {
      id: schemeId, name: 'T38 隔离方案', folder: '', savedAt: 1,
      teamSlots: [{ agentId: 'yanagi' }], activeSlot: 0, slots: [{ prepared, flow }],
      panelState: {
        extraGains: [{
          id: 't38-extra', name: 'T38 含旧效果', applySlot: 'team', sourceSlot: 0,
          effects: [
            { id: 't38-legacy', kind: 'additionalDamage', stat: 'mastery', value: 3200 },
            { id: 't38-legal', kind: 'fixed', stat: 'atk', value: 99 },
          ],
        }],
      },
    },
  },
}
const before = await exportDamageCalcHistory([])
const converted = convertV6SchemePack(oldPack)
const isolated = converted.schemes[schemeId].flowVariants.variants[0]
check('旧版实际引用组的整套保留原文', isolated.kind === 'isolated' &&
  JSON.parse(isolated.rawJson).slots[0].prepared[1].skillGroupId === groupId)
const mixed = { ...flatPack, schemes: { ...flatPack.schemes,
  [schemeId]: { ...oldPack.schemes[schemeId], customSkills: [newSkill] } } }
const t38Import = await importDamageCalcHistory(JSON.stringify(mixed), { mode: 'merge' })
check('现行文件混入旧执行字段时整包拒绝', t38Import.errors.some(message=>message.includes('skillGroupId')))
const clean = value => { const parsed = JSON.parse(value); delete parsed.exportedAt; return JSON.stringify(parsed) }
check('拒绝不破坏库中原有记录', clean(before)===clean(await exportDamageCalcHistory([])))
if (failed) process.exitCode=1
