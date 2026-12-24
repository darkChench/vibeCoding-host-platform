/**
 * 串口页的"扩展指令"（2026-12-02 加的；2026-12-18 用户说加错了改不了，要能双击修改、拖动排序、加备注）。
 *
 * 列表存在数据目录的 config/ext_commands.json（vibe-hmi/src/service/ext_commands.py），最多 100 条，次序就是面板里的次序。
 * 他在选择题里选了挪到这里：添加、修改、删除、勾选、排序都是这里把整个列表送过去——手里的先改，后台不认（文件写不进）再改回来。
 *
 * 旧数据：2026-12-18 之前存在界面的本机存储（localStorage 的 vibe-hmi:ext-commands）里。后台就绪时那一份还在、
 * 文件里还是空的，就搬过来；搬完把旧的键改名留底，以后不再看它。文件里已经有东西（已经搬过）就以文件为准。
 */
import { api, type ExtCommandItem } from '../api'
import { parseEntry } from '../lib/extEntry'
import { createStore } from '../lib/store'
import { onBackendReady } from './backend'

export { parseEntry }

/** 最多存多少条（和后台一致） */
export const EXT_MAX = 100
const LEGACY_KEY = 'vibe-hmi:ext-commands'
const LEGACY_KEPT = 'vibe-hmi:ext-commands.migrated'

/** 扩展指令的列表，面板里的次序；null = 还没拿到（面板还没打开过、后台没就绪） */
export const extCommands = createStore<ExtCommandItem[] | null>(null)

/** 从后台拿一遍列表。后台还没就绪时不动手里的那份；旧数据还没搬完的话等它搬完再拿 */
export async function loadExtCommands(): Promise<void> {
  try {
    if (migration) await migration
    extCommands.set(await api.serial.extCommands())
  } catch {
    // 后台没就绪、或者正在重启：下次打开面板再拿
  }
}

/** 整个列表换掉。手里的先改；后台不认再改回来、抛错给面板显示 */
export async function commitExtCommands(next: ExtCommandItem[]): Promise<void> {
  const before = extCommands.get()
  extCommands.set(next)
  try {
    extCommands.set(await api.serial.extCommandsSet(next))
  } catch (error) {
    extCommands.set(before)
    throw error
  }
}

/** 本机存储里旧的那一份（没有备注、带一个用不上的 id）。没有、是空的、读不出来，都是 null */
function readLegacy(): ExtCommandItem[] | null {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(LEGACY_KEY) ?? 'null')
    if (!Array.isArray(raw)) return null
    const items: ExtCommandItem[] = []
    for (const it of raw as Partial<ExtCommandItem & { id: string }>[]) {
      if (it && typeof it.text === 'string' && typeof it.hex === 'boolean') items.push({ text: it.text, hex: it.hex, note: '' })
    }
    return items.length > 0 ? items.slice(0, EXT_MAX) : null
  } catch {
    return null
  }
}

/** 旧的键改名留底；以后不再看它。本机存储用不了就算了，下次再试 */
function keepLegacy(): void {
  try {
    const raw = localStorage.getItem(LEGACY_KEY)
    if (raw === null) return
    localStorage.setItem(LEGACY_KEPT, raw)
    localStorage.removeItem(LEGACY_KEY)
  } catch {
    // 本机存储不可用
  }
}

let migration: Promise<void> | null = null

/** 把本机存储里旧的那一份搬进数据目录。搬不成就留着，下次后台就绪时再搬 */
async function migrate(): Promise<void> {
  const legacy = readLegacy()
  if (legacy === null) {
    keepLegacy()
    return
  }
  try {
    const items = await api.serial.extCommands()
    // 文件里已经有东西就以它为准，不覆盖
    if (items.length === 0) await api.serial.extCommandsSet(legacy)
    keepLegacy()
  } catch {
    // 后台没就绪、或者写不进：旧的留着，下次再搬
  }
}

let started = false

/** 后台就绪后搬旧数据、拿一份列表（数据目录改到别处之后后台会重启，这里跟着刷新）；界面加载时调用一次 */
export function startExtCommands(): void {
  if (started) return
  started = true
  onBackendReady(() => {
    migration = migrate()
    void migration.then(() => loadExtCommands(), () => loadExtCommands())
  })
}
