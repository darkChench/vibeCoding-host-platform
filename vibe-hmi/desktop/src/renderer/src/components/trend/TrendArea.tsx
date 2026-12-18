/**
 * 趋势区（实时监控的短周期趋势）的内容：工具行 + 图卡。
 * 分组（默认）：图卡两张一行（窄了是一列）；叠加 / 归一化：一张宽图；
 * 独立：每条曲线自己一张图，排法同分组（2026-12-14 用户提的，不用再一条一条"移到分组"）。
 * 图卡固定 200 高、全部排出来，这一块按内容撑开、自己不滚动：整页上下滚动（2026-12-15 用户定的，滚动区在页面里）。
 * 所有图共用同一个时间窗口：悬浮时每张图上一条准线、整个趋势区只有一个提示框；缩放、平移都通过 TrendController 同步。
 * 工具行里的开始 / 暂停、清除、换时间范围、换通讯间隔是页面的事，这里只把按钮排好。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { Button, Checkbox, Dropdown, Segmented, Select, Switch, theme } from 'antd'
import type { MenuProps } from 'antd'
import dayjs from 'dayjs'
import { ChevronDown, Ellipsis, Eraser, Pause, Play } from '../icons'
import { IconButton } from '../ui'
import { useFeedback } from '../../lib/feedback'
import { MAX_CURVES, useTrend, type TrendController, type TrendMode, type TrendSnapshot } from './TrendController'
import { PANE_HEAD, PaneTitle, TrendPane } from './TrendPane'
import { TrendPlot } from './TrendPlot'
import { formatValue, valueNear } from './trendMath'
import { wideOption, widePlot, type ChartColors } from './trendOptions'
import type { HoverAt } from './usePlotPointer'
import { intervalLabel, type TimeRange } from './timeRanges'

export interface TrendAreaProps {
  controller: TrendController
  /** 时间范围的几档 */
  ranges: TimeRange[]
  range: number
  onChangeRange: (index: number) => void
  /** 通讯间隔的档位（秒）和现在选的那个 */
  intervals: number[]
  interval: number
  onChangeInterval: (seconds: number) => void
  running: boolean
  onStart: () => void
  onPause: () => void
  onClear: () => void
}

/** 图卡之间隔 12；一列最窄 380（再窄就排成一列） */
const GAP = 12
const MIN_COLUMN = 380
/** 图卡 200 高、叠加 / 归一化的宽图和没有点时的空图区 248 高（设计稿）；图卡全部排出来，这一块按内容撑开 */
const CARD_HEIGHT = 200
const WIDE_HEIGHT = 248
/** 提示框 250 宽（设计稿） */
const TOOLTIP_WIDTH = 250
/** 提示框的时间一行连上下各 10 的边（和 styles.css 里的一致）：算它摆得下摆不下用 */
const TOOLTIP_HEAD = 38
/** 提示框里每条曲线占的高（行 22 + 间隔 4） */
const TOOLTIP_ROW = 26

const MODES: { value: TrendMode; label: string }[] = [
  { value: 'group', label: '分组' },
  { value: 'stack', label: '叠加' },
  { value: 'normalized', label: '归一化' }
]

export function TrendArea({
  controller,
  ranges,
  range,
  onChangeRange,
  intervals,
  interval,
  onChangeInterval,
  running,
  onStart,
  onPause,
  onClear
}: TrendAreaProps) {
  const { message } = useFeedback()
  const snap = useTrend(controller)
  /** "独立"开着：每条曲线自己一张图 */
  const single = snap.mode === 'single'
  /** 图区外面那一层：量它的大小，提示框也挂在它上面（它跟着整页滚动） */
  const viewport = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [dragging, setDragging] = useState<string | null>(null)
  /** "曲线"下拉开着没有（开着时按钮是主色浅底，设计稿） */
  const [curvesOpen, setCurvesOpen] = useState(false)
  /** 提示框的落点：鼠标停的那个点，相对图区左上角；limit 是从图区顶上到滚动区下沿的距离（看得见的范围） */
  const [anchor, setAnchor] = useState<{ left: number; top: number; limit: number } | null>(null)
  const order = useRef<string[]>([])
  order.current = snap.cards.map((card) => card.id)

  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const observer = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // 拖动排序的时候不要选中字，鼠标一直是抓着的样子
  useEffect(() => {
    if (!dragging) return
    document.body.classList.add('is-trend-dragging')
    return () => document.body.classList.remove('is-trend-dragging')
  }, [dragging])

  // 叠加 / 归一化是一张宽图；分组、独立是两张一行的图卡
  const wide = snap.mode === 'stack' || snap.mode === 'normalized'
  const columns = Math.max(1, Math.floor((size.width + GAP) / (MIN_COLUMN + GAP)))
  const cardHeight = wide ? WIDE_HEIGHT : CARD_HEIGHT

  function onHover(time: number | null, at: HoverAt | null): void {
    controller.setHover(time)
    if (!at || !viewport.current) {
      setAnchor(null)
      return
    }
    const rect = viewport.current.getBoundingClientRect()
    // 图区比滚动区高时（整页滚动），看得见的只到滚动区的下沿
    const scroller = viewport.current.closest<HTMLElement>('.monitor-scroll')
    const visible = scroller ? scroller.getBoundingClientRect().bottom - rect.top : size.height
    setAnchor({ left: at.clientX - rect.left, top: at.clientY - rect.top, limit: Math.min(size.height, visible) })
  }

  /** 拖动排序：按住图卡的把手，拖到另一张图上就换过去。往右拖落到它的后面，往左拖落到它的前面 */
  function onDragStart(cardId: string, event: ReactPointerEvent<HTMLElement>): void {
    const grip = event.currentTarget
    grip.setPointerCapture(event.pointerId)
    const origin = { x: event.clientX, y: event.clientY }
    let started = false
    const onMove = (moved: PointerEvent): void => {
      if (!started) {
        if (Math.hypot(moved.clientX - origin.x, moved.clientY - origin.y) < 4) return
        started = true
        setDragging(cardId)
      }
      const over = document.elementFromPoint(moved.clientX, moved.clientY)?.closest<HTMLElement>('[data-card]')?.dataset.card
      const ids = order.current
      const from = ids.indexOf(cardId)
      const to = over ? ids.indexOf(over) : -1
      if (!over || over === cardId || from < 0 || to < 0) return
      controller.moveCard(cardId, from < to ? (ids[to + 1] ?? null) : over)
    }
    const onUp = (): void => {
      grip.removeEventListener('pointermove', onMove)
      grip.removeEventListener('pointerup', onUp)
      grip.removeEventListener('pointercancel', onUp)
      setDragging(null)
    }
    grip.addEventListener('pointermove', onMove)
    grip.addEventListener('pointerup', onUp)
    grip.addEventListener('pointercancel', onUp)
  }

  // "曲线"下拉：每条一行，勾上 = 显示；再多也只显示 30 条
  const shown = snap.curves.length - snap.hidden.length
  const isVisible = (name: string): boolean => !snap.hidden.includes(name)
  const curveMenu: MenuProps = {
    selectable: true,
    multiple: true,
    selectedKeys: snap.curves.filter((curve) => isVisible(curve.name)).map((curve) => curve.name),
    items: snap.curves.map((curve) => ({
      key: curve.name,
      'data-testid': `trend-curve-${curve.name}`,
      // 已经显示了 30 条时，没显示的那些勾不上
      disabled: !isVisible(curve.name) && shown >= MAX_CURVES,
      label: (
        <span className="trend-menu-label">
          <Checkbox checked={isVisible(curve.name)} onChange={() => undefined} tabIndex={-1} style={{ pointerEvents: 'none' }} />
          {curve.display}
          {curve.unit ? `(${curve.unit})` : ''}
        </span>
      )
    })),
    onClick: ({ key }) => {
      if (!controller.toggleCurve(String(key))) message.warning(`最多同时显示 ${MAX_CURVES} 条曲线`)
    }
  }
  const renderCurvePopup = (menu: ReactNode) => (
    <>
      <div className="trend-popup-caption">最多同时显示 {MAX_CURVES} 条曲线</div>
      {menu}
      <div className="trend-popup-footer">
        <button type="button" className="trend-link" onClick={() => controller.showAll()}>
          全选
        </button>
        <button type="button" className="trend-link" onClick={() => controller.hideAll()}>
          全不选
        </button>
        <button type="button" className="trend-link" onClick={() => controller.regroup()}>
          重新自动分组
        </button>
      </div>
    </>
  )

  // 提示框：这一刻每条看得见的曲线的读数（曲线上离这一刻最近的点，差得太多就不算）
  const tolerance = Math.max(1500, snap.interval * 2000)
  const tooltipRows =
    snap.hover === null
      ? []
      : snap.cards.flatMap((card) =>
          card.series.map((item) => {
            const curve = card.curves.find((candidate) => candidate.name === item.name)
            return {
              name: item.name,
              display: item.display,
              color: item.color,
              text: formatValue(valueNear(item.points, snap.hover as number, tolerance), curve?.decimals ?? 0),
              unit: card.unit || curve?.unit || ''
            }
          })
        )
  // 提示框跟着鼠标：右边放不下就放左边；下面放不下就往上挪，不超出看得见的范围（滚动区的下沿）
  let tooltipLeft = anchor ? anchor.left + 12 : 0
  if (anchor && tooltipLeft + TOOLTIP_WIDTH > size.width) tooltipLeft = Math.max(0, anchor.left - 12 - TOOLTIP_WIDTH)
  const tooltipHeight = TOOLTIP_HEAD + TOOLTIP_ROW * tooltipRows.length
  const tooltipTop = anchor ? Math.max(0, Math.min(anchor.top + 12, anchor.limit - tooltipHeight)) : 0

  return (
    <div className="flex flex-col gap-3" data-testid="trend-area">
      <div className="flex shrink-0 items-center gap-2" data-testid="trend-toolbar">
        {/* "独立"是开关：开着时主色浅底，后面三种画法变淡、不选中哪一片（取值 'single' 对不上任何一项，组件库不会自己改选）；再按一次回到原来那种画法 */}
        <Button
          size="small"
          className={single ? 'trend-single is-on' : 'trend-single'}
          aria-pressed={single}
          onClick={() => controller.toggleSingle()}
          data-testid="trend-single"
        >
          独立
        </Button>
        <Segmented
          aria-label="画法"
          className={single ? 'trend-segmented is-off' : 'trend-segmented'}
          value={snap.mode}
          onChange={(value) => controller.setMode(value)}
          options={MODES}
        />
        <Dropdown
          trigger={['click']}
          placement="bottomLeft"
          classNames={{ root: 'trend-popup trend-popup--curves' }}
          menu={curveMenu}
          popupRender={renderCurvePopup}
          onOpenChange={setCurvesOpen}
        >
          <Button size="small" className={curvesOpen ? 'trend-drop is-open' : 'trend-drop'} data-testid="trend-curves-button">
            曲线 {shown}
            <ChevronDown size={14} />
          </Button>
        </Dropdown>
        <span className="flex items-center gap-1.5">
          <Switch aria-label="自动量程" checked={snap.autoRange} onChange={(on) => controller.setAutoRange(on)} />
          <span className="text-xs text-fg-secondary">自动量程</span>
        </span>
        {/* 两个下拉框前面写着名字（2026-12-17 用户提的：光一个"每 1 秒"，别的用户不知道这个下拉框是什么；"1 分钟"同理）。
            灰色小字 + 下拉框，和上面"自动量程"一种写法。名字占了地方，所以"回到最新"挪到了卡头（MonitorPage.tsx）。
            宽度按文字定（设计稿）：时间范围 96 放得下最长的"10 分钟"；通讯间隔要 110——最长的"每 15 分钟"有 64 宽，
            104 时正好顶到右边的箭头（量过）。aria-label 留着，测试脚本按它找下拉框 */}
        <span className="flex items-center gap-1.5">
          <span className="text-xs text-fg-secondary">时间范围</span>
          <Select
            aria-label="时间范围"
            className="trend-select"
            style={{ width: 96 }}
            value={range}
            onChange={onChangeRange}
            options={ranges.map((item, index) => ({ value: index, label: item.label }))}
          />
        </span>
        {/* 通讯间隔：多久读一轮设备。用户选的、记在本机，和时间范围各管各的（2026-12-16 之前它跟着时间范围走）。
            列表高度 = 八档 × 36（组件库每一档 36 高），八档全露出来、不用滚；原来写 272，最后一档被裁掉一半 */}
        <span className="flex items-center gap-1.5">
          <span className="text-xs text-fg-secondary">通讯间隔</span>
          <Select
            aria-label="通讯间隔"
            className="trend-select"
            style={{ width: 110 }}
            listHeight={288}
            value={interval}
            onChange={onChangeInterval}
            options={intervals.map((seconds) => ({ value: seconds, label: intervalLabel(seconds) }))}
          />
        </span>
        <span className="min-w-2 flex-1" />
        {running ? (
          // 采样中"暂停"是红色的实心按钮
          <Button size="small" type="primary" danger icon={<Pause />} onClick={onPause}>
            暂停
          </Button>
        ) : (
          <Button size="small" type="primary" icon={<Play />} onClick={onStart}>
            开始采样
          </Button>
        )}
        <Button size="small" icon={<Eraser />} onClick={onClear}>
          清除
        </Button>
      </div>
      <div ref={viewport} className="relative" data-testid="trend-viewport">
        {/* 一个点都还没有时图区只有一句提示，不出坐标轴和时刻（设计稿的"未采样"） */}
        {snap.cards.length === 0 ? (
          <div className="flex items-center justify-center text-sm text-fg-secondary" style={{ height: WIDE_HEIGHT }}>
            {snap.curves.length === 0
              ? '没有要画曲线的采样参数：到参数配置里把参数的「曲线展示」改成「是」'
              : '曲线都取消显示了：在「曲线」里重新勾上'}
          </div>
        ) : !snap.cards.some((card) => card.hasPoints) ? (
          <div className="flex items-center justify-center text-sm text-fg-secondary" style={{ height: WIDE_HEIGHT }}>
            点了「开始采样」后，这里画出最近一段时间的曲线
          </div>
        ) : wide ? (
          <div
            className="trend-pane"
            style={{ height: cardHeight }}
            data-card="wide"
            data-curves={snap.cards.flatMap((card) => card.curves.map((curve) => curve.name)).join(',')}
            data-window-start={snap.window[0]}
            data-window-end={snap.window[1]}
          >
            <div className="trend-pane-head">
              <PaneTitle card={{ curves: snap.cards.flatMap((card) => card.curves), unit: '' }} lead />
              <span className="min-w-2 flex-1" />
              <span className="text-xs text-fg-secondary" data-testid="trend-range">
                {snap.mode === 'stack' ? '每个分组一根纵轴' : '各按自己的最小 ～ 最大'}
              </span>
              <span className="inline-flex" data-testid="trend-more">
                <Dropdown trigger={['click']} placement="bottomRight" classNames={{ root: 'trend-popup' }} menu={curveMenu}>
                  <IconButton label="曲线显隐" className="icon-btn-sm icon-btn-plain">
                    <Ellipsis size={16} />
                  </IconButton>
                </Dropdown>
              </span>
            </div>
            <WideCard controller={controller} snap={snap} height={cardHeight} onHover={onHover} />
          </div>
        ) : (
          <div className="trend-grid" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {snap.cards.map((card) => (
              <TrendPane
                key={card.id}
                controller={controller}
                card={card}
                window={snap.window}
                hover={snap.hover}
                height={cardHeight}
                others={snap.cards.filter((other) => other.id !== card.id)}
                single={single}
                dragging={dragging === card.id}
                onDragStart={onDragStart}
                onHover={onHover}
              />
            ))}
          </div>
        )}
        {snap.hover !== null && anchor !== null && snap.cards.some((card) => card.hasPoints) && (
          <div
            className="trend-tooltip"
            style={{ left: tooltipLeft, top: tooltipTop, width: TOOLTIP_WIDTH, maxHeight: Math.max(0, anchor.limit - 8) }}
            data-testid="trend-tooltip"
          >
            <div className="trend-tooltip-time">{dayjs(snap.hover).format('HH:mm:ss')}</div>
            {/* 曲线那些行自己排一列、行和行之间不留空（每行 22，和设计稿一样）；外层的 4 只隔开时刻和第一行 */}
            <div className="flex flex-col">
              {tooltipRows.map((row) => (
                <div key={row.name} className="trend-tooltip-row">
                  <span className="trend-dot" style={{ background: row.color }} />
                  <span className="min-w-0 flex-1 truncate">{row.display}</span>
                  <span className="tabular-nums font-bold">{row.text}</span>
                  <span className="trend-tooltip-unit">{row.unit}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/** 叠加 / 归一化的宽图（卡头在外面画）：画法在 trendOptions.ts 的 wideOption */
function WideCard({ controller, snap, height, onHover }: { controller: TrendController; snap: TrendSnapshot; height: number; onHover: (time: number | null, at: HoverAt | null) => void }) {
  const { token } = theme.useToken()
  const normalized = snap.mode === 'normalized'
  const colors = useMemo<ChartColors>(
    () => ({ secondary: token.colorTextSecondary, border: token.colorBorder, fontFamily: token.fontFamily }),
    [token]
  )
  const plot = widePlot(snap.cards, normalized)
  const option = useMemo(() => wideOption(snap.cards, snap.window, normalized, colors), [snap.cards, snap.window, normalized, colors])
  return (
    <TrendPlot
      option={option}
      plot={plot}
      height={height - PANE_HEAD}
      window={snap.window}
      hover={snap.hover}
      hasPoints={snap.cards.some((card) => card.hasPoints)}
      controller={controller}
      onHover={onHover}
    />
  )
}
