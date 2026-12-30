/**
 * 界面（渲染进程）和 Python 后台共用的类型。
 *
 * 主进程、预加载、渲染进程都 import 这里的类型；本文件只有类型，编译后不产生运行时代码。
 * 后台一侧的对应定义在 vibe-hmi/src/service/（rpc.py 通信层、api.py 方法表）。
 */

/** 后台进程的状态 */
export type BackendStatus =
  /** 正在拉起后台进程 */
  | 'starting'
  /** 后台可用 */
  | 'ready'
  /** 后台意外退出，正在重启 */
  | 'restarting'
  /** 应用退出，后台已停 */
  | 'stopped'
  /** 起不来（或反复崩溃），需要人处理 */
  | 'failed'

export interface BackendStatusInfo {
  status: BackendStatus
  /** 起不来或意外退出时的原因 */
  message?: string
  /** 后台最近的错误输出，排查"起不来"时显示给用户 */
  log?: string[]
}

/** 调用失败：code 是 rpc 错误码（负数，见 rpc.py），或传输层的原因 */
export interface CallFailure {
  code: number | 'not-running' | 'timeout' | 'write' | 'exited' | 'too-large'
  message: string
}

export type CallResult<T> = { ok: true; result: T } | { ok: false; error: CallFailure }

/** 保存文件对话框里的文件类型过滤（名字 + 扩展名，不带点） */
export interface FileFilter {
  name: string
  extensions: string[]
}

/** "把文字存成文件"的结果：用户取消时 canceled 为 true，否则带着存到的路径 */
export type SaveFileResult = { canceled: true } | { canceled: false; path: string }

/** 后台推给界面的事件（一行一条，字段名和后台保持一致） */
export interface BackendEvents {
  /** 串口连接状态变化：连上、断开；stats 是本次连接的收发统计，auto_send 是自动发送的现状 */
  'serial.state': { connected: boolean; port: string; stats: SerialStats; auto_send: SerialAutoStatus }
  /**
   * 串口上收到的一帧：一段字节之后 50 毫秒内没有后续就算一帧。hex 是 "01 03 …"，
   * at 是这一帧第一段字节到达的时间（Unix 时间戳，毫秒）。
   * 协议层请求-应答收到的帧不在这里，走 log.line
   */
  'serial.frame': { hex: string; at: number }
  /**
   * 一轮轮询结束：values 的键是参数名，读失败的 value 为 null；
   * 读到了、但设备回的不是有限数（传感器没启动时回 NaN）的 value 是文字 "NaN"（见 SpecialValue），ok 仍是 true
   */
  'poll.tick': { device_id: string; /** 这一轮读完的时刻（Unix 时间戳，毫秒） */ at: number; values: Record<string, ParamValue> }
  /** 轮询自己停了（例如串口断开） */
  'poll.stopped': { reason: string }
  /**
   * 某台设备在线 / 离线变了（2026-12-29 用户定的：按离线判定策略、每台设备最后一次有效通讯的时间判）。
   * last_seen 是最后一次通讯的时刻（Unix 时间戳，毫秒；从没通讯过是 null），judged 是这台归不归策略管
   */
  'device.presence': { device_id: string; online: boolean; last_seen: number | null; judged: boolean }
  /** 后台启动后按保留天数自动清理了过期的采样和报警（真的删了东西才发） */
  'history.purged': { days: number; samples: number; alarms: number }
  /**
   * AI 助手正在调用工具（读传感器、查报警……）。running 是开始执行，done / error 是结果，
   * summary 是交给模型看的文字，界面上原样显示
   */
  'ai.tool': { name: string; args: Record<string, unknown>; status: 'running' | 'done' | 'error'; summary?: string }
  /**
   * 后台往串口页终端里送的一行：TX / RX 是 HEX 帧（协议层的、自动发送的），TIMEOUT / CRC / WARN 是诊断信息，
   * INFO 是提示（自动发送开了、停了）
   */
  'log.line': { direction: 'tx' | 'rx' | 'info'; label: string; content: string }
  /**
   * 串口日志自动保存写完（或写不进去）一个文件（2026-12-17）。ok 时带着文件的情况；不 ok 时 error 是原因。
   * 只有自动保存会发这个事件（auto 恒为 true），"立即保存"的结果走方法的返回值
   */
  'serial_log.saved': { ok: boolean; auto: boolean; path?: string; name?: string; bytes?: number; lines?: number; error?: string }
  /**
   * 自动发送的现状（串口页发送栏的开关，2026-12-18）：打开、关掉、改间隔都是这一个事件。
   * on 为 false 时 reason 是停下的原因（"" 是用户关的，"串口已断开""发送失败"是它自己停的）；
   * 终端里的提示行不走这里，走 log.line（和 TX 在同一条流上，先后顺序才对）
   */
  'serial.auto': SerialAutoStatus & { reason: string }
  /** 耗时任务结束（后台用 start_job 发起的） */
  'job.done': { job_id: number; ok: boolean; result?: unknown; error?: string; tag: string }
}

export type BackendEventName = keyof BackendEvents

/** 发送格式：文字怎么变成字节 */
export type SendFormat = 'HEX' | 'ASCII'

/** 发送历史里的一条，也是发送栏里一帧的样子：内容、按什么格式发、行结束符（无 / \r / \n / \r\n） */
export interface SendHistoryItem {
  text: string
  fmt: SendFormat
  ending: string
}

/** 自动发送的现状：开没开、间隔多少毫秒、正在发的那一帧 */
export interface SerialAutoStatus {
  on: boolean
  interval_ms: number
  frame: SendHistoryItem | null
}

/** 扩展指令里的一条：指令、按 HEX（true）还是 ASCII 发、备注（可不写；2026-12-18 加的） */
export interface ExtCommandItem {
  text: string
  hex: boolean
  note: string
}

/** 后台推来的一条事件。界面按 event 名取对应类型的 params */
export interface BackendEvent {
  event: BackendEventName | (string & {})
  params: unknown
}

export interface SerialStats {
  tx_bytes: number
  rx_bytes: number
  tx_frames: number
  rx_frames: number
  crc_errors: number
  /** 本次连接里失败的请求次数（超时 + CRC 错 + 无响应） */
  tx_failures: number
}

/**
 * 设备回的读数不是有限数时后台写成的文字（写法和 JavaScript 的一样）。这也是设备给的数，照实显示，不算读取失败；
 * JSON 里放不了 NaN 这类数，所以后台（poller._for_ui）换成了文字
 */
export type SpecialValue = 'NaN' | 'Infinity' | '-Infinity'

export interface ParamValue {
  ok: boolean
  /** 读失败时为 null；读到了但不是有限数时是 "NaN" 这样的文字（SpecialValue） */
  value: number | SpecialValue | null
  error: string
}

/** 一个文件夹里有多少个文件、一共多少字节 */
export interface FolderUsage {
  files: number
  bytes: number
}

/** 数据目录（config/ save/ history/ 所在的文件夹）里三样各有多少；没有的文件夹是 0 */
export interface DataUsage {
  config: FolderUsage
  save: FolderUsage
  history: FolderUsage
}

/** 主进程告诉界面的：数据目录现在在哪、能不能改（2026-12-17 用户定的"数据目录可选"） */
export interface DataDirInfo {
  /** 现在用的数据目录 */
  current: string
  /** 默认位置（没改过，或者上一次改到的位置找不到时先用着它） */
  defaultDir: string
  /** 能不能改：安装版能，便携版不能（数据跟着程序走） */
  canChange: boolean
  /** 上一次改到的位置现在找不到了（移动硬盘没接上之类）：这时先用着 defaultDir，页面上要提示 */
  missing: string | null
}

/** 选的文件夹不能当数据目录用的原因。space 带着要复制多少、那个盘还剩多少（字节）；unknown 带着原话 */
export type Refusal =
  | { code: 'install' }
  | { code: 'inside' }
  | { code: 'readonly' }
  | { code: 'missing' }
  /** 目标里已经有一个叫这个名字的**文件**（config / save / history），和要放进去的文件夹重名 */
  | { code: 'blocked'; name: string }
  | { code: 'space'; need: number; free: number }
  | { code: 'unknown'; message: string }

/** 一个文件夹能不能当数据目录用（主进程核对，界面只负责把结果写出来） */
export type TargetCheck =
  | { ok: false; refusal: Refusal }
  /** 选的就是现在用的位置：什么都不用做 */
  | { ok: true; same: true }
  /**
   * hasData：这个文件夹里已经有上位机的数据（有 config 或 save）——这时不复制、不覆盖，直接改用那里的，
   * usage 是它里面的三样各有多少；没有数据时 usage 是现在这个目录里的（将要复制过去的）
   */
  | { ok: true; same: false; hasData: boolean; usage: DataUsage }

/** "更改"点下去：弹系统的文件夹对话框，用户选完顺手核对。取消时只有 canceled */
export type DataDirPick = { canceled: true } | { canceled: false; target: string; check: TargetCheck }

/** 复制进度（主进程 → 界面）。file 是正在复制的文件，相对数据目录（save/history.db） */
export interface DataDirProgress {
  file: string
  /** 已经复制了多少字节、一共多少 */
  done: number
  total: number
}

/** 更改数据目录的结果：copied 为 true 是复制过去的，为 false 是目标里已经有数据、直接改用了 */
export type DataDirMoveResult =
  | { ok: true; from: string; to: string; copied: boolean }
  | { ok: false; refusal: Refusal }
  | { ok: false; error: string }
