/**
 * 串口页的发送历史（2026-12-18 用户提的：旧界面有、迁到新界面时漏了）。
 *
 * 记哪些（用户定的）：发送栏里手动发出去的、自动发送的那一条、"扩展指令"面板里发出去的。
 * 列表存在数据目录的 config/send_history.json（和旧界面同一个文件），去重、置顶都在后台
 * （vibe-hmi/src/service/send_history.py）：这里只把列表拿给"历史"面板看、把删除和清空送过去。
 */
import { api, type SendHistoryItem } from '../api'
import { createStore } from '../lib/store'

/** 最多留多少条（和后台一致） */
export const SEND_HISTORY_MAX = 20

/** 发送历史的列表，最近的在最上；null = 还没拿到（面板还没打开过、后台没就绪） */
export const sendHistory = createStore<SendHistoryItem[] | null>(null)

/** 从后台拿一遍列表。后台还没就绪时不动手里的那份 */
export async function loadSendHistory(): Promise<void> {
  try {
    sendHistory.set(await api.serial.sendHistory())
  } catch {
    // 后台没就绪、或者正在重启：下次打开面板再拿
  }
}

/** 删掉一条；失败时抛错（面板拿去显示），列表不动 */
export async function removeSendHistory(text: string): Promise<void> {
  sendHistory.set(await api.serial.sendHistoryRemove(text))
}

/** 全删；失败时抛错，列表不动 */
export async function clearSendHistory(): Promise<void> {
  sendHistory.set(await api.serial.sendHistoryClear())
}
