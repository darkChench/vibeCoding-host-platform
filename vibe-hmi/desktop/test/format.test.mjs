// 字节数、运行时长怎么写成给人看的字（lib/format.ts）的单元测试。
// 在 vibe-hmi/desktop 下：npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatBytes, formatUptime } from '../src/renderer/src/lib/format.ts'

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
