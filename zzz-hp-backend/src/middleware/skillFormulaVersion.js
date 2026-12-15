import { SKILL_FORMULA_VERSION } from '../shared/skillDefinition.js'

export function requireSkillFormulaVersion(req, res, next) {
  if (req.get('X-Skill-Formula-Version') !== SKILL_FORMULA_VERSION) {
    return res.status(409).json({ code: 409, message: '客户端版本已过期，请刷新后重试' })
  }
  return next()
}
