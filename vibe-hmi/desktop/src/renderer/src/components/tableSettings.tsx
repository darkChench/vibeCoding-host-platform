/**
 * 设备管理、参数配置两张表共用的几件事（2026-12-16 用户提的，照寄存器管理系统的做法）：
 *   分页      每页 10 / 20 / 30 / 100 条（默认 10），记在本机；勾选跨页保留
 *   列宽      表头文字右边有一条把手，按住左右拖；拖过的宽度记在本机，双击把手恢复这一列的默认宽度
 *   双击复制  双击一格，把这一格的文字复制到剪贴板
 * 某一行在哪一页、每一列显示成多宽是纯计算，在 tableColumns.ts（有单元测试）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode, RefObject } from 'react'
import { Pagination } from 'antd'
import type { TableProps } from 'antd'
import { useFeedback } from '../lib/feedback'
import {
  DEFAULT_PAGE_SIZE,
  PAGE_SIZES,
  fitColumnWidths,
  isPageSize,
  pageCount,
  pageOfRow,
  type ColumnBox,
  type ColumnSizes
} from './tableColumns'

const SIZE_PREFIX = 'vibe-hmi:page-size:'
const WIDTH_PREFIX = 'vibe-hmi:column-widths:'
/** 列最窄拖到这么多 */
export const MIN_DRAG = 64

function readJson(key: string): unknown {
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? 'null')
  } catch {
    return null
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // 存不下就算了，这一回照样能用
  }
}

/**
 * 一张表的分页。rows 是这张表的全部行（还没读回来是 null），shown 是当前这一页上的——交给表格的 dataSource 就行。
 * 每页几条记在本机（按表）；行数变少、当前页超出最后一页时退回最后一页（删掉了这一页上所有的行）
 */
export function usePagedRows<T>(table: string, rows: T[] | null) {
  const [page, setPage] = useState(1)
  const [pageSize, setPageSizeState] = useState(() => {
    const stored = readJson(SIZE_PREFIX + table)
    return isPageSize(stored) ? stored : DEFAULT_PAGE_SIZE
  })
  const pages = pageCount(rows?.length ?? 0, pageSize)
  useEffect(() => {
    if (page > pages) setPage(pages)
  }, [page, pages])
  /** 改每页几条：记下来，回到第 1 页 */
  const setPageSize = useCallback(
    (size: number) => {
      setPageSizeState(size)
      writeJson(SIZE_PREFIX + table, size)
      setPage(1)
    },
    [table]
  )
  const current = Math.min(page, pages)
  const shown = useMemo(() => (rows ?? []).slice((current - 1) * pageSize, current * pageSize), [rows, current, pageSize])
  /** 把第 index 行（在全部行里的序号，从 0 数）翻到看得见；没有这一行就不动 */
  const showRow = useCallback(
    (index: number) => {
      const target = pageOfRow(index, pageSize)
      if (target !== undefined) setPage(target)
    },
    [pageSize]
  )
  const firstPage = useCallback(() => setPage(1), [])
  return { page: current, setPage, pageSize, setPageSize, shown, showRow, firstPage, total: rows?.length ?? 0 }
}

/** 表格下面的分页条：左边"共 N 条"，右边页码和"10 条 / 页"的切换。不到 10 条（最小的一档就放得下）时不画 */
export function TablePagination({
  total,
  page,
  pageSize,
  onPage,
  onPageSize,
  testId
}: {
  total: number
  page: number
  pageSize: number
  onPage: (page: number) => void
  onPageSize: (size: number) => void
  testId: string
}) {
  // 一页就放得下时没有可翻的页，"每页几条"也没有意义：不画（和分页之前的样子一样）
  if (total <= DEFAULT_PAGE_SIZE) return null
  return (
    <div className="table-pagination" data-testid={testId}>
      <Pagination
        total={total}
        current={page}
        pageSize={pageSize}
        showTotal={(count) => `共 ${count} 条`}
        showSizeChanger
        pageSizeOptions={PAGE_SIZES}
        // 改每页几条时组件库会连着调两次 onChange 和 onShowSizeChange：那一下只认 onShowSizeChange（它回到第 1 页）
        onChange={(next, size) => {
          if (size === pageSize) onPage(next)
        }}
        onShowSizeChange={(_, size) => onPageSize(size)}
      />
    </div>
  )
}

/** 某一张表的列宽：用户拖过的记在本机（按表、按列）。不是组件库表格的清单（设备寄存器，2026-12-29）也用它记 */
export function useColumnSizes(table: string): [ColumnSizes, (next: ColumnSizes) => void] {
  const [sizes, setSizes] = useState<ColumnSizes>(() => {
    const stored = readJson(WIDTH_PREFIX + table)
    const sizes: ColumnSizes = {}
    if (stored && typeof stored === 'object') {
      for (const [key, width] of Object.entries(stored)) {
        if (typeof width === 'number' && Number.isFinite(width) && width > 0) sizes[key] = width
      }
    }
    return sizes
  })
  const set = useCallback(
    (next: ColumnSizes) => {
      setSizes(next)
      writeJson(WIDTH_PREFIX + table, next)
    },
    [table]
  )
  return [sizes, set]
}

/**
 * 给一张表的列加上"能拖的表头"并算好宽度。columns 和 boxes 按 key 一一对应；
 * container 是包着表格的那一层的 ref（量它有多宽）；reserved 是不归这里管的列（勾选那一列）的宽度
 */
export function useResizableColumns<T>(
  table: string,
  columns: TableProps<T>['columns'],
  boxes: ColumnBox[],
  container: RefObject<HTMLElement | null>,
  reserved = 0
) {
  const [sizes, setSizes] = useColumnSizes(table)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const element = container.current
    if (!element) return
    const measure = () => setWidth(element.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [container])
  const fit = fitColumnWidths(boxes, sizes, width, reserved)
  const sized = useMemo(
    () =>
      (columns ?? []).map((column) => {
        const key = String(column.key)
        if (!boxes.some((box) => box.key === key)) return column
        return {
          ...column,
          width: fit.widths.get(key),
          title: (
            <ResizableTitle
              label={column.title as ReactNode}
              onResize={(size) => setSizes({ ...sizes, [key]: Math.max(MIN_DRAG, size) })}
              onReset={() => {
                const next = { ...sizes }
                delete next[key]
                setSizes(next)
              }}
            />
          )
        }
      }),
    [columns, boxes, fit.widths, sizes, setSizes]
  )
  return { columns: sized, scrollX: fit.scrollX }
}

/**
 * 表头：原来的文字，右边贴着格子边缘一条 9 宽的把手。按住左右拖就调这一列的宽（拖动时有一条参考线跟着鼠标走），
 * 双击把手恢复这一列的默认宽度。用鼠标事件、监听挂在 window 上：拖到表头外面也跟得上。
 * 组件库的表格用默认的：格子是 th、参考线画在 .table-box 里。别的清单（设备寄存器，2026-12-29）自己指定格子、量边界的
 * 那一层；guideSelector 指的那一层在滚动区里是固定在顶上的，参考线画在它里面才不会跟着清单滚走（高度按滚动区可见的高）
 */
export function ResizableTitle({
  label,
  onResize,
  onReset,
  cellSelector = 'th',
  boxSelector = '.table-box',
  guideSelector
}: {
  label: ReactNode
  onResize: (size: number) => void
  onReset: () => void
  cellSelector?: string
  boxSelector?: string
  guideSelector?: string
}) {
  const start = (event: ReactMouseEvent<HTMLSpanElement>) => {
    event.preventDefault()
    event.stopPropagation()
    const handle = event.currentTarget
    const cell = handle.closest(cellSelector)
    const box = handle.closest(boxSelector)
    if (!cell || !box) return
    const startX = event.clientX
    const startWidth = cell.getBoundingClientRect().width
    // 最窄拖到 MIN_DRAG；列本来就比它窄的不能再窄
    const floor = Math.min(MIN_DRAG, startWidth)
    document.body.classList.add('col-resizing')
    handle.classList.add('is-on')
    const guide = document.createElement('div')
    guide.className = 'col-resize-guide'
    const host = (guideSelector ? box.querySelector(guideSelector) : null) ?? box
    host.appendChild(guide)
    if (host !== box) guide.style.height = `${box.clientHeight}px`
    const place = (clientX: number) => {
      const bounds = box.getBoundingClientRect()
      const origin = host.getBoundingClientRect()
      guide.style.left = `${Math.min(Math.max(clientX - origin.left, 0), bounds.width)}px`
    }
    place(event.clientX)
    const move = (moved: MouseEvent) => {
      onResize(Math.max(floor, Math.round(startWidth + moved.clientX - startX)))
      place(moved.clientX)
    }
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      document.body.classList.remove('col-resizing')
      handle.classList.remove('is-on')
      guide.remove()
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  return (
    <>
      {label}
      <span className="th-resizer" onMouseDown={start} onDoubleClick={onReset} />
    </>
  )
}

/**
 * 双击一格就把这一格的文字复制到剪贴板（勾选那一格、空格子不复制）。用在表格的 onRow 上：
 *   onRow={() => ({ onDoubleClick: copyCell })}
 */
export function useCopyCell() {
  const { message } = useFeedback()
  const toast = useRef(message)
  toast.current = message
  return useCallback((event: ReactMouseEvent<HTMLElement>) => {
    const cell = (event.target as HTMLElement).closest('td')
    if (!cell || cell.classList.contains('ant-table-selection-column')) return
    const text = (cell.innerText ?? cell.textContent ?? '').trim()
    if (!text || text === '—') return
    void copyText(text).then(
      () => {
        // 双击本来会选中一个词：复制完把选中清掉，免得看着像还没复制
        window.getSelection()?.removeAllRanges()
        toast.current.success(`已复制：${text.length > 40 ? `${text.slice(0, 40)}…` : text}`)
      },
      () => toast.current.error('复制失败：没能访问剪贴板')
    )
  }, [])
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // 拿不到剪贴板的接口（或者被拒绝了）：退回到老办法
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    if (!ok) throw new Error('没能访问剪贴板')
  }
}
