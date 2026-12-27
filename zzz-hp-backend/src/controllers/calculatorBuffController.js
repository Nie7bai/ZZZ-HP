import {
  deleteAgent,
  deleteBangboo,
  deleteDriveDisc,
  deleteWengine,
  listCalculatorBuffs,
  upsertAgent,
  upsertBangboo,
  upsertDriveDisc,
  upsertWengine,
} from '../services/calculatorBuffService.js'
import {
  deleteDamageEventMode,
  listDamageEventModes,
  upsertDamageEventMode,
} from '../services/damageEventModeService.js'
import { deleteSkill, listSkills, upsertSkill } from '../services/skillLibraryService.js'
import {
  deleteSkillGroup,
  listSkillGroups,
  upsertSkillGroup,
} from '../services/skillGroupService.js'
import {
  exportCalculatorBuffSnapshot,
  importCalculatorBuffSnapshot,
} from '../services/calculatorBuffSnapshotService.js'
import { fail, success, failInternal } from '../utils/response.js'

export async function getCalculatorBuffs(_req, res) {
  try {
    const data = await listCalculatorBuffs()
    return success(res, data)
  } catch (err) {
    return failInternal(res, err, '获取计算器增益数据失败')
  }
}

export async function getSkills(_req, res) {
  try {
    const data = (await listSkills()).filter(skill => !skill.ownerGroupId)
    return success(res, data)
  } catch (err) {
    if (err?.code === 'SKILL_MIGRATION_REQUIRED') {
      // 统一稳定错误码：data.code 供新版前端读取，data.error 保留旧响应形状。
      return fail(res, err.message, 503, {
        error: 'SKILL_MIGRATION_REQUIRED',
        code: 'SKILL_MIGRATION_REQUIRED',
      })
    }
    return failInternal(res, err, '获取招式库失败')
  }
}

export async function saveSkill(req, res) {
  try {
    const data = await upsertSkill(req.body, { trustedManagementWrite: true })
    return success(res, data, '招式保存成功')
  } catch (err) {
    return fail(res, err.message || '招式保存失败', 400, { error: err.message })
  }
}

export async function removeSkill(req, res) {
  try {
    const data = await deleteSkill(req.params.id)
    return success(res, data, '招式删除成功')
  } catch (err) {
    return fail(res, err.message || '招式删除失败', 400, { error: err.message })
  }
}

export async function getSkillGroups(_req, res) {
  try {
    const data = await listSkillGroups()
    return success(res, data)
  } catch (err) {
    return failInternal(res, err, '获取技能组失败')
  }
}

export async function saveSkillGroup(req, res) {
  try {
    const data = await upsertSkillGroup(req.body)
    return success(res, data, '技能组保存成功')
  } catch (err) {
    return fail(res, err.message || '技能组保存失败', 400, { error: err.message })
  }
}

export async function removeSkillGroup(req, res) {
  try {
    const data = await deleteSkillGroup(req.params.id)
    return success(res, data, '技能组删除成功')
  } catch (err) {
    return fail(res, err.message || '技能组删除失败', 400, { error: err.message })
  }
}

export async function getDamageEventModes(_req, res) {
  try {
    const data = await listDamageEventModes()
    return success(res, data)
  } catch (err) {
    return failInternal(res, err, '获取伤害事件模式失败')
  }
}

export async function saveDamageEventMode(req, res) {
  try {
    const data = await upsertDamageEventMode(req.body)
    return success(res, data, '伤害事件模式保存成功')
  } catch (err) {
    return fail(res, err.message || '伤害事件模式保存失败', 400, { error: err.message })
  }
}

export async function removeDamageEventMode(req, res) {
  try {
    const data = await deleteDamageEventMode(req.params.id)
    return success(res, data, '伤害事件模式删除成功')
  } catch (err) {
    return fail(res, err.message || '伤害事件模式删除失败', 400, { error: err.message })
  }
}

/** 保存冲突（乐观锁）的响应体：HTTP 409，顶层给出 error/updatedAt，同时保留 code/message/data 信封 */
export function buildStaleAgentResponse(err) {
  const message = err?.message || '数据已被其它操作更新'
  const updatedAt = err?.currentUpdatedAt ?? null
  return {
    code: 409,
    message,
    data: { error: 'stale', message, updatedAt },
    // 顶层再平铺一份：调用方既可读信封（data）也可直接读 error/updatedAt
    error: 'stale',
    updatedAt,
  }
}

/** 角色保存失败出口：STALE_WRITE → 409（拒绝覆盖）；其它错误维持原有 400 行为 */
export function handleAgentSaveError(res, err) {
  if (err?.code === 'STALE_WRITE') {
    return res.status(409).json(buildStaleAgentResponse(err))
  }
  return fail(res, err.message || '角色保存失败', 400, { error: err.message })
}

export async function saveAgent(req, res) {
  try {
    const data = await upsertAgent(req.body, req.method === 'POST' ? null : req.params?.id)
    return success(res, data, '角色保存成功')
  } catch (err) {
    return handleAgentSaveError(res, err)
  }
}

export async function removeAgent(req, res) {
  try {
    const data = await deleteAgent(req.params.id)
    return success(res, data, '角色删除成功')
  } catch (err) {
    return fail(res, err.message || '角色删除失败', 400, { error: err.message })
  }
}

export async function saveBangboo(req, res) {
  try {
    const data = await upsertBangboo(req.body, req.method === 'POST' ? null : req.params?.id)
    return success(res, data, '邦布保存成功')
  } catch (err) {
    return fail(res, err.message || '邦布保存失败', 400, { error: err.message })
  }
}

export async function removeBangboo(req, res) {
  try {
    const data = await deleteBangboo(req.params.id)
    return success(res, data, '邦布删除成功')
  } catch (err) {
    return fail(res, err.message || '邦布删除失败', 400, { error: err.message })
  }
}

export async function saveDriveDisc(req, res) {
  try {
    const data = await upsertDriveDisc(req.body, req.method === 'POST' ? null : req.params?.id)
    return success(res, data, '驱动盘保存成功')
  } catch (err) {
    return fail(res, err.message || '驱动盘保存失败', 400, { error: err.message })
  }
}

export async function removeDriveDisc(req, res) {
  try {
    const data = await deleteDriveDisc(req.params.id)
    return success(res, data, '驱动盘删除成功')
  } catch (err) {
    return fail(res, err.message || '驱动盘删除失败', 400, { error: err.message })
  }
}

export async function saveWengine(req, res) {
  try {
    const data = await upsertWengine(req.body, req.method === 'POST' ? null : req.params?.id)
    return success(res, data, '音擎保存成功')
  } catch (err) {
    return fail(res, err.message || '音擎保存失败', 400, { error: err.message })
  }
}

export async function removeWengine(req, res) {
  try {
    const data = await deleteWengine(req.params.id)
    return success(res, data, '音擎删除成功')
  } catch (err) {
    return fail(res, err.message || '音擎删除失败', 400, { error: err.message })
  }
}

export async function exportCalculatorBuffs(_req, res) {
  try {
    const data = await exportCalculatorBuffSnapshot()
    return success(res, data)
  } catch (err) {
    return failInternal(res, err, '导出计算器增益失败')
  }
}

export async function importCalculatorBuffs(req, res) {
  try {
    let payload = req.body
    if (req.file?.buffer) {
      const text = req.file.buffer.toString('utf8').replace(/^\uFEFF/, '')
      payload = JSON.parse(text)
    }
    if (payload && typeof payload === 'object' && payload.data && !payload.agents && !payload.id) {
      payload = payload.data
    }
    const summary = await importCalculatorBuffSnapshot(payload)
    return success(res, summary, '增益导入完成')
  } catch (err) {
    const message = err instanceof SyntaxError ? 'JSON 解析失败' : err.message
    return fail(res, message || '增益导入失败', 400, { error: err.message })
  }
}
