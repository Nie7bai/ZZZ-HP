import { learningService } from '../services/nanoka/nanokaBuffLearningService.js'
import { LearningError } from '../services/nanoka/nanokaBuffLearningStore.js'
import { fail, failInternal, success } from '../utils/response.js'

// 学习接口不引入增益写入服务。鉴权由路由统一执行。
export function learningHandler(operation) {
  return async (req, res) => {
    try {
      const service = learningService()
      const body = req.body ?? {}
      const data = operation === 'status' || operation === 'batch' ? await service[operation]()
        : operation === 'suggest' ? await service.query(body)
          : operation === 'prefill' ? await service.prefill(body)
            : operation === 'recover' ? await service.recover(body.recovery)
              : await service.change(operation, body)
      return success(res, data)
    } catch (err) {
      if (err instanceof LearningError) return fail(res, err.message, err.status)
      return failInternal(res, err, '学习资料暂不可用，基础解析仍可使用')
    }
  }
}
