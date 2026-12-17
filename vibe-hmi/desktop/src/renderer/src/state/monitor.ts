import { api } from '../api'
import type { ParamDef, PollState } from '../api'
import type { ParamValue } from '../../../shared/protocol'
import { TrendController } from '../components/trend/TrendController'
import { DEFAULT_POLL_INTERVAL, TIME_RANGES, isPollInterval } from '../components/trend/timeRanges'
import { thinPoints, trimToHorizon, type CurveDef } from '../components/trend/trendMath'
import { errorText, on } from '../lib/hmi'
import { createStore } from '../lib/store'
import { currentDevice } from './devices'

/**
 * 轮询（实时监控的数据来源）的状态。
 * 轮询在后台里跑，界面只负责下命令和收事件；"是否在采样"以这里为准。
 */
export const pollState = createStore<PollState | null>(null)

/** 轮询自己停下来的原因，给界面提示用；每停一次换一个值（用对象包着，同样的原因也能触发更新） */
export const pollStopped = createStore<{ reason: string } | null>(null)

/**
 * 每个点位一轮的读数。没读到（ok 是 false）value 是 null；
 * 读到了、但设备回的不是有限数（传感器没启动时微水回 NaN）value 是文字 "NaN"——那也是设备给的数，照实显示，不算读取失败（和旧界面一样）
 */
export type Reading = ParamValue

interface PollTick {
  device_id: string
  at: number
  values: Record<string, Reading>
}

/**
 * 实时监控页的数据。2026-12-15 起放在页面外面（用户定了：离开实时监控采样不停）——切到别的页面轮询照跑、曲线照画，
 * 回来时是离开时的样子；要停就回到实时监控按"暂停"（导航栏那一项采样中显示"采集中"）。
 */
export interface MonitorData {
  /** 现在看着哪台设备 */
  deviceId: string
  /** 这台设备的采样参数 */
  params: ParamDef[]
  /** "状态展示"是"是"的参数：实时监控页的"状态监测"一栏按它们的读数画灯 */
  statusParams: ParamDef[]
  /** 每个点位最新一轮的读数 */
  latest: Record<string, Reading>
  lastTick: number | null
  /** 时间范围的档位（TIME_RANGES 的下标） */
  range: number
  /**
   * 横轴的右端：采样时跟着最新一轮走；没在采样时停在"进这一页、换设备、换时间范围"的那一刻，之后不动（和旧界面一样）。
   * 不能在渲染时取当前时间——串口连着时页面每秒重画一次，横轴会自己往右滚，看起来像在采样
   */
  anchor: number
  /** 清空曲线之后靠它触发一次重画 */
  revision: number
  /** 每条曲线的点。始终是同一个 Map：每一轮往末尾追加，界面只按最新的读数重画 */
  points: Map<string, [number, number][]>
}

export const monitorData = createStore<MonitorData>(blank(''))

/** 趋势区的状态（时间窗口、纵轴、分组、显隐）归它管。放在页面外面：离开再回来，窗口和缩放还是离开时的样子 */
export const trendController = new TrendController()

/**
 * 要给用户看的一句话（读参数失败之类）。这个模块里拿不到组件库的提示对象（得从 useFeedback 取才跟着主题走），
 * 所以外壳订阅它来弹轻提示
 */
export const monitorNotice = createStore<{ id: number; text: string; tone: 'error' | 'warning' } | null>(null)

/** 每条曲线最多留多少个点。通讯间隔和时间范围拆开之后会到（1 秒读一轮、看 1 天是 86,400 个点），到了就抽稀（thinPoints） */
const TREND_POINTS = 4000

/** 通讯间隔记在本机的键（单位秒） */
const INTERVAL_KEY = 'vibe-hmi:poll-interval'

function readInterval(): number {
  try {
    const value = Number(window.localStorage.getItem(INTERVAL_KEY))
    return isPollInterval(value) ? value : DEFAULT_POLL_INTERVAL
  } catch {
    return DEFAULT_POLL_INTERVAL
  }
}

/**
 * 通讯间隔（秒）：每隔多久读一轮设备，读数卡、状态监测、曲线、历史库都按这个节奏。
 * 2026-12-16 用户定了：它由用户自己设置（实时监控页工具行的下拉框），不跟着时间范围走；记在本机、不分设备
 */
export const pollInterval = createStore<number>(readInterval())
trendController.setPollInterval(pollInterval.get())

/** 换通讯间隔：记下来；正在采样就让后台从下一轮起按新的读（曲线不清） */
export function setPollInterval(seconds: number): void {
  if (!isPollInterval(seconds) || seconds === pollInterval.get()) return
  pollInterval.set(seconds)
  try {
    window.localStorage.setItem(INTERVAL_KEY, String(seconds))
  } catch {
    // 存不下就算了，这一回照样能用
  }
  trendController.setPollInterval(seconds)
  const { deviceId } = monitorData.get()
  if (pollState.get()?.running && deviceId) restart(deviceId)
}

let started = false
let noticeId = 0

/** 开始采样：告诉后台轮询哪台设备、隔多久读一轮（通讯间隔，用户选的那个） */
export async function startPolling(deviceId: string): Promise<void> {
  pollState.set(await api.poll.start({ device_id: deviceId, interval_s: pollInterval.get() }))
}

export async function stopPolling(): Promise<void> {
  pollState.set(await api.poll.stop())
}

/**
 * 后台刚就绪时轮询一定是停着的（后台重启过的话）；订阅"轮询自己停了"的事件和每一轮的读数，跟着当前设备走。
 * 界面加载时调用一次
 */
export function startMonitor(): void {
  if (started) return
  started = true
  on('poll.stopped', ({ reason }) => {
    const current = pollState.get()
    pollState.set(current ? { ...current, running: false } : null)
    pollStopped.set({ reason })
  })
  on('poll.tick', (tick) => receive(tick))
  currentDevice.subscribe(() => loadDevice(currentDevice.get()))
  loadDevice(currentDevice.get())
}

/**
 * 回到实时监控页时调用：重读一遍这台设备的参数（数据、曲线不动）——参数配置里可能加过采样参数、或者把某个参数的
 * "状态展示"改成了"是"
 */
export function refreshMonitor(): void {
  const { deviceId } = monitorData.get()
  if (deviceId) fetchParams(deviceId)
}

/**
 * 换时间范围：只换"看多久"，曲线不清空、通讯间隔不动（2026-12-16 用户定的；原来每一档带一个间隔，换档位要清空重画）。
 * 横轴回到"现在"：没在采样时停在最后一个点（一个点都没有时停在进这一页的那一刻），采样中下一轮来了接着走
 */
export function setMonitorRange(next: number): void {
  const data = monitorData.get()
  monitorData.set({ ...data, range: next, revision: data.revision + 1 })
  trendController.setRange(TIME_RANGES[next])
  pushSource()
}

/** 清空曲线和读数 */
export function clearMonitor(): void {
  const data = monitorData.get()
  for (const points of data.points.values()) points.length = 0
  monitorData.set({ ...data, latest: {}, revision: data.revision + 1 })
  pushSource()
}

function blank(deviceId: string): MonitorData {
  return { deviceId, params: [], statusParams: [], latest: {}, lastTick: null, range: 0, anchor: Date.now(), revision: 0, points: new Map() }
}

function notify(text: string, tone: 'error' | 'warning' = 'error'): void {
  monitorNotice.set({ id: ++noticeId, text, tone })
}

/** 换设备（或者刚打开）：曲线和读数清空，重读这台设备的参数；正在采样的话换成采这台（档位不变） */
function loadDevice(deviceId: string): void {
  const data = Object.assign(blank(deviceId), { range: monitorData.get().range })
  monitorData.set(data)
  trendController.setDevice(deviceId || null)
  trendController.setRange(TIME_RANGES[data.range])
  pushSource()
  if (deviceId) fetchParams(deviceId)
}

/**
 * 读这台设备的全部参数：采样参数给读数卡和曲线，"状态展示"是"是"的给状态监测一栏（多半是配置参数）。
 * 正在采样的时候：这台设备没有采样参数就停下来（它采不了，不停的话后台会一直去读一台没有参数的设备）；
 * 名单和上次读的不一样就换成从下一轮起读新的（后台开始采样时记下要读哪些参数，之后不会自己跟着参数表变）
 */
function fetchParams(deviceId: string): void {
  api.param.list({ device_id: deviceId }).then(
    (list) => {
      const data = monitorData.get()
      if (data.deviceId !== deviceId) return // 读回来之前又换了设备
      const params = list.filter((param) => param.category === '采样参数')
      const statusParams = list.filter((param) => param.status === '是')
      const names = (items: ParamDef[]) => items.map((param) => param.name).join('\n')
      const changed = names(params) !== names(data.params) || names(statusParams) !== names(data.statusParams)
      for (const name of new Set(params.concat(statusParams).map((param) => param.name))) {
        if (!data.points.has(name)) data.points.set(name, [])
      }
      monitorData.set({ ...data, params, statusParams })
      pushSource()
      if (!pollState.get()?.running) return
      if (!params.length) {
        stopPolling().then(undefined, (error) => notify(`没能停止采样：${errorText(error)}`))
        notify('已停止采样：这台设备没有采样参数', 'warning')
      } else if (changed) {
        restart(deviceId)
      }
    },
    (error) => notify(`读取采样参数失败：${errorText(error)}`)
  )
}

/** 正在采样的时候换设备、换通讯间隔、参数名单变了：让后台从下一轮起按新的读 */
function restart(deviceId: string): void {
  api.poll.start({ device_id: deviceId, interval_s: pollInterval.get() }).then(
    pollState.set,
    (error) => notify(`没能开始采样：${errorText(error)}`)
  )
}

/**
 * 每一轮的结果：记下最新读数，往曲线上追加一个点（没读到的不加点，曲线连过去）。
 * 设备回 NaN 的也是一个点（曲线在这一下断开，提示框里照实写 NaN）：后台发来的是文字，Number('NaN') 就是那个数。
 * 曲线只留"当前档位时长两倍"以内的（放大时往回看用得上），更早的丢掉
 */
function receive(tick: PollTick): void {
  const data = monitorData.get()
  if (tick.device_id !== data.deviceId) return
  const horizon = tick.at - TIME_RANGES[data.range].seconds * 2000
  for (const [name, info] of Object.entries(tick.values)) {
    let points = data.points.get(name)
    if (!points) continue
    if (points.length && points[0][0] < horizon) {
      points = trimToHorizon(points, horizon)
      data.points.set(name, points)
    }
    if (info.ok && info.value !== null) {
      points.push([tick.at, typeof info.value === 'number' ? info.value : Number(info.value)])
      // 点太多了就抽稀（不是丢最早的：间隔短、范围长时，最早的点还得留着看）
      if (points.length > TREND_POINTS) data.points.set(name, (points = thinPoints(points)))
    }
  }
  monitorData.set({ ...data, latest: tick.values, lastTick: tick.at })
  pushSource()
}

/** 把现在的数据交给趋势区（每收一轮读数、清空、换设备、换档位之后） */
function pushSource(): void {
  const data = monitorData.get()
  const readings = Object.fromEntries(
    Object.entries(data.latest).map(([name, reading]) => [name, reading.ok ? reading.value : null])
  )
  trendController.setSource({
    curves: data.params.filter((param) => param.curve !== '否').map(toCurve),
    points: data.points,
    latest: readings,
    lastTick: data.lastTick,
    anchor: data.anchor,
    revision: data.revision
  })
}

/** 一个采样参数变成趋势区的一条曲线：设备量程里填了数字才带上 */
function toCurve(param: ParamDef): CurveDef {
  const min = toNumber(param.min)
  const max = toNumber(param.max)
  return {
    name: param.name,
    display: param.display || param.name,
    unit: param.unit,
    decimals: param.decimals,
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max })
  }
}

/** 参数配置里填的范围：能当成数字的转成数字，没填或不是数字就没有 */
function toNumber(value: number | string): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  const text = value.trim()
  if (!text) return undefined
  const parsed = Number(text)
  return Number.isFinite(parsed) ? parsed : undefined
}
