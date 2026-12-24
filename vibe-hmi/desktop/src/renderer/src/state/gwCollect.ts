import { createStore } from '../lib/store'
import { cleanRate, DEFAULT_RATE, type CollectRate } from '../lib/collectRate'

/**
 * 国网配置页"自动采集"的频率（2026-12-20 用户提的）：传感器状态、实时数据两张卡片各记各的（用户选的），
 * 记在本机、不分设备。换算和能填的范围在 lib/collectRate.ts
 */
export type CollectCard = 'sensor' | 'realtime'
export type CollectRates = Record<CollectCard, CollectRate>

const KEY = 'vibe-hmi:gw-collect-rate'

function read(): CollectRates {
  try {
    const stored = JSON.parse(window.localStorage.getItem(KEY) ?? 'null') as Partial<Record<CollectCard, unknown>> | null
    return { sensor: cleanRate(stored?.sensor), realtime: cleanRate(stored?.realtime) }
  } catch {
    return { sensor: { ...DEFAULT_RATE }, realtime: { ...DEFAULT_RATE } }
  }
}

export const collectRates = createStore<CollectRates>(read())

/** 改某一张卡片的频率并记下来（正在采集的话从下一次起按新的间隔读） */
export function setCollectRate(card: CollectCard, rate: CollectRate): void {
  const next = { ...collectRates.get(), [card]: rate }
  collectRates.set(next)
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // 存不下就算了，这一回照样能用
  }
}
