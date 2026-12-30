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

// 设备寄存器的清单（2026-12-29 用户提的"列可以拖动自定义长度"）：竖线不算列、占 1；"中文名"（封顶 240）"当前值""写入值"三列占剩下的。
// 同一天用户又说"中文名列后面太长了，当前值很挤；无法缩小中文名列宽"：当前值也占剩下的、中文名封顶，拖过的列就是拖到的宽度
const REGS = [
  { key: 'address', base: 64, min: 56 },
  { key: 'var', base: 176, min: 80 },
  { key: 'name', base: 120, min: 120, max: 240, flex: true },
  { key: 'type', base: 84, min: 64 },
  { key: 'value', base: 176, min: 120, flex: true },
  { key: 'write', base: 280, min: 280, flex: true }
]
const BLANK = { blank: true }

test('三列占剩下的：卡片里 952 宽时各按默认宽度、多出来的 51 平分——中文名 137、当前值 193、写入值 297', () => {
  const fit = fitColumnWidths(REGS, {}, 952, 1, BLANK)
  assert.equal(fit.widths.get('address'), 64)
  assert.equal(fit.widths.get('var'), 176)
  assert.equal(fit.widths.get('type'), 84)
  assert.equal(fit.widths.get('name'), 137)
  assert.equal(fit.widths.get('value'), 193)
  assert.equal(fit.widths.get('write'), 297)
  assert.equal(sum(fit) + 1, 952)
  assert.equal(fit.scrollX, 952)
})

test('三列占剩下的：宽屏上中文名先到上限 240 就退出，多出来的当前值、写入值平分；除不尽的 1 像素给最后一个', () => {
  const even = fitColumnWidths(REGS, {}, 1501, 1, BLANK)
  assert.equal(even.widths.get('name'), 240)
  assert.equal(even.widths.get('value'), 416)
  assert.equal(even.widths.get('write'), 520)
  const odd = fitColumnWidths(REGS, {}, 1502, 1, BLANK)
  assert.equal(odd.widths.get('value'), 416)
  assert.equal(odd.widths.get('write'), 521)
  assert.equal(sum(odd) + 1, 1502)
  assert.equal(fitColumnWidths(REGS, {}, 4000, 1, BLANK).widths.get('name'), 240)
})

test('拖窄"占剩下的"中文名：就是拖到的宽度，多出来的全给没拖过的两列（以前拖窄没有用，多出来的还会分回给它）', () => {
  const fit = fitColumnWidths(REGS, { name: 200 }, 1501, 1, BLANK)
  assert.equal(fit.widths.get('name'), 200)
  assert.equal(fit.widths.get('value'), 436)
  assert.equal(fit.widths.get('write'), 540)
  assert.equal(sum(fit) + 1, 1501)
})

test('三列都拖过了（自己排格子的清单）：各是各的宽度，右边留白', () => {
  const fit = fitColumnWidths(REGS, { name: 200, value: 300, write: 400 }, 1501, 1, BLANK)
  assert.deepEqual(Object.fromEntries(fit.widths), { address: 64, var: 176, name: 200, type: 84, value: 300, write: 400 })
  assert.equal(sum(fit), 1224)
})

test('组件库的表格留不了白：唯一占剩下的那列拖窄了，多出来的还是给它', () => {
  const fit = fitColumnWidths(BOXES, { c: 100 }, 1000, 0)
  assert.equal(fit.widths.get('c'), 700)
  assert.equal(sum(fit), 1000)
})

test('把"变量名"拖宽到放不下，没拖过的列缩（刚好放下为止，不一定缩到最窄），占剩下的三列不让过自己的最窄', () => {
  const fit = fitColumnWidths(REGS, { var: 300 }, 952, 1, BLANK)
  assert.equal(fit.widths.get('var'), 300)
  assert.equal(fit.widths.get('address'), 57)
  assert.equal(fit.widths.get('type'), 74)
  assert.equal(fit.widths.get('name'), 120)
  assert.equal(fit.widths.get('value'), 120)
  assert.equal(fit.widths.get('write'), 280)
  assert.equal(sum(fit) + 1, 952)
  assert.equal(fit.scrollX, 952)
})

test('把占剩下的"写入值"拖到 600：它是拖到的宽度，别的缩到最窄还放不下，清单比卡片宽、出横向滚动条', () => {
  const fit = fitColumnWidths(REGS, { write: 600 }, 952, 1, BLANK)
  assert.equal(fit.widths.get('write'), 600)
  assert.equal(fit.widths.get('name'), 120)
  assert.equal(fit.widths.get('value'), 120)
  assert.equal(fit.scrollX, 1 + 56 + 80 + 120 + 64 + 120 + 600)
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
