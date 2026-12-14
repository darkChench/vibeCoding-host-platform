import { createStore } from '../lib/store'

/**
 * 顶栏里的串口参数（波特率、数据位、校验位、停止位）：顶栏自己用，串口页的页头也拿它来显示"COM47 · 9600 · 8 数据位 · …"。
 * 只存在界面里，连上以后才交给后台
 */
export interface SerialSettings {
  baud: string
  dataBits: string
  parity: 'N' | 'E' | 'O'
  stopBits: string
}

export const BAUDRATES = [115200, 57600, 9600, 4800, 2400]
export const DATA_BITS = [8, 7, 6, 5]
export const PARITIES: { value: SerialSettings['parity']; label: string }[] = [
  { value: 'N', label: '无校验' },
  { value: 'E', label: '偶校验' },
  { value: 'O', label: '奇校验' }
]
export const STOP_BITS: { value: string; label: string; n: string }[] = [
  { value: '1', label: '1 位', n: '1' },
  { value: '1.5', label: '1.5 位', n: '1.5' },
  { value: '2', label: '2 位', n: '2' }
]

// 和旧界面一样默认 9600、8 数据位、无校验、1 停止位
export const serialSettings = createStore<SerialSettings>({ baud: '9600', dataBits: '8', parity: 'N', stopBits: '1' })

export function setSerialSetting<K extends keyof SerialSettings>(key: K, value: SerialSettings[K]): void {
  serialSettings.set({ ...serialSettings.get(), [key]: value })
}

/** "8 数据位 · 无校验 · 1 停止位"（串口页的页头写全称；顶栏的标签鼠标停上去也显示它） */
export function describeFormat(settings: SerialSettings): string {
  const parity = PARITIES.find((item) => item.value === settings.parity)?.label ?? settings.parity
  const stop = STOP_BITS.find((item) => item.value === settings.stopBits)?.n ?? settings.stopBits
  return `${settings.dataBits} 数据位 · ${parity} · ${stop} 停止位`
}

/** 通信格式的缩写："8N1"（数据位 + 校验位 N / E / O + 停止位）。顶栏的只读标签用它（2026-12-14 顶栏重做，用户要的紧凑写法） */
export function formatCode(settings: Pick<SerialSettings, 'dataBits' | 'parity' | 'stopBits'>): string {
  const stop = STOP_BITS.find((item) => item.value === settings.stopBits)?.n ?? settings.stopBits
  return `${settings.dataBits}${settings.parity}${stop}`
}
