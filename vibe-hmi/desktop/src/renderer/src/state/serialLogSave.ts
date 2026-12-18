/**
 * 串口日志的保存（2026-12-17 用户要的：像旧界面那样自动把串口线上收发的帧存到本地）。
 *
 * 记录、写文件、设置都在后台（vibe-hmi/src/service/serial_log.py）：这里只把现状拿给"日志保存"面板看、把面板上的操作送过去。
 * 自动保存写完一个文件，后台推来 serial_log.saved：终端里加一行"已自动保存"（用户定的：终端不清空，旧界面是清空）。
 */
import { api, type SerialLogFile, type SerialLogStatus } from '../api'
import { formatBytes } from '../lib/format'
import { on } from '../lib/hmi'
import { createStore } from '../lib/store'
import { appendSerialLine } from './serialLog'

interface SerialLogSaveState {
  /** 后台给的现实；还没拿到（后台没就绪）时是 null */
  status: SerialLogStatus | null
  /** 正在改设置或保存：面板上的控件先别动 */
  busy: boolean
}

export const serialLogSave = createStore<SerialLogSaveState>({ status: null, busy: false })

/** 从后台拿一遍现状。后台还没就绪时不动手里的那份 */
export async function loadSerialLogSave(): Promise<void> {
  try {
    const status = await api.serialLog.get()
    serialLogSave.set({ status, busy: false })
  } catch {
    // 后台没就绪、或者正在重启：打开面板、下次事件来的时候再拿
  }
}

/** 改设置。失败时抛错（面板拿去显示），手里的现状不动 */
export async function setSerialLogSettings(settings: { auto_save?: boolean; max_mb?: number }): Promise<void> {
  serialLogSave.set({ ...serialLogSave.get(), busy: true })
  try {
    const status = await api.serialLog.setSettings(settings)
    serialLogSave.set({ status, busy: false })
  } catch (error) {
    serialLogSave.set({ ...serialLogSave.get(), busy: false })
    throw error
  }
}

/** 立即保存，返回写出来的那个文件；失败时抛错 */
export async function saveSerialLogNow(): Promise<SerialLogFile> {
  serialLogSave.set({ ...serialLogSave.get(), busy: true })
  try {
    const file = await api.serialLog.saveNow()
    serialLogSave.set({ status: await api.serialLog.get(), busy: false })
    return file
  } catch (error) {
    serialLogSave.set({ ...serialLogSave.get(), busy: false })
    throw error
  }
}

/** 订阅后台的事件、拿第一份现状；界面加载时调用一次 */
export function startSerialLogSave(): void {
  on('serial_log.saved', (info) => {
    // 写完一个文件：终端不清空，只多这一行（用户定的；旧界面是清空终端）
    if (info.ok) appendSerialLine('info', 'INFO', `已自动保存：${info.name}（${formatBytes(info.bytes ?? 0)}）`)
    else appendSerialLine('warn', 'WARN', `自动保存失败：${info.error ?? '原因不明'}`)
    void loadSerialLogSave()
  })
  void loadSerialLogSave()
}
