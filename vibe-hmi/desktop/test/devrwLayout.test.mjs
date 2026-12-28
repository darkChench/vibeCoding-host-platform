// 设备读写页的网格怎么摆、怎么拖（lib/devrwLayout.ts）的单元测试。
// 在 vibe-hmi/desktop 下：npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MIN_COLUMNS, TILE_WIDTH, columnCount, gridCells, moveTo, slotAt, slotCount } from '../src/renderer/src/lib/devrwLayout.ts'

test('一行几张：按一张 265 宽算摆得下几张，至少三张（2026-12-25 用户定的：窗口越宽一行越多）', () => {
  assert.equal(MIN_COLUMNS, 3)
  // 1024 的窗口（网格 700 上下）：摆得下两张也放三张
  assert.equal(columnCount(700, 14), 3)
  // 1280 的窗口（网格 1000 出头）：三张每张三百多，按 265 算还是放不下四张
  assert.equal(columnCount(1038, 14), 3)
  // 正好摆得下五张（每张 265 宽）就是五张；差一点还是四张
  assert.equal(columnCount(5 * (TILE_WIDTH + 14) - 14, 14), 5)
  assert.equal(columnCount(5 * (TILE_WIDTH + 14) - 15, 14), 4)
  // 1920、2048、2560 的窗口
  assert.equal(columnCount(1664, 14), 6)
  assert.equal(columnCount(1792, 14), 6)
  assert.equal(columnCount(2300, 14), 8)
  // 网格还没量出来（宽是 0、负数、NaN）：先按三张画
  assert.equal(columnCount(0, 14), MIN_COLUMNS)
  assert.equal(columnCount(-20, 14), MIN_COLUMNS)
  assert.equal(columnCount(NaN, 14), MIN_COLUMNS)
})

test('卡片在网格里的位置：一行 columns 张，第 n 张在第 ⌊n / columns⌋ 行、第 n % columns 列', () => {
  assert.deepEqual(gridCells(4, 3), [
    { index: 0, row: 0, col: 0 },
    { index: 1, row: 0, col: 1 },
    { index: 2, row: 0, col: 2 },
    { index: 3, row: 1, col: 0 },
  ])
  assert.deepEqual(gridCells(7, 6), [
    { index: 0, row: 0, col: 0 },
    { index: 1, row: 0, col: 1 },
    { index: 2, row: 0, col: 2 },
    { index: 3, row: 0, col: 3 },
    { index: 4, row: 0, col: 4 },
    { index: 5, row: 0, col: 5 },
    { index: 6, row: 1, col: 0 },
  ])
  assert.deepEqual(gridCells(0, 3), [])
})

test('格子数凑满整行：最后一行没满的部分就是空位', () => {
  assert.equal(slotCount(0, 3), 0)
  assert.equal(slotCount(1, 3), 3)
  assert.equal(slotCount(3, 3), 3)
  assert.equal(slotCount(4, 3), 6)
  assert.equal(slotCount(11, 4), 12)
  // 同样是 7 张卡片：一行六张时第二行只有一张，空位 5 个
  assert.equal(slotCount(7, 6), 12)
})

test('拖到有卡片的格子上：两张互换，别的都不动', () => {
  const items = ['a', 'b', 'c', 'd', 'e']
  assert.deepEqual(moveTo(items, 1, 3, 6), ['a', 'd', 'c', 'b', 'e'])
  assert.deepEqual(moveTo(items, 0, 4, 6), ['e', 'b', 'c', 'd', 'a'])
  assert.deepEqual(moveTo(items, 4, 0, 6), ['e', 'b', 'c', 'd', 'a'])
  // 原来的列表不动（返回的是一份新的）
  assert.deepEqual(items, ['a', 'b', 'c', 'd', 'e'])
})

test('拖到空位：挪到最后（空位只在最后一行的末尾，落在第一个空位上）', () => {
  assert.deepEqual(moveTo(['a', 'b', 'c', 'd'], 1, 5, 6), ['a', 'c', 'd', 'b'])
  assert.deepEqual(moveTo(['a', 'b', 'c', 'd'], 1, 4, 6), ['a', 'c', 'd', 'b'])
  assert.deepEqual(moveTo(['a', 'b', 'c', 'd'], 3, 5, 6), ['a', 'b', 'c', 'd'])
})

test('拖回原格、拖到网格外面、下标不对：次序不变', () => {
  const items = ['a', 'b', 'c']
  assert.deepEqual(moveTo(items, 1, 1, 6), items)
  assert.deepEqual(moveTo(items, 1, 6, 6), items)
  assert.deepEqual(moveTo(items, 1, -1, 6), items)
  assert.deepEqual(moveTo(items, 3, 0, 6), items)
  assert.deepEqual(moveTo(items, -1, 0, 6), items)
  assert.deepEqual(moveTo([], 0, 0, 0), [])
})

test('鼠标指着的格子：按网格左上角和一张卡片的大小算，卡片之间隔 14', () => {
  // 网格从 (100, 200) 起，一张卡片 300 × 124，隔 14；一行三张，6 张卡片占两行
  const origin = { left: 100, top: 200 }
  const tile = { width: 300, height: 124 }
  assert.equal(slotAt({ x: 150, y: 220 }, origin, tile, 14, 6, 3), 0)
  assert.equal(slotAt({ x: 480, y: 260 }, origin, tile, 14, 6, 3), 1) // 第二列从 414 起
  assert.equal(slotAt({ x: 800, y: 300 }, origin, tile, 14, 6, 3), 2)
  assert.equal(slotAt({ x: 150, y: 400 }, origin, tile, 14, 6, 3), 3) // 第二行从 338 起
  assert.equal(slotAt({ x: 810, y: 420 }, origin, tile, 14, 6, 3), 5)
  // 指到最后一格里面靠右下的地方：还在格子里（隔 14 的缝算在右边那一格）
  assert.equal(slotAt({ x: 404, y: 331 }, origin, tile, 14, 6, 3), 0)
  assert.equal(slotAt({ x: 414, y: 338 }, origin, tile, 14, 6, 3), 4)
  // 网格外面：上下左右各让出半张卡片的余地，再远就是 -1
  assert.equal(slotAt({ x: 60, y: 250 }, origin, tile, 14, 6, 3), 0)
  assert.equal(slotAt({ x: -80, y: 250 }, origin, tile, 14, 6, 3), -1) // 左边让到 -50（半张卡片）为止
  assert.equal(slotAt({ x: 150, y: 150 }, origin, tile, 14, 6, 3), 0)
  assert.equal(slotAt({ x: 150, y: 100 }, origin, tile, 14, 6, 3), -1)
  assert.equal(slotAt({ x: 150, y: 600 }, origin, tile, 14, 6, 3), -1)
  assert.equal(slotAt({ x: 1200, y: 250 }, origin, tile, 14, 6, 3), -1)
  // 指到网格右边很远、但还在这一行的范围内：夹到最后一列；下面同理夹到最后一行
  assert.equal(slotAt({ x: 1000, y: 250 }, origin, tile, 14, 6, 3), 2)
  assert.equal(slotAt({ x: 150, y: 440 }, origin, tile, 14, 6, 3), 3)
  // 一张卡片都没有：没有格子
  assert.equal(slotAt({ x: 150, y: 220 }, origin, tile, 14, 0, 3), -1)
})

test('一行六张时：第六列从 100 + 5 × (265 + 14) 起，第二行的第一格是第 6 格', () => {
  // 网格从 (100, 200) 起，一张卡片 265 × 124，隔 14；一行六张，12 个格子占两行
  const origin = { left: 100, top: 200 }
  const tile = { width: 265, height: 124 }
  assert.equal(slotAt({ x: 150, y: 220 }, origin, tile, 14, 12, 6), 0)
  assert.equal(slotAt({ x: 1505, y: 220 }, origin, tile, 14, 12, 6), 5)
  assert.equal(slotAt({ x: 150, y: 400 }, origin, tile, 14, 12, 6), 6)
  assert.equal(slotAt({ x: 389, y: 400 }, origin, tile, 14, 12, 6), 7)
  // 网格右边到 100 + 6 × 279 − 14 = 1760；再让出半张卡片（132）以内还算在里面，夹到第六列
  assert.equal(slotAt({ x: 1800, y: 400 }, origin, tile, 14, 12, 6), 11)
  assert.equal(slotAt({ x: 1900, y: 400 }, origin, tile, 14, 12, 6), -1)
  // 只有一行六张（6 个格子）：网格下面到 324，让出半张卡片（62）以内夹到第一行，再远不算
  assert.equal(slotAt({ x: 150, y: 380 }, origin, tile, 14, 6, 6), 0)
  assert.equal(slotAt({ x: 150, y: 400 }, origin, tile, 14, 6, 6), -1)
})
