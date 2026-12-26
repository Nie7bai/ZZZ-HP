import assert from 'node:assert/strict'
import { splitBuffNoteParagraphs } from '../src/utils/buffRichText.ts'

assert.deepEqual(splitBuffNoteParagraphs('第一句。第二句。'), ['第一句。', '第二句。'])
assert.deepEqual(splitBuffNoteParagraphs('第一行\n第二行'), ['第一行', '第二行'])
assert.deepEqual(splitBuffNoteParagraphs('「引号内。」不拆。后面一句。'), ['「引号内。」不拆。', '后面一句。'])
assert.deepEqual(
  splitBuffNoteParagraphs('<color=#FF0000>第一句。</color>第二句。'),
  ['<color=#FF0000>第一句。</color>第二句。'],
)
assert.deepEqual(splitBuffNoteParagraphs('  \n '), [])
console.log('增益块注释富文本分段通过')
