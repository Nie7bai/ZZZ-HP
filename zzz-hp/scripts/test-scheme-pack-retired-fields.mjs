/**
 * 校验：桌面那份真实方案包（含旧扁平 extraGains 的退役字段）现在能否导入，
 * 以及真正承载招式条件的旧数据是否仍被拒。运行：npx vite-node scripts/test-scheme-pack-retired-fields.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const storage = new Map()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    get length() { return storage.size },
    clear: () => storage.clear(),
    getItem: (key) => storage.get(String(key)) ?? null,
    key: (index) => [...storage.keys()][index] ?? null,
    removeItem: (key) => storage.delete(String(key)),
    setItem: (key, value) => storage.set(String(key), String(value)),
  },
})

const { importDamageCalcHistory, exportDamageCalcHistory } = await import(
  '../src/utils/damageCalcHistory.ts'
)
const { containsRetiredSkillData } = await import('../src/utils/retiredSkillFormat.ts')

let failed = 0
const check = (name, ok, detail = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + detail}`)
}

// 1) 旧扁平额外增益里的退役字段不再整包拦截（读取时本就丢弃）
const flatPack = {
  type: 'zzz-hp-schemes',
  version: 4,
  exportedAt: 1,
  dirs: {},
  schemes: {
    's:/克拉蕾/克珂丽-模拟词条分析配置': {
      id: 's:/克拉蕾/克珂丽-模拟词条分析配置',
      name: '克珂丽-模拟词条分析配置',
      folder: '/克拉蕾',
      savedAt: 1,
      teamSlots: [{ agentId: 'alice' }],
      activeSlot: 0,
      slots: [{ prepared: [], flow: [] }],
      panelState: {
        extraGains: [
          { id: 'extra-1', name: '自定义增益', stat: 'inCombatDefPercent', value: 15,
            applySituation: 'global', scope: 'skill', applySlot: 0, applyTarget: 'self',
            skillCategory: 'special', skillSubcategoryId: null },
        ],
      },
    },
  },
  customSkills: [],
  skillGroups: [],
}
check('旧扁平额外增益的退役字段不再被当作旧招式数据', containsRetiredSkillData(flatPack) === false)
const flatResult = importDamageCalcHistory(JSON.stringify(flatPack), { mode: 'replace' })
check('这样的包能正常导入', flatResult.errors.length === 0, JSON.stringify(flatResult.errors))
check('方案确实进来了', flatResult.added, 1)

// 2) 导出后不再带出该字段，可往返
const out = JSON.parse(exportDamageCalcHistory([]))
const gain = out.schemes['s:/克拉蕾/克珂丽-模拟词条分析配置']?.panelState?.extraGains?.[0]
check('导出剥掉 skillCategory', gain != null && !Object.hasOwn(gain, 'skillCategory'))
check('导出的包能再导回去', importDamageCalcHistory(JSON.stringify(out), { mode: 'merge' }).errors, [])

// 3) 真正承载招式条件的旧数据仍必须拒绝
const live = {
  type: 'zzz-hp-schemes', version: 4, exportedAt: 1, dirs: {},
  schemes: {
    's:/真旧': {
      id: 's:/真旧', name: '真旧', folder: '', savedAt: 1,
      teamSlots: [{ agentId: 'alice' }], activeSlot: 0, slots: [{ prepared: [], flow: [] }],
      panelState: {
        extraGains: [{ id: 'g', name: 'n', applySlot: 0, sourceSlot: 0,
          effects: [{ id: 'e', kind: 'fixed', stat: 'dmgBonus', value: 10, skillCategory: 'special' }] }],
      },
    },
  },
  customSkills: [], skillGroups: [],
}
check('效果对象上的退役字段仍判为旧数据', containsRetiredSkillData(live), true)
check('含该字段的包仍被拒绝', importDamageCalcHistory(JSON.stringify(live)).errors.length > 0, true)

// 4) 词条条目上的退役字段仍必须拒绝
const affix = {
  type: 'zzz-hp-schemes', version: 4, exportedAt: 1, dirs: {},
  schemes: {
    's:/词条': {
      id: 's:/词条', name: '词条', folder: '', savedAt: 1,
      teamSlots: [{ agentId: 'alice' }], activeSlot: 0, slots: [{ prepared: [], flow: [] }],
      panelState: { affixPresets: [{ id: 'a1', target: 'gain:dmgBonus', perRoll: 15, skillCategory: 'basic' }] },
    },
  },
  customSkills: [], skillGroups: [],
}
check('词条条目上的退役字段仍判为旧数据', containsRetiredSkillData(affix), true)
check('含该字段的词条包仍被拒绝', importDamageCalcHistory(JSON.stringify(affix)).errors.length > 0, true)

// 5) 真实桌面文件（若存在）：只读确认判定结果
try {
  const real = readFileSync('C:/Users/17601/Desktop/方案库/zzz-hp-schemes-2026-12-01原始.json', 'utf8')
  const parsed = JSON.parse(real)
  check('真实桌面包不再被判为旧招式数据', containsRetiredSkillData(parsed) === false)
} catch {
  console.log('SKIP  桌面真实包不存在，跳过只读核对')
}

if (failed) {
  console.error(`\n${failed} failed`)
  process.exit(1)
}
console.log('\nall passed')
