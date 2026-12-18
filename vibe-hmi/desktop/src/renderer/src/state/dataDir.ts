import type { DataDirInfo } from '../../../shared/protocol'
import { dataDirInfo } from '../lib/hmi'
import { createStore } from '../lib/store'
import { onBackendReady } from './backend'

/**
 * 数据目录现在在哪、能不能改（2026-12-17 用户定的"数据目录可选"）。位置记在主进程那边，这里只是它说的话。
 * 系统设置页用：有"更改"的入口；上一次改到的位置找不到了要提示
 */
export const dataDir = createStore<DataDirInfo | null>(null)

let started = false

async function refresh(): Promise<void> {
  try {
    dataDir.set(await dataDirInfo())
  } catch {
    // 主进程没应答：后台就绪后会再读
  }
}

/** 读一次；界面加载时调用一次。搬过之后后台会重新就绪，那时跟着再读一次就是新的位置 */
export function startDataDir(): void {
  if (started) return
  started = true
  onBackendReady(() => {
    void refresh()
  })
  void refresh()
}
