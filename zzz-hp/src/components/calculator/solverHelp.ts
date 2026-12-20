import type { TheoryMode } from '@/utils/theoryLoadout'

/** 配装对照表和统计试算说明共用同一套约束口径。 */
export const rollLimitScope = {
  append: '该词条的新增档数',
  reallocate: '该词条的总档数',
  rebuild: '该词条的总档数',
} satisfies Record<TheoryMode, string>

export const solverLimitSharing = '配装和统计按角色共享约束。三种方式共用面板约束。重新分配和重建共用数量约束，追加单独设置。'
