export const RETIRED_SKILL_DATA_MESSAGE = '文件包含已退役的招式小类数据。请先离线转换，再导入。'

/** 仅在显式导入时识别旧格式，避免旧限定被当作不限招式。 */
export function containsRetiredSkillData(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsRetiredSkillData)
  if (!value || typeof value !== 'object') return false
  return ['skillSubcategories', 'followUpSkillRules', 'buffAnchorId', 'skillCategory', 'skillSubcategoryId', 'subcategoryId']
    .some((key) => Object.hasOwn(value, key)) || Object.values(value).some(containsRetiredSkillData)
}
