import assert from 'node:assert/strict'
import { resolveConfig } from 'vite'

// 只解析配置，避免为验证测试退出行为再启动一个服务。
const resolveServer = async server => (await resolveConfig({ server, logLevel: 'error' }, 'serve')).server
const once = await resolveServer({ hmr: false, watch: null })
assert.equal(once.watch, null, '单次 vite-node 测试不能监听整个项目')
assert.notEqual((await resolveServer({})).watch, null, '开发环境保留默认监听')
assert.notEqual((await resolveServer({ hmr: true })).watch, null, '主动监听模式仍可用')
assert.equal((await resolveServer({ watch: { usePolling: true } })).watch.usePolling, true)
console.log('PASS vite-node 单次测试与开发监听配置')
