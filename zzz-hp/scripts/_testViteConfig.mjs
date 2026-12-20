// 单次测试只需要项目别名和 Vue 编译器，无需开发工具、代理或文件监听。
import vue from '@vitejs/plugin-vue'
import base from './_skillFlowInteractionsViteConfig.mjs'

export default {
  ...base,
  plugins: [vue()],
  // 与开发环境一致，保持组件和 SSR 渲染器使用同一个 Vue 实例。
  optimizeDeps: { exclude: ['vue'] },
}
