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
   * 宽到这儿就不再多了，多出来的宽度给别的"占剩下的"列（2026-12-29 用户提的"中文名列后面太长了"：设备寄存器的"中文名"
   * 封顶 240）。只在"占剩下的"列上有意义
   */
  max?: number
  /**
   * 这张表里"占剩下的"的列：别的列都按自己的宽度排，多出来的宽度给它们（各按默认宽度、多出来的平分；分不到自己最窄的拿最窄，
   * 剩下的再给别的分）。设备管理、参数配置只有最后一列是；设备寄存器的"中文名""当前值""写入值"三列都是（2026-12-29）。
   * 放不下时它们先按比例缩到自己的最窄，还不够别的列才让。用户拖过的列不再"占剩下的"，就是拖到的宽度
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

export interface ColumnFitOptions {
  /**
   * "占剩下的"的列全都拖过之后，多出来的宽度怎么办。组件库的表格（设备管理、参数配置）留不了白——表格总有容器那么宽，
   * 留白会被浏览器摊回各列——所以给最后一个被拖过的"占剩下的"列；自己排格子的清单（设备寄存器）留得白，传 blank: true，
   * 右边空一块，拖到多宽就是多宽（2026-12-29 用户提的"无法缩小中文名列宽"）
   */
  blank?: boolean
}

/**
 * 每一列显示成多宽。用户拖过的列就是拖到的宽度、不再让（"占剩下的"的列拖过之后也一样，2026-12-29 修的：以前只当它是下限，
 * 多出来的宽度还会分回给它，宽屏上拖窄没有用）；没拖过的按默认宽度排，多出来的给"占剩下的"那几列：先给到各自的上限（max），
 * 剩下的平分。
 * 放不下时："占剩下的"先按同一个比例往各自的最窄缩；还不够，没拖过的列按同一个比例一起缩（不窄过各自的最窄）；
 * 都缩到最窄还放不下，表格比容器宽，出横向滚动条。reserved 是不归这里管的列（勾选那一列）一共多宽
 */
export function fitColumnWidths(
  boxes: ColumnBox[],
  sizes: ColumnSizes,
  container: number,
  reserved: number,
  options: ColumnFitOptions = {}
): ColumnFit {
  const available = Math.max(0, container - reserved)
  const pinned = boxes.filter((box) => sizes[box.key] !== undefined) // 用户拖过的
  const fixed = boxes.filter((box) => !box.flex && sizes[box.key] === undefined)
  const flex = boxes.filter((box) => box.flex && sizes[box.key] === undefined)
  const widths = new Map<string, number>()
  for (const box of pinned) widths.set(box.key, sizes[box.key])
  const pinnedTotal = pinned.reduce((sum, box) => sum + sizes[box.key], 0)
  const flexFloor = flex.reduce((sum, box) => sum + box.min, 0)
  const totalAt = (value: number) => fixed.reduce((sum, box) => sum + Math.max(box.min, box.base * value), 0)
  const room = available - pinnedTotal - flexFloor
  let scale = 1
  if (totalAt(1) > room) {
    // 都缩到最窄还放不下：比例取 0（全在最窄上，表格比容器宽）；否则找一个比例，缩完正好放下
    scale = totalAt(0) >= room ? 0 : bisect((value) => totalAt(value) < room)
  }
  for (const box of fixed) widths.set(box.key, Math.round(Math.max(box.min, box.base * scale)))
  let space = available - pinnedTotal - fixed.reduce((sum, box) => sum + (widths.get(box.key) ?? 0), 0)
  if (flex.length) {
    const bases = flex.reduce((sum, box) => sum + box.base, 0)
    if (space >= bases) {
      // 多出来的平分：宽到上限的拿到上限就退出，剩下的再给别的分。除不尽的 1 像素给最后一个
      let extra = space - bases
      let growing = flex
      while (growing.length) {
        const share = extra / growing.length
        const capped = growing.filter((box) => box.max !== undefined && box.base + share >= box.max)
        if (!capped.length) {
          const whole = Math.floor(share)
          growing.forEach((box, index) =>
            widths.set(box.key, box.base + (index === growing.length - 1 ? extra - whole * (growing.length - 1) : whole))
          )
          space = 0
          break
        }
        for (const box of capped) {
          const cap = box.max ?? box.base + share // 筛选保证有上限；真没有就当它拿到的是这一份
          widths.set(box.key, cap)
          extra -= cap - box.base
        }
        growing = growing.filter((box) => !capped.includes(box))
      }
    } else {
      // 不够按默认宽度排：按同一个比例往各自的最窄缩（不窄过最窄）
      const floor = flex.reduce((sum, box) => sum + box.min, 0)
      const scaledAt = (value: number) => flex.reduce((sum, box) => sum + Math.max(box.min, box.base * value), 0)
      const shrink = space <= floor ? 0 : bisect((value) => scaledAt(value) < space)
      const raw = flex.map((box) => Math.max(box.min, box.base * shrink))
      const whole = raw.map(Math.floor)
      // 按比例缩的时候取整丢掉的那几个像素给最后一个（都在最窄上的时候余数是负的，不能再扣）
      if (shrink > 0) whole[whole.length - 1] += space - whole.reduce((sum, width) => sum + width, 0)
      flex.forEach((box, index) => widths.set(box.key, whole[index]))
      space = 0
    }
  } else if (!options.blank && space > 0) {
    // 没有没拖过的"占剩下的"列了、表格留不了白：多出来的给最后一个被拖过的"占剩下的"列
    const last = pinned.filter((box) => box.flex).at(-1)
    if (last) {
      widths.set(last.key, sizes[last.key] + space)
      space = 0
    }
  }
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
