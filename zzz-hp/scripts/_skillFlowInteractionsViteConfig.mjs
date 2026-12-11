/** 只用 vite-node 解析组件依赖，不开监听、WebSocket 或文件监视。 */
import app from '../vite.config.ts'

export default {
  resolve: app.resolve,
  server: { watch: null, ws: false, hmr: false },
}
