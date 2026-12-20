import { useFullResponses } from './fixtures/nanoka/index.mjs'

const [directory, version] = process.argv.slice(2)
if (!directory || !/^\d+(?:\.\d+)+(?:[+_]\d+)?$/.test(version)) {
  throw new Error('用法：npm run test:nanoka:replay -- <完整响应目录> <版本号，如 3.4>')
}

useFullResponses(directory, version)
await import('./nanoka-basics-mapper.test.mjs')
await import('./nanoka-skill-mapper.test.mjs')
await import('./nanoka-buff-extractor.test.mjs')
