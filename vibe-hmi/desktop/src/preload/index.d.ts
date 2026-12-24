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

/** 预加载脚本暴露给界面的接口，见 index.ts */
export interface HmiApi {
  call(method: string, params?: Record<string, unknown>): Promise<CallResult<unknown>>
  onEvents(handler: (events: BackendEvent[]) => void): () => void
  onStatus(handler: (info: BackendStatusInfo) => void): () => void
  getStatus(): Promise<BackendStatusInfo>
  restart(): Promise<void>
  saveFile(options: { name: string; content: string; title?: string; filters?: FileFilter[] }): Promise<CallResult<SaveFileResult>>
  pickSavePath(options: { name: string; title?: string; filters?: FileFilter[] }): Promise<CallResult<SaveFileResult>>
  showItem(path: string): Promise<boolean>
  dataDir(): Promise<DataDirInfo>
  pickDataDir(): Promise<DataDirPick>
  moveDataDir(target: string): Promise<DataDirMoveResult>
  onDataDirProgress(handler: (progress: DataDirProgress) => void): () => void
}

declare global {
  interface Window {
    hmi: HmiApi
  }
}
