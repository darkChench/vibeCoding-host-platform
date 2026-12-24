/**
 * 预加载脚本：把"调用后台方法 / 收后台事件"以 window.hmi 暴露给界面。
 *
 * 界面拿不到 ipcRenderer 本身，也拿不到 Node：能用的只有这里列出的几个函数。
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC } from '../shared/ipc'
import type {
  BackendEvent,
  BackendStatusInfo,
  CallResult,
  DataDirInfo,
  DataDirMoveResult,
  DataDirPick,
  DataDirProgress,
  FileFilter,
  SaveFileResult
} from '../shared/protocol'

type Unsubscribe = () => void

/** 订阅主进程发来的消息；回调只收到内容，不接触事件对象。返回取消订阅函数 */
function listen<T>(channel: string, handler: (payload: T) => void): Unsubscribe {
  const listener = (_event: IpcRendererEvent, payload: T): void => handler(payload)
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const hmi = {
  /** 调用后台的一个方法。失败不抛异常，以 { ok: false, error } 返回 */
  call(method: string, params?: Record<string, unknown>): Promise<CallResult<unknown>> {
    return ipcRenderer.invoke(IPC.call, method, params)
  },
  /** 订阅后台事件（按批到达，每批最多隔约 33 毫秒） */
  onEvents(handler: (events: BackendEvent[]) => void): Unsubscribe {
    return listen(IPC.events, handler)
  },
  /** 订阅后台状态变化 */
  onStatus(handler: (info: BackendStatusInfo) => void): Unsubscribe {
    return listen(IPC.status, handler)
  },
  getStatus(): Promise<BackendStatusInfo> {
    return ipcRenderer.invoke(IPC.getStatus)
  },
  /** 后台起不来时重新拉起 */
  restart(): Promise<void> {
    return ipcRenderer.invoke(IPC.restart)
  },
  /** 弹"另存为"把一段文字存成文件（导出用）。失败不抛异常，以 { ok: false, error } 返回 */
  saveFile(options: {
    name: string
    content: string
    title?: string
    filters?: FileFilter[]
  }): Promise<CallResult<SaveFileResult>> {
    return ipcRenderer.invoke(IPC.saveFile, options)
  },
  /** 只弹"另存为"、把选好的路径交给界面；文件由后台直接写（历史数据的 CSV）。失败不抛异常，以 { ok: false, error } 返回 */
  pickSavePath(options: { name: string; title?: string; filters?: FileFilter[] }): Promise<CallResult<SaveFileResult>> {
    return ipcRenderer.invoke(IPC.pickSavePath, options)
  },
  /** 在资源管理器里显示某个文件 */
  showItem(path: string): Promise<boolean> {
    return ipcRenderer.invoke(IPC.showItem, path)
  },
  /** 数据目录现在在哪、能不能改 */
  dataDir(): Promise<DataDirInfo> {
    return ipcRenderer.invoke(IPC.dataDir)
  },
  /** "更改"数据目录：弹系统的文件夹对话框，用户选完顺手核对。失败不抛异常，结果里带着原因 */
  pickDataDir(): Promise<DataDirPick> {
    return ipcRenderer.invoke(IPC.dataDirPick)
  },
  /** 把数据目录搬到选好的文件夹。复制期间进度从 onDataDirProgress 出来 */
  moveDataDir(target: string): Promise<DataDirMoveResult> {
    return ipcRenderer.invoke(IPC.dataDirMove, target)
  },
  /** 订阅复制进度 */
  onDataDirProgress(handler: (progress: DataDirProgress) => void): Unsubscribe {
    return listen(IPC.dataDirProgress, handler)
  }
}

contextBridge.exposeInMainWorld('hmi', hmi)
