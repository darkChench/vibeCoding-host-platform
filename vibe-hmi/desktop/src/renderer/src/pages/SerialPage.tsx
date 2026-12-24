import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type UIEvent } from 'react'
import { Button, Card, Checkbox, Input, InputNumber, Popover, Segmented, Select, Switch, Tabs, theme } from 'antd'
import type { TabsProps } from 'antd'
import { ArrowUp, Bookmark, Eraser, History, Inbox, Plug, Save } from '../components/icons'
import { api, type SendFormat, type SendHistoryItem } from '../api'
import { errorText } from '../lib/hmi'
import { formatBytes } from '../lib/format'
import { useStore } from '../lib/store'
import { serialState } from '../state/serial'
import { setAutoInterval, startAutoSend, stopAutoSend, serialAuto } from '../state/serialAuto'
import { sendDraft, type SendDraft } from '../state/serialSend'
import { loadExtCommands } from '../state/extCommands'
import { loadSendHistory } from '../state/sendHistory'
import { describeFormat, serialSettings } from '../state/serialSettings'
import { loadSerialLogSave } from '../state/serialLogSave'
import { setTerminalDisplay, terminalDisplay } from '../state/terminalDisplay'
import {
  setTerminalFont,
  terminalFont,
  TERMINAL_FONT_MAX,
  TERMINAL_FONT_MIN,
  terminalRowHeight
} from '../state/terminalFont'
import {
  appendSerialLine,
  asciiToBytes,
  clearSerialLog,
  frameToTextLines,
  isFrame,
  LINE_ENDINGS,
  parseHex,
  serialLog,
  toHex,
  type Direction,
  type DisplayMode,
  type LogLine,
  type LogTab
} from '../state/serialLog'
import { ExtCommands } from '../components/ExtCommands'
import { SerialHistoryPanel } from '../components/SerialHistoryPanel'
import { SerialLogSavePanel } from '../components/SerialLogSavePanel'
import { EmptyHint, Kpi, PageHeader } from '../components/ui'

/**
 * 串口连接页：一整块日志区（撑满）+ 发送栏。
 *
 * 内容的档次：
 *   一级  日志区里的收发报文（来这一页就是为了看数据）
 *   二级  发送栏
 *   三级  页签（原始日志 / 诊断日志 / 通信统计）、时间戳、ASCII/HEX、扩展指令、日志保存、清空
 * 主操作是"发送"，而且只在连上以后才是：没连上时全屏的主操作是顶栏的"连接"。
 *
 * 日志区的行不按宽度折行，只在报文里的换行符处断开，所以行高由内容决定，
 * 渲染前就能算出来，只渲染看得见的那几十行。行高跟着字号走（state/terminalFont.ts 的 terminalRowHeight，
 * 和 styles.css 的 .term-piece 一致）：12 的字是行高 18、行与行之间 2。
 * 按住 Ctrl 滚动滚轮缩放日志的字号（2026-12-20 用户提的；不按 Ctrl 照常滚动），9～40，记在本机。
 * 每一行是：时间、方向标签（TX 蓝 / RX 绿 / WARN 红，40 宽的一列）、正文；正文一律正文色。
 *
 * 扩展指令（串口页的新功能）：把常用的自定义指令存在本机，每条前面的复选框决定按 HEX 还是 ASCII 发，点"发送"就发出去。
 *
 * 发送栏（2026-12-18 起从左到右）："历史"、发送内容、发送格式、行结束符、"自动发送"（开关 + 间隔）、"发送"。
 * 自动发送（用户提的：旧界面有、迁到新界面时漏了）定时装在后台：切到别的页面照发，断开连接才停；开着的时候
 * 发送内容、格式、行结束符变淡不能改。发送历史记的是发出去过的每一条（发送栏手动的、自动发送的那一条、扩展指令里发的），
 * 点一条填回发送栏，不直接发。这两块的现状和操作在 state/serialAuto.ts、state/sendHistory.ts。
 */
/** 可视区上下各多渲染这么多像素的内容，滚动时不至于露出空白 */
const OVERSCAN_PX = 400
/** 滚轮滚动这么多算缩放一号：鼠标滚轮一格是 100，触控板每一次的量很小，攒够了再变 */
const WHEEL_NOTCH = 100

/** 浮层打开时它的按钮是浅蓝底蓝字，和别处"当前选中的"一个样子 */
const activeButton = { background: 'var(--color-primary-soft)', color: 'var(--color-primary)', borderColor: 'transparent' }

type ViewTab = Exclude<LogTab, 'stats'>
type Ending = keyof typeof LINE_ENDINGS

/**
 * 发一帧：format 决定怎么把文字变成字节，ending 是加在末尾的行结束符。
 * 发出去的帧由界面自己记一行 TX（后台只在收到数据时推事件）；这一条同时进发送历史（后台记，发成功才算）
 */
async function sendFrame(content: string, format: SendFormat, ending: string): Promise<void> {
  if (!content.trim()) return
  if (!(serialState.get()?.connected ?? false)) {
    appendSerialLine('warn', 'WARN', '串口未连接，无法发送')
    return
  }
  const body = format === 'HEX' ? parseHex(content) : asciiToBytes(content)
  if (body === null) {
    appendSerialLine('warn', 'WARN', 'HEX 格式非法，请输入如 01 03 00 00')
    return
  }
  const hex = toHex([...body, ...LINE_ENDINGS[ending]])
  try {
    await api.serial.send(hex, { text: content, fmt: format, ending })
    appendSerialLine('tx', 'TX', hex)
  } catch (error) {
    appendSerialLine('warn', 'WARN', `发送失败：${errorText(error)}`)
  }
}

export function SerialPage() {
  const [tab, setTab] = useState<LogTab>('raw')
  const [showTimestamp, setShowTimestamp] = useState(true)
  // ASCII / HEX：默认 ASCII（同旧界面）。放在页面外面、切页不丢——保存下来的串口日志文件跟着这个开关写（2026-12-23 用户定的）
  const display = useStore(terminalDisplay)
  const [extOpen, setExtOpen] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const serial = useStore(serialState)
  const settings = useStore(serialSettings)
  const connected = serial?.connected ?? false

  const items: TabsProps['items'] = [
    {
      key: 'raw',
      label: '串口原始日志',
      children: (
        <Terminal
          tab="raw"
          showTimestamp={showTimestamp}
          display={display}
          connected={connected}
          emptyHint={!connected ? '串口未连接：在右上角连接串口后就能收发' : '还没有收到数据'}
        />
      )
    },
    {
      key: 'diagnostic',
      label: '诊断日志',
      children: (
        <Terminal
          tab="diagnostic"
          showTimestamp={showTimestamp}
          display={display}
          connected={connected}
          emptyHint={!connected ? '串口未连接：在右上角连接串口后就能收发' : '还没有诊断信息'}
        />
      )
    },
    { key: 'stats', label: '通信统计', children: <StatsPanel /> }
  ]

  return (
    <div className="page page-fill h-full">
      <PageHeader
        title="串口连接"
        subtitle={connected ? `${serial?.port ?? ''} · ${settings.baud} · ${describeFormat(settings)}` : '串口未连接：在右上角选择串口并连接'}
      />
      {/* 一张没有卡头的卡片（设计稿：上 16、左右 20、下 20，工具行、日志区、发送栏之间各隔 12） */}
      <Card
        className="flex min-h-0 flex-1 flex-col"
        styles={{ body: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', rowGap: 12, padding: '16px 20px 20px' } }}
      >
        <Tabs
          className="fill-tabs tabs-segmented"
          activeKey={tab}
          onChange={(key) => setTab(key as LogTab)}
          // 只挂载当前页签：没显示的终端不必跟着日志一起重算
          destroyOnHidden
          items={items}
          // 右边这一组每个页签都在（设计稿）；在"通信统计"页签上点"清空"没有可清的，等于没点
          tabBarExtraContent={
            <div className="flex items-center gap-3">
              <Checkbox checked={showTimestamp} onChange={(event) => setShowTimestamp(event.target.checked)}>
                时间戳
              </Checkbox>
              <Segmented
                value={display}
                onChange={(value) => setTerminalDisplay(value as DisplayMode)}
                options={[
                  { label: 'ASCII', value: 'ascii' },
                  { label: 'HEX', value: 'hex' }
                ]}
              />
              <Popover
                open={extOpen}
                onOpenChange={(open) => {
                  setExtOpen(open)
                  // 每次打开都重新拿一遍列表：别的窗口、上次没保存上的都以文件里的为准
                  if (open) void loadExtCommands()
                }}
                trigger="click"
                  // 面板 600 宽、里面 16（设计稿；2026-12-18 傍晚从 480 加宽，带备注的长指令放得下）；右缘和卡片内容区的右边对齐：按钮在"日志保存""清空"两个按钮左边，所以往右挪 185。
                  // 往下 7：设计稿里面板顶在 188，按钮底在 181。投影去掉（设计稿里的面板没有投影，组件库默认有）
                  placement="bottomRight"
                  arrow={false}
                  align={{ offset: [185, 7] }}
                  styles={{ root: { width: 600, filter: 'none' }, container: { padding: 16 } }}
                content={<ExtCommands connected={connected} onSend={(text, hex) => void sendFrame(text, hex ? 'HEX' : 'ASCII', '无')} onClose={() => setExtOpen(false)} />}
              >
                {/* 打开时是浅蓝底蓝字，和别处"当前选中的"一个样子 */}
                <Button size="small" icon={<Bookmark />} style={extOpen ? activeButton : undefined}>
                  扩展指令
                </Button>
              </Popover>
              {/* 日志保存（2026-12-17 用户提的）：开关、档位、两个按钮收在这一个浮层里（页签那一行放不下，他在选择题里选的）。
                  挂法和"扩展指令"一样：右缘和卡片内容区的右边对齐（按钮右边还有"清空"） */}
              <Popover
                open={saveOpen}
                onOpenChange={(open) => {
                  setSaveOpen(open)
                  // 每次打开都重新拿一遍现状：自动保存在后台一直在走，攒了多少、存了几个文件都会变
                  if (open) void loadSerialLogSave()
                }}
                trigger="click"
                placement="bottomRight"
                arrow={false}
                align={{ offset: [81, 7] }}
                styles={{ root: { width: 400, filter: 'none' }, container: { padding: 16 } }}
                content={<SerialLogSavePanel onClose={() => setSaveOpen(false)} />}
              >
                <Button
                  size="small"
                  icon={<Save />}
                  data-testid="serial-save-button"
                  style={saveOpen ? activeButton : undefined}
                >
                  日志保存
                </Button>
              </Popover>
              <Button size="small" type="text" icon={<Eraser />} onClick={() => clearSerialLog(tab)}>
                清空
              </Button>
            </div>
          }
        />
        <SendBar />
      </Card>
    </div>
  )
}

type Tones = Record<Direction, string>

function Terminal({
  tab,
  showTimestamp,
  display,
  connected,
  emptyHint
}: {
  tab: ViewTab
  showTimestamp: boolean
  display: DisplayMode
  connected: boolean
  /** 一行都没有时在中间显示的一句话 */
  emptyHint: string
}) {
  const { token } = theme.useToken()
  const log = useStore(serialLog)
  const lines = log[tab]
  const view = useRef<HTMLDivElement>(null)
  /** 字号（按住 Ctrl 滚动滚轮改）和跟着它走的行高：每一行占 rowHeight，其中文字的行高是 lineHeight */
  const fontSize = useStore(terminalFont)
  const rowHeight = terminalRowHeight(fontSize)
  const lineHeight = rowHeight - 2
  /** 可视区：top 是滚动位置，height 是可视高度；atBottom 为 true 表示正贴着底部（新来了行继续贴底） */
  const [viewport, setViewport] = useState({ top: 0, height: 0, atBottom: true })
  /** 缩放时右上角浮一下"字号 N" */
  const [zoomHint, setZoomHint] = useState(false)
  const hintTimer = useRef<number | undefined>(undefined)
  /** 缩放前记下的"第一行看得见的行"：字号变了之后把它留在原处（贴着底部时不用） */
  const zoomAnchor = useRef<{ index: number; fraction: number } | null>(null)

  // 行首的方向标签：发蓝、收绿、警告红、提示灰。正文一律是正文色（设计稿：颜色只给标签）
  const tones = useMemo<Tones>(
    () => ({
      tx: 'var(--color-tx)',
      rx: 'var(--color-rx)',
      warn: token.colorErrorText,
      info: 'var(--color-fg-secondary)'
    }),
    [token.colorErrorText]
  )

  // 每一行顶部所在的高度，最后一项是总高度。
  // 依赖的是日志的快照对象（每次通知界面它都是一个新对象，两次通知之间不变），所以它和 lines 永远对得上
  const tops = useMemo(() => {
    const current = log[tab]
    const result = new Array<number>(current.length + 1)
    let top = 0
    for (const [index, line] of current.entries()) {
      result[index] = top
      top += (isFrame(line) && display === 'ascii' ? line.asciiLines : 1) * rowHeight
    }
    result[current.length] = top
    return result
  }, [log, tab, display, rowHeight])
  const total = tops[lines.length]
  // 滚轮的监听只挂一次，里面要用最新的行位置和行高
  const latest = useRef({ tops, rowHeight })
  latest.current = { tops, rowHeight }

  // 可视区的高度跟着容器走
  useLayoutEffect(() => {
    const element = view.current
    if (!element) return
    const update = (): void => setViewport((state) => ({ ...state, height: element.clientHeight }))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  function flashHint(): void {
    setZoomHint(true)
    window.clearTimeout(hintTimer.current)
    hintTimer.current = window.setTimeout(() => setZoomHint(false), 1200)
  }

  // 按住 Ctrl 滚动滚轮：缩放字号（浏览器默认是缩放整个页面，这里拦下来只缩放日志区）。
  // 监听挂在原生元素上：React 的 onWheel 是被动监听，拦不住
  useEffect(() => {
    const element = view.current
    if (!element) return
    let accumulated = 0
    let direction = 0
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey) return
      event.preventDefault()
      const way = event.deltaY < 0 ? 1 : -1
      if (way !== direction) accumulated = 0
      direction = way
      accumulated += Math.abs(event.deltaY)
      // 鼠标滚轮一格缩放一号；触控板每一次的量很小，攒够半格以上再动
      if (accumulated < WHEEL_NOTCH / 2) return
      const notches = Math.max(1, Math.round(accumulated / WHEEL_NOTCH))
      accumulated = 0
      const { tops: currentTops, rowHeight: currentRowHeight } = latest.current
      const atBottom = element.scrollTop + element.clientHeight >= currentTops[currentTops.length - 1] - 4
      if (!atBottom) {
        const index = lineAt(currentTops, element.scrollTop)
        zoomAnchor.current = { index, fraction: (element.scrollTop - currentTops[index]) / currentRowHeight }
      }
      // 已经缩到头了字号不变：记下的那一行用不上，清掉
      if (setTerminalFont(terminalFont.get() + way * notches) === fontSize) zoomAnchor.current = null
      flashHint()
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [fontSize])

  useEffect(() => () => window.clearTimeout(hintTimer.current), [])

  // 字号变了之后，把缩放前第一行看得见的行放回原处（贴着底部时下面那个"继续贴底"的会处理）
  useLayoutEffect(() => {
    const element = view.current
    const target = zoomAnchor.current
    if (!element || !target) return
    zoomAnchor.current = null
    element.scrollTop = tops[target.index] + target.fraction * rowHeight
  }, [tops, rowHeight])

  // 贴着底部时来了新行就继续贴底。只依赖总高度：切换时间戳、显示方式时不至于把滚动位置拉走
  useLayoutEffect(() => {
    const element = view.current
    if (element && viewport.atBottom) element.scrollTop = total
  }, [total, viewport.atBottom])

  function onScroll(event: UIEvent<HTMLDivElement>): void {
    const element = event.currentTarget
    setViewport({
      top: element.scrollTop,
      height: element.clientHeight,
      atBottom: element.scrollTop + element.clientHeight >= total - 4
    })
  }

  // 贴着底部时，可视区的位置直接由内容总高度算出来，不等滚动事件：
  // 窗口被别的窗口完全挡住时浏览器不派发滚动事件，但内容还在长，这时也得跟着走
  const visibleTop = viewport.atBottom ? Math.max(0, total - viewport.height) : viewport.top
  const first = lineAt(tops, visibleTop - OVERSCAN_PX)
  const last = lineAt(tops, visibleTop + viewport.height + OVERSCAN_PX)

  return (
    // 外面多一层不滚动的：缩放字号时的提示浮在它的右上角，不跟着日志滚
    <div className="terminal-shell">
      <div
        ref={view}
        onScroll={onScroll}
        data-testid="terminal"
        // 给验证脚本读的内部状态：一共多少行、渲染了第几到第几行、贴底状态、可视区、字号
        data-lines={lines.length}
        data-window={`${first}-${last}`}
        data-at-bottom={viewport.atBottom}
        data-viewport={`${Math.round(viewport.top)}+${viewport.height}`}
        data-total={total}
        data-font={fontSize}
        className={`terminal${lines.length === 0 && !connected ? ' is-blank' : ''}`}
        style={{ fontSize, lineHeight: `${lineHeight}px` }}
      >
        {lines.length === 0 && (
          <div className="pointer-events-none absolute inset-0" data-testid="terminal-empty">
            <EmptyHint icon={<Plug size={28} />}>{emptyHint}</EmptyHint>
          </div>
        )}
        <div style={{ position: 'relative', height: total }}>
          {lines.slice(first, last + 1).map((line, offset) => (
            <Row
              key={line.id}
              line={line}
              top={tops[first + offset]}
              rowHeight={rowHeight}
              lineHeight={lineHeight}
              showTimestamp={showTimestamp}
              display={display}
              tones={tones}
            />
          ))}
        </div>
      </div>
      {zoomHint && (
        <div className="term-zoom-hint" data-testid="terminal-zoom" role="status">
          字号 {fontSize}
          {fontSize === TERMINAL_FONT_MAX ? '（最大）' : fontSize === TERMINAL_FONT_MIN ? '（最小）' : ''}
        </div>
      )}
    </div>
  )
}

/** 高度 position 落在第几行里（tops 是递增的，二分查找） */
function lineAt(tops: number[], position: number): number {
  let low = 0
  let high = tops.length - 1
  while (low < high) {
    const middle = (low + high) >> 1
    if (tops[middle] <= position) low = middle + 1
    else high = middle
  }
  return Math.max(0, low - 1)
}

// memo：只渲染新出现的行。已有的行内容不变，不必每次新行到来时重新转换 HEX、重新渲染
const Row = memo(function Row({
  line,
  top,
  rowHeight,
  lineHeight,
  showTimestamp,
  display,
  tones
}: {
  line: LogLine
  /** 这一行顶部的高度 */
  top: number
  /** 每一行占的高度、其中文字的行高（跟着字号走） */
  rowHeight: number
  lineHeight: number
  showTimestamp: boolean
  display: DisplayMode
  tones: Tones
}) {
  const frame = isFrame(line)
  // 只有报文行的内容才是 HEX 帧，才按 HEX / ASCII 切换（ASCII 时文字帧显示文字、二进制帧还是 HEX）；诊断行是文字
  const pieces = useMemo(
    () => (frame && display === 'ascii' ? frameToTextLines(line.content) : [line.content]),
    [frame, display, line.content]
  )
  return (
    // 外面那层已经在日志区的内边距里面，所以贴着它的左右边
    <div style={{ position: 'absolute', top, left: 0, right: 0, height: pieces.length * rowHeight }}>
      {pieces.map((piece, index) => (
        // 不折行：长行横向滚动，和旧界面的终端一致
        <div key={index} className="term-piece" style={{ height: lineHeight }}>
          {index === 0 && showTimestamp && (
            // 只显示时刻（和设计稿一样；正文里本来就带着日期），鼠标停上去能看到完整的日期时间
            <span className="term-time" title={line.at}>
              {line.at.slice(11)}
            </span>
          )}
          {index === 0 && (
            <span className="term-dir" style={{ color: tones[line.direction] }}>
              {line.label}
            </span>
          )}
          <span className="term-text">{piece}</span>
        </div>
      ))}
    </div>
  )
})

/** 通信统计：本次连接的收发统计，四个数字 + 一行说明 */
function StatsPanel() {
  const stats = useStore(serialState)?.stats
  if (!stats) return <EmptyHint icon={<Inbox size={28} />}>还没有连接过串口</EmptyHint>

  const frames = stats.tx_frames ?? 0
  const failures = stats.tx_failures ?? 0
  const loss = frames > 0 ? ((failures / frames) * 100).toFixed(1) : '0'
  const count = (value: number): string => value.toLocaleString('en-US')

  return (
    // 四个数字和下面的说明之间 12（和卡片里别的地方一样）
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-4 items-start gap-4">
        <Kpi label="发送" value={formatBytes(stats.tx_bytes)} sub={`${count(frames)} 帧`} />
        <Kpi label="接收" value={formatBytes(stats.rx_bytes)} sub={`${count(stats.rx_frames)} 帧`} />
        {/* 没丢包数字是绿的，丢了是琥珀色的 */}
        <Kpi label="丢包" value={count(failures)} unit="次" sub={`${loss}%`} tone={failures > 0 ? 'warn' : 'ok'} />
        <Kpi label="CRC 错误" value={count(stats.crc_errors)} unit="次" sub="校验失败的帧" />
      </div>
      <div className="panel flex items-center gap-3" data-testid="serial-stats">
        <span className="w-24 shrink-0 text-fg-secondary">丢包率</span>
        <span>本次连接里失败的请求 / 总请求，新建连接时清零</span>
      </div>
    </div>
  )
}

function SendBar() {
  const connected = useStore(serialState)?.connected ?? false
  const auto = useStore(serialAuto)
  const draft = useStore(sendDraft)
  const [historyOpen, setHistoryOpen] = useState(false)
  const autoOn = auto.on
  // 自动发送开着时发送栏显示的是后台正在发的那一帧：从别的页面回来、重新加载界面之后也看得见
  const shown = autoOn ? auto.frame : null
  const text = shown?.text ?? draft.text
  const format = shown?.fmt ?? draft.format
  const ending = (shown?.ending ?? draft.ending) as Ending

  function patch(change: Partial<SendDraft>): void {
    sendDraft.set({ ...sendDraft.get(), ...change })
  }

  /** "自动发送"的开关。打开的时候发送栏里填的内容就是自动发送的内容 */
  async function toggleAuto(on: boolean): Promise<void> {
    if (!on) {
      try {
        await stopAutoSend()
      } catch (error) {
        appendSerialLine('warn', 'WARN', `自动发送没关上：${errorText(error)}`)
      }
      return
    }
    const body = draft.format === 'HEX' ? parseHex(draft.text) : asciiToBytes(draft.text)
    if (!draft.text.trim() || body === null) {
      appendSerialLine('warn', 'WARN', draft.text.trim() ? 'HEX 格式非法，请输入如 01 03 00 00' : '发送内容是空的，不能自动发送')
      return
    }
    try {
      await startAutoSend({
        text: draft.text,
        fmt: draft.format,
        ending: draft.ending,
        intervalMs: draft.interval,
        hex: toHex([...body, ...LINE_ENDINGS[draft.ending]])
      })
    } catch (error) {
      appendSerialLine('warn', 'WARN', `自动发送没打开：${errorText(error)}`)
    }
  }

  /** 间隔填好了（回车、点到别处、点了上下箭头）：记下来；开着自动发送就同时告诉后台，下一轮按新的算 */
  function saveInterval(value: number): void {
    patch({ interval: value })
    if (autoOn && value !== auto.interval_ms) {
      setAutoInterval(value).catch((error) => appendSerialLine('warn', 'WARN', `间隔没改上：${errorText(error)}`))
    }
  }

  /** 从发送历史里点了一条：填回发送栏，不直接发，面板关上 */
  function pick(item: SendHistoryItem): void {
    patch({ text: item.text, format: item.fmt, ending: item.ending })
    setHistoryOpen(false)
  }

  return (
    <div className="flex shrink-0 items-center gap-2">
      <Popover
        open={historyOpen}
        onOpenChange={(open) => {
          setHistoryOpen(open)
          // 每次打开都重新拿一遍列表：发送栏、扩展指令里发过的都要进来
          if (open) void loadSendHistory()
        }}
        trigger="click"
        // 面板 560 宽、里面 16（设计稿）；从按钮往上弹（发送栏在卡片最下面），左缘和按钮对齐，底边离发送栏 8
        placement="topLeft"
        arrow={false}
        align={{ offset: [0, -8] }}
        styles={{ root: { width: 560, filter: 'none' }, container: { padding: 16 } }}
        content={<SerialHistoryPanel onPick={pick} onClose={() => setHistoryOpen(false)} />}
      >
        <Button icon={<History />} style={historyOpen ? activeButton : undefined} data-testid="serial-history-button">
          历史
        </Button>
      </Popover>
      {/* 自动发送开着时这三样不能改（用户定的：想换内容先关掉自动发送）：发送内容浅灰底、字变淡。
          组件库"不可用"自己那套样子会在 styles.css 里改掉（.serial-send-locked） */}
      <div className="serial-send-locked flex min-w-0 flex-1 items-center gap-2">
        <Input
          aria-label="发送内容"
          className="min-w-0 flex-1"
          style={{ fontFamily: 'var(--font-mono)' }}
          value={text}
          placeholder="如 01 03 00 00 00 01，回车发送"
          disabled={autoOn}
          onChange={(event) => patch({ text: event.target.value })}
          onPressEnter={() => void sendFrame(draft.text, draft.format, draft.ending)}
        />
        <Select
          aria-label="发送格式"
          style={{ width: 96 }}
          value={format}
          disabled={autoOn}
          onChange={(value) => patch({ format: value })}
          options={[
            { value: 'HEX', label: 'HEX' },
            { value: 'ASCII', label: 'ASCII' }
          ]}
          popupMatchSelectWidth={false}
        />
        <Select
          aria-label="行结束符"
          style={{ width: 96 }}
          value={ending}
          disabled={autoOn}
          onChange={(value) => patch({ ending: value })}
          options={(Object.keys(LINE_ENDINGS) as Ending[]).map((name) => ({
            value: name,
            label: name
          }))}
          popupMatchSelectWidth={false}
        />
      </div>
      {/* 没连上时自动发送整组是 45% 的淡（设计稿） */}
      <div className={`flex shrink-0 items-center gap-1.5${connected ? '' : ' opacity-45'}`}>
        <Switch aria-label="自动发送" checked={autoOn} disabled={!connected} onChange={(checked) => void toggleAuto(checked)} />
        <span>自动发送</span>
        <IntervalField value={autoOn ? auto.interval_ms : draft.interval} disabled={!connected} onCommit={saveInterval} />
      </div>
      <Button type="primary" icon={<ArrowUp />} disabled={!connected} onClick={() => void sendFrame(draft.text, draft.format, draft.ending)}>
        发送
      </Button>
    </div>
  )
}

/**
 * 自动发送的间隔（毫秒，最小 100，默认 1000，同旧界面）。输入过程中的数先放在这里，
 * 回车、点到别处、点了上下箭头的时候才交出去：开着自动发送时每敲一个数字都送后台，会把"1""10"这样的半截数送出去。
 * 不给组件库设最小值：设了的话，比它小的数输入过程中不报，失焦时它先交给我、后自己夹取，我拿到的就是旧值。夹取在这里做
 */
function IntervalField({ value, disabled, onCommit }: { value: number; disabled: boolean; onCommit: (value: number) => void }) {
  const [editing, setEditing] = useState<number | null>(null)
  // 输入过程中的最新值。组件库是先报"改了"再报"点到别处"的，但那时候 onBlur 拿到的还是上一次画的 editing
  const latest = useRef<number | null>(null)
  const commit = (next: number | null): void => {
    setEditing(null)
    onCommit(Math.max(100, Math.round(next ?? value)))
  }
  return (
    <InputNumber
      aria-label="自动发送间隔"
      className="font-mono"
      style={{ width: 88 }}
      step={100}
      precision={0}
      suffix="ms"
      disabled={disabled}
      value={editing ?? value}
      onChange={(next) => {
        latest.current = next
        setEditing(next)
      }}
      onBlur={() => commit(latest.current)}
      onPressEnter={(event) => event.currentTarget.blur()}
      onStep={(next) => commit(next)}
    />
  )
}
