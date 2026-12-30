import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, DatePicker, Form, Input, InputNumber, Select } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import { CircleCheck, CircleDashed, CircleX, Pause, Play, Plus, Trash2 } from '../../components/icons'

import { api } from '../../api'
import type {
  GwBaudOption,
  GwCommValues,
  GwFailure,
  GwRealtime,
  GwSensorStatus,
  GwThresholds,
} from '../../api'
import { DeviceSelect } from '../../components/DeviceSelect'
import { Dialog, DialogBanner } from '../../components/Dialog'
import { ControlLabel, Metric, PageHeader, StatusTag, type Tone } from '../../components/ui'
import { clampRateValue, FREQ_UNITS, minRateValue, rateMs, type CollectRate } from '../../lib/collectRate'
import { useFeedback } from '../../lib/feedback'
import { errorText } from '../../lib/hmi'
import { useStore } from '../../lib/store'
import { collectRates, setCollectRate, type CollectCard } from '../../state/gwCollect'
import { currentDevice, devices, setCurrentDevice } from '../../state/devices'
import { refreshOverview } from '../../state/overview'
import { serialState } from '../../state/serial'
import { GwCard, GwTag, ReadButton, WriteButton, useDialogs } from './shared'

/**
 * 国网配置页：按国网协议读写设备的配置。左栏三张要写进设备的表（通信标识、基本信息、阈值），
 * 右栏两张设备报上来的实时数据（传感器状态、实时数据），可以自动采集。
 *
 * 内容的档次：
 *   一级  每张可写的卡片（通信标识、基本信息、阈值）有一个"写入"——这张卡片里唯一的主操作
 *   二级  实时两张卡片卡头下面的一行：采集频率、读取、自动采集（2026-12-21 起采集频率挪到"读取"前面、同一行）
 *   三级  状态标签（读取成功 / 读取失败 / 写入成功 / 写入失败、已采集 / 未采集）和更新时间
 *
 * 每张可写的卡片右上角的标签是最后一次读或写的结果（2026-12-20 用户提的，原来写的是"已同步 / 未同步"）：
 * 刚进页面是灰色的"未读取"，改了任何一个字段是黄色的"已修改"，读或写之后是成功（绿）或失败（红）。
 * 读和写成功后不弹框（2026-12-21 用户定的：结果看右上角的标签），写入前也不再确认（同天定的，三张表都直接写）；
 * 失败才弹框，里面带着原因和报文流水——现场排错要靠它，这一点沿用旧界面。串口没连接时点写入仍是先看预览、不写。
 * 表计 ID（H / D）可以直接改（2026-12-21 用户定的）：改完拆回厂商代码、版本标签、版本号、产品序列号四个字段再写（拆解在输入时就做，
 * 拆不开的边输边标红）；聚焦时可以停在空框（想先清空再粘贴自己的内容，12-21 中午定的），点到别处才回到按字段算的；
 * 读了或写了之后两个框回到设备里的值。
 * 还没读过传感器状态时显示"未采集"（旧界面默认显示红色的"异常"）。
 *
 * 自动采集按"采集频率"读（数值 + 单位，默认 1 s，最小 100 ms；lib/collectRate.ts），两张实时卡片各管各的。
 * 波特率下拉能自己加（2026-12-22 上午用户提的）：每一项写"编码（波特率X）"，用户加的带"自定义"标签、能删
 * （设备正在用的不能删），最下面一行"添加自定义波特率…"。记在这台电脑上（后台 config/gw_baud.json）。
 */

/**
 * 波特率下拉的选项：标准的四项 + 用户自己加的（2026-12-22 上午用户提的"表计通信标识的波特率新增 4（波特率 115200）
 * 作为用户扩展"）。进页面时问后台要全表（gw.baud_options）；标准的四项写在这里是没问到之前的底。
 * 每一项都写出编码：写进设备的是编码，光写 9600 看不出是哪个
 */
const STANDARD_BAUDS: GwBaudOption[] = [
  { code: 0, rate: 2400, custom: false },
  { code: 1, rate: 4800, custom: false },
  { code: 2, rate: 9600, custom: false },
  { code: 3, rate: 19200, custom: false },
]

/** 下拉里、待写入的明细里一项的文字：编码（波特率X）；设备读回来一个表里没有的代码时写明认不出 */
function baudText(item: GwBaudOption | undefined, code: number): string {
  return item ? `${code}（波特率${item.rate}）` : `${code}（未知波特率）`
}

/** 下拉里的一项（antd 的选项带着自己那几样） */
interface BaudChoice {
  value: number
  label: string
  custom: boolean
}

/**
 * "添加自定义波特率"的框（设计稿 07_国网配置.波特率.添加）：编码（0～255，不能和已有的重复）、波特率（串口支持的整数）。
 * 写进设备的是编码；写入成功后，上位机的串口跟着切到这个波特率（和标准的一样）。加完记在这台电脑上，下拉里立刻有
 */
function BaudAddDialog({
  existing,
  onClose,
  onAdded,
}: {
  existing: GwBaudOption[]
  onClose: () => void
  onAdded: (options: GwBaudOption[]) => Promise<void> | void
}) {
  const { message } = useFeedback()
  const toast = useRef(message)
  toast.current = message
  const [form] = Form.useForm<{ code: number; rate: number }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(values: { code: number; rate: number }): Promise<void> {
    setBusy(true)
    setError('')
    try {
      await onAdded(await api.gw.baudAdd(values.code, values.rate))
      toast.current.success(`已添加波特率 ${values.code}（${values.rate}）`)
      onClose()
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="添加自定义波特率"
      testId="gw-baud-add-dialog"
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" icon={<Plus />} loading={busy} onClick={() => form.submit()}>
            添加
          </Button>
        </>
      }
    >
      {error && <DialogBanner tone="danger">{error}</DialogBanner>}
      <p>设备的波特率代码和标准的 0～3 不一样时，在这里加一项。记在这台电脑上，下拉里带着"自定义"的标签。</p>
      <Form form={form} requiredMark={false} initialValues={{ code: 4, rate: 115200 }} onFinish={(values) => void submit(values)}>
        <div className="flex flex-col gap-2">
          <div className="flex items-start gap-2">
            <span className="w-[60px] shrink-0 leading-9">编码</span>
            <Form.Item
              name="code"
              className="mb-0!"
              rules={[
                { required: true, message: '请填写编码' },
                { type: 'integer', min: 0, max: 255, message: '编码要在 0 到 255 之间' },
                {
                  validator: (_, value: number) =>
                    existing.some((item) => item.code === value)
                      ? Promise.reject(new Error(`编码 ${value} 已经有了（${baudText(existing.find((item) => item.code === value), value)}）`))
                      : Promise.resolve(),
                },
              ]}
            >
              <InputNumber style={{ width: 160 }} min={0} max={255} precision={0} aria-label="编码" />
            </Form.Item>
          </div>
          <div className="flex items-start gap-2">
            <span className="w-[60px] shrink-0 leading-9">波特率</span>
            <Form.Item
              name="rate"
              className="mb-0!"
              rules={[
                { required: true, message: '请填写波特率' },
                { type: 'integer', min: 50, max: 4_000_000, message: '波特率要是 50 到 4000000 之间的整数' },
              ]}
            >
              <InputNumber style={{ width: 160 }} min={50} max={4_000_000} precision={0} aria-label="波特率" addonAfter="bps" />
            </Form.Item>
          </div>
        </div>
      </Form>
      <p className="text-xs leading-[18px] text-fg-secondary">
        写进设备的是编码；写入成功后，上位机的串口跟着切到这个波特率。编码 0～255，不能和已有的重复。
      </p>
    </Dialog>
  )
}
/** 奇偶校验位代码 → 显示 */
const PARITIES = [
  { value: 0, label: '无校验' },
  { value: 1, label: '奇校验' },
  { value: 2, label: '偶校验' },
]
/** 传感器状态的九个框：显示的名字、对话框里的全名、对应的字段（顺序固定） */
const SENSOR_KEYS = [
  'leak_alarm',
  'liquefaction_alarm',
  'lock2_wiring_fault',
  'lock1_wiring_fault',
  'alarm_wiring_fault',
  'lock2_action',
  'lock1_action',
  'alarm_action',
  'overpressure_alarm',
] as const
const SENSOR_NAMES = [
  '泄漏',
  '液化',
  '闭锁2接线',
  '闭锁1接线',
  '报警接线',
  '闭锁2动作',
  '闭锁1动作',
  '报警动作',
  '超压报警',
]
/** 温度压力密度数据：字段、显示名、单位、小数位 */
const REALTIME = [
  { key: 'density', label: '密度值', unit: 'MPa', decimals: 4 },
  { key: 'temp', label: '温度值', unit: '℃', decimals: 2 },
  { key: 'pressure', label: '相对压力', unit: 'MPa', decimals: 4 },
  { key: 'water', label: '微水', unit: 'ppm', decimals: 2 },
] as const
/** 阈值的四个字段 */
const THRESHOLDS = [
  { key: 'alarm', label: '报警节点阈值' },
  { key: 'lock1', label: '闭锁1阈值' },
  { key: 'lock2', label: '闭锁2阈值' },
  { key: 'overpress', label: '超压节点阈值' },
] as const
type ThresholdKey = (typeof THRESHOLDS)[number]['key']
/**
 * 读取时设备返回"无效 / 未启用"（全 FF）的阈值在输入框里显示成这个（2026-12-20 用户提的，原来显示 ------）；
 * 写入时原样保留设备的无效标记
 */
const INVALID = 'NaN'

/**
 * 三张可写的表右上角的标签：最后一次读或写的结果。改了字段是"已修改"，刚进页面是"未读取"
 * （2026-12-20 用户提的，原来写的是"已同步 / 未同步"）
 */
type FormState = 'unread' | 'modified' | 'read-ok' | 'read-fail' | 'write-ok' | 'write-fail'
const FORM_TAGS: Record<FormState, { text: string; tone: Tone }> = {
  unread: { text: '未读取', tone: 'muted' },
  modified: { text: '已修改', tone: 'warn' },
  'read-ok': { text: '读取成功', tone: 'ok' },
  'read-fail': { text: '读取失败', tone: 'danger' },
  'write-ok': { text: '写入成功', tone: 'ok' },
  'write-fail': { text: '写入失败', tone: 'danger' },
}

interface CommForm {
  addr: number
  baud_code: number
  parity_code: number
  datetime: Dayjs
}

interface DeviceForm {
  model: string
  vendor: string
  ver_label: string
  ver_num: string
  serial: number
}

type ThresholdForm = Record<ThresholdKey, string>


/** 现在的时刻 HH:MM:SS（卡片上"更新：…"、"更新于 …"用的） */
const clock = (): string => new Date().toLocaleTimeString('sv-SE')

/**
 * "自动采集"：按采集频率（intervalMs，默认 1 秒）读，读了就交给 onData。不重叠：上一次没回来就跳过这一轮
 */
function useAutoRead<T extends { ok: true }>(
  active: boolean,
  read: (deviceId: string) => Promise<T | GwFailure>,
  onData: (value: T) => void,
  intervalMs: number
): { status: 'idle' | 'live' | 'lost'; time: string } {
  const [status, setStatus] = useState<'idle' | 'live' | 'lost'>('idle')
  const [time, setTime] = useState('')
  const latest = useRef({ read, onData })
  latest.current = { read, onData }
  const inFlight = useRef(false)

  useEffect(() => {
    if (!active) return
    let cancelled = false
    const tick = async (): Promise<void> => {
      if (inFlight.current) return
      // 没连接串口时读不到：标成"未采集"，不去占串口
      if (!serialState.get()?.connected) {
        setStatus('lost')
        return
      }
      const deviceId = currentDevice.get()
      if (!deviceId) return
      inFlight.current = true
      try {
        const result = await latest.current.read(deviceId)
        if (cancelled) return
        if (result.ok) {
          latest.current.onData(result)
          setStatus('live')
          setTime(new Date().toLocaleTimeString('sv-SE'))
        } else {
          setStatus('lost')
        }
      } catch {
        if (!cancelled) setStatus('lost')
      } finally {
        inFlight.current = false
      }
    }
    setStatus('live')
    void tick()
    // 换了采集频率：定时器按新的间隔重起（正在读的那一轮不受影响）
    const timer = window.setInterval(() => void tick(), intervalMs)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [active, intervalMs])

  return { status, time }
}

export function GwConfigPage() {
  const dialogs = useDialogs()
  const connected = useStore(serialState)?.connected ?? false
  const deviceId = useStore(currentDevice)
  const deviceList = useStore(devices)
  const [commForm] = Form.useForm<CommForm>()
  const [deviceForm] = Form.useForm<DeviceForm>()
  const [thresholdForm] = Form.useForm<ThresholdForm>()
  /** 三张可写的表各自标签的状态（最后一次读或写的结果，见 FORM_TAGS） */
  const [commState, setCommState] = useState<FormState>('unread')
  const [deviceState, setDeviceState] = useState<FormState>('unread')
  const [thresholdState, setThresholdState] = useState<FormState>('unread')
  /**
   * 读回来（或写进去）的表计 ID：设备里是什么就显示什么，直到用户改了任何一个字段才换成按表单里的字段算的。
   * 设备里的版本标签、版本号超出生成规则时表单的字段表示不出来（退回 a / 01），按字段算的和设备里的对不上
   */
  const [readIds, setReadIds] = useState<{ h: string; d: string } | null>(null)
  /** 两张实时卡片各自的采集频率（记在本机） */
  const rates = useStore(collectRates)
  /** 三张表各自最后一次读或写成功的时间（卡片右上角的"更新：…"） */
  const [commAt, setCommAt] = useState('')
  const [deviceAt, setDeviceAt] = useState('')
  const [thresholdAt, setThresholdAt] = useState('')
  /** 正在做的那一个操作（同一时间只做一个，按钮各自显示进行中） */
  const [busy, setBusy] = useState<string | null>(null)
  /** 波特率下拉的全表（标准的 + 用户自己加的）；"添加自定义波特率"的框开没开 */
  const [bauds, setBauds] = useState<GwBaudOption[]>(STANDARD_BAUDS)
  const [baudAdding, setBaudAdding] = useState(false)
  const [sensor, setSensor] = useState<GwSensorStatus | null>(null)
  const [sensorAuto, setSensorAuto] = useState(false)
  /** 传感器类型标识：只有读设备基本信息时才返回 */
  const [sensorType, setSensorType] = useState('')
  const [realtime, setRealtime] = useState<GwRealtime | null>(null)
  /** 实时数据最后一次读到的时刻：手动"读取"和自动采集都记（读数格状态行的"更新于 …"用它。
   * 2026-12-29 修的：以前只在自动采集时记，手动读了"更新于"后面是空的） */
  const [realtimeAt, setRealtimeAt] = useState('')
  const [realtimeAuto, setRealtimeAuto] = useState(false)
  const sensorRead = useAutoRead<GwSensorStatus>(
    sensorAuto,
    (id) => api.gw.readSensor(id),
    setSensor,
    rateMs(rates.sensor)
  )
  const realtimeRead = useAutoRead<GwRealtime>(
    realtimeAuto,
    (id) => api.gw.readRealtime(id),
    (value) => {
      setRealtime(value)
      setRealtimeAt(clock())
    },
    rateMs(rates.realtime)
  )
  /** 进入页面时的时间（日期时间字段的初始值） */
  const openedAt = useMemo(() => dayjs(), [])

  // 波特率的全表进页面时问一次；问不到就用标准的四项
  useEffect(() => {
    api.gw
      .baudOptions()
      .then(setBauds)
      .catch(() => undefined)
  }, [])

  /** 删一项自己加的波特率。后台会拦：标准的删不了，有设备正在用这个代码的也删不了 */
  async function removeBaud(code: number): Promise<void> {
    try {
      setBauds(await api.gw.baudRemove(code))
    } catch (failure) {
      dialogs.error('删除失败', errorText(failure))
    }
  }

  const slave = deviceList.find((device) => device.id === deviceId)?.slave_id
  /** 三张表的表单：标签在左（名称宽度 + 12 的间隔，写在各张表的 labelCol 里），一行两个字段 */
  const formLayout = (labelWidth: number) => ({
    layout: 'horizontal' as const,
    labelAlign: 'left' as const,
    labelCol: { flex: `${labelWidth + 12}px` },
    wrapperCol: { flex: 'auto' },
    requiredMark: false,
    className: 'form-rows form-label-12',
  })

  /** 读或写没成时，三张可写的表的标签各改成什么：按 key 的前缀认（成功的时候在各处的 onOk 里改） */
  function failOf(key: string, action: '读取' | '写入'): void {
    const state: FormState = action === '读取' ? 'read-fail' : 'write-fail'
    if (key.startsWith('comm-')) setCommState(state)
    else if (key.startsWith('device-')) setDeviceState(state)
    else if (key.startsWith('threshold-')) setThresholdState(state)
  }

  /**
   * 跑一次读或写：成功交给 onOk，失败（没有设备、没连接、设备没应答、值不合法）弹出原因和明细；
   * 三张可写的表失败了要改右上角的标签（failOf）
   */
  async function run<T extends { ok: true }>(
    key: string,
    action: '读取' | '写入',
    request: () => Promise<T | GwFailure>,
    onOk: (result: T) => void
  ): Promise<void> {
    if (!deviceId) {
      failOf(key, action)
      dialogs.error(`${action}失败`, '没有设备：先在设备管理里添加一台设备。')
      return
    }
    if (!connected) {
      failOf(key, action)
      dialogs.error(`${action}失败`, `串口未连接：连接串口后才能${action}。`)
      return
    }
    setBusy(key)
    try {
      const result = await request()
      if (!result.ok) {
        failOf(key, action)
        // 写入失败时后台给的原因是"第几步、哪一步、为什么"
        const write = action === '写入'
        dialogs.error(`${action}失败`, write ? `${result.reason}，后面的步骤没有执行。` : result.reason, result.lines)
      } else {
        onOk(result)
      }
    } catch (error) {
      failOf(key, action)
      dialogs.error(`${action}失败`, errorText(error))
    } finally {
      setBusy(null)
    }
  }

  async function changeDevice(next: string | undefined): Promise<void> {
    if (!next) return
    try {
      await setCurrentDevice(next)
    } catch (error) {
      dialogs.error('切换设备失败', errorText(error))
    }
  }

  // ===== 表计通信标识 =====

  async function readComm(): Promise<void> {
    await run(
      'comm-read',
      '读取',
      () => api.gw.readComm(deviceId),
      (result) => {
        const [year, month, day, hour, minute, second] = result.datetime
        const when = dayjs(new Date(year, month - 1, day, hour, minute, second))
        commForm.setFieldsValue({
          addr: result.addr,
          baud_code: result.baud_code,
          parity_code: result.parity_code,
          // 设备返回的日期 / 时间不对时退回当前时间
          datetime: when.isValid() ? when : dayjs(),
        })
        setCommState('read-ok')
        setCommAt(clock())
        // 读回来的地址就是设备现在的地址，设备列表里的从站地址跟着变
        void refreshOverview()
      }
    )
  }

  async function writeComm(): Promise<void> {
    let values: CommForm
    try {
      values = await commForm.validateFields()
    } catch {
      return // 表单已经把问题标在字段上了
    }
    const payload: GwCommValues = {
      addr: values.addr,
      baud_code: values.baud_code,
      parity_code: values.parity_code,
      datetime: [
        values.datetime.year(),
        values.datetime.month() + 1,
        values.datetime.date(),
        values.datetime.hour(),
        values.datetime.minute(),
        values.datetime.second(),
      ],
    }
    const lines = [
      `从机地址（当前）：${slave ?? '—'}`,
      `通信地址（待写入）：${payload.addr}`,
      `波特率：${baudText(bauds.find((item) => item.code === payload.baud_code), payload.baud_code)}`,
      `奇偶校验位：${PARITIES.find((item) => item.value === payload.parity_code)?.label ?? payload.parity_code}`,
      `日期时间：${values.datetime.format('YYYY-MM-DD HH:mm:ss')}`,
    ]
    if (!connected) {
      dialogs.info('待写入的国网协议参数（预览）', '串口未连接，以下参数还没有写入设备。', lines)
      return
    }
    // 2026-12-21 用户定的：写入前不再确认，直接写（通信地址、波特率写错设备可能联系不上，写之前自己核对）
    await run(
      'comm-write',
      '写入',
      () => api.gw.writeComm(payload, deviceId),
      () => {
        setCommState('write-ok')
        setCommAt(clock())
        void refreshOverview()
      }
    )
  }

  // ===== 设备基本信息标识 =====

  async function readDevice(): Promise<void> {
    await run(
      'device-read',
      '读取',
      () => api.gw.readDevice(deviceId),
      (result) => {
        // 这卡只读（2026-12-21 中午起设备侧基本信息不可写）：读回来的值只拿来显示，表计 ID 显示设备里的原值
        deviceForm.setFieldsValue({
          model: result.model,
          vendor: result.vendor_hex,
          ver_label: result.ver_label,
          ver_num: result.ver_num,
          serial: result.serial,
        })
        setReadIds({ h: result.meter_id_h, d: result.meter_id_d })
        setSensorType(result.sensor_type)
        setDeviceState('read-ok')
        setDeviceAt(clock())
      }
    )
  }

  // ===== 传感器状态、温度压力密度数据 =====

  async function readSensor(): Promise<void> {
    await run(
      'sensor-read',
      '读取',
      () => api.gw.readSensor(deviceId),
      (result) => {
        setSensor(result)
      }
    )
  }

  async function readRealtime(): Promise<void> {
    await run(
      'realtime-read',
      '读取',
      () => api.gw.readRealtime(deviceId),
      (result) => {
        setRealtime(result)
        setRealtimeAt(clock())
      }
    )
  }

  // ===== 阈值 =====

  async function readThresholds(): Promise<void> {
    await run(
      'threshold-read',
      '读取',
      () => api.gw.readThresholds(deviceId),
      (result) => {
        thresholdForm.setFieldsValue(
          Object.fromEntries(
            THRESHOLDS.map(({ key }) => [key, result[key] === null ? INVALID : (result[key] as number).toFixed(4)])
          ) as ThresholdForm
        )
        setThresholdState('read-ok')
        setThresholdAt(clock())
      }
    )
  }

  async function writeThresholds(): Promise<void> {
    let text: ThresholdForm
    try {
      text = await thresholdForm.validateFields()
    } catch {
      return
    }
    const values = Object.fromEntries(
      THRESHOLDS.map(({ key }) => [key, text[key] === INVALID ? null : Number(text[key])])
    ) as Omit<GwThresholds, 'ok' | 'log'>
    const shown = THRESHOLDS.map(
      ({ key, label }) => `${label}：${values[key] === null ? 'FFFFFFFF（无效 / 未配置）' : text[key]}`
    )
    if (!connected) {
      dialogs.info('待写入的阈值（预览）', '串口未连接，以下阈值还没有写入设备。', shown)
      return
    }
    // 2026-12-21 用户定的：写入前不再确认，直接写
    await run(
      'threshold-write',
      '写入',
      () => api.gw.writeThresholds(values, deviceId),
      () => {
        setThresholdState('write-ok')
        setThresholdAt(clock())
      }
    )
  }

  /** 三张可写的表右上角的标签：最后一次读或写的结果（FORM_TAGS） */
  const formTag = (state: FormState) => {
    const tag = FORM_TAGS[state]
    return <GwTag tone={tag.tone}>{tag.text}</GwTag>
  }
  // 采集中：主色的标签里带着最后一轮的时间；没在采集时黄色标签写原因
  const collectTag = (active: boolean, read: { status: 'idle' | 'live' | 'lost'; time: string }) =>
    active && read.status === 'live' && read.time ? (
      <GwTag tone="primary">采集中 · {read.time}</GwTag>
    ) : (
      <GwTag tone="warn">{active || read.status === 'idle' ? '未采集' : '已停止'}</GwTag>
    )
  // 一个传感器节点的状态：读过了是"正常 / 异常"，还没读是"未采集"（旧界面没读时显示红色的"异常"，这里不沿用）
  const sensorTag = (fault: boolean | undefined) =>
    fault === undefined ? (
      <StatusTag tone="muted">未采集</StatusTag>
    ) : fault ? (
      <StatusTag tone="danger">异常</StatusTag>
    ) : (
      <StatusTag tone="ok">正常</StatusTag>
    )
  const sensorIcon = (fault: boolean | undefined) => {
    if (fault === undefined) return <CircleDashed size={16} className="text-fg-muted" />
    return fault ? (
      <CircleX size={16} style={{ color: 'var(--color-danger)' }} />
    ) : (
      <CircleCheck size={16} style={{ color: 'var(--color-success)' }} />
    )
  }
  /** 两张可写的表（通讯标识、阈值设置）卡头右边："更新"时间（读过或写过才有）、读取、写入 */
  const formExtra = (at: string, readKey: string, writeKey: string, read: () => void, write: () => void) => (
    <>
      {at && <span className="text-xs text-fg-secondary">更新：{at}</span>}
      <ReadButton onClick={read} loading={busy === readKey} />
      <WriteButton onClick={write} loading={busy === writeKey} />
    </>
  )
  /** 设备基本信息标识是只读卡（2026-12-21 中午起，设备侧这块不可写）：卡头右边只有更新时间和读取 */
  const readExtra = (at: string, readKey: string, read: () => void) => (
    <>
      {at && <span className="text-xs text-fg-secondary">更新：{at}</span>}
      <ReadButton onClick={read} loading={busy === readKey} />
    </>
  )
  /**
   * 实时两张卡片卡头下面的一行：采集频率 [数值] [单位]、读取、自动采集（2026-12-21 用户定的：采集频率挪到"读取"前面、
   * 和它同一行；原来频率自己占一行、读取在卡头）。两张卡片各管各的。
   * 数值框填的是这个单位下的数；单位换了数值不动，不到这个单位的最小值时由组件库夹上去
   */
  const liveBar = (
    card: CollectCard,
    title: string,
    readKey: string,
    read: () => void,
    active: boolean,
    toggle: (next: boolean) => void
  ) => {
    const rate: CollectRate = rates[card]
    return (
      <>
        <span className="text-xs text-fg-secondary">采集频率</span>
        <InputNumber
          size="small"
          style={{ width: 72 }}
          min={minRateValue(rate.unit)}
          max={999999}
          step={rate.unit === 'ms' ? 100 : 1}
          value={rate.value}
          // 正在输入的空、0 不记（失焦时组件库会按最小值收回去）
          onChange={(value) => {
            if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
              setCollectRate(card, { value, unit: rate.unit })
            }
          }}
          aria-label={`${title}的采集频率`}
          data-testid={`${card}-rate-value`}
        />
        <Select
          size="small"
          style={{ width: 88 }}
          value={rate.unit}
          options={FREQ_UNITS.map((unit) => ({ value: unit, label: unit }))}
          onChange={(unit) => setCollectRate(card, { value: clampRateValue(unit, rate.value), unit })}
          aria-label={`${title}的采集频率单位`}
          data-testid={`${card}-rate-unit`}
        />
        <ReadButton onClick={read} loading={busy === readKey} />
        {active ? (
          <Button size="small" type="text" danger icon={<Pause />} onClick={() => toggle(false)}>
            停止采集
          </Button>
        ) : (
          <Button size="small" type="text" icon={<Play />} onClick={() => toggle(true)}>
            自动采集
          </Button>
        )}
      </>
    )
  }

  const deviceName = deviceList.find((item) => item.id === deviceId)?.name

  return (
    <div className="page h-full">
      <PageHeader
        title="国网配置"
        subtitle={deviceName ? `${deviceName} · 国网协议的参数、信息和实时数据` : '国网协议的参数、信息和实时数据'}
        actions={[
          <ControlLabel key="label">设备</ControlLabel>,
          <DeviceSelect
            key="select"
            ariaLabel="国网配置的设备"
            value={deviceId}
            onChange={(next) => void changeDevice(next)}
            width={200}
          />,
        ]}
      />
      {/* 左栏 520 放三张表，右栏放剩下的；两栏都只包住自己的内容，长了整页滚动（设计稿） */}
      <div className="grid items-start gap-4" style={{ gridTemplateColumns: '520px minmax(0, 1fr)' }}>
        <div className="flex flex-col gap-4">
          <GwCard
            title="表计通信标识"
            tag={formTag(commState)}
            extra={formExtra(
              commAt,
              'comm-read',
              'comm-write',
              () => void readComm(),
              () => void writeComm()
            )}
          >
            <Form<CommForm>
              name="gw-comm"
              form={commForm}
              {...formLayout(72)}
              initialValues={{
                addr: 1,
                baud_code: 2,
                parity_code: 0,
                datetime: openedAt,
              }}
              onValuesChange={() => setCommState('modified')}
            >
              {/* 通信地址窄一点（184），波特率占剩下的：下拉框里要放得下"4（波特率115200）"（设计稿写的是 208，
                  实际字体比设计稿宽，208 时选了 115200 会被截成"4（波特率1152…"） */}
              <div className="grid grid-cols-[184px_minmax(0,1fr)] gap-x-6">
                <Form.Item
                  name="addr"
                  label="通信地址"
                  rules={[
                    { required: true, message: '填 1 到 247 之间的整数' },
                    {
                      type: 'integer',
                      min: 1,
                      max: 247,
                      message: '通信地址必须是 1 到 247 之间的整数',
                    },
                  ]}
                >
                  <InputNumber style={{ width: '100%' }} min={1} max={247} precision={0} aria-label="通信地址" />
                </Form.Item>
                <Form.Item name="baud_code" label="波特率">
                  <Select<number, BaudChoice>
                    aria-label="波特率"
                    style={{ width: '100%' }}
                    popupMatchSelectWidth={false}
                    options={bauds.map((item) => ({ value: item.code, label: baudText(item, item.code), custom: item.custom }))}
                    optionRender={(option) => (
                      // 自己加的带"自定义"标签，右边是"删除"（只删这一项，设备正在用的后台会拦）
                      <div className="flex w-full items-center gap-2" data-baud-code={option.value}>
                        <span className="flex-1">{option.label}</span>
                        {option.data.custom && <StatusTag tone="muted">自定义</StatusTag>}
                        {option.data.custom && (
                          <Button
                            size="small"
                            type="text"
                            danger
                            icon={<Trash2 />}
                            aria-label={`删除波特率 ${option.label}`}
                            onClick={(event) => {
                              event.stopPropagation()
                              void removeBaud(Number(option.value))
                            }}
                          />
                        )}
                      </div>
                    )}
                    dropdownRender={(menu) => (
                      <>
                        {menu}
                        <Button
                          type="text"
                          size="small"
                          className="w-full justify-start!"
                          icon={<Plus />}
                          onClick={() => setBaudAdding(true)}
                        >
                          添加自定义波特率…
                        </Button>
                      </>
                    )}
                  />
                </Form.Item>
              </div>
              <div className="grid grid-cols-2 gap-x-6">
                <Form.Item name="parity_code" label="奇偶校验位">
                  <Select options={PARITIES} aria-label="奇偶校验位" />
                </Form.Item>
                <Form.Item name="datetime" label="日期时间" rules={[{ required: true, message: '选一个日期时间' }]}>
                  {/* 不带日历小图标（设计稿没有，框也窄）；点进去照样能选日期和时间 */}
                  <DatePicker
                    showTime={{ format: 'HH:mm' }}
                    format="YYYY-MM-DD HH:mm"
                    suffixIcon={null}
                    style={{ width: '100%' }}
                    aria-label="日期时间"
                  />
                </Form.Item>
              </div>
            </Form>
          </GwCard>

          <GwCard
            title="设备基本信息标识"
            tag={formTag(deviceState)}
            extra={readExtra(deviceAt, 'device-read', () => void readDevice())}
          >
            <Form<DeviceForm> name="gw-device" form={deviceForm} {...formLayout(84)}>
              {/* 整卡只读（2026-12-21 中午他弄清设备侧基本信息不可写）：读回来的值只拿来显示。六项一个网格，三行，行之间也是 12 */}
              <div className="grid grid-cols-2 gap-x-6 gap-y-3">
                <Form.Item name="model" label="设备型号">
                  <Input readOnly className="gw-readonly" placeholder="读取后显示" aria-label="设备型号" />
                </Form.Item>
                <Form.Item name="vendor" label="厂商代码">
                  <Input readOnly className="gw-readonly font-mono" placeholder="读取后显示" aria-label="厂商代码" />
                </Form.Item>
                <Form.Item name="ver_label" label="版本标签">
                  <Input readOnly className="gw-readonly" placeholder="读取后显示" aria-label="版本标签" />
                </Form.Item>
                <Form.Item name="ver_num" label="版本号">
                  <Input readOnly className="gw-readonly" placeholder="读取后显示" aria-label="版本号" />
                </Form.Item>
                <Form.Item name="serial" label="产品序列号">
                  <Input readOnly className="gw-readonly" placeholder="读取后显示" aria-label="产品序列号" />
                </Form.Item>
                <Form.Item label="传感器类型">
                  <Input
                    readOnly
                    className="gw-readonly"
                    value={sensorType}
                    placeholder="读取后显示"
                    aria-label="传感器类型"
                  />
                </Form.Item>
              </div>
              {/* 表计 ID 两个框显示设备里读回来的原值（readIds）。各占一整行；名称比上面三行的长 12 */}
              <div>
                <Form.Item label="表计 ID（H）" labelCol={{ flex: '108px' }}>
                  <Input
                    readOnly
                    className="gw-readonly font-mono"
                    value={readIds ? readIds.h : ''}
                    placeholder="读取后显示"
                    aria-label="表计 ID（H）"
                  />
                </Form.Item>
              </div>
              <div>
                <Form.Item label="表计 ID（D）" labelCol={{ flex: '108px' }}>
                  <Input
                    readOnly
                    className="gw-readonly font-mono"
                    value={readIds ? readIds.d : ''}
                    placeholder="读取后显示"
                    aria-label="表计 ID（D）"
                  />
                </Form.Item>
              </div>
            </Form>
          </GwCard>

          <GwCard
            title="阈值设置"
            tag={formTag(thresholdState)}
            extra={formExtra(
              thresholdAt,
              'threshold-read',
              'threshold-write',
              () => void readThresholds(),
              () => void writeThresholds()
            )}
          >
            <Form<ThresholdForm>
              name="gw-threshold"
              form={thresholdForm}
              {...formLayout(96)}
              initialValues={{ alarm: '', lock1: '', lock2: '', overpress: '' }}
              onValuesChange={() => setThresholdState('modified')}
            >
              {([0, 2] as const).map((start) => (
                <div key={start} className="grid grid-cols-2 gap-x-6">
                  {THRESHOLDS.slice(start, start + 2).map(({ key, label }) => (
                    <Form.Item
                      key={key}
                      name={key}
                      label={label}
                      rules={[
                        {
                          required: true,
                          message: `填一个数字，或保持 ${INVALID} 表示不修改`,
                        },
                        {
                          validator: (_, value: string) =>
                            value === INVALID || !Number.isNaN(Number(value))
                              ? Promise.resolve()
                              : Promise.reject(new Error('不是有效的数字')),
                        },
                      ]}
                    >
                      <Input placeholder={label} aria-label={label} />
                    </Form.Item>
                  ))}
                </div>
              ))}
            </Form>
          </GwCard>
        </div>

        <div className="flex flex-col gap-4">
          <GwCard
            title="传感器状态"
            tag={collectTag(sensorAuto, sensorRead)}
            toolbar={liveBar('sensor', '传感器状态', 'sensor-read', () => void readSensor(), sensorAuto, setSensorAuto)}
          >
            <div className="grid grid-cols-2 gap-2">
              {SENSOR_KEYS.map((key, index) => (
                // 九个节点两两一行，最后一个自己占一整行（设计稿）
                <div
                  key={key}
                  data-testid={`sensor-${key}`}
                  className={`flex h-10 items-center gap-2 rounded-md px-3${index % 2 === 0 && index === SENSOR_KEYS.length - 1 ? ' col-span-2' : ''}`}
                  style={{ background: 'var(--color-alt)' }}
                >
                  {sensorIcon(sensor ? sensor[key] : undefined)}
                  <span className="min-w-0 flex-1 truncate text-sm">{SENSOR_NAMES[index]}</span>
                  {sensorTag(sensor ? sensor[key] : undefined)}
                </div>
              ))}
            </div>
          </GwCard>

          <GwCard
            title="实时数据"
            tag={collectTag(realtimeAuto, realtimeRead)}
            toolbar={liveBar(
              'realtime',
              '实时数据',
              'realtime-read',
              () => void readRealtime(),
              realtimeAuto,
              setRealtimeAuto
            )}
          >
            <div className="grid grid-cols-2 gap-3">
              {REALTIME.map((metric) => {
                const value = realtime?.[metric.key]
                return (
                  <Metric
                    key={metric.key}
                    label={metric.label}
                    unit={metric.unit}
                    // 设备没启用这一项时回全 FF（NaN）：照实显示 NaN，和别的格一样带"更新于"（2026-12-20 用户提的显示 NaN，
                    // 原来显示 --；2026-12-29 用户定的去掉那行"读取失败"的红字：从机就是没启用，回全 FF 是对的，不算读失败）
                    value={value == null ? 'NaN' : value.toFixed(metric.decimals)}
                    status={realtime ? `更新于 ${realtimeAt}` : '还没有读到数据'}
                    testId={`realtime-${metric.key}`}
                  />
                )
              })}
            </div>
          </GwCard>
        </div>
      </div>
      {/* "添加自定义波特率"的框：只在打开的时候挂着 */}
      {baudAdding && (
        <BaudAddDialog
          existing={bauds}
          onClose={() => setBaudAdding(false)}
          onAdded={(options) => setBauds(options)}
        />
      )}
    </div>
  )
}
