import { requireSkillFormulaVersion } from '../middleware/skillFormulaVersion.js'
import { Router } from 'express'
import multer from 'multer'
import {
  exportCalculatorBuffs,
  getCalculatorBuffs,
  getSkills,
  getSkillGroups,
  getDamageEventModes,
  importCalculatorBuffs,
  removeAgent,
  removeBangboo,
  removeDriveDisc,
  removeSkill,
  removeSkillGroup,
  removeDamageEventMode,
  removeWengine,
  saveAgent,
  saveBangboo,
  saveDriveDisc,
  saveSkill,
  saveSkillGroup,
  saveDamageEventMode,
  saveWengine,
} from '../controllers/calculatorBuffController.js'
import { requireAdmin } from '../middleware/requireAdmin.js'
import { fail } from '../utils/response.js'

const importUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 16 * 1024 * 1024 },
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
    if (!req.file) return fail(res, '请选择 JSON 文件', 400)
    return next()
  })
}

const router = Router()

router.get('/', getCalculatorBuffs)
router.get('/export', requireAdmin, exportCalculatorBuffs)
router.post('/import', requireAdmin, requireSkillFormulaVersion, handleImportUpload, importCalculatorBuffs)

router.get('/skills', getSkills)
router.put('/skills', requireAdmin, requireSkillFormulaVersion, saveSkill)
router.delete('/skills/:id', requireAdmin, requireSkillFormulaVersion, removeSkill)

router.get('/skill-groups', getSkillGroups)
router.put('/skill-groups', requireAdmin, requireSkillFormulaVersion, saveSkillGroup)
router.delete('/skill-groups/:id', requireAdmin, requireSkillFormulaVersion, removeSkillGroup)

router.get('/damage-event-modes', getDamageEventModes)
router.put('/damage-event-modes', requireAdmin, saveDamageEventMode)
router.delete('/damage-event-modes/:id', requireAdmin, removeDamageEventMode)

router.post('/agents', requireAdmin, saveAgent)
router.put('/agents', requireAdmin, saveAgent)
router.put('/agents/:id', requireAdmin, saveAgent)
router.delete('/agents/:id', requireAdmin, removeAgent)

router.post('/bangboos', requireAdmin, saveBangboo)
router.put('/bangboos', requireAdmin, saveBangboo)
router.put('/bangboos/:id', requireAdmin, saveBangboo)
router.delete('/bangboos/:id', requireAdmin, removeBangboo)

router.post('/drive-discs', requireAdmin, saveDriveDisc)
router.put('/drive-discs', requireAdmin, saveDriveDisc)
router.put('/drive-discs/:id', requireAdmin, saveDriveDisc)
router.delete('/drive-discs/:id', requireAdmin, removeDriveDisc)

router.post('/wengines', requireAdmin, saveWengine)
router.put('/wengines', requireAdmin, saveWengine)
router.put('/wengines/:id', requireAdmin, saveWengine)
router.delete('/wengines/:id', requireAdmin, removeWengine)

export default router
