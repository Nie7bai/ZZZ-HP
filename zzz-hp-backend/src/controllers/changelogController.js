import {
  createChangelog,
  deleteChangelog,
  getChangelogById,
  listChangelogs,
  updateChangelog,
} from '../services/changelogService.js'
import { fail, success, failInternal } from '../utils/response.js'

function isValidPublishedAt(value) {
  if (Number.isNaN(Date.parse(value))) return false

  // Date.parse normalizes dates such as February 30 instead of rejecting them.
  const calendarDate = /^\d{4}-\d{2}-\d{2}(?=$|[T ])/.exec(value)?.[0]
  if (!calendarDate) return true
  const date = new Date(calendarDate)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === calendarDate
}

function normalizePayload(body = {}) {
  const version = typeof body.version === 'string' ? body.version.trim() : ''
  const title = typeof body.title === 'string' ? body.title.trim() : ''
  const content = typeof body.content === 'string' ? body.content.trim() : ''
  const inputDate = body.publishedAt
  const publishedAt = typeof inputDate === 'string' ? inputDate.trim() || null : null

  if (!version) return { error: '版本号为必填项' }
  if (!title) return { error: '标题为必填项' }
  if (!content) return { error: '更新内容为必填项' }
  if (
    (inputDate != null && typeof inputDate !== 'string') ||
    (publishedAt && !isValidPublishedAt(publishedAt))
  ) {
    return { error: '发布日期无效' }
  }
  return { version, title, content, publishedAt }
}

export async function getChangelogs(_req, res) {
  try {
    const data = await listChangelogs()
    return success(res, data)
  } catch (err) {
    return failInternal(res, err, '获取更新日志失败')
  }
}

export async function getChangelog(req, res) {
  const id = Number(req.params.id)
  if (!Number.isFinite(id) || id <= 0) {
    return fail(res, '无效的日志 ID', 400)
  }

  try {
    const data = await getChangelogById(id)
    if (!data) return fail(res, '更新日志不存在', 404)
    return success(res, data)
  } catch (err) {
    return failInternal(res, err, '获取更新日志失败')
  }
}

export async function addChangelog(req, res) {
  const payload = normalizePayload(req.body)
  if (payload.error) return fail(res, payload.error, 400)

  try {
    const data = await createChangelog(payload)
    return success(res, data, '更新日志已创建')
  } catch (err) {
    return failInternal(res, err, '创建更新日志失败')
  }
}

export async function editChangelog(req, res) {
  const id = Number(req.params.id)
  if (!Number.isFinite(id) || id <= 0) {
    return fail(res, '无效的日志 ID', 400)
  }

  const payload = normalizePayload(req.body)
  if (payload.error) return fail(res, payload.error, 400)

  try {
    const data = await updateChangelog(id, payload)
    if (!data) return fail(res, '更新日志不存在', 404)
    return success(res, data, '更新日志已保存')
  } catch (err) {
    return failInternal(res, err, '保存更新日志失败')
  }
}

export async function removeChangelog(req, res) {
  const id = Number(req.params.id)
  if (!Number.isFinite(id) || id <= 0) {
    return fail(res, '无效的日志 ID', 400)
  }

  try {
    const ok = await deleteChangelog(id)
    if (!ok) return fail(res, '更新日志不存在', 404)
    return success(res, { id }, '更新日志已删除')
  } catch (err) {
    return failInternal(res, err, '删除更新日志失败')
  }
}
