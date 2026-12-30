// 字节数、运行时长、读数怎么写成给人看的字（lib/format.ts）的单元测试。
// 在 vibe-hmi/desktop 下：npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatBytes, formatUptime, shownUnit, valueText } from '../src/renderer/src/lib/format.ts'

test('字节数：不到 1 K 写 B，往上按 1024 进位，百以上不带小数', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(1023), '1023 B')
  assert.equal(formatBytes(1024), '1.0 KB')
  assert.equal(formatBytes(1536), '1.5 KB')
  assert.equal(formatBytes(100 * 1024), '100 KB')
  assert.equal(formatBytes(3 * 1024 * 1024), '3.0 MB')
  assert.equal(formatBytes(24 * 1024 * 1024), '24.0 MB')
  assert.equal(formatBytes(150 * 1024 * 1024), '150 MB')
})

test('字节数：四舍五入以后满 1024 的进上一档（差几十字节的 1 兆文件不写成"1024 KB"）', () => {
  // 串口日志按行数估字节数，估的比实际文件略大：到 1 兆那一档时文件常差几十字节
  assert.equal(formatBytes(1024 * 1024 - 40), '1.0 MB')
  assert.equal(formatBytes(1024 * 1024 - 500), '1.0 MB')
  assert.equal(formatBytes(1024 * 1024 - 600), '1023 KB')
  assert.equal(formatBytes(1024 * 1024 * 1024 - 1000), '1.0 GB')
})

test('运行时长：时、分、秒各两位；满一天前面加天数', () => {
  assert.equal(formatUptime(0), '00:00:00')
  assert.equal(formatUptime(((3 * 60 + 5) * 60 + 9) * 1000), '03:05:09')
  assert.equal(formatUptime(-5), '00:00:00')
})

test('读数：数值按小数位、后面跟单位（单位是 "-"、"无" 或空的不跟）；文字原样给；没读到是 --', () => {
  assert.equal(valueText(1.5, 2, 'MPa'), '1.50 MPa')
  assert.equal(valueText(12, 0, '-'), '12')
  assert.equal(valueText(12, 0, ''), '12')
  assert.equal(valueText(12, 0, null), '12')
  assert.equal(valueText(1000, 0, 'ms'), '1000 ms')
  // 参数配置里"没填单位"的从寄存器管理系统带过来存成了"无"：读数后面不要写"无"（2026-12-25 用户提的）
  assert.equal(valueText(3, 0, '无'), '3')
  assert.equal(valueText(1000, 0, undefined), '1000')
  // 单位是真的叫"无"的情况不存在；大小写、带空格的不算
  assert.equal(valueText(3, 0, ' 无'), '3  无')
  // 字节串的值是后台给的一段文字
  assert.equal(valueText('C1 C4 08 20', 0, ''), 'C1 C4 08 20')
  // 设备给的 NaN 这些后台写成了文字，照实显示
  assert.equal(valueText('NaN', 4, 'MPa'), 'NaN')  // 文字原样给，不再跟单位（字节串也是这样）
  assert.equal(valueText(NaN, 4, ''), 'NaN')
  assert.equal(valueText(null, 1), '--')
  assert.equal(valueText(undefined, 1), '--')
})

test('单位拿来显示："-"、"无"、空的当没有单位（2026-12-29 实时监控的读数卡不写"无"）', () => {
  assert.equal(shownUnit('MPa'), 'MPa')
  assert.equal(shownUnit('ms'), 'ms')
  assert.equal(shownUnit('-'), undefined)
  assert.equal(shownUnit('无'), undefined)
  assert.equal(shownUnit(''), undefined)
  assert.equal(shownUnit(null), undefined)
  assert.equal(shownUnit(undefined), undefined)
})
