/**
 * 设备读写页的网格（2026-12-22 用户提的：一条参数一张卡片，能在网格里拖着排）。
 * 这里只算次序，不碰界面：一行几张等大的卡片（几张跟着网格的宽度走，见 columnCount），次序就是卡片从左到右、从上到下的次序，
 * 后台按设备记的就是这个次序（参数名的列表）——和一行几张无关，窗口变了、卡片换了行，存的次序不用动。
 * 拖动的规矩是用户在设计稿里定的：拖到空位就放进去，拖到有卡片的格子上就互换。
 */

/** 一行最少几张（1024、1280 的窗口放不下更宽的，也放这么多） */
export const MIN_COLUMNS = 3

/** 一张卡片按这个宽度算：网格里摆得下几张就放几张（2026-12-25 用户定的：卡片不要太宽，窗口越宽一行越多） */
export const TILE_WIDTH = 265

/** 网格这么宽（卡片之间隔 gap）时一行放几张：按一张 TILE_WIDTH 宽算能摆几张，不到 MIN_COLUMNS 张的也放 MIN_COLUMNS 张 */
export function columnCount(gridWidth: number, gap: number): number {
  if (!(gridWidth > 0)) return MIN_COLUMNS
  return Math.max(MIN_COLUMNS, Math.floor((gridWidth + gap) / (TILE_WIDTH + gap)))
}

/** 卡片在网格里的位置：第几张、第几行、第几列（都从 0 数） */
export interface GridCell {
  /** 在列表里的位置 */
  index: number
  row: number
  col: number
}

/** 把 n 张卡片按次序放进一行 columns 列的网格：第 n 张在第 ⌊n / columns⌋ 行、第 n % columns 列 */
export function gridCells(count: number, columns: number): GridCell[] {
  return Array.from({ length: count }, (_, index) => ({
    index,
    row: Math.floor(index / columns),
    col: index % columns,
  }))
}

/** 这么多卡片要占几个格子：凑满整行（最后一行没满的部分就是空位，排版时画出来） */
export function slotCount(count: number, columns: number): number {
  return Math.ceil(count / columns) * columns
}

/**
 * 把第 from 张拖到第 to 格。
 * to 上有卡片（to 比卡片数小）：两张互换。to 是空位（不比卡片数小）：这张挪到最后——空位只在最后一行的末尾，
 * 挪过去的卡片就落在第一个空位上。from、to 超出范围或者相等：原样返回一份拷贝。
 */
export function moveTo<T>(items: readonly T[], from: number, to: number, slots: number): T[] {
  const next = items.slice()
  if (from < 0 || from >= items.length || to < 0 || to >= slots || from === to) return next
  if (to < items.length) {
    const target = next[to]
    next[to] = next[from]
    next[from] = target
  } else {
    next.push(...next.splice(from, 1))
  }
  return next
}

/**
 * 鼠标指着的格子是第几格（按网格左上角的位置和一张卡片的大小算，卡片之间隔 gap）。
 * 指到网格外面（上下左右各让出半张卡片的余地）算 -1。
 */
export function slotAt(
  point: { x: number; y: number },
  origin: { left: number; top: number },
  tile: { width: number; height: number },
  gap: number,
  count: number,
  columns: number
): number {
  const rows = Math.ceil(count / columns)
  if (rows === 0) return -1
  const stepX = tile.width + gap
  const stepY = tile.height + gap
  // 网格四条边：右、下两边要把最后一格末尾的那一道缝去掉
  const right = origin.left + columns * stepX - gap
  const bottom = origin.top + rows * stepY - gap
  const insideX = point.x >= origin.left - tile.width / 2 && point.x <= right + tile.width / 2
  const insideY = point.y >= origin.top - tile.height / 2 && point.y <= bottom + tile.height / 2
  if (!insideX || !insideY) return -1
  const col = Math.max(0, Math.min(columns - 1, Math.floor((point.x - origin.left) / stepX)))
  const row = Math.max(0, Math.min(rows - 1, Math.floor((point.y - origin.top) / stepY)))
  return row * columns + col
}
