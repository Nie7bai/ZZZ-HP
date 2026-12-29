// 使用真实组件检查首次打开、换人、识别和取消。切勿在测试内复刻组件侦听器。
import assert from 'node:assert/strict'
import { nextTick } from 'vue'
import { mountVueSetup, loadVueSetupImports } from './_vueSetupHarness.mjs'
import { testAgent, testSlot } from './_effectPipelineHarness.mjs'
import { createEmptyAffixCounts, fillPanelStatsDefaults } from '@/types/calculatorPanel'
import { createDefaultSkillTalentLevels } from '@/utils/skillTalentLevels'
import { recognizeFromOcrApiOutput } from '@/utils/panelTencentOcrRecognize'
import { resolveActivePanel } from '@/utils/agentPanelSources'
import { computeExternalPanelFromTeamSlot } from '@/utils/affixPanelCalc'

const url = new URL('../src/components/calculator/UnifiedPresetPicker.vue', import.meta.url)
const imports = { ...await loadVueSetupImports(url), '@/composables/useArcadeDialog': { useArcadeDialog: () => ({}) } }
const agents = ['A','B','C'].map(id => testAgent(id))
agents[1].basePanel.atk = 1234
const catalogs = { agents, wengines: [{ id:'w', name:'测试音擎', rarity:'A', baseAtk:15, refinementBuffs:[] }], driveDiscs:[] }
const original = {
  ...testSlot('A',3), wengineId:'old', wengineRefine:3,
  skillTalentLevels:{...createDefaultSkillTalentLevels(3),basic:9},
  panelSources: { active:'imported', importedPanel:fillPanelStatsDefaults({atk:2500,critRate:60}),
    importedConvertBaked:{critRate:12}, affixCounts:{...createEmptyAffixCounts(), critRate:8},
    affixDerivedPanel:{atk:2300}, provenance:{importedAt:10,affixDerivedAt:20} },
}
const ocr = text => recognizeFromOcrApiOutput(text, catalogs)
for (const raw of ['', {}, 'AGENT INFO\nLV.60']) {
  const {rank,wengineRefine} = ocr(raw)
  assert.deepEqual([rank,wengineRefine],[null,null])
}
const explicit = ocr('AGENT INFO\n0\nLV.60\n精1')
assert.deepEqual([explicit.rank,explicit.wengineRefine],[0,1])

for (const arcade of [false, true]) {
  const saved=[]
  const { vm,props,unmount } = mountVueSetup(url, {
    props: { ...catalogs, arcade, teamSlots:[structuredClone(original), testSlot('C')], activeSlot:0, open:false,
      onConfirm: slot => saved.push(slot) },
    imports,
    expose:['selected','draftSkillTalentLevels','draftExternalPanel','draftAffixCounts','entryMode','draftPanelForCalc',
      'affixIssue','pickAgent','pickWengine','applyRecognitionToDraft','confirm','confirmError','draftAffixPanel','open'],
  })
  const reopen = async slot => {
    props.open = false
    await nextTick()
    if (slot) props.teamSlots[0]=slot
    props.open = true
    await nextTick()
  }
  try {
    await reopen()
    assert.equal(vm.draftAffixCounts.critRate,8)
    assert.equal(vm.draftExternalPanel.atk,2500)
    assert.equal(vm.draftSkillTalentLevels.basic,9)
    vm.pickAgent('B')
    vm.pickWengine('w')
    await nextTick()
    assert.equal(vm.selected.rank,3)
    assert.equal(vm.selected.wengineRefine,3)
    assert.equal(vm.draftSkillTalentLevels.basic,9)
    assert.equal(vm.draftPanelForCalc.critRate,48)
    const before = () => JSON.stringify([vm.selected, vm.draftExternalPanel, vm.draftSkillTalentLevels,vm.draftAffixCounts])
    const pristine=before()
    vm.applyRecognitionToDraft({...explicit,agentId:'C',externalPanel:{atk:9999}})
    assert.match(vm.confirmError,/C.*1.*2/)
    assert.equal(before(),pristine)
    vm.applyRecognitionToDraft({...explicit,agentId:'B',externalPanel:{atk:9999}})
    assert.match(vm.confirmError,/技能等级冲突/)
    assert.equal(before(),pristine)
    assert.deepEqual(JSON.parse(JSON.stringify(props.teamSlots[0])),original)
    vm.confirm()
    assert.equal(saved.length,1,vm.confirmError)
    const b=saved[0]
    assert.equal(b.agentId,'B')
    assert.deepEqual(b.panelSources.provenance,original.panelSources.provenance)
    assert.deepEqual(b.panelSources.importedPanel,original.panelSources.importedPanel)
    assert.deepEqual(b.panelSources.importedConvertBaked,{critRate:12})
    const expected=computeExternalPanelFromTeamSlot({...catalogs,slot:b,overrideAffix:b.panelSources})
    assert.deepEqual(b.panelSources.affixDerivedPanel,expected)
    assert.equal(resolveActivePanel(b.panelSources).critRate,48)
    await reopen(b)
    vm.entryMode='affix'
    vm.draftAffixCounts.critRate=12
    vm.confirm()
    assert.equal(saved.length,2,vm.confirmError)
    assert.equal(saved[1].panelSources.active,'affixDerived')
    await reopen(saved[1])
    vm.pickAgent('A')
    vm.confirm()
    assert.equal(saved[2].panelSources.affixCounts.critRate,12)
    assert.equal(saved[2].panelSources.importedPanel.atk,2500)
    await reopen(saved[2])
    vm.applyRecognitionToDraft({...ocr(''),externalPanel:{atk:2600,impact:null}})
    assert.equal(vm.selected.rank,3)
    assert.equal(vm.selected.wengineRefine,3)
    assert.equal(vm.entryMode,'panel')
    assert.equal(vm.draftPanelForCalc.critRate,48)
    vm.confirm()
    assert.equal(saved[3].panelSources.active,'imported')
    assert.equal(saved[3].panelSources.importedPanel.atk,2600)
    assert.equal(saved[3].panelSources.importedPanel.critRate,60)
    assert.deepEqual(saved[3].panelSources.importedConvertBaked,{critRate:12})
    await reopen(saved[3])
    Object.assign(vm.draftSkillTalentLevels,createDefaultSkillTalentLevels(0))
    vm.applyRecognitionToDraft({...explicit,externalPanel:{critRate:60}})
    vm.confirm()
    assert.equal(saved[4].rank,0)
    assert.equal(saved[4].wengineRefine,1)
    assert.deepEqual(saved[4].panelSources.importedConvertBaked,{})
    await reopen(saved[4])
    vm.pickAgent('B')
    props.teamSlots[1].agentId='B'
    await nextTick()
    vm.confirm()
    assert.match(vm.confirmError,/B.*1.*2/)
    assert.equal(saved.length,5)
    props.teamSlots[1].agentId='C'
    for (const counts of [undefined, {critRate:8}]) {
      const prior = structuredClone(b)
      prior.panelSources.affixCounts = counts
      await reopen(prior)
      vm.pickAgent('A')
      vm.confirm()
      const replaced = saved.pop()
      assert.equal(replaced.agentId, 'A')
      assert.equal(replaced.panelSources.importedPanel.atk,2500)
      assert.equal(replaced.panelSources.affixDerivedPanel,undefined)
      assert.deepEqual(replaced.panelSources.affixCounts,counts ?? {})
      await reopen(replaced)
      vm.entryMode='affix'
      assert.match(vm.affixIssue,/不完整/)
      assert.equal(vm.draftAffixCounts.pen,undefined)
      vm.confirm()
      assert.equal(saved.length,5)
    }
    props.activeSlot = 1
    await nextTick()
    vm.confirm()
    assert.equal(saved.length,5)
  } finally { unmount() }
}
console.log('PASS 首次回填、换人再换回、双来源重算、折算、截图冲突、缺失与零、确认重验和过期弹窗')

const uploadUrl = new URL('../src/components/calculator/PanelScreenshotUploadSection.vue',import.meta.url)
const uploadImports = await loadVueSetupImports(uploadUrl)
globalThis.window = new EventTarget()
for (const outcome of ['resolve','reject','unmount']) {
  const applied = []
  const deferred = Promise.withResolvers()
  const waiting = Promise.withResolvers()
  const upload = mountVueSetup(uploadUrl, {
    props: {...catalogs,onApplyRecognition:result=>applied.push(result)},
    imports:{ ...uploadImports, '@/api/panelOcr': {
      fetchPanelOcrStatus:async()=>({configured:true,quota:{remaining:5}}),
      recognizePanelViaTencentOcr:()=>{waiting.resolve();return deferred.promise},
    } },
    expose:['onUploadPanelImage','onUploadTencentOcrJson','recognizing','recognitionError','recognitionResult'],
  })
  const {vm}=upload
  const old=vm.onUploadPanelImage(new File(['a'],'a.png'))
  await waiting.promise
  if (outcome==='unmount') upload.unmount()
  else await vm.onUploadTencentOcrJson({target:{files:[{text:async()=>'精3'}]}})
  if (outcome==='reject') deferred.reject(new Error('迟到的错误'))
  else deferred.resolve('精4')
  await old
  assert.deepEqual(applied.map(r=>r.wengineRefine),outcome==='unmount'?[]:[3])
  if (outcome!=='unmount') {
    assert.equal(vm.recognitionError,'')
    assert.equal(vm.recognizing,false)
    assert.equal(vm.recognitionResult.wengineRefine,3)
    upload.unmount()
  }
}
delete globalThis.window
console.log('PASS 图片与文本识别共用请求序号，迟到的成功、失败与卸载后的结果无效')
