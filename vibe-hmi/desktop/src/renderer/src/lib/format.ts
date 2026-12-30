/** 参数的数据类型在界面上显示成什么：内部存的 float32 显示成 float（和旧的 PySide6 界面一样；2026-12-20 用户提的） */
export function typeName(type: string | null | undefined): string {
  if (type === 'float32') return 'float'
  if (type === 'bytes') return '字节串'
  return type ?? '—'
}

/** 字节数写成给人看的大小："320 B"、"1.5 KB"、"24.0 MB"、"150 MB" */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let index = 0
  // 四舍五入以后满 1024 的也进上一档：差几十字节不到 1 兆的串口日志文件，写成"1024 KB"不好看（2026-12-17）
  while (index < units.length - 1 && (value >= 1024 || (value >= 100 && Math.round(value) >= 1024))) {
    value /= 1024
    index += 1
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`
}

/** 一段时间（毫秒）写成运行时长："03:05:09"；超过一天是 "1 天 03:05:09" */
export function formatUptime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const pad = (part: number) => String(part).padStart(2, '0')
  const rest = total % 86400
  const clock = `${pad(Math.floor(rest / 3600))}:${pad(Math.floor((rest % 3600) / 60))}:${pad(rest % 60)}`
  return total >= 86400 ? `${Math.floor(total / 86400)} 天 ${clock}` : clock
}

/** 等于没有单位的几种写法："-"、空的，还有参数配置里"没填单位"从寄存器管理系统带过来存成的"无" */
const NO_UNIT = new Set(['', '-', '无'])

/**
 * 一个读数写成给人看的文字：数值按小数位（后面跟单位，没有单位的不跟）；字节串这类本来就是文字的原样给；
 * 没读到是 "--"；不是有限数的（"NaN" 这些后台写成的文字）照实显示（设备读写页、设备寄存器页用，2026-12-22）。
 * 单位是"无"的也不跟在后面（2026-12-25 用户提的：没有单位的参数读数后面不要写"无"；参数配置表的"单位"一列不动）
 */
export function valueText(value: number | string | null | undefined, decimals: number, unit?: string | null): string {
  if (value === null || value === undefined) return '--'
  if (typeof value === 'string') return value
  const shown = Number.isFinite(value) ? value.toFixed(decimals) : String(value)
  return unit && !NO_UNIT.has(unit) ? `${shown} ${unit}` : shown
}

/**
 * 单位拿来显示：等于没有单位的几种写法（"-"、空的、"无"）当没有单位，给 undefined；别的照给。
 * 读数卡的数值和单位是分开画的（实时监控的点位、国网的实时数据），2026-12-29 用户看了实时监控里单位写着"无"，
 * 按 12-25 给设备读写页定的规矩一并去掉
 */
export function shownUnit(unit: string | null | undefined): string | undefined {
  return unit && !NO_UNIT.has(unit) ? unit : undefined
}
