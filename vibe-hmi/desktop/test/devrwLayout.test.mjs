// 设备读写页的网格怎么摆、怎么拖（lib/devrwLayout.ts）的单元测试。
// 在 vibe-hmi/desktop 下：npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { COLUMNS, gridCells, moveTo, slotAt, slotCount } from '../src/renderer/src/lib/devrwLayout.ts'

test('一行三张：第 n 张在第 ⌊n / 3⌋ 行、第 n % 3 列', () => {
  assert.equal(COLUMNS, 3)
  assert.deepEqual(gridCells(4), [
    { index: 0, row: 0, col: 0 },
    { index: 1, row: 0, col: 1 },
    { index: 2, row: 0, col: 2 },
    { index: 3, row: 1, col: 0 },
  ])
  assert.deepEqual(gridCells(0), [])
})

test('格子数凑满整行：最后一行没满的部分就是空位', () => {
  assert.equal(slotCount(0), 0)
  assert.equal(slotCount(1), 3)
  assert.equal(slotCount(3), 3)
  assert.equal(slotCount(4), 6)
  assert.equal(slotCount(11), 12)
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
  // 网格从 (100, 200) 起，一张卡片 300 × 124，隔 14；6 张卡片占两行
  const origin = { left: 100, top: 200 }
  const tile = { width: 300, height: 124 }
  assert.equal(slotAt({ x: 150, y: 220 }, origin, tile, 14, 6), 0)
  assert.equal(slotAt({ x: 480, y: 260 }, origin, tile, 14, 6), 1) // 第二列从 414 起
  assert.equal(slotAt({ x: 800, y: 300 }, origin, tile, 14, 6), 2)
  assert.equal(slotAt({ x: 150, y: 400 }, origin, tile, 14, 6), 3) // 第二行从 338 起
  assert.equal(slotAt({ x: 810, y: 420 }, origin, tile, 14, 6), 5)
  // 指到最后一格里面靠右下的地方：还在格子里（隔 14 的缝算在右边那一格）
  assert.equal(slotAt({ x: 404, y: 331 }, origin, tile, 14, 6), 0)
  assert.equal(slotAt({ x: 414, y: 338 }, origin, tile, 14, 6), 4)
  // 网格外面：上下左右各让出半张卡片的余地，再远就是 -1
  assert.equal(slotAt({ x: 60, y: 250 }, origin, tile, 14, 6), 0)
  assert.equal(slotAt({ x: -80, y: 250 }, origin, tile, 14, 6), -1) // 左边让到 -50（半张卡片）为止
  assert.equal(slotAt({ x: 150, y: 150 }, origin, tile, 14, 6), 0)
  assert.equal(slotAt({ x: 150, y: 100 }, origin, tile, 14, 6), -1)
  assert.equal(slotAt({ x: 150, y: 600 }, origin, tile, 14, 6), -1)
  assert.equal(slotAt({ x: 1200, y: 250 }, origin, tile, 14, 6), -1)
  // 指到网格右边很远、但还在这一行的范围内：夹到最后一列；下面同理夹到最后一行
  assert.equal(slotAt({ x: 1000, y: 250 }, origin, tile, 14, 6), 2)
  assert.equal(slotAt({ x: 150, y: 440 }, origin, tile, 14, 6), 3)
  // 一张卡片都没有：没有格子
  assert.equal(slotAt({ x: 150, y: 220 }, origin, tile, 14, 0), -1)
})
