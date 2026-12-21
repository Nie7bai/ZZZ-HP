import { parseArgs } from 'node:util'
import { upgradeSchemeFolder } from './scheme-file-upgrade.mjs'

try {
  const { values } = parseArgs({ options: { input: { type: 'string' }, out: { type: 'string' } } })
  const result = await upgradeSchemeFolder(values)
  console.log(JSON.stringify(result, null, 2))
  if (result.failed) process.exitCode = 2
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
