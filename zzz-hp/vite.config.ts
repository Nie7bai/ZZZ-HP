import { fileURLToPath, URL } from 'node:url'

import { defineConfig, searchForWorkspaceRoot } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueDevTools from 'vite-plugin-vue-devtools'

const frontendRoot = fileURLToPath(new URL('.', import.meta.url))
const sharedSource = fileURLToPath(new URL('../zzz-hp-backend/src/shared', import.meta.url))

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    {
      name: 'respect-disabled-file-watching',
      configResolved(config) {
        // Vite 合并 server 配置会跳过 null，恢复 vite-node 单次运行显式关闭的监听。
        if (config.inlineConfig.server?.watch === null) config.server.watch = null
      },
    },
    vue(),
    vueDevTools(),
  ],
  // Keep the app, RouterView, and Pinia on one Vue runtime during dev dependency discovery.
  // Pre-bundling Vue in separate batches can leave RouterView without the app's rendering context.
  optimizeDeps: {
    exclude: ['vue'],
    include: ['vue-router', 'pinia'],
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@shared': sharedSource,
    },
  },
  server: {
    fs: {
      allow: [searchForWorkspaceRoot(frontendRoot), sharedSource],
    },
    proxy: {
      '/api': {
        target: 'http://localhost:3010',
        changeOrigin: true,
      },
      '/boss_image': {
        target: 'http://localhost:3010',
        changeOrigin: true,
      },
      '/buff_image': {
        target: 'http://localhost:3010',
        changeOrigin: true,
      },
      '/attribute_image': {
        target: 'http://localhost:3010',
        changeOrigin: true,
      },
      '/calculator_image': {
        target: 'http://localhost:3010',
        changeOrigin: true,
      },
      // 与后端上传落盘目录一致；含 `&` 的旧文件名也能由 Express 正确提供。
      // 必须带尾部斜杠，否则会误匹配前端路由 /character-calculator（刷新整页时）。
      '/character/': {
        target: 'http://localhost:3010',
        changeOrigin: true,
      },
      '/wengine/': {
        target: 'http://localhost:3010',
        changeOrigin: true,
      },
      '/drive_disc/': {
        target: 'http://localhost:3010',
        changeOrigin: true,
      },
      '/bangboo/': {
        target: 'http://localhost:3010',
        changeOrigin: true,
      },
    },
  },
})
