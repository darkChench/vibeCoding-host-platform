import { createStore } from '../lib/store'

/**
 * 串口页日志区的字号（2026-12-20 用户提的：在日志区里按住 Ctrl 滚动滚轮缩放）。
 * 只影响日志区，别处的字号不变；记在本机，下次打开还是这个字号。
 * 每一行的高度跟着字号走：行高 = 字号的 1.5 倍取整（12 → 18），行与行之间另有 2——
 * SerialPage 靠它在渲染之前算出每一行的高度（只渲染看得见的那几十行）
 */
export const TERMINAL_FONT_KEY = 'vibe-hmi:terminal-font-size'
export const TERMINAL_FONT_DEFAULT = 12
export const TERMINAL_FONT_MIN = 9
export const TERMINAL_FONT_MAX = 40

/** 一行文字的行高（不含行与行之间的间隔） */
export function terminalLineHeight(fontSize: number): number {
  return Math.round(fontSize * 1.5)
}

/** 每一行占的高度：行高 + 行与行之间的 2（和 styles.css 的 .term-piece 一致） */
export function terminalRowHeight(fontSize: number): number {
  return terminalLineHeight(fontSize) + 2
}

function clamp(size: number): number {
  return Math.min(TERMINAL_FONT_MAX, Math.max(TERMINAL_FONT_MIN, Math.round(size)))
}

function read(): number {
  try {
    const stored = Number(window.localStorage.getItem(TERMINAL_FONT_KEY))
    return Number.isInteger(stored) && stored >= TERMINAL_FONT_MIN && stored <= TERMINAL_FONT_MAX
      ? stored
      : TERMINAL_FONT_DEFAULT
  } catch {
    return TERMINAL_FONT_DEFAULT
  }
}

export const terminalFont = createStore<number>(read())

/** 改字号并记下来（超出范围的夹到范围里）；返回最后生效的字号 */
export function setTerminalFont(size: number): number {
  const next = clamp(size)
  terminalFont.set(next)
  try {
    window.localStorage.setItem(TERMINAL_FONT_KEY, String(next))
  } catch {
    // 存不下就算了，这一回照样能用
  }
  return next
}
