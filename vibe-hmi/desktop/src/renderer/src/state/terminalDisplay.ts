/**
 * 串口页终端的显示方式（ASCII / HEX）。
 *
 * 2026-12-23 用户定的：保存下来的串口日志文件跟着这个开关走——终端选 ASCII 时，能解成文字的帧在文件里就是文字，
 * 选 HEX 时是 HEX（后台 src/service/serial_log.py 按它写，每一帧按记下它那一刻的开关）。
 *
 * 放在模块里而不是页面里：切到别的页面再回来还是选着的那个（原来离开页面就回到 ASCII，文件跟着变就没法讲清楚了）。
 * 不记在本机，程序重开是 ASCII——同终端原来的默认值，后台的默认值也是它。
 * 开关一变就告诉后台（serial_log.set_display）；后台（重新）就绪时再告诉一遍，它重启过的话里面什么都不剩。
 */
import { api } from '../api'
import { createStore } from '../lib/store'
import { onBackendReady } from './backend'
import type { DisplayMode } from './serialLog'

export const terminalDisplay = createStore<DisplayMode>('ascii')

function tellBackend(): void {
  api.serialLog.setDisplay(terminalDisplay.get()).catch(() => {
    // 后台没就绪、或者正在重启：就绪后 onBackendReady 登记的那一个会再送一遍
  })
}

/** 切换显示方式，并告诉后台 */
export function setTerminalDisplay(mode: DisplayMode): void {
  terminalDisplay.set(mode)
  tellBackend()
}

/** 界面加载时调用一次：后台就绪后把现在的显示方式告诉它（后台现在就是就绪的话立刻送） */
export function startTerminalDisplay(): void {
  onBackendReady(tellBackend)
}
