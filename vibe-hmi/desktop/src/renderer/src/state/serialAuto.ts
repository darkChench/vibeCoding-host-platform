/**
 * 串口页的"自动发送"（2026-12-18 用户提的：旧界面有、迁到新界面时漏了）。
 *
 * 定时装在后台（vibe-hmi/src/service/serial_auto.py）：切到别的页面照发，断开连接才停（用户定的）。
 * 这里只把现状拿给发送栏看、把开关和间隔送过去。现状只认后台的 serial.auto 事件（打开、关掉、改间隔都是它），
 * 后台刚就绪时主动读一次：重新加载界面、后台重启之后，开关和间隔也跟后台对得上。
 * 终端里的提示行（已启动、已停止）和自动发出去的每一帧 TX 都由后台走 log.line 送来，这里不管。
 */
import { api, type SendHistoryItem } from '../api'
import { on } from '../lib/hmi'
import { createStore } from '../lib/store'
import { onBackendReady } from './backend'

export const serialAuto = createStore({
  on: false,
  interval_ms: 1000,
  frame: null as SendHistoryItem | null
})

let started = false
let revision = 0 // 收到过多少次 serial.auto 事件

async function resync(): Promise<void> {
  const seen = revision
  try {
    const { auto_send } = await api.serial.getState()
    // 期间来过事件就不采用读到的值：事件比它新
    if (seen !== revision) return
    serialAuto.set(auto_send)
  } catch {
    // 后台没就绪：就绪后会再读
  }
}

/** 打开自动发送。开关先拨过去；后台不认（没连上串口这类）再拨回来、抛错给调用方显示。
 * 之后的变化都由 serial.auto 事件送来（后台打开时一定发一个），这里的返回值不再用 */
export async function startAutoSend(frame: SendHistoryItem & { hex: string; intervalMs: number }): Promise<void> {
  const before = serialAuto.get()
  serialAuto.set({ on: true, interval_ms: frame.intervalMs, frame: { text: frame.text, fmt: frame.fmt, ending: frame.ending } })
  try {
    await api.serial.autoStart(frame)
  } catch (error) {
    serialAuto.set(before)
    throw error
  }
}

/** 关掉自动发送。失败时抛错；后台真没关上的话，下一个事件会把开关拨回去 */
export async function stopAutoSend(): Promise<void> {
  serialAuto.set({ ...serialAuto.get(), on: false })
  await api.serial.autoStop()
}

/** 改间隔（开着自动发送时才调）：手里的先改，后台不认再改回去、抛错给调用方显示 */
export async function setAutoInterval(intervalMs: number): Promise<void> {
  const before = serialAuto.get().interval_ms
  serialAuto.set({ ...serialAuto.get(), interval_ms: intervalMs })
  try {
    await api.serial.autoSetInterval(intervalMs)
  } catch (error) {
    serialAuto.set({ ...serialAuto.get(), interval_ms: before })
    throw error
  }
}

/** 订阅后台的事件、拿第一份现状；界面加载时调用一次 */
export function startSerialAuto(): void {
  if (started) return
  started = true
  on('serial.auto', (state) => {
    revision += 1
    const { reason: _reason, ...status } = state
    serialAuto.set(status)
  })
  onBackendReady(() => {
    void resync()
  })
}
