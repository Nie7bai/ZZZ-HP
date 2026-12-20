/** 只用 vite-node 解析组件依赖，不开监听、WebSocket 或文件监视。 */
import { alias } from '../vite.paths.ts'

export default {
  resolve: { alias },
  server: { watch: null, ws: false, hmr: false },
}
