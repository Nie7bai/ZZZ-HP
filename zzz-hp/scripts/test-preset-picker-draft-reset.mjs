// 使用真实组件检查首次打开、换人、识别和取消。切勿在测试内复刻组件侦听器。
import assert from 'node:assert/strict'
import { nextTick } from 'vue'
import { mountVueSetup, loadVueSetupImports } from './_vueSetupHarness.mjs'
import { testAgent, testSlot } from './_effectPipelineHarness.mjs'
import { createEmptyAffixCounts, fillPanelStatsDefaults } from '@/types/calculatorPanel'
import { createDefaultSkillTalentLevels } from '@/utils/skillTalentLevels'
import { recognizeFromOcrApiOutput } from '@/utils/panelTencentOcrRecognize'
import { resolveMindscapeRankVotes } from '@/utils/panelScreenshotRecognize'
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
    affixDerivedPanel:fillPanelStatsDefaults({atk:2300}), provenance:{importedAt:10,affixDerivedAt:20} },
}
const ocr = text => recognizeFromOcrApiOutput(text, catalogs)
for (const raw of ['', {}, 'AGENT INFO\nLV.60']) {
  const {rank,wengineRefine} = ocr(raw)
  assert.deepEqual([rank,wengineRefine],[null,null])
}
assert.equal(await resolveMindscapeRankVotes(new Map(), async ()=>'未读出'),null)
assert.equal(await resolveMindscapeRankVotes(new Map(), async ()=>' 0 '),0)
assert.equal(await resolveMindscapeRankVotes(new Map(), async ()=>' 5 '),5)
assert.equal(await resolveMindscapeRankVotes(new Map([[0,2],[3,1]]),async ()=>assert.fail('已有明确 0 影')),0)
const explicit = ocr('AGENT INFO\n0\nLV.60\n精1')
assert.deepEqual([explicit.rank,explicit.wengineRefine],[0,1])
assert.equal(explicit.driveDiscMainStats, undefined)
for (const text of ['穿透值\n0', 'LV.60\n穿透值\n0', 'AGENT INFO\n穿透值\n0']) {
  const parsed = ocr(text)
  assert.equal(parsed.rank, null)
  assert.equal(parsed.externalPanel.pen, 0)
  assert.equal(parsed.driveDiscMainStats, undefined)
}
assert.equal(ocr('AGENT INFO\n3\nLV.60').rank, 3)
assert.equal(ocr('LV.60\n驱动盘\n[6] 能量自动回复 60%').driveDiscMainStats.slot6MainStat,'energyRegen')
for (const text of ['驱动盘\n[1]\n穿透值 18', '驱动盘\n3号 防御力 60', '[2] 攻击力 316']) {
  const parsed=ocr(text)
  assert.equal(parsed.driveDiscMainStats,undefined)
  assert.deepEqual(parsed.externalPanel,{})
}
for (const text of ['驱动盘\n[4] 暴击率 24%', '[1] 生命值 2200 [4] 暴击率 24%', '1号 生命值 2200 4号 暴击率 24%']) {
  const parsed=ocr(text)
  assert.deepEqual(parsed.driveDiscMainStats,{slot4MainStat:'critRate'})
  assert.deepEqual(parsed.externalPanel,{})
}
const mixed = ocr('11号\n穿透值\n0 驱动盘 [3] 防御力 60 [4] 暴击率 24% [6] 能量自动回复 60%')
assert.deepEqual(mixed.externalPanel,{pen:0})
assert.deepEqual(mixed.driveDiscMainStats,{slot4MainStat:'critRate',slot6MainStat:'energyRegen'})

for (const arcade of [false, true]) {
  const saved=[]
  const { vm,props,unmount } = mountVueSetup(url, {
    props: { ...catalogs, arcade, teamSlots:[structuredClone(original), testSlot('C')], activeSlot:0, open:false,
      'onUpdate:activePanelSource': (index, kind) => { props.teamSlots[index].panelSources.active = kind },
      onConfirm: slot => saved.push(slot) },
    imports,
    expose:['selected','draftSkillTalentLevels','draftExternalPanel','draftAffixCounts','entryMode','draftPanelForCalc','buildDraft',
      'draftRevision','switchActivePanelSource','affixIssue','pickAgent','pickWengine','applyRecognitionToDraft','confirm','confirmError','draftAffixPanel','open'],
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
    // 切换来源即时生效。确认只接收当前录入方式，隐藏页的数字不能参与装备重算。
    await reopen(structuredClone(b))
    vm.switchActivePanelSource('affixDerived')
    vm.draftAffixCounts.critRate=19
    vm.switchActivePanelSource('imported')
    vm.pickAgent('A')
    vm.confirm()
    const kept=saved.pop()
    assert.equal(kept.panelSources.active,'imported')
    assert.equal(kept.panelSources.affixCounts.critRate,8)
    assert.deepEqual(kept.panelSources.affixDerivedPanel,
      computeExternalPanelFromTeamSlot({...catalogs,slot:kept,overrideAffix:kept.panelSources}))
    assert.deepEqual(kept.panelSources.provenance,original.panelSources.provenance)
    const summary = structuredClone(kept)
    summary.panelSources.affixDriveDiscMainStats = {slot4MainStat:'critDmg',slot5MainStat:'',slot6MainStat:'impact'}
    await reopen(summary)
    vm.switchActivePanelSource('affixDerived')
    vm.buildDraft.individual = true
    vm.switchActivePanelSource('imported')
    vm.draftExternalPanel.atk = 3000
    vm.confirm()
    const retainedSummary = saved.pop()
    assert.equal(retainedSummary.discBuild,undefined)
    assert.equal(retainedSummary.panelSources.affixCounts.critRate,8)
    assert.deepEqual(retainedSummary.panelSources.affixDriveDiscMainStats,summary.panelSources.affixDriveDiscMainStats)
    assert.equal(retainedSummary.panelSources.importedPanel.atk,3000)
    const detailed = structuredClone(summary)
    props.driveDiscs = [{id:'set',name:'测试'}]
    detailed.discBuild = {individual:true,extraPairs:[],pieces:[{
      slot:6,id:'piece',rank:'S',level:15,main:'impact',setId:'set',
      subs:['critRate','critDmg','atkPercent','pen'].map(key=>({key,upgrades:1})),
    }]}
    detailed.panelSources.affixCounts = createEmptyAffixCounts()
    detailed.panelSources.affixDriveDiscMainStats.slot4MainStat = ''
    await reopen(detailed)
    vm.switchActivePanelSource('affixDerived')
    vm.buildDraft.individual = false
    vm.draftAffixCounts.critRate = 9
    vm.applyRecognitionToDraft({...explicit,rank:null,externalPanel:{atk:2650},driveDiscMainStats:{slot6MainStat:'energyRegen'}})
    assert.match(vm.confirmError,/盘件/)
    assert.equal(vm.entryMode,'affix')
    assert.equal(vm.draftExternalPanel.atk,2500)
    vm.switchActivePanelSource('imported')
    vm.applyRecognitionToDraft({...explicit,rank:null})
    assert.equal(vm.confirmError,'')
    vm.confirm()
    const retainedDiscs = saved.pop()
    assert.deepEqual(retainedDiscs.discBuild,detailed.discBuild)
    assert.deepEqual(retainedDiscs.panelSources.affixCounts,detailed.panelSources.affixCounts)
    assert.equal(retainedDiscs.wengineRefine,1)
    await reopen(detailed)
    vm.switchActivePanelSource('affixDerived')
    vm.buildDraft.pieces = []
    vm.applyRecognitionToDraft({...explicit,rank:null,externalPanel:{atk:2650}})
    assert.equal(vm.entryMode,'panel')
    vm.confirm()
    const afterScreenshot = saved.pop()
    assert.deepEqual(afterScreenshot.discBuild,detailed.discBuild)
    assert.equal(afterScreenshot.panelSources.importedPanel.atk,2650)
    await reopen(summary)
    vm.switchActivePanelSource('affixDerived')
    const originalCrit = vm.draftExternalPanel.critRate
    vm.applyRecognitionToDraft(ocr('驱动盘\n[4] 暴击率 24%'))
    assert.equal(vm.entryMode,'affix')
    assert.equal(vm.draftExternalPanel.critRate,originalCrit)
    vm.confirm()
    const onlyDisc = saved.pop()
    assert.equal(onlyDisc.panelSources.affixDriveDiscMainStats.slot4MainStat,'critRate')
    assert.equal(onlyDisc.panelSources.importedPanel.critRate,originalCrit)
    const autoLevels = structuredClone(summary)
    delete autoLevels.skillTalentLevels
    await reopen(autoLevels)
    vm.applyRecognitionToDraft(ocr('穿透值\n0'))
    vm.confirm()
    const recognized = saved.pop()
    assert.equal(recognized.rank,3)
    assert.equal(recognized.panelSources.importedPanel.pen,0)
    assert.equal(recognized.panelSources.affixDriveDiscMainStats.slot6MainStat,'impact')
    // 模拟旧档只换过音擎，词条面板与当前装备不符，确认时应用预览。
    kept.panelSources.affixDerivedPanel.atk=8888
    await reopen(kept)
    assert.equal(vm.entryMode,'panel')
    assert.equal(vm.draftAffixCounts.critRate,8)
    const revision=vm.draftRevision
    vm.draftExternalPanel.atk=1111
    assert.notEqual(vm.draftRevision,revision)
    vm.switchActivePanelSource('affixDerived')
    const preview=vm.draftAffixPanel.atk
    assert.notEqual(preview,8888)
    vm.confirm()
    const refreshed=saved.pop()
    assert.equal(refreshed.panelSources.active,'affixDerived')
    assert.equal(refreshed.panelSources.importedPanel.atk,2500)
    assert.equal(refreshed.panelSources.affixDerivedPanel.atk,preview)
    assert.deepEqual(refreshed.panelSources.provenance,original.panelSources.provenance)
    await reopen(refreshed)
    assert.equal(vm.entryMode,'affix')
    assert.equal(vm.draftExternalPanel.atk,2500)
    vm.entryMode='panel'
    vm.confirm()
    assert.equal(saved.pop().panelSources.active,'imported')
    await reopen(refreshed)
    props.activeSlot = 1
    await nextTick()
    vm.confirm()
    assert.equal(saved.length,5)
    props.open = false
    await nextTick()
    props.activeSlot = 0
    props.open = true
    await nextTick()
    assert.equal(vm.open,true)
    assert.equal(vm.selected.agentId,refreshed.agentId)
  } finally { unmount() }
}
console.log('PASS 首次回填、换人再换回、双来源重算、折算、截图冲突、缺失与零、确认重验和过期弹窗')

const uploadUrl = new URL('../src/components/calculator/PanelScreenshotUploadSection.vue',import.meta.url)
const uploadImports = await loadVueSetupImports(uploadUrl)
globalThis.window = new EventTarget()
for (const outcome of ['resolve','reject','unmount','edit']) {
  const applied = []
  const deferred = Promise.withResolvers()
  const waiting = Promise.withResolvers()
  const upload = mountVueSetup(uploadUrl, {
    props: {...catalogs,draftRevision:1,onApplyRecognition:result=>applied.push(result)},
    imports:{ ...uploadImports, '@/api/panelOcr': {
      fetchPanelOcrStatus:async()=>({configured:true,quota:{remaining:5}}),
      recognizePanelViaTencentOcr:()=>{waiting.resolve();return deferred.promise},
    } },
    expose:['onUploadPanelImage','onUploadTencentOcrJson','recognizing','recognitionError','recognitionResult','imagePicker'],
  })
  const {vm}=upload
  let resets = 0
  vm.imagePicker = {reset(){resets++}}
  const old=vm.onUploadPanelImage(new File(['a'],'a.png'))
  await waiting.promise
  if (outcome==='unmount') upload.unmount()
  else if (outcome==='edit') {
    upload.props.draftRevision++
    await nextTick()
  }
  else await vm.onUploadTencentOcrJson({target:{files:[{text:async()=>'精3'}]}})
  if (outcome==='reject') deferred.reject(new Error('迟到的错误'))
  else deferred.resolve('精4')
  await old
  if (outcome==='edit') {
    assert.equal(applied.length,0)
    assert.equal(vm.recognizing,false)
    assert.equal(resets,1)
    assert.match(vm.recognitionError,/保留当前/)
    const pending = Promise.withResolvers()
    const json = vm.onUploadTencentOcrJson({target:{files:[{text:()=>pending.promise}]}})
    upload.props.draftRevision++
    await nextTick()
    pending.resolve('精4')
    await json
    assert.equal(applied.length,0)
    assert.match(vm.recognitionError,/保留当前/)
    upload.unmount()
    continue
  }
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
