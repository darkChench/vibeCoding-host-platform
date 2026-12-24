import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, Card, Checkbox, Input, Segmented, Select, Space } from 'antd'
import { api } from '../api'
import type { DevRegsRegister, DevRegsView, DevRwValue, RegmgrConfig } from '../api'
import { DeviceSelect } from '../components/DeviceSelect'
import { EmptyHint, PageHeader, StatusTag, type Tone } from '../components/ui'
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Cpu,
  Download,
  Inbox,
  Info,
  Refresh,
  Search,
  TriangleAlert,
} from '../components/icons'
import { valueText } from '../lib/format'
import { errorText } from '../lib/hmi'
import { useFeedback } from '../lib/feedback'
import { useStore } from '../lib/store'
import { currentDevice, devices, refreshDevices, setCurrentDevice } from '../state/devices'
import { refreshOverview } from '../state/overview'
import { modelLabel, useDeviceModels } from '../state/deviceModels'
import { serialState } from '../state/serial'
import { RegmgrConfigDialog } from './RegmgrConfigDialog'

/**
 * 设备寄存器页（2026-12-21 出的设计稿、2026-12-22 实现）：一台设备按它的型号（寄存器管理系统里的产品）带出它名下
 * 全部启用的寄存器，手动读、手动写，不采样、不记历史。和「设备读写」的区别：那一页只有用户在参数配置里挑出来的几条。
 *
 * 内容的档次：
 *   一级  卡头的"读取全部"——这一页唯一的主操作
 *   二级  工具行的一级分类、搜索、"只看可写"、"刷新清单"；每个组头的"读取"
 *   三级  每行的"写入"、写入结果的标签
 * 清单按"一级 + 二级"分组（照第一次出现的次序，没标分类的"未分类"放最后；看"全部"时组头带着它所属的一级）：
 * 灰底的组头（名字、几条、这一组自己的"读取"）+ 寄存器行；表头固定，清单在卡里滚动。
 * 读写分离：一行里"当前值（读）"只显示从设备读到的值（可写的寄存器是一块浅底的小块，点一下填进写入框），
 * 竖线后面"写入值（写）"才是要写的值 + "写入"；只读的寄存器右边写"只读"。写入不弹框、不确认（沿用国网页的规矩），
 * 结果标签放在写入框左边（位置一直留着，写入框不跳）；写入不改左边显示的值，要再看就读一次；失败时这一行多一行红字。
 *
 * 型号是设备自己的属性（设备管理的新增 / 编辑表单里选）。没选过的设备进这页让它补选（选了就记进设备）。
 * 寄存器的定义存在本机（后台 config/device_registers.json），不连寄存器管理系统也看得见；那边改了，点"刷新清单"更新。
 */

/** 一条寄存器能不能写：权限是"读写"的（和导入成参数时的判断一致） */
const writable = (register: DevRegsRegister): boolean => register.access === 'rw'

/** 类型在清单里的写法：字符串、字节数组带着长度（char[16]、uint8[6]），其余照那边给的 */
function typeText(register: DevRegsRegister): string {
  if (register.type !== 'char' && register.type !== 'uint8') return register.type
  return register.len ? `${register.type}[${register.len}]` : register.type
}

/** 读数的格式：float 是 4 位小数（和导入成参数时一样），其余没有小数位；单位 "/" 当没有 */
const decimalsOf = (register: DevRegsRegister): number => (register.type === 'float' ? 4 : 0)
const unitOf = (register: DevRegsRegister): string =>
  register.unitSymbol && register.unitSymbol !== '/' ? register.unitSymbol : ''

/** 当前值写成文字（字节串是后台给的一段 HEX，原样显示）；还没读是 --，读失败写原因 */
function valueTextOf(register: DevRegsRegister, value: DevRwValue | undefined): string {
  if (value === undefined) return '--'
  if (!value.ok) return value.error || '读取失败'
  return valueText(value.value, decimalsOf(register), unitOf(register))
}

/** 点一下"当前值"把它填进写入框：数值就是那个数，字节串只取 HEX（不带后面附的 ASCII） */
function draftOf(value: DevRwValue): string {
  if (!value.ok) return ''
  if (typeof value.value === 'string') return value.value.split('（')[0].replace(/\s+/g, '')
  return String(value.value)
}

/** 写入框的占位：按类型说一句要写什么样 */
function placeholderOf(register: DevRegsRegister): string {
  if (register.type === 'float') return '小数'
  if (register.type === 'char' || register.type === 'uint8') return `HEX，${register.len ?? 6} 字节`
  return '整数'
}

function clockOf(at: number | null | undefined): string {
  return at ? new Date(at).toLocaleTimeString('sv-SE') : ''
}

interface Group {
  /** 这一组的标识：一级 + 二级（同一个二级名字可以挂在不同的一级下面，只按二级分就认不出是哪一组） */
  key: string
  /** 一级分类的名字；没标分类的是空串 */
  cat1: string
  /** 二级分类的名字；没标分类的是空串 */
  name: string
  items: DevRegsRegister[]
}

/** 一行上一次写入的结果 */
interface WriteNote {
  tone: 'ok' | 'danger'
  text: string
}

/**
 * 按"一级 + 二级"分组，照第一次出现的次序；什么分类都没标的（未分类）放最后。
 * 不按"挨着的才算一组"分：清单按地址排，同一个分类的寄存器不一定挨着，那样会碎成好几段。
 * 组里的寄存器照清单的次序（按地址）
 */
function groupBy(items: DevRegsRegister[]): Group[] {
  const groups = new Map<string, Group>()
  for (const item of items) {
    const cat1 = item.cat1 || ''
    const name = item.cat2 || ''
    const key = JSON.stringify([cat1, name])
    const group = groups.get(key)
    if (group) group.items.push(item)
    else groups.set(key, { key, cat1, name, items: [item] })
  }
  const list = [...groups.values()]
  return [...list.filter((group) => group.cat1 || group.name), ...list.filter((group) => !group.cat1 && !group.name)]
}

/** 组头的名字：二级分类；看"全部"时前面带上它所属的一级（同一个二级名字可以挂在不同的一级下面） */
function groupLabel(group: Group, withParent: boolean): string {
  const name = group.name || '未分类'
  return withParent && group.cat1 ? `${group.cat1} / ${name}` : name
}

export function DevRegsPage() {
  const { message } = useFeedback()
  const toast = useRef(message)
  toast.current = message
  const deviceList = useStore(devices)
  const deviceId = useStore(currentDevice)
  const connected = useStore(serialState)?.connected ?? false
  const models = useDeviceModels()
  const [config, setConfig] = useState<RegmgrConfig | null>(null)
  const [configOpen, setConfigOpen] = useState(false)
  const [view, setView] = useState<DevRegsView | null>(null)
  /** 一级分类的筛选；空串是"全部" */
  const [cat1, setCat1] = useState('')
  const [search, setSearch] = useState('')
  const [writableOnly, setWritableOnly] = useState(false)
  /** 读到的值（寄存器 id → 值） */
  const [values, setValues] = useState<Record<string, DevRwValue>>({})
  /** "读取全部"最后一次读到的时刻 */
  const [readAt, setReadAt] = useState<number | null>(null)
  /** 每个组自己最后一次读取的时刻（按组的标识记） */
  const [groupAt, setGroupAt] = useState<Record<string, number>>({})
  const [notes, setNotes] = useState<Record<string, WriteNote>>({})
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  /** 收起来的分组（按组的标识记） */
  const [folded, setFolded] = useState<string[]>([])
  /** 正在做的那一个操作：read-all | read:组名 | refresh | write:寄存器 id */
  const [busy, setBusy] = useState<string | null>(null)
  /** 补选型号时选中的那一个 */
  const [picking, setPicking] = useState('')

  useEffect(() => {
    void api.regmgr
      .configGet()
      .then(setConfig)
      .catch(() => setConfig(null))
  }, [])

  // 换设备：清掉上一台的读数、结果，读这一台的清单
  useEffect(() => {
    let cancelled = false
    setView(null)
    setValues({})
    setNotes({})
    setDrafts({})
    setReadAt(null)
    setGroupAt({})
    setCat1('')
    setSearch('')
    setPicking('')
    if (deviceId) {
      api.devregs
        .load(deviceId)
        .then((next) => {
          if (!cancelled) setView(next)
        })
        .catch((error) => toast.current.error(`读取寄存器清单失败：${errorText(error)}`))
    }
    return () => {
      cancelled = true
    }
  }, [deviceId])

  const device = deviceList.find((item) => item.id === deviceId)
  const registers = useMemo(() => view?.registers ?? [], [view])
  // 选着的一级分类在清单里没有了（刷新之后那边改过）：回到"全部"
  const category = view?.categories.some((item) => item.name === cat1) ? cat1 : ''
  const needle = search.trim().toLowerCase()
  // 搜索在全部一级分类里找（设计稿定的）；不然只在选着的一级分类里
  const scope = needle
    ? registers.filter(
        (item) =>
          item.varName.toLowerCase().includes(needle) ||
          (item.name || '').toLowerCase().includes(needle) ||
          String(item.address).includes(needle)
      )
    : registers.filter((item) => !category || (item.cat1 || '') === category)
  const shown = writableOnly ? scope.filter(writable) : scope
  const groups = useMemo(() => groupBy(shown), [shown])
  /** 有清单可读：这台设备选了型号，清单也在本机（有没有读数不算） */
  const hasList = Boolean(view && device?.model_id && registers.length)

  async function changeDevice(next: string | undefined): Promise<void> {
    if (!next) return
    try {
      await setCurrentDevice(next)
    } catch (error) {
      message.error(`切换设备失败：${errorText(error)}`)
    }
  }

  /** 把一批读数并进来。返回这一批里读失败了几条 */
  function takeValues(result: { at: number; values: Record<string, DevRwValue> }): number {
    setValues((prev) => ({ ...prev, ...result.values }))
    return Object.values(result.values).filter((item) => !item.ok).length
  }

  async function readAll(): Promise<void> {
    if (!deviceId || !registers.length) return
    if (!connected) {
      message.warning('串口未连接：连接串口后才能读取')
      return
    }
    setBusy('read-all')
    try {
      const result = await api.devregs.read(deviceId)
      const failed = takeValues(result)
      setReadAt(result.at)
      setGroupAt(Object.fromEntries(groupBy(registers).map((group) => [group.key, result.at])))
      if (failed) message.warning(`读完了，有 ${failed} 条没读到`)
    } catch (error) {
      message.error(`读取失败：${errorText(error)}`)
    } finally {
      setBusy(null)
    }
  }

  /** 读一个二级分组（地址挨着的并成一帧） */
  async function readGroup(group: Group): Promise<void> {
    if (!deviceId || !group.items.length) return
    if (!connected) {
      message.warning('串口未连接：连接串口后才能读取')
      return
    }
    setBusy(`read:${group.key}`)
    try {
      const result = await api.devregs.read(deviceId, group.items.map((item) => item.id))
      const failed = takeValues(result)
      setGroupAt((prev) => ({ ...prev, [group.key]: result.at }))
      if (failed) message.warning(`「${groupLabel(group, !category)}」有 ${failed} 条没读到`)
    } catch (error) {
      message.error(`读取失败：${errorText(error)}`)
    } finally {
      setBusy(null)
    }
  }

  /** 写一条寄存器。写成了左边的当前值不动（要再看就读一次），写入框左边是"写入成功"；被拒绝时这一行多一行红字 */
  async function write(register: DevRegsRegister): Promise<void> {
    const id = String(register.id)
    if (!deviceId) return
    setBusy(`write:${id}`)
    try {
      const result = await api.devregs.write(deviceId, id, drafts[id] ?? '')
      if (result.ok) {
        setNotes((prev) => ({ ...prev, [id]: { tone: 'ok', text: '写入成功' } }))
        setDrafts((prev) => ({ ...prev, [id]: '' }))
      } else {
        setNotes((prev) => ({ ...prev, [id]: { tone: 'danger', text: result.error } }))
      }
    } catch (error) {
      setNotes((prev) => ({ ...prev, [id]: { tone: 'danger', text: errorText(error) } }))
    } finally {
      setBusy(null)
    }
  }

  /** 重新从寄存器管理系统取一遍清单，存到本机 */
  async function refresh(): Promise<void> {
    if (!deviceId) return
    setBusy('refresh')
    try {
      const next = await api.devregs.refresh(deviceId)
      setView(next)
      message.success(`清单已更新：${next.model.name} 名下 ${next.registers.length} 条寄存器`)
    } catch (error) {
      message.error(`清单没有取到：${errorText(error)}`)
    } finally {
      setBusy(null)
    }
  }

  /** 给还没选型号的设备补选：记进设备，然后马上取一遍清单 */
  async function saveModel(): Promise<void> {
    if (!deviceId || !picking) return
    const model = models.items.find((item) => item.id === picking)
    setBusy('model')
    try {
      await api.device.setModel(deviceId, picking, model?.name ?? '')
      await refreshDevices()
      void refreshOverview()
      message.success(`已保存型号「${model?.name ?? picking}」`)
      const next = await api.devregs.refresh(deviceId).catch((error: unknown) => {
        message.error(`型号保存了，但寄存器清单没有取到：${errorText(error)}`)
        return api.devregs.load(deviceId)
      })
      setView(next)
    } catch (error) {
      message.error(`保存型号失败：${errorText(error)}`)
    } finally {
      setBusy(null)
    }
  }

  function toggleFold(key: string): void {
    setFolded((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]))
  }

  /** 一个组最后一次读取的样子：没读过是灰的"未读取"，读过按有没有没读到的定颜色 */
  function readTag(items: DevRegsRegister[]): { tone: Tone; text: string } {
    const read = items.map((item) => values[String(item.id)]).filter((item) => item !== undefined)
    if (!read.length) return { tone: 'muted', text: '未读取' }
    const failed = read.filter((item) => !item.ok).length
    return failed ? { tone: 'danger', text: '读取失败' } : { tone: 'ok', text: '读取成功' }
  }

  const offlineHint = (
    <div className="flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-warning-soft px-3 text-xs leading-[18px] text-warning">
      <Info size={14} className="shrink-0" />
      串口未连接，读取和写入都不可用。连上串口后点「读取全部」。
    </div>
  )

  const connectionLine = (
    <span className="inline-flex items-center gap-1.5 text-xs leading-[18px] text-fg-secondary">
      {config?.configured ? (
        <>
          <CircleCheck size={14} className="shrink-0 text-success" />
          寄存器管理系统：{config.server_url} · {config.username}
        </>
      ) : (
        <>还没有填写寄存器管理系统的连接设置</>
      )}
      <Button size="small" type="text" onClick={() => setConfigOpen(true)}>
        {config?.configured ? '修改' : '连接设置'}
      </Button>
    </span>
  )

  let body: ReactNode
  if (!deviceList.length) {
    body = (
      <EmptyHint className="flex-1" icon={<Cpu size={28} />} testId="devregs-no-device">
        还没有设备：先在设备管理里添加一台，并给它选型号
      </EmptyHint>
    )
  } else if (device && !device.model_id) {
    // 这台设备还没有选型号：让它补选（选了就记进设备）
    body = (
      <EmptyHint className="flex-1" icon={<Cpu size={28} />} testId="devregs-no-model">
        <div className="flex flex-col items-center gap-3">
          <div>
            <div data-testid="devregs-no-model-text">「{device.name}」还没有选型号</div>
            <div className="text-xs leading-[18px]">选一个型号（寄存器管理系统里的产品）。</div>
            <div className="text-xs leading-[18px]">保存后它名下全部启用的寄存器都列在这里，一级、二级分类照寄存器管理系统的。</div>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-sm">型号</span>
            <Select
              style={{ width: 300 }}
              aria-label="型号"
              showSearch
              optionFilterProp="label"
              placeholder={models.loading ? '正在读型号清单…' : models.items.length ? '选一个型号' : '没有可选的型号'}
              value={picking || undefined}
              onChange={(next) => setPicking(next)}
              options={models.items.map((item) => ({ value: item.id, label: modelLabel(item), disabled: !item.active }))}
              loading={models.loading}
              popupMatchSelectWidth={false}
            />
            <Button type="primary" icon={<Check />} disabled={!picking} loading={busy === 'model'} onClick={() => void saveModel()}>
              保存型号
            </Button>
          </div>
          {models.source === 'local' && (
            <div className="text-xs leading-[18px] text-warning" title={models.note}>
              连不上寄存器管理系统，只列出本机存过清单的型号
            </div>
          )}
          {connectionLine}
        </div>
      </EmptyHint>
    )
  } else if (view && registers.length === 0) {
    // 选了型号，本机还没有它的清单
    body = (
      <EmptyHint className="flex-1" icon={<Inbox size={28} />} testId="devregs-no-list">
        <div className="flex flex-col items-center gap-3">
          <div>
            <div>还没有「{view.model.name}」的寄存器清单</div>
            <div className="text-xs leading-[18px]">从寄存器管理系统取一次，存在这台电脑上；以后不连那边也看得见。</div>
          </div>
          <Button type="primary" icon={<Refresh />} loading={busy === 'refresh'} onClick={() => void refresh()}>
            刷新清单
          </Button>
          {connectionLine}
        </div>
      </EmptyHint>
    )
  } else if (view) {
    body = (
      <>
        {!connected && offlineHint}
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Segmented
            aria-label="一级分类"
            value={category}
            onChange={(next) => setCat1(next as string)}
            options={[
              { value: '', label: `全部 ${registers.length}` },
              ...view.categories.map((item) => ({ value: item.name, label: `${item.name || '未分类'} ${item.count}` })),
            ]}
          />
          <Input
            style={{ width: 200 }}
            aria-label="搜索寄存器"
            placeholder="搜变量名、中文名、地址"
            allowClear
            prefix={<Search size={14} className="text-fg-secondary" />}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Checkbox checked={writableOnly} onChange={(event) => setWritableOnly(event.target.checked)}>
            只看可写
          </Checkbox>
          <span className="flex-1" />
          <Button size="small" icon={<Refresh />} loading={busy === 'refresh'} onClick={() => void refresh()}>
            刷新清单
          </Button>
        </div>
        <div className="reg-list" data-testid="devregs-list">
          <div className="reg-row reg-head">
            <span>地址</span>
            <span>变量名</span>
            <span>中文名</span>
            <span>类型</span>
            <span>当前值（读）</span>
            <span className="reg-divider" />
            <span>写入值（写）</span>
          </div>
          {groups.length === 0 && <div className="py-8 text-center text-sm text-fg-secondary">没有符合条件的寄存器</div>}
          {groups.map((group) => {
            const foldedUp = folded.includes(group.key)
            const label = groupLabel(group, !category)
            const tag = readTag(group.items)
            const time = clockOf(groupAt[group.key] ?? readAt)
            const count = group.items.length
            const rw = group.items.filter(writable).length
            const countText = `${count} 条${rw === 0 ? ' · 全部只读' : rw === count ? ' · 全部可写' : ` · ${rw} 条可写`}`
            return (
              <Fragment key={group.key}>
                <div
                  className="reg-row reg-group"
                  data-testid="reg-group"
                  onDoubleClick={() => toggleFold(group.key)}
                >
                  <button
                    type="button"
                    className="reg-fold"
                    aria-label={foldedUp ? `展开 ${label}` : `收起 ${label}`}
                    onClick={() => toggleFold(group.key)}
                  >
                    {foldedUp ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                  </button>
                  <span className="min-w-0 flex-1 truncate text-sm font-bold" title={label}>
                    {!category && group.cat1 && <span className="font-normal text-fg-secondary">{group.cat1} / </span>}
                    {group.name || '未分类'}
                  </span>
                  <span className="text-xs text-fg-secondary">{countText}</span>
                  <StatusTag tone={tag.tone}>
                    {tag.text}
                  </StatusTag>
                  {time && <span className="text-xs text-fg-secondary">{time}</span>}
                  <Button
                    size="small"
                    icon={<Download />}
                    disabled={!connected}
                    loading={busy === `read:${group.key}`}
                    onClick={() => void readGroup(group)}
                  >
                    读取
                  </Button>
                </div>
                {!foldedUp &&
                  group.items.map((register) => {
                    const id = String(register.id)
                    const value = values[id]
                    const note = notes[id]
                    const text = valueTextOf(register, value)
                    const failed = value !== undefined && !value.ok
                    return (
                      <Fragment key={id}>
                        <div className="reg-row reg-item" data-register={register.varName} data-testid="reg-row">
                          <span className="reg-cell font-mono">{register.address}</span>
                          <span className="reg-cell truncate font-mono" title={register.varName}>
                            {register.varName}
                          </span>
                          <span className="reg-cell truncate" title={register.name}>
                            {register.name || '—'}
                          </span>
                          <span className="reg-cell font-mono">{typeText(register)}</span>
                          <span className="reg-cell">
                            {value === undefined ? (
                              <span className="font-mono text-fg-secondary">--</span>
                            ) : writable(register) ? (
                              // 可写的寄存器，读到的值画成一块浅底的小块：点一下就填进右边的写入框，不用照着抄
                              <button
                                type="button"
                                className={`reg-value${failed ? ' is-failed' : ''}`}
                                title="点一下填进右边的写入框"
                                onClick={() => value && setDrafts((prev) => ({ ...prev, [id]: draftOf(value) }))}
                              >
                                {text}
                              </button>
                            ) : (
                              <span
                                className={`block truncate font-mono font-bold${failed ? ' text-danger' : ''}`}
                                title={text}
                              >
                                {text}
                              </span>
                            )}
                          </span>
                          <span className="reg-divider" />
                          <span className="reg-cell">
                            {writable(register) ? (
                              <span className="flex items-center gap-2">
                                {/* 结果位：没写过是空的，写了之后放"写入成功 / 写入失败"的标签；位置一直留着，写入框不跳 */}
                                {note ? (
                                  <StatusTag tone={note.tone} title={note.text}>
                                    {note.text}
                                  </StatusTag>
                                ) : (
                                  <span className="w-16 shrink-0" />
                                )}
                                <Input
                                  size="small"
                                  className="font-mono"
                                  style={{ width: 124 }}
                                  aria-label={`写入 ${register.name || register.varName}`}
                                  placeholder={placeholderOf(register)}
                                  value={drafts[id] ?? ''}
                                  disabled={!connected}
                                  onChange={(event) => setDrafts((prev) => ({ ...prev, [id]: event.target.value }))}
                                  onPressEnter={() => drafts[id] && connected && void write(register)}
                                />
                                <Button
                                  size="small"
                                  disabled={!connected || !drafts[id]}
                                  loading={busy === `write:${id}`}
                                  onClick={() => void write(register)}
                                >
                                  写入
                                </Button>
                              </span>
                            ) : (
                              <span className="text-xs text-fg-secondary">只读</span>
                            )}
                          </span>
                        </div>
                        {note?.tone === 'danger' && (
                          // 写入失败的，这一行多出一行红字写明原因（从"当前值"那一格的文字处写起）
                          <div className="reg-row reg-reason" data-testid="reg-reason">
                            <span className="reg-reason-gap" />
                            <TriangleAlert size={14} className="shrink-0 text-danger" />
                            <span className="min-w-0 flex-1 truncate text-xs text-danger" title={note.text}>
                              {note.text}
                            </span>
                          </div>
                        )}
                      </Fragment>
                    )
                  })}
              </Fragment>
            )
          })}
        </div>
      </>
    )
  }

  return (
    <div className="page h-full">
      <PageHeader
        title="设备寄存器"
        subtitle={
          device
            ? device.model_id && view
              ? `${device.name} · 型号「${view.model.name}」· 它在寄存器管理系统里名下有 ${registers.length} 条启用的寄存器`
              : `${device.name} · 还没有选型号`
            : '选了设备，按它的型号带出全部寄存器'
        }
        actions={
          <>
            <span className="text-sm text-fg-secondary">设备</span>
            <DeviceSelect value={deviceId || undefined} onChange={(next) => void changeDevice(next)} ariaLabel="设备寄存器的设备" width={200} />
          </>
        }
      />
      <Card
        size="small"
        className="flex min-h-0 flex-1 flex-col"
        styles={{ body: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', rowGap: 12 } }}
        title={
          <Space size={8}>
            寄存器
            {view && device?.model_id && <StatusTag tone="primary">{registers.length} 条</StatusTag>}
            {view && device?.model_id && (
              <span className="text-xs font-normal text-fg-secondary" data-testid="devregs-model">
                型号：{view.model.name}
              </span>
            )}
          </Space>
        }
        extra={
          // 没有清单可读（没设备、没选型号、型号名下没有寄存器）时，卡头不放"读取全部"和读取状态
          hasList && (
            <Space size={8}>
              <span className="text-xs leading-[18px] text-fg-secondary" data-testid="devregs-read-state">
                {readAt ? `更新 ${clockOf(readAt)}` : connected ? '未读取' : '串口未连接'}
              </span>
              <Button
                size="small"
                type="primary"
                icon={<Download />}
                disabled={!connected}
                loading={busy === 'read-all'}
                onClick={() => void readAll()}
              >
                读取全部
              </Button>
            </Space>
          )
        }
      >
        {body}
      </Card>
      {configOpen && (
        <RegmgrConfigDialog
          onClose={() => setConfigOpen(false)}
          onSaved={async (saved) => {
            setConfig(saved)
          }}
        />
      )}
    </div>
  )
}

