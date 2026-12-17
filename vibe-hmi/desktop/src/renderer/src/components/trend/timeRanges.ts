/**
 * 时间范围：趋势图的横轴看多久。只管"看多久"，不管"多久读一轮"——读设备的快慢是通讯间隔（下面）。
 * 2026-12-16 用户把两件事拆开了：原来每一档带一个间隔，换档位后台跟着换间隔、曲线清空
 */
export interface TimeRange {
  label: string
  /** 横轴看多少秒 */
  seconds: number
}

export const TIME_RANGES: TimeRange[] = [
  { label: '1 分钟', seconds: 60 },
  { label: '10 分钟', seconds: 600 },
  { label: '1 小时', seconds: 3600 },
  { label: '1 天', seconds: 86_400 }
]

/** 通讯间隔的档位（秒）：实时监控页工具行里的下拉框，从 1 秒到 15 分钟（用户定的） */
export const POLL_INTERVALS = [1, 2, 5, 10, 30, 60, 300, 900]
export const DEFAULT_POLL_INTERVAL = 1

/** 下拉框里写的样子："每 1 秒""每 5 分钟" */
export function intervalLabel(seconds: number): string {
  return seconds % 60 === 0 ? `每 ${seconds / 60} 分钟` : `每 ${seconds} 秒`
}

/** 存在本机的值拿回来时核一下：不在档位里（以前存的、或者被人改过）就当没设过 */
export function isPollInterval(value: unknown): value is number {
  return typeof value === 'number' && POLL_INTERVALS.includes(value)
}
