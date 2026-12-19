const failures: Record<string, string> = {
  cancel: '扫描已取消，仓库未变更。',
  busy: '已有扫描任务正在运行，请等待结束后重试。',
  'uac-cancel': '已取消 Windows 授权，未开始扫描。可用普通权限启动游戏后重试。',
  permission:
    '游戏权限高于扫描器，无法操作游戏。请用普通权限启动游戏，或重新扫描并允许本次 Windows 授权。',
  integrity: '扫描组件校验失败，请重新运行最新版扫盘助手修复后重试。',
  missing: '扫描组件缺失，请重新运行扫盘助手自动修复。',
  'launch-error': '扫描器未能启动，请检查解压目录和运行权限。',
  failed: '扫描未完整成功，未自动导入。请核对游戏窗口、仓库排序和扫描器日志。',
  'no-export': '本次没有完整的导出文件，请检查扫描器版本及 Scans 目录。',
}
const disconnected = '助手连接中断，未导入。若扫描仍在运行，请按 F8 停止。'
const limit = 16 * 1024 * 1024

// Progress lines are ASCII. The last line announces an exact UTF-8 byte count,
// so a dropped connection never turns a prefix of the export into an import.
export async function readScanResponse(
  body: ReadableStream<Uint8Array>,
  status: (text: string) => void,
  onLevelStop?: () => void,
) {
  const reader = body.getReader()
  let line = '',
    output: Uint8Array | undefined,
    written = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      let i = 0
      while (i < value.length) {
        if (output) {
          if (written + value.length - i > output.length) throw Error(disconnected)
          output.set(value.subarray(i), written)
          written += value.length - i
          break
        }
        const byte = value[i++]!
        if (byte !== 10) {
          if (byte > 127 || line.length >= 64) throw Error(disconnected)
          line += String.fromCharCode(byte)
          continue
        }
        if (line === 'level-stop') onLevelStop?.()
        else if (line === 'confirm') status('请在助手窗口核对网站地址，允许本次扫描。')
        else if (line === 'elevation')
          status('游戏权限较高，请核对 Windows 授权窗口。允许后将自动重试一次。')
        else if (/^progress \d{1,6}$/.test(line))
          status('扫描中 · 已识别 ' + line.slice(9) + ' 张 · 按 F8 停止')
        else if (/^result \d{1,8}$/.test(line)) {
          const size = Number(line.slice(7))
          if (!size || size > limit) throw Error(disconnected)
          output = new Uint8Array(size)
        } else throw Error(Object.hasOwn(failures, line) ? failures[line] : disconnected)
        line = ''
      }
    }
    if (!output || written !== output.length) throw Error(disconnected)
    const text = new TextDecoder('utf-8', { fatal: true }).decode(output).trim()
    if (/^\[\s*\]$/.test(text)) throw Error('未扫到 S 级盘，请检查游戏仓库筛选和扫描助手版本。')
    return text
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function startLocalScan(
  signal: AbortSignal,
  status: (text: string) => void,
  onLevelStop?: () => void,
  maxOnly = false,
) {
  if (!window.isSecureContext) throw Error('网页扫盘需要 HTTPS 或本机 localhost，请改用文件导入。')
  const ticket = Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('')
  status('正在连接本机助手，请允许浏览器打开应用和访问本地网络。')
  window.location.href = 'zzz-hp-scan://start/' + ticket
  const deadline = Date.now() + 45000
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 700))
    signal.throwIfAborted()
    let response: Response
    const attempt = new AbortController()
    const timeout = setTimeout(() => attempt.abort(), 4000)
    try {
      response = await fetch('http://127.0.0.1:22359/v1/' + ticket + (maxOnly ? '/max' : ''), {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        signal: AbortSignal.any([signal, attempt.signal]),
      })
    } catch {
      signal.throwIfAborted()
      continue
    } finally {
      clearTimeout(timeout)
    }
    if (!response.ok || !response.body) throw Error(disconnected)
    return readScanResponse(response.body, status, onLevelStop)
  }
  throw Error('未连接到助手。请更新扫盘助手并允许本地网络访问，或手动导入扫描文件。')
}
