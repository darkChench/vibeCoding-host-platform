/**
 * 设备管理、参数配置两张表共用的纯计算：分页、每一列显示成多宽（2026-12-16 用户提的，照寄存器管理系统的做法）。
 * 界面那一半在 tableSettings.tsx。这里有单元测试：vibe-hmi/desktop 下 npm test
 */

/** 每页条数的档位；默认 10 */
export const PAGE_SIZES = [10, 20, 30, 100]
export const DEFAULT_PAGE_SIZE = 10

export function isPageSize(value: unknown): value is number {
  return typeof value === 'number' && PAGE_SIZES.includes(value)
}

/** 一共 total 行、每页 pageSize 行时有多少页（一行都没有也算 1 页，界面上没有第 0 页） */
export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize))
}

/** 第 index 行（从 0 数）在哪一页；没有这一行（index 小于 0）回 undefined */
export function pageOfRow(index: number, pageSize: number): number | undefined {
  return index < 0 ? undefined : Math.floor(index / pageSize) + 1
}

/** 一列的宽度的规矩 */
export interface ColumnBox {
  key: string
  /** 默认宽度 */
  base: number
  /** 再挤也不能比它窄（用户没拖过的时候） */
  min: number
  /**
   * 这张表里"占剩下的"的那一列（最后一级）：别的列都按自己的宽度排，多出来的宽度都给它——和没有列宽设置时一样。
   * 放不下时它先缩到自己的最窄，还不够别的列才让
   */
  flex?: boolean
}

/** 用户拖过的列的宽度（记在本机） */
export type ColumnSizes = Record<string, number>

export interface ColumnFit {
  /** 每一列显示成多宽 */
  widths: Map<string, number>
  /** 表格多宽（给组件库的 scroll.x）：放得下时正好和容器一样宽，放不下时比容器宽、出横向滚动条 */
  scrollX: number
}

/**
 * 每一列显示成多宽。用户拖过的列就是拖到的宽度、不再让；没拖过的按默认宽度排，多出来的给"占剩下的"那一列。
 * 放不下时："占剩下的"先缩到自己的最窄；还不够，没拖过的列按同一个比例一起缩（不窄过各自的最窄）；
 * 都缩到最窄还放不下，表格比容器宽，出横向滚动条。reserved 是不归这里管的列（勾选那一列）一共多宽
 */
export function fitColumnWidths(boxes: ColumnBox[], sizes: ColumnSizes, container: number, reserved: number): ColumnFit {
  const available = Math.max(0, container - reserved)
  const flex = boxes.find((box) => box.flex)
  const fixed = boxes.filter((box) => !box.flex)
  const widthOf = (box: ColumnBox) => sizes[box.key] ?? box.base
  const minOf = (box: ColumnBox) => sizes[box.key] ?? box.min
  const totalAt = (list: ColumnBox[], scale: number) =>
    list.reduce((sum, box) => sum + Math.max(minOf(box), widthOf(box) * scale), 0)
  const room = available - (flex ? minOf(flex) : 0)
  let scale = 1
  if (totalAt(fixed, 1) > room) {
    // 都缩到最窄还放不下：比例取 0（全在最窄上，表格比容器宽）；否则找一个比例，缩完正好放下
    scale = totalAt(fixed, 0) >= room ? 0 : bisect((value) => totalAt(fixed, value) < room)
  }
  const widths = new Map<string, number>()
  for (const box of fixed) widths.set(box.key, Math.round(Math.max(minOf(box), widthOf(box) * scale)))
  const usedFixed = [...widths.values()].reduce((sum, width) => sum + width, 0)
  if (flex) widths.set(flex.key, Math.max(minOf(flex), container - reserved - usedFixed))
  const usedAll = [...widths.values()].reduce((sum, width) => sum + width, 0)
  return { widths, scrollX: Math.max(container, reserved + usedAll) }
}

/** 在 (0, 1] 里找一个值：lessThan 对"再小一点"为真、对它为假（lessThan 随着值的变大只会从真变假） */
function bisect(lessThan: (value: number) => boolean): number {
  let low = 0
  let high = 1
  for (let _ = 0; _ < 40; _++) {
    const middle = (low + high) / 2
    if (lessThan(middle)) low = middle
    else high = middle
  }
  return high
}
