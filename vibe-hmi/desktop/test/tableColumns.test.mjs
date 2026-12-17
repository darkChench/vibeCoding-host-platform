// 两张表共用的纯计算（components/tableColumns.ts）和通讯间隔的档位（components/trend/timeRanges.ts）的单元测试。
// 在 vibe-hmi/desktop 下：npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_PAGE_SIZE, PAGE_SIZES, fitColumnWidths, pageCount, pageOfRow } from '../src/renderer/src/components/tableColumns.ts'
import { DEFAULT_POLL_INTERVAL, POLL_INTERVALS, intervalLabel, isPollInterval } from '../src/renderer/src/components/trend/timeRanges.ts'
import { spanLimits, thinPoints } from '../src/renderer/src/components/trend/trendMath.ts'

const BOXES = [
  { key: 'a', base: 200, min: 120 },
  { key: 'b', base: 100, min: 80 },
  { key: 'c', base: 50, min: 40, flex: true }
]
const sum = (fit) => [...fit.widths.values()].reduce((total, width) => total + width, 0)

test('每页条数的档位是 10 / 20 / 30 / 100，默认 10', () => {
  assert.deepEqual(PAGE_SIZES, [10, 20, 30, 100])
  assert.equal(DEFAULT_PAGE_SIZE, 10)
})

test('行数和页数：一行都没有算 1 页；正好整除时不多出一页', () => {
  assert.equal(pageCount(0, 10), 1)
  assert.equal(pageCount(24, 10), 3)
  assert.equal(pageCount(30, 10), 3)
  assert.equal(pageCount(31, 10), 4)
})

test('第几行在哪一页：从 0 数；没有这一行回 undefined', () => {
  assert.equal(pageOfRow(0, 10), 1)
  assert.equal(pageOfRow(9, 10), 1)
  assert.equal(pageOfRow(10, 10), 2)
  assert.equal(pageOfRow(23, 20), 2)
  assert.equal(pageOfRow(-1, 10), undefined)
})

test('放得下：没拖过的列按默认宽度，多出来的都给占剩下的那一列', () => {
  const fit = fitColumnWidths(BOXES, {}, 1000, 44)
  assert.equal(fit.widths.get('a'), 200)
  assert.equal(fit.widths.get('b'), 100)
  assert.equal(fit.widths.get('c'), 1000 - 44 - 300)
  assert.equal(fit.scrollX, 1000)
})

test('把一列拖宽、还放得下：它就是拖到的宽度，少的宽度从占剩下的那一列里出', () => {
  const fit = fitColumnWidths(BOXES, { a: 500 }, 1000, 44)
  assert.equal(fit.widths.get('a'), 500)
  assert.equal(fit.widths.get('b'), 100)
  assert.equal(fit.widths.get('c'), 1000 - 44 - 600)
  assert.equal(fit.scrollX, 1000)
})

test('放不下了：占剩下的先缩到最窄，还没挤到别的列', () => {
  const fit = fitColumnWidths(BOXES, { a: 816 }, 1000, 44)
  assert.equal(fit.widths.get('a'), 816)
  assert.equal(fit.widths.get('b'), 100)
  assert.equal(fit.widths.get('c'), 40)
  assert.equal(fit.scrollX, 1000)
})

test('再放不下：没拖过的列按同一个比例缩，拖过的不动，加起来正好是容器的宽', () => {
  const fit = fitColumnWidths(BOXES, { a: 826 }, 1000, 44)
  assert.equal(fit.widths.get('a'), 826)
  assert.equal(fit.widths.get('c'), 40)
  const b = fit.widths.get('b')
  assert.equal(b, 90)
  assert.ok(Math.abs(sum(fit) + 44 - 1000) <= 1, `加起来应该是 1000，实际 ${sum(fit) + 44}`)
})

test('都缩到最窄还放不下：全在最窄上，表格比容器宽（出横向滚动条）', () => {
  const fit = fitColumnWidths(BOXES, { a: 900 }, 1000, 44)
  assert.equal(fit.widths.get('a'), 900)
  assert.equal(fit.widths.get('b'), 80)
  assert.equal(fit.widths.get('c'), 40)
  assert.equal(fit.scrollX, 44 + 1020)
})

test('把一列拖窄：它变窄，多出来的宽度给占剩下的那一列', () => {
  const fit = fitColumnWidths(BOXES, { a: 64 }, 1000, 44)
  assert.equal(fit.widths.get('a'), 64)
  assert.equal(fit.widths.get('c'), 1000 - 44 - 64 - 100)
})

test('还没量出容器有多宽（0）：各列按最窄排', () => {
  const fit = fitColumnWidths(BOXES, {}, 0, 44)
  assert.equal(fit.widths.get('a'), 120)
  assert.equal(fit.widths.get('b'), 80)
  assert.equal(fit.widths.get('c'), 40)
  assert.equal(fit.scrollX, 44 + 240)
})

test('通讯间隔的档位：8 档，默认 1 秒；写出来是"每 N 秒 / 每 N 分钟"', () => {
  assert.deepEqual(POLL_INTERVALS, [1, 2, 5, 10, 30, 60, 300, 900])
  assert.equal(DEFAULT_POLL_INTERVAL, 1)
  assert.equal(intervalLabel(1), '每 1 秒')
  assert.equal(intervalLabel(30), '每 30 秒')
  assert.equal(intervalLabel(60), '每 1 分钟')
  assert.equal(intervalLabel(900), '每 15 分钟')
})

test('存在本机的通讯间隔拿回来要核：不在档位里的（旧的、被改过的）不算', () => {
  assert.equal(isPollInterval(10), true)
  assert.equal(isPollInterval(900), true)
  assert.equal(isPollInterval(0), false)
  assert.equal(isPollInterval(3), false)
  assert.equal(isPollInterval('10'), false)
  assert.equal(isPollInterval(null), false)
})

test('缩放时窗口最短是通讯间隔的 5 倍（不少于 10 秒），最长是档位时长的两倍', () => {
  assert.deepEqual(spanLimits(60, 1), { min: 10_000, max: 120_000 })
  assert.deepEqual(spanLimits(3600, 10), { min: 50_000, max: 7_200_000 })
})

test('通讯间隔比档位还长时，窗口最短的值不能超过最长', () => {
  const limits = spanLimits(60, 900)
  assert.equal(limits.min, limits.max)
})

test('抽稀：相邻两个一样只留一个——平的曲线去掉一半，最后一个一定留', () => {
  const points = Array.from({ length: 9 }, (_, index) => [index, 5])
  const kept = thinPoints(points)
  assert.deepEqual(
    kept.map((point) => point[0]),
    [0, 2, 4, 6, 8]
  )
})

test('抽稀：峰和谷都在（相邻两个不一样时两个都留）', () => {
  const points = [[0, 1], [1, 9], [2, 9], [3, 9], [4, 1], [5, 1], [6, 1], [7, 1], [8, 1], [9, 1]]
  const kept = thinPoints(points)
  assert.deepEqual(
    kept.map((point) => point[0]),
    [0, 1, 2, 4, 6, 8]
  )
  assert.equal(Math.max(...kept.map((point) => point[1])), 9)
})

test('抽稀：一上下来回跳的数据两个都得留，这时改成隔一个留一个，至少去掉四成', () => {
  const points = Array.from({ length: 4001 }, (_, index) => [index, index % 2])
  const kept = thinPoints(points)
  assert.ok(kept.length <= points.length * 0.6, `应该去掉四成以上，实际 ${kept.length} / ${points.length}`)
  assert.equal(kept[kept.length - 1][0], 4000)
})

test('抽稀：两个点、一个点、没有点都不出错', () => {
  assert.deepEqual(thinPoints([[0, 1], [1, 1]]), [[0, 1]])
  assert.deepEqual(thinPoints([[3, 2]]), [[3, 2]])
  assert.deepEqual(thinPoints([]), [])
})
