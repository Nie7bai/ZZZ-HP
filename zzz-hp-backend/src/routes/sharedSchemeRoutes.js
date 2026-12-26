import { SCHEME_PACK_VERSION, INCOMPATIBLE_SCHEME } from '../shared/schemeValidation.js'
import { requireSkillFormulaVersion } from '../middleware/skillFormulaVersion.js'
import { Router } from 'express'
import multer from 'multer'
import {
  getAdminSharedSchemes,
  getSharedSchemes,
  getSharedSchemeRecovery, getOriginalSharedSchemes,
  importSharedSchemesHandler, upgradeV6SharedSchemesHandler,
  removeSharedSchemeHandler,
  updateSharedSchemeHandler,
} from '../controllers/sharedSchemeController.js'
import { requireAdmin } from '../middleware/requireAdmin.js'
import { fail } from '../utils/response.js'

/**
 * 共用方案（服务端预设方案）。
 *
 * 读公开：进计算页要能拿到预设；
 * 写全部 requireAdmin：用户侧不能改服务端预设，只能复制到自己本机。
 */

const importUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const name = String(file.originalname || '').toLowerCase()
    const type = String(file.mimetype || '')
    if (name.endsWith('.json') || type.includes('json') || type === 'application/octet-stream') {
      cb(null, true)
      return
    }
    cb(new Error('请上传 JSON 文件'))
  },
})

function handleImportUpload(req, res, next) {
  importUpload.single('file')(req, res, (err) => {
    if (err) return fail(res, err.message || '上传失败', 400)
    if (!req.file) return fail(res, '请选择方案 JSON 文件', 400)
    return next()
  })
}

const router = Router()

router.get(`/v${SCHEME_PACK_VERSION}/`, getSharedSchemes)

router.get(`/v${SCHEME_PACK_VERSION}/admin`, requireAdmin, getAdminSharedSchemes)
router.get(`/v${SCHEME_PACK_VERSION}/admin/originals`, requireAdmin, getOriginalSharedSchemes)
router.get(`/v${SCHEME_PACK_VERSION}/admin/recovery/:id`, requireAdmin, getSharedSchemeRecovery)
router.post(`/v${SCHEME_PACK_VERSION}/admin/upgrade-v6`, requireAdmin, requireSkillFormulaVersion, upgradeV6SharedSchemesHandler)
router.post(`/v${SCHEME_PACK_VERSION}/admin/import`, requireAdmin, requireSkillFormulaVersion, handleImportUpload, importSharedSchemesHandler)
router.patch(`/v${SCHEME_PACK_VERSION}/admin/:id`, requireAdmin, requireSkillFormulaVersion, updateSharedSchemeHandler)
router.delete(`/v${SCHEME_PACK_VERSION}/admin/:id`, requireAdmin, requireSkillFormulaVersion, removeSharedSchemeHandler)

router.use((_req, res) => res.status(426).json({ code: 426, message: '共用方案接口版本' + INCOMPATIBLE_SCHEME }))

export default router
