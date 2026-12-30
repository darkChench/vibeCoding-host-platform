import { call } from './lib/hmi'
import { runJob } from './lib/jobs'
import type { ExtCommandItem, SendFormat, SendHistoryItem, SerialAutoStatus, SerialStats } from '../../shared/protocol'

export type { ExtCommandItem, SendFormat, SendHistoryItem }

/**
 * 后台方法的类型声明，和 vibe-hmi/src/service/api.py 的方法表一一对应。界面迁移到哪一页就补哪一组。
 * 方法抛错的约定：参数不对、业务上做不了时抛 BackendError，message 是可以直接显示给用户的中文
 */

export interface AppInfo {
  name: string
  version: string
  /** 数据目录（config/ save/ history/ 所在的位置） */
  root: string
  python: string
  /** 后台进程的 pid */
  pid: number
  /** "Windows 10 (10.0.19045)" 这样的运行平台 */
  platform: string
  /** 后台进程启动的时刻（Unix 时间戳，毫秒） */
  started_at: number
}

export interface SerialState {
  connected: boolean
  port: string
  stats: SerialStats
  /** 自动发送的现状（2026-12-18） */
  auto_send: SerialAutoStatus
}

export interface SerialSettings {
  port: string
  baudrate: number
  bytesize: number
  parity: 'N' | 'E' | 'O'
  stopbits: 1 | 1.5 | 2
}

export interface DeviceSummary {
  id: string
  name: string
  slave_id: number
  desc: string
  location: string
  param_count: number
  /** 型号（2026-12-22 加的）：寄存器管理系统里的产品——设备寄存器页按它带出寄存器清单。没选是空串 */
  model_id: string
  model_name: string
  /** 在不在线（2026-12-29 起，按离线判定策略算：串口连着、而且最后一次有效通讯在阈值之内；策略关着时串口连着就算在线） */
  online: boolean
  /** 最后一次有效通讯的时刻（Unix 时间戳，毫秒）；从没通讯过是 null。后台重启后重新记 */
  last_seen: number | null
  /** 这台设备归不归离线判定策略管（策略关着、或者不在作用范围里是 false） */
  judged: boolean
}

/** 新增、修改设备时填的内容 */
export type DeviceFields = Omit<DeviceSummary, 'id' | 'param_count' | 'online' | 'last_seen' | 'judged'>

/** 一条参数定义（params.json 里的一项） */
export interface ParamDef {
  name: string
  display: string
  address: string
  category: string
  type: string
  access: string
  curve: string
  /** 状态展示（是 / 否）：选"是"的参数在实时监控页的"状态监测"一栏按读数 0 / 1 画灯（2026-12-15 加的） */
  status: string
  /** 按钮展示（是 / 否）：选"是"的在设备读写页画成开关（2026-12-22 加的） */
  button: string
  /** 关联到设备读写（是 / 否）：选"是"的出现在设备读写页（2026-12-22 加的） */
  devrw: string
  unit: string
  decimals: number
  /** 范围的最小值、最大值：能当成数字的存成数字，没填的是空串 */
  min: number | string
  max: number | string
  desc: string
  /** 长度（字节）：只有 type 是 bytes 的参数有——读、写按它折算寄存器数（2026-12-21 加的） */
  len?: number
  /** 字序：只有 uint32 / int32 / float32 的参数有——"low" 是低字在前（有的设备这样存 32 位数）；没写这个键的是高字在前（2026-12-25 加的） */
  word_order?: 'high' | 'low'
  /** 关联组号：和别的设备上的参数是"同一条定义"（在任何一台设备上改了，关联着的设备一起变）。没关联的没有这个字段 */
  link?: string
  /** 还和哪些设备关联着（设备名）；没关联是空列表。后台返回时带上，不存盘 */
  link_devices?: string[]
}

/** 新增、修改参数时交给后台的内容：和 ParamDef 相同，只是数字可以写成字符串，没填的可以是 null；关联（link）不交给表单管 */
export type ParamInput = Omit<ParamDef, 'decimals' | 'min' | 'max' | 'len' | 'link' | 'link_devices'> & {
  decimals?: number | string | null
  min?: number | string | null
  max?: number | string | null
  len?: number | string | null
}

/** 挑选框里的一行：别的设备上的一条定义，带着它已经挂在哪几台、能不能加到这台设备上 */
export interface ParamCandidate {
  param: ParamDef
  /** 这条定义已经挂在哪些设备上 */
  devices: { id: string; name: string }[]
  /** 不能加的原因（名字或地址在这台设备上已被占用）；能加是 null */
  conflict: { field: string; text: string } | null
}

/** 保存参数时校验没过：每个有问题的字段和原因。改的是关联着的参数、在别的设备上冲突时，conflict_devices 是那几台的名字 */
export type ParamRejection = { ok: false; errors: Record<string, string>; conflict_devices?: string[] }

/** 离线判定策略 */
export interface OfflinePolicy {
  enable: boolean
  /** 离线阈值，单位见 unit */
  timeout: number
  unit: string
  scope: string
  /** 历史数据保留天数，0 表示永久保留 */
  history_retention_days?: number
}

/** 一条报警记录 */
export interface AlarmRecord {
  id: number
  /** 产生的时间 YYYY-MM-DD HH:MM:SS.mmm */
  time: string
  device_id: string
  /** 设备名；设备已经删了的就还是 id */
  device_name: string
  content: string
  level: string
  acknowledged: boolean
  ack_user: string
  ack_time: string
}

export interface AlarmFilter {
  device_id?: string
  level?: string
  unacknowledged?: boolean
  start_time?: string
  end_time?: string
}

/** 能查历史数据的设备：现存设备，加上已经删了但库里还有数据的 */
export interface HistoryDevice {
  id: string
  /** 设备名；已删除的是"id（已删除）" */
  name: string
  deleted: boolean
}

/** 某设备能画的采样参数 */
export interface HistoryParam {
  name: string
  display: string
  unit: string
}

/** 历史页的一条曲线：times 是毫秒（本地时间），和 values 一一对应 */
export interface HistorySeries {
  name: string
  times: number[]
  /** 读数；null 表示设备回的不是有限数（传感器没启动时回 NaN；库里存成 NULL）——那也是采到的数据，曲线在这一下断开、导出时写 NaN */
  values: (number | null)[]
}

/**
 * 查询历史数据的结果（history.query，是任务）。每个参数一条曲线，点数不超过上限：2026-12-23 之前是一条采样一个对象、
 * 有多少给多少，长期运行的机器上"近7天"有两千多万条、2 GB，把主进程撑死过。
 * 值是文字的（字节串参数）曲线里没有点。读失败的采样不进历史库
 */
export interface HistoryQueryResult {
  /** 符合条件的采样条数（抽样之前的） */
  count: number
  /** 有曲线的点数超过了上限，后台抽样过（留首、尾、最小、最大和断点） */
  sampled: boolean
  max_points: number
  /** 照选中的顺序；这段时间里一条数据都没有的参数不出现 */
  series: HistorySeries[]
}

/** 导出 CSV 的结果（history.export，是任务） */
export interface HistoryExportResult {
  /** 写了多少条采样 */
  rows: number
  /** 多少行（时间点） */
  times: number
  /** 多少列参数 */
  params: number
}

/** 查询历史数据的参数：设备、采样点位、起止时间（两个都要给） */
export type HistoryQuery = TimeRange & { device_id: string; param_names: string[] }

/** 历史数据的查询和导出最多等多久："近7天"要把两千多万条采样扫一遍 */
const HISTORY_JOB_TIMEOUT_MS = 30 * 60_000

/** 一段时间（本地时间，YYYY-MM-DD HH:MM:SS）。查询时两个都要给；统计、删除时不给就是全部 */
export interface TimeRange {
  start_time?: string
  end_time?: string
}

/** 删除前预览：有多少条采样、报警，其中未确认的报警几条 */
export interface HistoryCount {
  samples: number
  alarms: number
  unacked: number
}

/** 历史库的概况（系统设置页）。oldest / newest 是库里最早、最晚一条记录的时间，没有记录是 null */
export interface HistorySummary {
  samples: number
  alarms: number
  unacked: number
  oldest: string | null
  newest: string | null
  /** 库文件占了多少字节 */
  db_bytes: number
}

/** 一个目录（连带子目录）的占用 */
export interface DirUsage {
  bytes: number
  files: number
}

export interface StorageUsage {
  root: string
  dirs: Record<'config' | 'save' | 'history', DirUsage>
}

/** 清理串口日志之前先看一眼：会删掉几个文件、多少字节 */
export interface LogScan {
  /** 保留最近几天 */
  days: number
  dir: string
  files: number
  bytes: number
  kept: number
}

/** 按保留天数清理过期的采样和报警 */
export interface PurgeResult {
  days: number
  samples: number
  alarms: number
  unack_count: number
  summary: HistorySummary
}

/** 导出诊断包的结果 */
export interface DiagnosticsFile {
  path: string
  files: number
  bytes: number
}

/** 一个模型提供商配置。完整的 API Key 不出后台：这里只有打码后的那一位 */
export interface ModelConfig {
  id: string
  provider: string
  base_url: string
  model: string
  enabled: boolean
  /** "••••" 加最后四位 */
  api_key_masked: string
  has_key: boolean
}

/** 提供商列表和当前启用的那一个（AI 助手用的是启用的那一个） */
export interface ModelsState {
  models: ModelConfig[]
  active: ModelConfig | null
}

/** 新增、修改提供商配置时交给后台的内容。修改时 api_key 留空就是不改 */
export interface ModelInput {
  id?: string
  provider: string
  base_url: string
  api_key: string
  model: string
  enabled: boolean
}

/** 测试连接的结果（后台放到工作线程里做，结果走 job.done） */
export interface ConnectionTest {
  ok: boolean
  /** 连接正常时模型的回答 */
  reply?: string
  /** 连不上时的原因 */
  error?: string
}

/** 对话历史里的一条（用户或助手的文字）。工具调用的过程不进历史 */
export interface AssistantMessage {
  role: 'user' | 'assistant'
  content: string
}

/** AI 助手的现状：对话历史、是不是正在回答、用的是哪个模型 */
export interface AssistantState {
  messages: AssistantMessage[]
  busy: boolean
  active: ModelConfig | null
}

/** 国网协议：一次收发的记录（给人看的报文） */
export interface GwLogItem {
  label: string
  /** 请求帧，"01 66 …" */
  request: string
  /** 回包，"01 66 …" */
  response: string
}

/** 国网协议：和设备打交道失败。reason 是一句话，lines 是明细（哪一步、请求、回包） */
export interface GwFailure {
  ok: false
  reason: string
  lines: string[]
}

/** 表计通信标识 */
export interface GwCommValues {
  /** 想让设备变成的通信地址（1～247） */
  addr: number
  /** 波特率代码：标准的 0=2400 1=4800 2=9600 3=19200，加上用户自己加的（gw.baudOptions 给全表） */
  baud_code: number
  /** 0=无校验 1=奇校验 2=偶校验 */
  parity_code: number
  /** 年、月、日、时、分、秒 */
  datetime: number[]
}

export interface GwCommResult extends GwCommValues {
  ok: true
  /** 写入时帧里用的从机地址（设备当时的地址） */
  slave?: number
  log: GwLogItem[]
}

/** 读出来的设备基本信息。表计 ID 在这里拆成了各个字段 */
export interface GwDeviceResult {
  ok: true
  model: string
  /** 厂商代码，4 个十六进制字符的大写，如 C1C4 */
  vendor_hex: string
  ver_label: string
  ver_num: string
  serial: number
  /** 表计 ID（H）：12 个十六进制字符 */
  meter_id_h: string
  /** 十进制写法的表计 ID："厂商-标签-版本-序列号" */
  meter_id_d: string
  sensor_type: string
  log: GwLogItem[]
}

/** 传感器状态：十个状态位，true 表示异常 / 动作 */
export interface GwSensorStatus {
  ok: true
  sensor_status: boolean
  leak_alarm: boolean
  liquefaction_alarm: boolean
  lock2_wiring_fault: boolean
  lock1_wiring_fault: boolean
  alarm_wiring_fault: boolean
  lock2_action: boolean
  lock1_action: boolean
  alarm_action: boolean
  overpressure_alarm: boolean
  log: GwLogItem[]
}

/** 温度压力密度数据。设备没启用这一项时回全 FF（NaN），那一项是 null：读是成功的，界面照实显示 NaN、不算读取失败 */
export interface GwRealtime {
  ok: true
  density: number | null
  temp: number | null
  pressure: number | null
  water: number | null
  log: GwLogItem[]
}

/** 阈值。null 表示保持设备原来"无效 / 未配置"的标记（写入时发全 FF） */
export interface GwThresholds {
  ok: true
  alarm: number | null
  lock1: number | null
  lock2: number | null
  overpress: number | null
  log: GwLogItem[]
}

/** 寄存器管理系统的连接设置（后台给的：密码不出后台，这里只有打码后的） */
export interface RegmgrConfig {
  server_url: string
  username: string
  /** "••••" 加最后四位；没存过密码是空串 */
  password_masked: string
  has_password: boolean
  /** 地址、用户名、密码都填过了 */
  configured: boolean
}

/** 寄存器系统里的一个产品 */
export interface RegmgrProduct {
  id: number | string
  name: string
  model: string
  /** 已停用的排在后面，界面上标出来 */
  active: boolean
  /** 启用的寄存器条数 */
  total: number
}

/** 一条寄存器（寄存器系统里的字段） */
export interface RegmgrRegister {
  id: number | string
  varName: string
  /** 中文名 */
  name: string
  /** 十进制 */
  address: number
  type: string
  len: number | null
  access: 'ro' | 'rw'
  /** "/" 表示没有单位 */
  unitSymbol: string
  note: string
  active: boolean
  /** 一级、二级分类的名字（2026-12-22 起清单里带着；没标的是空串） */
  cat1: string
  cat2: string
}

/** 清单里的一行：寄存器、对应出来的参数（字符串、字节数组这类是 null）、不能导入的原因（能导入是 null） */
export interface RegmgrItem {
  register: RegmgrRegister
  param: ParamDef | null
  problem: string | null
}

/** 测试连接的结果（后台放到工作线程里做，结果走 job.done） */
export interface RegmgrConnectionTest {
  ok: boolean
  /** 连接正常时那边的用户信息 */
  user?: { username: string; realName?: string }
  /** 连不上时的原因 */
  error?: string
}

export interface RegmgrImportResult {
  /** 导入成功的参数名 */
  added: string[]
  /** 没导入的：名字和原因 */
  skipped: { name: string; reason: string }[]
}

/** 国网配置波特率下拉里的一项：标准的是 0～3，用户自己加的 custom 是 true（2026-12-22 加的） */
export interface GwBaudOption {
  /** 写进设备的编码 */
  code: number
  /** 波特率（bps） */
  rate: number
  custom: boolean
}

/** 设备读写页、设备寄存器页上的一条读数：读失败 value 是 null、原因在 error；字节串参数的 value 是后台给的一段 HEX 文本 */
export interface DevRwValue {
  ok: boolean
  value: number | string | null
  error: string
}

/** 设备读写页某台设备的内容（后台按排好的次序给） */
export interface DevRwList {
  device_id: string
  params: ParamDef[]
  /** 卡片的次序（参数名） */
  layout: string[]
  /** 这份次序是用户自己拖出来的（能"恢复默认排列"） */
  custom: boolean
}

/** 写一个参数 / 一条寄存器的结果。写成了后台顺手读回来一个值（value），读不回来是 null、原因在 read_error */
export type WriteResult =
  | { ok: true; value: number | string | null; read_error: string }
  | { ok: false; error: string }

/** 一批读数（设备读写页、设备寄存器页）：键是参数名或寄存器的 id */
export interface DevRwReadResult {
  device_id: string
  /** 读到的时刻（Unix 毫秒） */
  at: number
  values: Record<string, DevRwValue>
}

/** 设备读写页"写入全部"的结果（2026-12-25）。results 是每条参数写成了没（sent 是假：前面的一条失败，这条没有写）；
 *  values 是写成了的那些顺手读回来的值。有一条不能写（只读的、值不合法的）时一条都不发：ok 是 false，原因在 errors（参数名 → 原因） */
export interface DevRwWriteAllResult {
  ok: boolean
  errors?: Record<string, string>
  results: Record<string, { ok: boolean; sent: boolean; error: string }>
  values: Record<string, DevRwValue>
  /** 读回的时刻（Unix 毫秒）；一条都没写时不带 */
  at?: number
}

/** 设备寄存器页里的一条寄存器（本机存着的清单；字段同 RegmgrRegister） */
export type DevRegsRegister = RegmgrRegister

/** 某台设备在设备寄存器页要的数据 */
export interface DevRegsView {
  device_id: string
  /** 型号：没选是空串 */
  model: { id: string; name: string }
  /** 清单是什么时候从寄存器管理系统取回来的（Unix 毫秒）；没存过清单是 null */
  fetched_at: number | null
  registers: DevRegsRegister[]
  /** 一级分类和各有几条，按在清单里第一次出现的次序（没标分类的 name 是空串） */
  categories: { name: string; count: number }[]
}

/** 本机存过寄存器清单的型号 */
export interface DevRegsProduct {
  id: string
  name: string
  model: string
  fetched_at: number
  total: number
}

/** 分类管理页的树：一级分类，children 是它下面的二级分类；used 是用着它的寄存器条数（本机清单里数的） */
export interface RegCategory {
  id: string
  name: string
  /** 上一级的 id；一级分类是空串 */
  parent: string
  used: number
  children?: RegCategory[]
}

/** 从寄存器管理系统取回来的分类，摊平成一级、二级；exists 是本机已经有同名的 */
export interface RegCategoryRemote {
  cat1: string
  /** 一级分类自己是空串 */
  cat2: string
  exists: boolean
}

/** 后台轮询（实时监控的数据来源）的状态 */
export interface PollState {
  running: boolean
  /** 正在轮询哪台设备 */
  device_id: string
  /** 轮询间隔（秒） */
  interval_s: number
  /** 轮询的参数个数 */
  param_count: number
}

/** 串口页终端的显示方式。2026-12-23 用户定的：保存下来的串口日志文件跟着这个开关走（终端选 ASCII 时文字帧写文字） */
export type SerialLogDisplay = 'ascii' | 'hex'

/** 串口日志的现状（串口页"日志保存"面板，2026-12-17）。设置存在后台的 config/serial_log.json，不分设备 */
export interface SerialLogStatus {
  /** 要不要自动保存（默认开） */
  auto_save: boolean
  /** 攒够多少兆写一个文件（默认 10，同旧界面写死的那个数） */
  max_mb: number
  max_bytes: number
  /** 档位有哪几个 */
  choices: number[]
  /** 后台此刻攒着多少字节（还没写进文件的） */
  buffered: number
  /** 日志文件所在的目录（数据目录下的 history/） */
  dir: string
  /** 目录里有几个串口日志文件、一共多大、最近一个叫什么 */
  files: number
  bytes: number
  last: string
  /** 最近一次写文件失败的原因（没有就是空串） */
  last_error: string
  /** 终端现在的显示方式（ASCII / HEX）：日志文件跟着它写（2026-12-23 用户定的） */
  display: SerialLogDisplay
}

/** "立即保存"写出来的那个文件 */
export interface SerialLogFile {
  ok: boolean
  auto: boolean
  path: string
  name: string
  bytes: number
  lines: number
}

export const api = {
  app: {
    info: () => call<AppInfo>('app.info')
  },
  serial: {
    listPorts: async () => (await call<{ ports: string[] }>('serial.list_ports')).ports,
    /** 连接串口。打不开时不抛错，返回 ok: false 和给用户看的原因 */
    connect: (settings: SerialSettings) => call<{ ok: boolean; error: string }>('serial.connect', { ...settings }),
    disconnect: () => call<{ ok: boolean }>('serial.disconnect'),
    getState: () => call<SerialState>('serial.get_state'),
    /**
     * 手动发送一帧，hex 形如 "01 03 00 00"。带上 entry（发送栏里填的内容、格式、行结束符）就把这一条记进发送历史
     * （发送栏里手动的、"扩展指令"面板里发的都记；2026-12-18 用户定的）
     */
    send: (hex: string, entry?: SendHistoryItem) =>
      call<{ ok: boolean }>(
        'serial.send',
        entry ? { hex, text: entry.text, format: entry.fmt, ending: entry.ending } : { hex }
      ),
    /**
     * 开始自动发送（2026-12-18）：这一帧先发一次，之后每隔 intervalMs 毫秒再发，切到别的页面照发，断开连接才停。
     * 这一条也记进发送历史。没连上串口、间隔小于 100 时抛错
     */
    autoStart: (frame: SendHistoryItem & { hex: string; intervalMs: number }) =>
      call<SerialAutoStatus>('serial.auto_start', {
        hex: frame.hex,
        interval_ms: frame.intervalMs,
        text: frame.text,
        format: frame.fmt,
        ending: frame.ending
      }),
    /** 关掉自动发送 */
    autoStop: () => call<SerialAutoStatus>('serial.auto_stop'),
    /** 改自动发送的间隔：开着就从现在起按新的算。小于 100 时抛错 */
    autoSetInterval: (intervalMs: number) =>
      call<SerialAutoStatus>('serial.auto_set_interval', { interval_ms: intervalMs }),
    /** 发送历史的列表，最近的在最上（2026-12-18） */
    sendHistory: async () => (await call<{ items: SendHistoryItem[] }>('serial.send_history')).items,
    /** 删掉一条（按内容） */
    sendHistoryRemove: async (text: string) =>
      (await call<{ items: SendHistoryItem[] }>('serial.send_history_remove', { text })).items,
    sendHistoryClear: async () => (await call<{ items: SendHistoryItem[] }>('serial.send_history_clear')).items,
    /** 扩展指令的列表，面板里的次序（2026-12-18 起存在数据目录的 config/ext_commands.json 里） */
    extCommands: async () => (await call<{ items: ExtCommandItem[] }>('serial.ext_commands')).items,
    /**
     * 整个列表换掉：添加、修改、删除、勾选、排序都是界面把整个列表送过来。写不进文件时抛错
     * （返回的是后台规范化之后的：指令、备注去掉了首尾空白）
     */
    extCommandsSet: async (items: ExtCommandItem[]) =>
      (await call<{ items: ExtCommandItem[] }>('serial.ext_commands_set', { items })).items
  },
  serialLog: {
    /** 串口日志的设置和现状 */
    get: () => call<SerialLogStatus>('serial_log.get'),
    /** 改"要不要自动保存"和"多少存一次"（至少给一个），存进后台的配置。返回改完之后的现状 */
    setSettings: (settings: { auto_save?: boolean; max_mb?: number }) =>
      call<SerialLogStatus>('serial_log.set_settings', settings),
    /** 把终端的 ASCII / HEX 开关告诉后台（日志文件跟着它写）。返回改完之后的现状 */
    setDisplay: (display: SerialLogDisplay) => call<SerialLogStatus>('serial_log.set_display', { display }),
    /** 立即保存：攒着的行写成一个文件（写完清空）。没有可存的会抛错 */
    saveNow: () => call<SerialLogFile>('serial_log.save_now')
  },
  device: {
    list: async () => (await call<{ devices: DeviceSummary[] }>('device.list')).devices,
    /** 切换"当前设备"（各个页面共用的那个选择） */
    setCurrent: async (deviceId: string) =>
      (await call<{ device_id: string }>('device.set_current', { device_id: deviceId })).device_id,
    add: async (fields: DeviceFields) => (await call<{ device: DeviceSummary }>('device.add', { ...fields })).device,
    update: async (deviceId: string, fields: DeviceFields) =>
      (await call<{ device: DeviceSummary }>('device.update', { device_id: deviceId, ...fields })).device,
    /** 删除设备，连同它的参数定义。返回删掉的台数 */
    delete: async (ids: string[]) =>
      (await call<{ deleted: number; device_id: string }>('device.delete', { ids })).deleted,
    /** 把一台设备上移或下移一位（次序是各页设备下拉框、总览列表共用的那一份）；已经在头上了返回 false */
    move: async (params: { device_id: string; direction: 'up' | 'down' }) =>
      (await call<{ moved: boolean }>('device.move', params)).moved,
    /** 只改设备的型号（设备寄存器页里给还没选型号的设备补选时用，2026-12-22 加的） */
    setModel: async (deviceId: string, modelId: string, modelName: string) =>
      (await call<{ device: DeviceSummary }>('device.set_model', { device_id: deviceId, model_id: modelId, model_name: modelName }))
        .device
  },
  param: {
    /** 某设备的参数；category 给 "采样参数" / "配置参数" 就只返回那一类 */
    list: async (params: { device_id?: string; category?: string }) =>
      (await call<{ params: ParamDef[] }>('param.list', params)).params,
    /** 新增一条参数定义；给了 originalName 就是修改那一条（可以顺便改名）。改的是关联着的参数时，关联着的设备上那一份一起改
     * （linked_devices 是跟着改的几台）；在其中某台上冲突就整次不保存 */
    save: (params: { device_id: string; param: ParamInput; original_name?: string }) =>
      call<{ ok: true; param: ParamDef; linked_devices?: string[] } | ParamRejection>('param.save', params),
    /** 写一个字节串参数（功能码 16 写多寄存器）：value 是 HEX 文本，长度要和参数的 len 一致（2026-12-21 加的） */
    writeParam: (deviceId: string | undefined, name: string, value: string) =>
      call<{ ok: true } | { ok: false; reason: string; lines: string[] }>('param.write',
        { device_id: deviceId, name, value }),
    delete: async (params: { device_id: string; names: string[] }) =>
      (await call<{ removed: number }>('param.delete', params)).removed,
    /** 上移、下移一位。返回是否真的移动了（已经在头或尾就不算） */
    move: async (params: { device_id: string; name: string; direction: 'up' | 'down'; category?: string }) =>
      (await call<{ moved: boolean }>('param.move', params)).moved,
    /** 可以关联到某台设备的参数：别的设备上的每一条定义（关联着的几份算一条）。每条带着它已在的设备和不能加的原因 */
    candidates: async (params: { device_id: string }) =>
      (await call<{ candidates: ParamCandidate[] }>('param.candidates', params)).candidates,
    /** 把别的设备上的参数关联到这台设备（以后是同一条定义）。要么全加、要么全不加：有一条加不了就返回 problems */
    link: (params: { device_id: string; items: { device_id: string; name: string }[] }) =>
      call<
        { ok: true; added: ParamDef[]; skipped: string[] } | { ok: false; problems: string[] }
      >('param.link', params),
    /** 解除一条参数的关联：这台设备上的那一份变成独立的，别的设备不动 */
    unlink: async (params: { device_id: string; name: string }) =>
      (await call<{ ok: true; param: ParamDef }>('param.unlink', params)).param,
  },
  policy: {
    get: () => call<{ policy: OfflinePolicy; defaults: OfflinePolicy }>('policy.get'),
    update: async (policy: OfflinePolicy) => (await call<{ policy: OfflinePolicy }>('policy.update', policy)).policy,
    /** 只改历史数据保留天数（0 是永久保留），策略里的其它项不动 */
    setRetention: async (days: number) => (await call<{ policy: OfflinePolicy }>('policy.set_retention', { days })).policy
  },
  alarms: {
    /** 还没确认的报警条数 */
    unackCount: async () => (await call<{ count: number }>('alarms.unack_count')).count,
    /** 报警记录，最新的在前 */
    list: (filter: AlarmFilter = {}) => call<{ alarms: AlarmRecord[]; unack_count: number }>('alarms.list', filter),
    /** 确认报警（不可逆）。返回这次真正确认的条数 */
    acknowledge: async (ids: number[]) =>
      (await call<{ updated: number; unack_count: number }>('alarms.acknowledge', { ids })).updated,
    delete: async (ids: number[]) => (await call<{ deleted: number; unack_count: number }>('alarms.delete', { ids })).deleted
  },
  history: {
    devices: async () => (await call<{ devices: HistoryDevice[] }>('history.devices')).devices,
    params: async (deviceId: string) =>
      (await call<{ params: HistoryParam[] }>('history.params', { device_id: deviceId })).params,
    /** 曲线数据。后台要扫过全段的采样，所以是任务：结果走 job.done */
    query: (query: HistoryQuery) => runJob<HistoryQueryResult>('history.query', query, HISTORY_JOB_TIMEOUT_MS),
    /** 把一段时间的采样导出成 CSV，写到 path（主进程"另存为"选的路径）。后台边读库边写，也是任务 */
    exportCsv: (query: HistoryQuery & { path: string }) =>
      runJob<HistoryExportResult>('history.export', query, HISTORY_JOB_TIMEOUT_MS),
    /** 删除前预览：有多少条采样、报警，其中未确认的报警几条 */
    count: (query: TimeRange & { device_id: string }) => call<HistoryCount>('history.count', query),
    /** 删除某设备（在某段时间内）的采样和报警。不可恢复 */
    delete: (query: TimeRange & { device_id: string }) =>
      call<{ samples: number; alarms: number; unack_count: number }>('history.delete', query),
    /** 按时间段清理（所有设备）之前先看一眼 */
    countRange: (range: Required<TimeRange>) => call<HistoryCount>('history.count_range', range),
    /** 删掉这段时间内所有设备的采样和报警。不可恢复 */
    deleteRange: (range: Required<TimeRange>) =>
      call<{ samples: number; alarms: number; unack_count: number }>('history.delete_range', range),
    /** 历史库的概况：条数、时间跨度、库文件大小 */
    summary: () => call<HistorySummary>('history.summary'),
    /** 按保留天数算，已经过期的采样、报警各有多少条 */
    expiredCount: (days: number) => call<{ samples: number; alarms: number }>('history.expired_count', { days }),
    /** 立即删掉过期的采样和报警。不可恢复 */
    purgeExpired: (days: number) => call<PurgeResult>('history.purge_expired', { days })
  },
  maintenance: {
    /** 数据目录下 config/ save/ history/ 各自占了多少空间 */
    storage: () => call<StorageUsage>('maintenance.storage'),
    /** 清理串口日志之前先看一眼。days 是保留最近几天，不给是 7 */
    scanLogs: (days?: number) => call<LogScan>('maintenance.scan_logs', { days }),
    /** 删掉 days 天之前保存的串口日志（只动 history/ 下我们自己命名的文件） */
    cleanLogs: (days?: number) => call<{ deleted: number; bytes: number }>('maintenance.clean_logs', { days }),
    /** 把诊断信息打成一个 zip，放在 save/diagnostics/ 下。不含模型配置（里面有 API Key） */
    exportDiagnostics: () => call<DiagnosticsFile>('maintenance.export_diagnostics')
  },
  model: {
    list: () => call<ModelsState>('model.list'),
    /** 新增一个提供商配置；给了 id 就是修改那一条（密钥留空就是不改）。启用一个会把其它的都取消启用 */
    save: (input: ModelInput) => call<ModelsState & { saved: ModelConfig }>('model.save', { ...input }),
    delete: (ids: string[]) => call<ModelsState & { deleted: number }>('model.delete', { ids }),
    /**
     * 测试连接（发一句"你好"）。要联网，后台放到工作线程里做：这里返回任务号，
     * 结果走 job.done（tag 是 model.test）。界面用 lib/jobs.ts 的 runJob 把两步连起来
     */
    test: (input: { id?: string; base_url: string; api_key: string; model: string }) =>
      call<{ job_id: number }>('model.test', { ...input })
  },
  assistant: {
    state: () => call<AssistantState>('assistant.state'),
    /**
     * 用户说了一句。回答要联网，后台放到工作线程里做：这里返回任务号，助手最终说的话走 job.done
     * （tag 是 assistant.send），中间调用了哪些工具走 ai.tool 事件。界面用 lib/jobs.ts 的 runJob 等结果
     */
    send: (text: string) => call<{ job_id: number }>('assistant.send', { text }),
    /** 清空对话历史 */
    clear: async () => (await call<{ messages: AssistantMessage[] }>('assistant.clear')).messages
  },
  regmgr: {
    /** 连接设置（密码是打码的） */
    configGet: () => call<RegmgrConfig>('regmgr.config_get'),
    /** 保存连接设置。密码留空就是不改（界面从来拿不到完整的密码） */
    configSave: (fields: { server_url: string; username: string; password: string }) =>
      call<RegmgrConfig>('regmgr.config_save', fields),
    /** 测试连接（登录一次，再问那边"我是谁"）。要联网，后台放到工作线程里做，结果走 job.done（tag 是 regmgr.test）。
     * 不给参数就用保存过的设置 */
    test: (fields?: { server_url?: string; username?: string; password?: string }) =>
      runJob<RegmgrConnectionTest>('regmgr.test', fields),
    /** 所有产品，已停用的排在后面。要联网，同上（tag 是 regmgr.products） */
    products: async () => (await runJob<{ products: RegmgrProduct[] }>('regmgr.products', undefined)).products,
    /** 某个产品名下启用的寄存器，每条带着对应出来的参数和能不能导入（tag 是 regmgr.registers） */
    registers: async (params: { device_id: string; product_id: string }) =>
      (await runJob<{ items: RegmgrItem[] }>('regmgr.registers', params)).items,
    /** 把勾选的寄存器导入成这台设备的参数。加不了的跳过并说清原因；导入之后两边不再联动（tag 是 regmgr.import） */
    import: (params: { device_id: string; product_id: string; register_ids: (string | number)[] }) =>
      runJob<RegmgrImportResult>('regmgr.import', params)
  },
  devrw: {
    /** 这一页的参数（关联到设备读写的）和它们的排列 */
    list: (deviceId: string) => call<DevRwList>('devrw.list', { device_id: deviceId }),
    /** 读这一页上的参数（names 给了只读那几条），地址挨着的并成一帧 */
    read: (deviceId: string, names?: string[]) => call<DevRwReadResult>('devrw.read', { device_id: deviceId, names }),
    /** 写一个参数：开关传 true / false（写 1 / 0），别的传写入框里的文字。写入不确认，结果直接返回 */
    write: (deviceId: string, name: string, value: boolean | string) =>
      call<WriteResult>('devrw.write', { device_id: deviceId, name, value }),
    /** "写入全部"：几条参数一起写（地址挨着的并成一帧，一帧失败就停），写成了的读回来。要发不少帧，放在任务里做（tag 是 devrw.write_all） */
    writeAll: (deviceId: string, items: { name: string; value: string }[]) =>
      runJob<DevRwWriteAllResult>('devrw.write_all', { device_id: deviceId, items }),
    /** 记下这台设备上卡片的排列（拖完就存） */
    layoutSave: async (deviceId: string, names: string[]) =>
      (await call<{ layout: string[]; custom: boolean }>('devrw.layout_save', { device_id: deviceId, names })).layout,
    /** 恢复默认排列（参数配置里的次序） */
    layoutReset: async (deviceId: string) =>
      (await call<{ layout: string[]; custom: boolean }>('devrw.layout_reset', { device_id: deviceId })).layout
  },
  devregs: {
    /** 本机存过寄存器清单的型号（不联网） */
    products: async () => (await call<{ products: DevRegsProduct[] }>('devregs.products')).products,
    /** 某台设备的寄存器清单（本机存着的那份，不联网） */
    load: (deviceId: string) => call<DevRegsView>('devregs.load', { device_id: deviceId }),
    /** 按设备的型号重新取一遍寄存器清单、存到本机。要联网，后台放到工作线程里做（tag 是 devregs.refresh） */
    refresh: (deviceId: string) => runJob<DevRegsView>('devregs.refresh', { device_id: deviceId }),
    /** 读清单里的寄存器：ids 给了只读那几条（寄存器的 id），不给读全部。读全部要发不少帧，同上（tag 是 devregs.read） */
    read: (deviceId: string, ids?: (string | number)[]) =>
      runJob<DevRwReadResult>('devregs.read', { device_id: deviceId, ids }),
    /** 写一条寄存器（value 是写入框里的文字）。写入不确认，结果直接返回 */
    write: (deviceId: string, id: string | number, value: string) =>
      call<WriteResult>('devregs.write', { device_id: deviceId, id, value })
  },
  regcats: {
    /** 两级分类的树，每一项带着用它的寄存器有几条 */
    list: async () => (await call<{ tree: RegCategory[] }>('regcats.list')).tree,
    /** 新建一个一级分类（parentId 不给），或者某个一级分类下面的二级分类。名字空了、重了会抛错 */
    create: (name: string, parentId?: string) =>
      call<{ item: RegCategory; tree: RegCategory[] }>('regcats.create', { name, parent_id: parentId }),
    rename: (id: string, name: string) => call<{ item: RegCategory; tree: RegCategory[] }>('regcats.rename', { id, name }),
    /** 删一个分类：下面还有二级分类的、还有寄存器在用的会抛错 */
    delete: (id: string) => call<{ removed: RegCategory; tree: RegCategory[] }>('regcats.delete', { id }),
    /** 取寄存器管理系统那边的分类树，标出本机有没有。要联网，同上（tag 是 regcats.preview） */
    preview: () => runJob<{ server: string; items: RegCategoryRemote[] }>('regcats.preview', undefined),
    /** 把勾选的并进来（二级分类要连它的一级分类一起给）。本机同一个一级分类下已有同名的不重复建 */
    import: (items: { cat1: string; cat2: string }[]) =>
      call<{ added: number; tree: RegCategory[] }>('regcats.import', { items })
  },
  poll: {
    /** 开始轮询（已经在轮询的话只换设备和间隔，下一轮生效）。串口没连上、没有采样参数时抛错 */
    start: (options: { device_id: string; interval_s: number }) => call<PollState>('poll.start', options),
    stop: () => call<PollState>('poll.stop'),
    getState: () => call<PollState>('poll.get_state')
  },
  gw: {
    /** 读表计通信标识。读回来的通信地址会记成这台设备现在的地址 */
    readComm: (deviceId?: string) => call<GwCommResult | GwFailure>('gw.read_comm', { device_id: deviceId }),
    /** 分四步写入表计通信标识（波特率 → 奇偶校验位 → 日期时间 → 通信地址）。全部成功后设备地址换成新的 */
    writeComm: (values: GwCommValues, deviceId?: string) =>
      call<GwCommResult | GwFailure>('gw.write_comm', { ...values, device_id: deviceId }),
    readDevice: (deviceId?: string) => call<GwDeviceResult | GwFailure>('gw.read_device', { device_id: deviceId }),
    readSensor: (deviceId?: string) => call<GwSensorStatus | GwFailure>('gw.read_sensor', { device_id: deviceId }),
    readRealtime: (deviceId?: string) => call<GwRealtime | GwFailure>('gw.read_realtime', { device_id: deviceId }),
    readThresholds: (deviceId?: string) => call<GwThresholds | GwFailure>('gw.read_thresholds', { device_id: deviceId }),
    /** 分四步写入阈值（报警节点 → 闭锁 1 → 闭锁 2 → 超压节点） */
    writeThresholds: (values: Omit<GwThresholds, 'ok' | 'log'>, deviceId?: string) =>
      call<GwThresholds | GwFailure>('gw.write_thresholds', { values, device_id: deviceId }),
    /** 波特率下拉的全表：标准的四项 + 用户自己加的（2026-12-22 加的） */
    baudOptions: async () => (await call<{ options: GwBaudOption[] }>('gw.baud_options')).options,
    /** 加一项自定义的（编码 0～255、不能重复；波特率是正整数）。不能加会抛错 */
    baudAdd: async (code: number, rate: number) =>
      (await call<{ options: GwBaudOption[] }>('gw.baud_add', { code, rate })).options,
    /** 删一项自己加的。有设备正在用这个代码的会抛错 */
    baudRemove: async (code: number) => (await call<{ options: GwBaudOption[] }>('gw.baud_remove', { code })).options
  }
}
