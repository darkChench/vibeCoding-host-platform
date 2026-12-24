/**
 * 国网配置页"自动采集"的频率：数值 + 单位（2026-12-20 用户提的，原来固定每秒读一次）。
 * 这里只管换算和校验（纯计算，有单元测试 test/collectRate.test.mjs）；记在本机、订阅在 state/gwCollect.ts。
 */
export const FREQ_UNITS = ['ms', 's', 'min', 'h'] as const
export type FreqUnit = (typeof FREQ_UNITS)[number]
export const FREQ_MS: Record<FreqUnit, number> = { ms: 1, s: 1000, min: 60_000, h: 3_600_000 }
/** 最小 100 毫秒：每次读要和设备一问一答（9600 波特率下一轮大约 100 毫秒），比这更小没有意义 */
export const FREQ_MIN_MS = 100

export interface CollectRate {
  value: number
  unit: FreqUnit
}

export const DEFAULT_RATE: CollectRate = { value: 1, unit: 's' }

export function isFreqUnit(unit: unknown): unit is FreqUnit {
  return typeof unit === 'string' && (FREQ_UNITS as readonly string[]).includes(unit)
}

/** 某个单位下能填的最小值（折回去不小于 100 毫秒）：ms 是 100、s 是 0.1、min 和 h 是 0.01 */
export function minRateValue(unit: FreqUnit): number {
  return Math.max(0.01, FREQ_MIN_MS / FREQ_MS[unit])
}

/** 把数值夹到这个单位能填的范围里（空、负数、不是数字都回到默认的 1） */
export function clampRateValue(unit: FreqUnit, value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return DEFAULT_RATE.value
  return Math.max(minRateValue(unit), value)
}

/** 多久读一次（毫秒，整数，不小于 100） */
export function rateMs(rate: CollectRate): number {
  return Math.max(FREQ_MIN_MS, Math.round(clampRateValue(rate.unit, rate.value) * FREQ_MS[rate.unit]))
}

/** 从本机存的东西里读回来：不对的那一张回到默认 */
export function cleanRate(value: unknown): CollectRate {
  if (value && typeof value === 'object' && 'unit' in value && isFreqUnit(value.unit)) {
    const number = 'value' in value ? value.value : undefined
    return { unit: value.unit, value: clampRateValue(value.unit, number as number | undefined) }
  }
  return { ...DEFAULT_RATE }
}
