import type {
  BackendEventName,
  BackendEvents,
  CallResult,
  DataDirInfo,
  DataDirMoveResult,
  DataDirPick,
  DataDirProgress,
  FileFilter
} from '../../../shared/protocol'

/** 后台调用失败。code 是 rpc 错误码（负数），或传输层的原因（not-running / timeout / write / exited / too-large） */
export class BackendError extends Error {
  constructor(message: string, readonly code: number | string) {
    super(message)
    this.name = 'BackendError'
  }
}

function unwrap<T>(reply: CallResult<T>): T {
  if (!reply.ok) throw new BackendError(reply.error.message, reply.error.code)
  return reply.result
}

/** 调用后台的一个方法；失败时抛 BackendError。params 是一个能转成 JSON 的对象 */
export async function call<T>(method: string, params?: object): Promise<T> {
  return unwrap((await window.hmi.call(method, params as Record<string, unknown> | undefined)) as CallResult<T>)
}

/** 弹"另存为"把一段文字存成文件（导出用）。用户取消返回 null；失败抛 BackendError */
export async function saveTextFile(
  name: string,
  content: string,
  filters: FileFilter[]
): Promise<string | null> {
  const result = unwrap(await window.hmi.saveFile({ name, content, filters }))
  return result.canceled ? null : result.path
}

/**
 * 弹"另存为"只为了拿到一个路径，文件由后台直接写（数据量大的导出，比如历史数据的 CSV）。
 * 用户取消返回 null；失败抛 BackendError
 */
export async function pickSavePath(name: string, filters: FileFilter[]): Promise<string | null> {
  const result = unwrap(await window.hmi.pickSavePath({ name, filters }))
  return result.canceled ? null : result.path
}

/** 在资源管理器里显示某个文件（导出成功之后的"打开所在位置"） */
export function showItem(path: string): void {
  void window.hmi.showItem(path)
}

/** 数据目录现在在哪、能不能改（主进程说了算：位置记在它那边） */
export function dataDirInfo(): Promise<DataDirInfo> {
  return window.hmi.dataDir()
}

/** 点"更改"：主进程弹系统的文件夹对话框，用户选完顺手核对。取消时带着 canceled */
export function pickDataDir(): Promise<DataDirPick> {
  return window.hmi.pickDataDir()
}

/** 把数据目录搬到选好的文件夹；复制期间的进度从 onProgress 出来 */
export function moveDataDir(target: string, onProgress?: (progress: DataDirProgress) => void): Promise<DataDirMoveResult> {
  const off = onProgress ? window.hmi.onDataDirProgress(onProgress) : () => {}
  return window.hmi.moveDataDir(target).finally(off)
}

/** 订阅一种后台事件，返回取消订阅函数 */
export function on<E extends BackendEventName>(
  event: E,
  handler: (params: BackendEvents[E]) => void
): () => void {
  return window.hmi.onEvents((batch) => {
    for (const item of batch) {
      if (item.event === event) handler(item.params as BackendEvents[E])
    }
  })
}

/** 把任意错误变成一行可以显示的文字 */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
