process.env.DOTENV_CONFIG_QUIET = 'true'
try {
  const { main } = await import('./db-sync/command.mjs')
  await main()
} catch (error) {
  console.error('数据库同步未完成', error.code ?? '', error.message)
  process.exitCode = 1
}
