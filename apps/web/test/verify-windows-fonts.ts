import assert from 'node:assert/strict'
import { ConfigService } from '@univerjs/core'
import { FontCategory, FontService } from '@univerjs/ui'

import { registerWindowsFonts } from '../src/lib/univer-windows-fonts.js'

const fonts = new FontService(new ConfigService())
const defaults = [...fonts.getFonts()]
registerWindowsFonts(fonts)
for (const original of defaults) {
  assert.equal(fonts.getFontByValue(original.value), original, `Native font changed: ${original.value}`)
}
for (const name of ['楷体', 'KaiTi', '仿宋', 'FangSong', '黑体', 'SimHei', '等线', 'DengXian',
  '微软雅黑', 'Microsoft YaHei', 'Calibri', 'Cambria', 'Consolas', 'Segoe UI', 'Meiryo', 'Mangal']) {
  assert.equal(fonts.getFontByValue(name)?.value, name)
  assert.equal(fonts.getFontByValue(name)?.label, name)
}
assert.notEqual(fonts.getFontByValue('楷体'), fonts.getFontByValue('华文楷体'))
assert.equal(fonts.getFontByValue('Consolas')?.category, FontCategory.MONOSPACE)
assert.equal(fonts.getFontByValue('KaiTi')?.category, FontCategory.HANDWRITING)
assert.equal(new Set(fonts.getFonts().map(({ value }) => value)).size, fonts.getFonts().length)
const after = [...fonts.getFonts()]
registerWindowsFonts(fonts)
assert.deepEqual(fonts.getFonts(), after, 'Repeated registration must be a no-op')
const other = new FontService(new ConfigService())
assert.deepEqual(other.getFonts(), defaults, 'Registering one instance must not change another')
registerWindowsFonts(other)
assert.deepEqual(other.getFonts(), fonts.getFonts())
assert.notEqual(other.getFontByValue('楷体'), fonts.getFontByValue('楷体'))
fonts.updateFont('楷体', { label: '本实例的显示名称' })
assert.equal(other.getFontByValue('楷体')?.label, '楷体')
console.log(`Windows fonts verified: ${defaults.length} native entries retained, ${after.length - defaults.length} added; deduplication, repeat registration and instance isolation passed.`)
fonts.dispose()
other.dispose()
