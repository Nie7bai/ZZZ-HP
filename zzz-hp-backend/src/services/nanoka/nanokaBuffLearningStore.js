import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { digest } from './nanokaBuffSamples.js'

const repo = fileURLToPath(new URL('../../../../', import.meta.url))
const inside = (root, dir) => {
  const relative = path.relative(root, dir)
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
}
const schema = 1
const encode = (events) => JSON.stringify({ schema, events, checksum: digest([schema, events]) })
export class LearningError extends Error {
  constructor(message, status = 400) { super(message); this.status = status }
}

const empty = () => ({ events: [], revision: digest([schema, []]) })
const offline = (message) => ({ ...empty(), writable: false, message, degraded: true })

/** 独立单机文件。读取和未配置状态均不建目录。进程内排队，提交时在锁内重读并核对版本。 */
export function createLearningStore({ directory, singleWriter, validate, beforeReplace } = {}) {
  let queue = Promise.resolve()
  const root = directory && path.isAbsolute(directory) ? path.resolve(directory) : null
  const enabled = root && singleWriter === true && !inside(repo, root) && path.parse(root).root !== root
  const file = root && path.join(root, 'nanoka-learning.json')
  const backup = file + '.previous'
  const lock = file + '.lock'
  const reason = !directory ? '未配置学习目录，仅可查询历史资料' : '需要仓库外的独立目录和单实例写入模式'

  function decode(content) {
    const state = JSON.parse(content)
    if (state.schema !== schema || !Array.isArray(state.events) || state.checksum !== digest([schema, state.events])) {
      throw new Error('invalid format')
    }
    const ids = new Set()
    for (const event of state.events) {
      if (!validate(event) || ids.has(event.id)) throw new Error('invalid event')
      ids.add(event.id)
    }
    return { events: state.events, revision: state.checksum }
  }

  async function readIfPresent(name) {
    try {
      const info = await fs.lstat(name)
      if (!info.isFile()) throw new Error('unexpected entry')
      return await fs.readFile(name, 'utf8')
    } catch (err) {
      if (err.code === 'ENOENT') return null
      throw err
    }
  }

  async function load() {
    if (!enabled) return { ...empty(), writable: false, message: reason }
    try {
      const real = await fs.realpath(root)
      if (inside(repo, real)) return offline('学习目录不能位于项目或公开资源内')
      const content = await readIfPresent(file)
      if (content == null && await readIfPresent(backup) != null) throw new Error('missing active')
      const state = content == null ? empty() : decode(content)
      const message = state.events.some((e) => e.archived) ? '恢复前的记录仅供查阅，重新核实后才可计入建议' : ''
      return { ...state, writable: true, message }
    } catch (err) {
      if (err.code === 'ENOENT') return { ...empty(), writable: true, message: '' }
      const result = offline('学习资料不可用，原件保留，已停止使用反馈')
      try {
        const previous = decode(await readIfPresent(backup))
        result.recovery = digest([previous.revision, await readIfPresent(file)])
      } catch { /* 不覆盖无法验证的文件 */ }
      return result
    }
  }

  async function replace(destination, content) {
    const temp = destination + '.' + randomUUID() + '.tmp'
    const handle = await fs.open(temp, 'wx', 0o600)
    try {
      try { await handle.writeFile(content); await handle.sync() } finally { await handle.close() }
      decode(await fs.readFile(temp, 'utf8'))
      if (destination === file) await beforeReplace?.()
      await fs.rename(temp, destination)
    } finally {
      await fs.unlink(temp).catch(() => {})
    }
  }

  function serialized(operation) {
    const work = queue.then(async () => {
      if (!enabled) throw new LearningError(reason, 409)
      await fs.mkdir(root, { recursive: true, mode: 0o700 })
      if (inside(repo, await fs.realpath(root))) throw new LearningError(reason, 409)
      let handle
      try {
        handle = await fs.open(lock, 'wx', 0o600)
        return await operation(await load())
      } catch (err) {
        if (!handle && err.code === 'EEXIST') throw new LearningError('其他写入正在进行或存在残留锁，请核对后重试', 409)
        throw err
      } finally {
        if (handle) {
          await handle.close()
          await fs.unlink(lock)
        }
      }
    })
    queue = work.catch(() => {})
    return work
  }

  function commit({ id, revision, hash }, build) {
    return serialized(async (state) => {
      if (!state.writable) throw new LearningError(state.message, 409)
      const duplicate = state.events.find((e) => e.id === id)
      if (duplicate) {
        if (duplicate.archived) throw new LearningError('此请求已归档，请重新核实后提交', 409)
        if (duplicate.hash !== hash) throw new LearningError('请求编号已用于其他内容', 409)
        return { revision: state.revision, duplicate: true }
      }
      if (revision !== state.revision) throw new LearningError('学习资料已更新，请重新查看差异', 409)
      const event = { ...build(state.events), id, hash, time: new Date().toISOString(), actor: 'admin' }
      const content = encode([...state.events, event])
      const { revision: next } = decode(content)
      if (state.events.length) await replace(backup, encode(state.events))
      await replace(file, content)
      return { revision: next, duplicate: false }
    })
  }

  function recover(token) {
    return serialized(async (state) => {
      if (!state.degraded || !token || token !== state.recovery) throw new LearningError('恢复依据已变化或备份无效', 409)
      const previous = await readIfPresent(backup)
      const original = await readIfPresent(file)
      if (digest([decode(previous).revision, original]) !== token) throw new LearningError('恢复来源已变化', 409)
      if (original != null) await fs.writeFile(file + '.damaged-' + randomUUID(), original, { flag: 'wx', mode: 0o600 })
      // 损坏的最新版可能含撤销或替换，无法证明旧票仍然有效。恢复历史供查阅，不恢复旧票权。
      const restored = encode(decode(previous).events.map((e) => ({ ...e, archived: true })))
      await replace(file, restored)
      return { revision: decode(restored).revision }
    })
  }

  // 和启停、撤销共用同一队列。确认在检查有效版本后直到正式操作结束都不穿插学习变更。
  // 只读预览和确认均不创建目录、文件或学习事件。
  function withCurrent(operation) {
    const work = queue.then(operation)
    queue = work.catch(() => {})
    return work
  }
  return { load, commit, recover, withCurrent }
}
