// 国网配置页"自动采集"的频率怎么换算、能填多大（lib/collectRate.ts）的单元测试。
// 在 vibe-hmi/desktop 下：npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  clampRateValue,
  cleanRate,
  FREQ_MIN_MS,
  isFreqUnit,
  minRateValue,
  rateMs
} from '../src/renderer/src/lib/collectRate.ts'

test('默认 1 秒；四个单位各自换成毫秒', () => {
  assert.equal(rateMs({ value: 1, unit: 's' }), 1000)
  assert.equal(rateMs({ value: 500, unit: 'ms' }), 500)
  assert.equal(rateMs({ value: 2, unit: 'min' }), 120_000)
  assert.equal(rateMs({ value: 1, unit: 'h' }), 3_600_000)
  assert.equal(rateMs({ value: 0.5, unit: 's' }), 500)
})

test('最小 100 毫秒：再小按 100 算，换成整数毫秒', () => {
  assert.equal(rateMs({ value: 1, unit: 'ms' }), FREQ_MIN_MS)
  assert.equal(rateMs({ value: 0.01, unit: 's' }), FREQ_MIN_MS)
  assert.equal(rateMs({ value: 0, unit: 's' }), 1000, '0 不是能用的数，回到默认的 1')
  assert.equal(rateMs({ value: Number.NaN, unit: 's' }), 1000)
})

test('每个单位能填的最小值：折回去不小于 100 毫秒', () => {
  assert.equal(minRateValue('ms'), 100)
  assert.equal(minRateValue('s'), 0.1)
  assert.equal(minRateValue('min'), 0.01)
  assert.equal(minRateValue('h'), 0.01)
  assert.equal(clampRateValue('ms', 20), 100)
  assert.equal(clampRateValue('s', 0.5), 0.5)
  assert.equal(clampRateValue('s', null), 1)
  assert.equal(clampRateValue('s', -3), 1)
})

test('从本机读回来：存得对的照用，不对的那一张回到默认', () => {
  assert.deepEqual(cleanRate({ value: 2, unit: 'min' }), { value: 2, unit: 'min' })
  assert.deepEqual(cleanRate({ value: 5, unit: 'ms' }), { value: 100, unit: 'ms' })
  assert.deepEqual(cleanRate({ unit: 'h' }), { value: 1, unit: 'h' })
  assert.deepEqual(cleanRate({ value: 1, unit: 'day' }), { value: 1, unit: 's' })
  assert.deepEqual(cleanRate(null), { value: 1, unit: 's' })
  assert.deepEqual(cleanRate('1 s'), { value: 1, unit: 's' })
  assert.equal(isFreqUnit('s'), true)
  assert.equal(isFreqUnit('sec'), false)
})
