import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { Button, Card, Input, Space, Switch } from 'antd'
import { api } from '../api'
import type { DevRwList, DevRwValue, ParamDef } from '../api'
import { DeviceSelect } from '../components/DeviceSelect'
import { EmptyHint, PageHeader, StatusTag } from '../components/ui'
import { Check, Download, GripVertical, Inbox, Info, Plus, Refresh, TriangleAlert, Upload } from '../components/icons'
import { MIN_COLUMNS, columnCount, moveTo, slotAt, slotCount } from '../lib/devrwLayout'
import { valueText } from '../lib/format'
import { errorText, on } from '../lib/hmi'
import { useFeedback } from '../lib/feedback'
import { useStore } from '../lib/store'
import { currentDevice, devices, setCurrentDevice } from '../state/devices'
import { pollState } from '../state/monitor'
import { serialState } from '../state/serial'
import type { PageId } from './registry'

/**
 * 设备读写页（2026-12-22 用户提的）：一条参数一张卡片，开关和读写都在这里，卡片能拖着排。
 * 一行几张跟着网格的宽度走（lib/devrwLayout.ts 的 columnCount：至少三张，窗口越宽一行越多；2026-12-25 用户定的）。
 *
 * 和「设备寄存器」的区别：那一页是一个型号的全部寄存器，这一页只有用户在参数配置里"关联到设备读写"选了"是"的几条。
 * "按钮展示"选了"是"的画成开关（和状态策略页"启用离线判定"同一种），能写的配置参数是"当前值 + 写入框 + 写入"，
 * 只读的采样参数只有当前值（跟着实时监控的采样自动更新）。
 *
 * 内容的档次：
 *   一级  卡头的"读取全部"——这一页唯一的主操作
 *   二级  卡头的"编辑布局""写入全部"、排版时的"恢复默认排列""完成"
 *   三级  每张卡片上的开关、"写入"，写入结果的标签
 * 写入不弹框、不确认（沿用国网页的规矩），结果写在卡片上：开关正在写入时变淡、写"写入中…"，被拒绝就弹回原位、一行红字；
 * 写入框写成功后当前值换成读回来的新值、旁边绿色的"已写入"，写入框里的内容留着不清空（2026-12-25 用户定的），
 * 被拒绝时卡片下面多一行红字。
 * "写入全部（N）"：所有填了内容的写入框一起写（开关卡片不参与）。地址挨着的并成一帧、一帧失败就停（后台 devrw.write_all）；
 * 有一条不能写（只读的、值不合法的）就一条都不发，原因写在各自的卡片上，轻提示说是哪几张。
 *
 * 拖动排版（用户在设计稿里定的）：点"编辑布局"进入——卡片描主色的边、右上角出现把手，开关和"写入"暂停，空着的格子画出来。
 * 按住一张卡片拖：原位留一个浅底的空位、鼠标指到的那一格描主色的边、卡片浮在上面跟着鼠标；松手拖到空位就放进去，
 * 拖到有卡片的格子上就两张互换（lib/devrwLayout.ts）。位置按设备记在本机（后台 config/devrw_layout.json），
 * 拖完就存；"恢复默认排列"回到参数配置里的次序，"完成"退出。拖动用指针事件，不用组件库的拖放。
 */

/** 卡片之间、上下左右都是 14（设计稿） */
const TILE_GAP = 14

/** 一张卡片上一次写入的结果 */
interface WriteNote {
  tone: 'ok' | 'danger'
  text: string
}

/** 一次拖动：从哪一格拖起、现在指着哪一格（-1 是网格外面）、鼠标的位置、鼠标离卡片左上角多远、卡片多大 */
interface Drag {
  from: number
  to: number
  x: number
  y: number
  offsetX: number
  offsetY: number
  width: number
  height: number
}

function clockOf(at: number | null): string {
  return at ? new Date(at).toLocaleTimeString('sv-SE') : ''
}

export function DevRwPage({ onOpen }: { onOpen: (page: PageId) => void }) {
  const { message } = useFeedback()
  // 经 ref 取轻提示：副作用的依赖里不放它
  const toast = useRef(message)
  toast.current = message
  const deviceList = useStore(devices)
  const deviceId = useStore(currentDevice)
  const connected = useStore(serialState)?.connected ?? false
  const sampling = useStore(pollState)?.running ?? false
  const [list, setList] = useState<DevRwList | null>(null)
  /** 读到的值（参数名 → 值）；换设备清空 */
  const [values, setValues] = useState<Record<string, DevRwValue>>({})
  const [readAt, setReadAt] = useState<number | null>(null)
  const [reading, setReading] = useState(false)
  /** 正在写入的那一条（参数名） */
  const [writing, setWriting] = useState<string | null>(null)
  /** "写入全部"进行中 */
  const [writingAll, setWritingAll] = useState(false)
  const [notes, setNotes] = useState<Record<string, WriteNote>>({})
  /** 写入框里的内容（参数名 → 文字） */
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState(false)
  /** 卡片的次序（参数名）；没拖过就是后台给的 */
  const [order, setOrder] = useState<string[]>([])
  const [drag, setDrag] = useState<Drag | null>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  /** 一行几张：跟着网格的宽度走 */
  const [columns, setColumns] = useState(MIN_COLUMNS)

  // 换设备：清掉上一台的读数、结果、排版态，读这一台的参数和排列
  useEffect(() => {
    let cancelled = false
    setList(null)
    setValues({})
    setNotes({})
    setDrafts({})
    setReadAt(null)
    setEditing(false)
    setDrag(null)
    if (deviceId) {
      api.devrw
        .list(deviceId)
        .then((next) => {
          if (cancelled) return
          setList(next)
          setOrder(next.layout)
        })
        .catch((error) => toast.current.error(`读取设备读写失败：${errorText(error)}`))
    }
    return () => {
      cancelled = true
    }
  }, [deviceId])

  // 实时监控在采样时，每一轮的读数带过来：采样参数的值跟着自动更新
  useEffect(() => {
    if (!deviceId) return
    return on('poll.tick', (event) => {
      if (event.device_id !== deviceId) return
      setValues((prev) => ({ ...prev, ...event.values }))
    })
  }, [deviceId])

  const byName = useMemo(() => new Map((list?.params ?? []).map((param) => [param.name, param])), [list])
  // 次序里可能有不在这页上的名字了（参数改名、取消了关联）：排的时候跳过
  const tiles = order.map((name) => byName.get(name)).filter((param): param is ParamDef => param !== undefined)
  const slots = slotCount(tiles.length, columns)
  const counts = {
    switches: tiles.filter((param) => param.button === '是').length,
    writable: tiles.filter((param) => param.button !== '是' && param.access !== '只读').length,
    readonly: tiles.filter((param) => param.access === '只读').length,
  }
  /** "写入全部"要写的几条：填了内容的写入框（开关卡片不参与，用户 2026-12-25 定的） */
  const writeAllItems = tiles
    .filter((param) => param.button !== '是' && param.access !== '只读')
    .map((param) => ({ param, value: (drafts[param.name] ?? '').trim() }))
    .filter((item) => item.value !== '')
  const writeAllNames = new Set(writeAllItems.map((item) => item.param.name))
  /** 参数在提示里的叫法：显示名，没有就参数名 */
  const labelOf = (name: string): string => byName.get(name)?.display || byName.get(name)?.name || name
  const readClock = clockOf(readAt)

  // 网格有多宽，一行就放几张（至少三张）：网格出现、变宽变窄时重算（卡片换行，次序不变）
  const hasGrid = list !== null && tiles.length > 0
  useEffect(() => {
    const grid = gridRef.current
    if (!grid) return
    const measure = (): void => setColumns(columnCount(grid.clientWidth, TILE_GAP))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(grid)
    return () => observer.disconnect()
  }, [hasGrid])

  async function changeDevice(next: string | undefined): Promise<void> {
    if (!next) return
    try {
      await setCurrentDevice(next)
    } catch (error) {
      message.error(`切换设备失败：${errorText(error)}`)
    }
  }

  async function readAll(): Promise<void> {
    if (!deviceId || !tiles.length) return
    if (!connected) {
      message.warning('串口未连接：连接串口后才能读取')
      return
    }
    setReading(true)
    try {
      const result = await api.devrw.read(deviceId)
      setValues((prev) => ({ ...prev, ...result.values }))
      setReadAt(result.at)
    } catch (error) {
      message.error(`读取失败：${errorText(error)}`)
    } finally {
      setReading(false)
    }
  }

  /** 写一个参数：开关传 true / false（写 1 / 0），读写卡片传写入框里的文字。结果写在卡片上，不弹框；写入框里的内容留着 */
  async function write(param: ParamDef, value: boolean | string): Promise<void> {
    if (!deviceId) return
    setWriting(param.name)
    try {
      const result = await api.devrw.write(deviceId, param.name, value)
      if (result.ok) {
        // 写成了顺手读回来的值就是现在的值；读不回来时值不动，结果里写明
        if (result.value !== null) setValues((prev) => ({ ...prev, [param.name]: { ok: true, value: result.value, error: '' } }))
        const text = result.value === null ? `已写入，但读回来失败：${result.read_error}` : '已写入'
        setNotes((prev) => ({ ...prev, [param.name]: { tone: result.value === null ? 'danger' : 'ok', text } }))
      } else {
        setNotes((prev) => ({ ...prev, [param.name]: { tone: 'danger', text: result.error } }))
      }
    } catch (error) {
      setNotes((prev) => ({ ...prev, [param.name]: { tone: 'danger', text: errorText(error) } }))
    } finally {
      setWriting(null)
    }
  }

  /** "写入全部"：所有填了内容的写入框一起写（地址挨着的并成一帧，一帧失败就停）。结果逐张写在卡片上，写入框不清空 */
  async function writeAll(): Promise<void> {
    if (!deviceId || !writeAllItems.length) return
    setWritingAll(true)
    try {
      const result = await api.devrw.writeAll(deviceId, writeAllItems.map((item) => ({ name: item.param.name, value: item.value })))
      const refused = Object.keys(result.errors ?? {})
      if (refused.length) {
        // 有一条不能写：一条都没有发。原因写在各自的卡片上，再说一声是哪几张
        setNotes(Object.fromEntries(refused.map((name) => [name, { tone: 'danger' as const, text: result.errors?.[name] ?? '' }])))
        message.warning(`${refused.map(labelOf).join('、')} 不能写：一条都没有写，原因写在卡片上`)
        return
      }
      const next: Record<string, WriteNote> = {}
      for (const [name, item] of Object.entries(result.results)) {
        const read = result.values[name]
        next[name] = !item.ok
          ? { tone: 'danger', text: item.error }
          : read && !read.ok
            ? { tone: 'danger', text: `已写入，但读回来失败：${read.error}` }
            : { tone: 'ok', text: '已写入' }
      }
      setNotes(next)
      // 读回来的值只换读成了的（读失败的卡片值不动，原因写在标签上）
      const read = Object.entries(result.values).filter(([, info]) => info.ok)
      if (read.length) {
        setValues((prev) => ({ ...prev, ...Object.fromEntries(read) }))
        setReadAt(result.at ?? null)
      }
      const failing = Object.entries(result.results).filter(([, item]) => !item.ok)
      if (failing.length) {
        // 一帧失败就停：说一声是哪一张、为什么；没轮到的那些在卡片上写着"没有写"
        const [name, item] = failing[0]
        const unsent = failing.filter(([, one]) => !one.sent).length - (item.sent ? 0 : 1)
        message.error(`「${labelOf(name)}」没有写进去：${item.error}${unsent ? `；后面的 ${unsent} 条没有写` : ''}`)
      } else {
        message.success(`已写入 ${Object.keys(result.results).length} 条`)
      }
    } catch (error) {
      message.error(`写入全部失败：${errorText(error)}`)
    } finally {
      setWritingAll(false)
    }
  }

  // ===== 拖动排版 =====

  function dragStart(event: ReactPointerEvent<HTMLDivElement>, index: number): void {
    if (!editing || event.button !== 0) return
    const rect = event.currentTarget.getBoundingClientRect()
    // 捕获指针：拖出这张卡片、拖到网格外面，移动和松手的事件还是送到这里
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag({
      from: index,
      to: -1,
      x: event.clientX,
      y: event.clientY,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      width: rect.width,
      height: rect.height,
    })
  }

  function dragMove(event: ReactPointerEvent<HTMLDivElement>): void {
    if (!drag || !gridRef.current) return
    const grid = gridRef.current.getBoundingClientRect()
    const to = slotAt(
      { x: event.clientX, y: event.clientY },
      { left: grid.left, top: grid.top },
      { width: drag.width, height: drag.height },
      TILE_GAP,
      slots,
      columns
    )
    setDrag({ ...drag, to, x: event.clientX, y: event.clientY })
  }

  function dragEnd(): void {
    if (!drag) return
    const { from, to } = drag
    setDrag(null)
    if (to < 0 || to === from || !deviceId) return
    const next = moveTo(order, from, to, slots)
    setOrder(next)
    setList((prev) => (prev ? { ...prev, layout: next, custom: true } : prev))
    api.devrw.layoutSave(deviceId, next).catch((error) => {
      toast.current.error(`排列没有保存上：${errorText(error)}`)
    })
  }

  async function resetLayout(): Promise<void> {
    if (!deviceId) return
    try {
      const layout = await api.devrw.layoutReset(deviceId)
      setOrder(layout)
      setList((prev) => (prev ? { ...prev, layout, custom: false } : prev))
    } catch (error) {
      message.error(`恢复默认排列失败：${errorText(error)}`)
    }
  }

  const offlineHint = (
    <div className="flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-warning-soft px-3 text-xs leading-[18px] text-warning">
      <Info size={14} className="shrink-0" />
      串口未连接，读取、写入和开关都不可用。连上串口后点「读取全部」。
    </div>
  )

  let body: ReactNode
  if (!deviceList.length) {
    body = (
      <EmptyHint className="flex-1" icon={<Inbox size={28} />} testId="devrw-no-device"
        action={
          <Button type="primary" icon={<Plus />} onClick={() => onOpen('deviceManage')}>
            去设备管理
          </Button>
        }
      >
        还没有设备：先在设备管理里添加一台
      </EmptyHint>
    )
  } else if (list && tiles.length === 0) {
    body = (
      <EmptyHint className="flex-1" icon={<Inbox size={28} />} testId="devrw-empty"
        action={
          <Button type="primary" icon={<Plus />} onClick={() => onOpen('params')}>
            去参数配置
          </Button>
        }
      >
        <div data-testid="devrw-empty-text">「{deviceList.find((device) => device.id === deviceId)?.name ?? '这台设备'}」还没有关联到设备读写的参数</div>
        <div className="text-xs leading-[18px]">
          在「参数配置」里新增或编辑参数时，把「关联到设备读写」选成「是」，它就出现在这里
        </div>
      </EmptyHint>
    )
  } else {
    body = (
      <>
        {!connected && offlineHint}
        <div
          ref={gridRef}
          className={`rw-grid${editing ? ' is-editing' : ''}`}
          data-testid="devrw-grid"
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap: TILE_GAP }}
        >
          {tiles.map((param, index) => (
            <Tile
              key={param.name}
              param={param}
              index={index}
              value={values[param.name]}
              at={readAt}
              sampling={sampling}
              note={notes[param.name]}
              draft={drafts[param.name] ?? ''}
              writing={writing === param.name}
              batch={writingAll && writeAllNames.has(param.name)}
              locked={writingAll && !writeAllNames.has(param.name)}
              dim={!connected}
              editing={editing}
              dragged={drag?.from === index}
              target={drag?.to === index && drag.from !== index}
              onPointerDown={(event) => dragStart(event, index)}
              onPointerMove={dragMove}
              onPointerUp={dragEnd}
              onPointerCancel={dragEnd}
              onDraft={(text) => setDrafts((prev) => ({ ...prev, [param.name]: text }))}
              onWrite={() => void write(param, drafts[param.name] ?? '')}
              onSwitch={(checked) => void write(param, checked)}
            />
          ))}
          {/* 排版时把最后一行空着的格子画出来 */}
          {editing &&
            Array.from({ length: slots - tiles.length }, (_, empty) => (
              <div key={`empty-${empty}`} className={`rw-slot${drag?.to === tiles.length + empty ? ' is-target' : ''}`} />
            ))}
        </div>
        {drag && (
          // 跟着鼠标走的那张卡片：浮在最上面，不接鼠标事件
          <div
            className="rw-float"
            style={{ left: drag.x - drag.offsetX, top: drag.y - drag.offsetY, width: drag.width }}
            data-testid="devrw-dragging"
          >
            <Tile
              param={tiles[drag.from]}
              index={drag.from}
              value={values[tiles[drag.from].name]}
              at={readAt}
              sampling={sampling}
              writing={false}
              dim={false}
              floating
            />
          </div>
        )}
      </>
    )
  }

  return (
    <div className="page h-full">
      <PageHeader
        title="设备读写"
        subtitle={
          list
            ? `${deviceList.find((device) => device.id === deviceId)?.name ?? ''} · 关联到设备读写的 ${tiles.length} 条参数 · 开关和读写都在这里，卡片可以拖着排`
            : '关联到设备读写的参数在这里读写，卡片可以拖着排'
        }
        actions={
          <>
            <span className="text-sm text-fg-secondary">设备</span>
            <DeviceSelect value={deviceId || undefined} onChange={(next) => void changeDevice(next)} ariaLabel="设备读写的设备" width={200} />
          </>
        }
      />
      <Card
        size="small"
        className="flex min-h-0 flex-1 flex-col"
        styles={{ body: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', rowGap: 12, overflow: 'auto' } }}
        title={
          <Space size={8}>
            参数
            {list && <StatusTag tone="primary">{tiles.length} 条</StatusTag>}
            {list && tiles.length > 0 && (
              <span className="text-xs font-normal text-fg-secondary" data-testid="devrw-summary">
                {counts.switches} 个开关 · {counts.writable} 个可写 · {counts.readonly} 个只读
              </span>
            )}
          </Space>
        }
        // 一张卡片都没有（没设备、这台设备没有关联的参数）时，卡头不放"编辑布局""读取全部"和读取状态
        extra={
          tiles.length === 0
            ? undefined
            : editing ? (
            <Space size={8}>
              <span className="text-xs leading-[18px] text-fg-secondary">拖动卡片换位置，放到有卡片的格子上就互换</span>
              {list?.custom && (
                <Button size="small" icon={<Refresh />} onClick={() => void resetLayout()}>
                  恢复默认排列
                </Button>
              )}
              <Button size="small" type="primary" icon={<Check />} onClick={() => setEditing(false)}>
                完成
              </Button>
            </Space>
          ) : (
            <Space size={8}>
              <span className="text-xs leading-[18px] text-fg-secondary" data-testid="devrw-read-state">
                {readAt ? `更新 ${readClock}` : connected ? '未读取' : '串口未连接'}
              </span>
              <Button size="small" icon={<GripVertical />} disabled={!tiles.length} onClick={() => setEditing(true)}>
                编辑布局
              </Button>
              <Button
                size="small"
                type="primary"
                icon={<Download />}
                disabled={!connected || !tiles.length || writingAll}
                loading={reading}
                onClick={() => void readAll()}
              >
                读取全部
              </Button>
              {/* "写入全部"：所有填了内容的写入框一起写。括号里是填了内容的张数，一张都没填时是灰的 */}
              <Button
                size="small"
                icon={<Upload />}
                data-testid="devrw-write-all"
                disabled={!connected || writing !== null || writeAllItems.length === 0}
                loading={writingAll}
                onClick={() => void writeAll()}
              >
                写入全部{writeAllItems.length > 0 ? `（${writeAllItems.length}）` : ''}
              </Button>
            </Space>
          )
        }
      >
        {body}
      </Card>
    </div>
  )
}

/**
 * 一张卡片。三种样子按参数来：开关型（"按钮展示"是"是"）、可写的、只读的。
 * dim：这时不能操作（串口没连上、正在排版）——值是 --，开关和"写入"是灰的；
 * batch：这一张在"写入全部"里（变淡）；locked：别的卡片正在"写入全部"，这一张先不能操作
 */
function Tile({
  param,
  index,
  value,
  at,
  sampling,
  note,
  draft,
  writing,
  batch = false,
  locked = false,
  dim,
  editing = false,
  dragged = false,
  target = false,
  floating = false,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onDraft,
  onWrite,
  onSwitch,
}: {
  param: ParamDef
  index: number
  value: DevRwValue | undefined
  at: number | null
  /** 实时监控正在采样（只读的采样参数跟着自动更新） */
  sampling: boolean
  note?: WriteNote
  draft?: string
  writing: boolean
  /** "写入全部"要写的一张：写的那段时间变淡 */
  batch?: boolean
  /** 别的卡片正在"写入全部"：这一张先不能操作 */
  locked?: boolean
  dim: boolean
  editing?: boolean
  dragged?: boolean
  target?: boolean
  /** 浮在上面跟着鼠标走的那一张：只看，不接事件 */
  floating?: boolean
  onPointerDown?: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPointerMove?: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPointerUp?: () => void
  onPointerCancel?: () => void
  onDraft?: (text: string) => void
  onWrite?: () => void
  onSwitch?: (checked: boolean) => void
}) {
  const label = param.display || param.name
  const isSwitch = param.button === '是'
  const readonly = param.access === '只读'
  const unread = value === undefined
  const failed = value !== undefined && !value.ok
  // 读到了是数值（或字节串的文字）；没读到是 --，读失败写原因
  const shown = dim || unread ? '--' : failed ? value.error || '读取失败' : valueText(value.value, param.decimals, param.unit)
  const muted = dim || unread || failed
  const clock = clockOf(at)
  // 现在不能操作：串口没连上、正在排版、这一张在"写入全部"里、或者别的卡片正在"写入全部"
  const held = dim || editing || batch || locked
  const reason = note?.tone === 'danger' ? note.text : ''
  const reasonLine = reason ? (
    <div className="flex items-center gap-1 text-xs leading-[18px] text-danger" title={reason} data-testid="rw-reason">
      <TriangleAlert size={12} className="shrink-0" />
      <span className="truncate">{reason}</span>
    </div>
  ) : null

  let body: ReactNode
  if (isSwitch) {
    // 和状态策略页"启用离线判定"同一种开关：左边是大字的开 / 关和读到的值、时刻，右边是开关（靠卡片的最右边）。
    // 正在写入：开关先显示成要写进去的位置、变淡，左边写"写入中…"，这时不能再拨它
    const on = writing ? !switchOn(value) : switchOn(value)
    body = (
      <div className="flex h-[68px] items-center justify-between" data-testid="rw-switch-row">
        <div className="flex min-w-0 flex-col gap-1">
          <div
            className={`text-[20px] leading-[28px] font-bold${writing ? ' text-fg-secondary' : on ? ' text-primary' : ''}`}
            data-testid="rw-switch-state"
          >
            {writing ? '写入中…' : on ? '开' : '关'}
          </div>
          {reasonLine || (
            <div className="text-xs leading-[18px] text-fg-secondary">{unread ? '未读取' : `${on ? 1 : 0} · ${clock}`}</div>
          )}
        </div>
        <Switch
          aria-label={label}
          checked={on}
          loading={writing}
          // 还没读取时不知道它现在是开是关：先"读取全部"，别盲拨
          disabled={held || unread}
          onChange={(checked) => onSwitch?.(checked)}
        />
      </div>
    )
  } else if (readonly) {
    // 只读的参数：只有当前值。采样参数在实时监控采样时跟着自动更新
    body = (
      <div className="flex h-[68px] flex-col justify-center gap-1">
        <span
          className={`font-mono text-[20px] leading-[28px] font-bold${muted ? ' text-fg-secondary' : ''}`}
          data-testid="rw-value"
        >
          {shown}
        </span>
        <div className="text-xs leading-[18px] text-fg-secondary">
          {param.category === '采样参数' ? (sampling ? '只读 · 跟着采样自动更新' : '只读 · 实时监控采样时自动更新') : '只读'}
        </div>
      </div>
    )
  } else {
    // 可写的参数：大字的当前值（写成功后是读回来的新值，旁边绿色的"已写入"），下面是写入框 + "写入"
    body = (
      <div className="flex flex-col gap-1">
        <div className="flex items-baseline gap-1.5">
          <span
            className={`font-mono text-[20px] leading-[28px] font-bold${muted ? ' text-fg-secondary' : ''}`}
            data-testid="rw-value"
          >
            {shown}
          </span>
          {note?.tone === 'ok' && <StatusTag tone="ok">已写入</StatusTag>}
        </div>
        <div className="flex items-center gap-2">
          <Input
            size="small"
            className="font-mono"
            style={{ flex: 1 }}
            placeholder={param.type === 'bytes' ? 'HEX，如 C1C40820' : '写入值'}
            aria-label={`写入 ${label}`}
            value={draft}
            disabled={held}
            onChange={(event) => onDraft?.(event.target.value)}
            onPressEnter={() => draft && !held && onWrite?.()}
          />
          <Button size="small" disabled={held || !draft} loading={writing} onClick={() => onWrite?.()}>
            写入
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div
      className={`rw-tile${editing && !floating ? ' is-editing' : ''}${dragged ? ' is-dragged' : ''}${target ? ' is-target' : ''}${floating ? ' is-floating' : ''}${writing || batch ? ' is-writing' : ''}`}
      data-param={param.name}
      data-index={index}
      data-testid={floating ? 'rw-floating' : 'rw-tile'}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      <div className="flex h-[22px] items-center justify-between gap-2">
        <span className="truncate text-sm leading-[22px]" title={label}>
          {label}
        </span>
        {editing && !floating && <GripVertical size={16} className="shrink-0 text-primary" />}
      </div>
      {body}
      {!isSwitch && reasonLine}
    </div>
  )
}

/** 开关现在的位置：读到的值是 1 就是开 */
function switchOn(value: DevRwValue | undefined): boolean {
  return value !== undefined && value.ok && Number(value.value) === 1
}
