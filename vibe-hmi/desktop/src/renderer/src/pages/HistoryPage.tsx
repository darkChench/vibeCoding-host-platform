import { useEffect, useMemo, useState } from 'react'
import { Button, Card, DatePicker, Segmented, Select, Space } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import { Download, History, Search, Trash2 } from '../components/icons'
import { api } from '../api'
import type { HistoryDevice, HistoryParam, HistoryQuery, HistoryQueryResult } from '../api'
import { TrendChart, type TrendSeries } from '../components/TrendChart'
import { ControlLabel, EmptyHint, LegendItem, PageHeader, StatusTag } from '../components/ui'
import { useFeedback } from '../lib/feedback'
import { useStore } from '../lib/store'
import { errorText, pickSavePath, showItem } from '../lib/hmi'
import { currentDevice } from '../state/devices'
import { theme as themeState } from '../state/theme'
import { chartColors } from '../theme'
import { refreshOverview } from '../state/overview'
import { DeleteHistoryModal } from './DeleteHistoryModal'

/**
 * 历史数据页：上面是查询条件（时间范围、设备、点位在一行，按钮在下一行），下面的曲线卡占满剩下的高度，
 * 图例在卡片自己的工具行里，曲线固定 318 高。
 *
 * 内容的档次：
 *   一级  "查询"——来这一页就是为了看一段时间的曲线
 *   二级  "导出""删除数据"和时间范围、设备、采样点位的选择
 * 曲线只画、不缩放。数据由后台抽样（每个参数最多 4000 个点，留首、尾、最小、最大和断点，见 history_db.query_series），
 * "近7天"这样的大段也只是一个几 MB 的消息——2026-12-23 之前是一条采样一个对象、有多少给多少，
 * 长期运行的机器上把程序撑死过。查询和导出都是任务（history.query / history.export），结果走 job.done。
 * 导出的是查询结果的全部行（不抽样），后台边读库边写成 CSV（见 history_export.py）：宽表，一个时刻一行，一个参数一列。
 */

const TIME_FORMAT = 'YYYY-MM-DD HH:mm:ss'

/** 快捷的时间范围；"自定义"时用日期选择器 */
const QUICK_RANGES = [
  { label: '近1小时', seconds: 3600 },
  { label: '近6小时', seconds: 21_600 },
  { label: '近24小时', seconds: 86_400 },
  { label: '近7天', seconds: 604_800 },
]
const CUSTOM = '自定义'
type RangeKey = (typeof QUICK_RANGES)[number]['label'] | typeof CUSTOM

export function HistoryPage() {
  const { message } = useFeedback()
  const [devices, setDevices] = useState<HistoryDevice[]>([])
  const [deviceId, setDeviceId] = useState<string>()
  const [params, setParams] = useState<HistoryParam[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [range, setRange] = useState<RangeKey>('近1小时')
  const [custom, setCustom] = useState<[Dayjs, Dayjs]>(() => [dayjs().subtract(1, 'hour'), dayjs()])
  /** 最近一次查询的结果和当时的条件（导出要用同一组条件）。null：还没查询过（空状态的文字不一样） */
  const [result, setResult] = useState<{ data: HistoryQueryResult; query: HistoryQuery } | null>(null)
  const [querying, setQuerying] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const dark = useStore(themeState) === 'dark'
  const palette = useMemo(() => chartColors(dark), [dark])
  /** 最近一次查询完成的时刻（按钮行右边的"最近更新"） */
  const [updatedAt, setUpdatedAt] = useState('')

  /** 读能查的设备；默认停在"当前设备"上，它不在列表里就取第一台。删了数据之后要重读（可能有的设备没数据了） */
  async function loadDevices(preferred: string | undefined): Promise<void> {
    try {
      const list = await api.history.devices()
      setDevices(list)
      setDeviceId(list.some((device) => device.id === preferred) ? preferred : list[0]?.id)
    } catch (error) {
      message.error(`读取设备失败：${errorText(error)}`)
    }
  }

  // 本页的设备选择只管这一页的查询和导出，不改"当前设备"。只在打开这一页时读一次
  useEffect(() => {
    // 副作用里不能用 useStore（那是渲染时才有的钩子），直接读当前值
    void loadDevices(currentDevice.get())
  }, [])

  // 设备变了就换采样点位；默认全选（旧界面要手动勾，这里省一步）
  useEffect(() => {
    setParams([])
    setSelected([])
    if (!deviceId) return
    api.history.params(deviceId).then(
      (list) => {
        setParams(list)
        setSelected(list.map((item) => item.name))
      },
      (error) => message.error(`读取采样点位失败：${errorText(error)}`)
    )
  }, [deviceId])

  // 换了设备或点位之后，上一次的曲线就不对了，清掉
  useEffect(() => {
    setResult(null)
  }, [deviceId, selected])

  function timeRange(): { start_time: string; end_time: string } {
    if (range === CUSTOM) return { start_time: custom[0].format(TIME_FORMAT), end_time: custom[1].format(TIME_FORMAT) }
    const end = dayjs()
    return {
      start_time: end
        .subtract(QUICK_RANGES.find((item) => item.label === range)?.seconds ?? 3600, 'second')
        .format(TIME_FORMAT),
      end_time: end.format(TIME_FORMAT),
    }
  }

  async function query(): Promise<void> {
    if (!deviceId) {
      message.warning('没有可以查询的设备')
      return
    }
    if (!selected.length) {
      message.warning('请至少选择一个采样点位')
      return
    }
    const period = timeRange()
    if (period.start_time >= period.end_time) {
      message.warning('开始时间必须早于结束时间')
      return
    }
    const request: HistoryQuery = { device_id: deviceId, param_names: selected, ...period }
    setQuerying(true)
    try {
      setResult({ data: await api.history.query(request), query: request })
      setUpdatedAt(new Date().toLocaleTimeString('sv-SE'))
    } catch (error) {
      message.error(`查询失败：${errorText(error)}`)
    } finally {
      setQuerying(false)
    }
  }

  const series = useMemo<TrendSeries[]>(() => {
    // 后台照选中的顺序给（值是文字的参数没有点）；颜色按下标的次序，才是固定的
    return (result?.data.series ?? []).map((item, index) => {
      const definition = params.find((param) => param.name === item.name)
      const display = definition?.display || item.name
      const unit = definition?.unit
      return {
        name: unit ? `${display}(${unit})` : display,
        color: palette[index % palette.length],
        // 值是 null 的点曲线在这里断开（采到了、值无效）
        points: item.times.map((time, at) => [time, item.values[at]] as [number, number | null]),
      }
    })
  }, [result, params, palette])
  /** 横轴的两端就是查询的那段时间 */
  const period = result?.query ?? null

  // 只有一条曲线时纵轴写"名称(单位)"；多条的单位可能不一样，不写
  const only = series.length === 1 ? series[0].name : undefined
  const device = devices.find((item) => item.id === deviceId)

  /** 导出最近一次查询的结果：先弹"另存为"拿到路径，后台照同一组条件边读库边写 */
  async function exportCsv(): Promise<void> {
    if (!result || !device) return
    setExporting(true)
    try {
      const path = await pickSavePath(`history_${dayjs().format('YYYYMMDD_HHmmss')}.csv`, [
        { name: 'CSV 文件', extensions: ['csv'] },
      ])
      if (!path) return
      const summary = await api.history.exportCsv({ ...result.query, path })
      message.success(
        <span>
          已导出 {summary.times.toLocaleString('en-US')} 个时间点 × {summary.params} 个参数。
          <Button type="link" size="small" onClick={() => showItem(path)}>
            打开所在位置
          </Button>
        </span>
      )
    } catch (error) {
      message.error(`导出失败：${errorText(error)}`)
    } finally {
      setExporting(false)
    }
  }

  async function deleted(): Promise<void> {
    setResult(null)
    await Promise.all([loadDevices(deviceId), refreshOverview()])
  }

  return (
    <div className="page page-fill h-full">
      <PageHeader title="历史数据" subtitle="按时间段查采样曲线，导出 CSV" />
      <Card
        size="small"
        title={
          <Space size={8}>
            查询条件
            <StatusTag tone="muted">CSV</StatusTag>
          </Space>
        }
        styles={{ body: { display: 'flex', flexDirection: 'column', rowGap: 12 } }}
      >
        {/* 时间范围、设备、采样点位在同一行（选了"自定义"会多出一对日期，这时才折行） */}
        <div className={`flex items-center gap-2${range === CUSTOM ? ' flex-wrap' : ''}`}>
          <ControlLabel>时间范围</ControlLabel>
          <Segmented
            aria-label="时间范围"
            value={range}
            onChange={(value) => setRange(value as RangeKey)}
            options={[
              ...QUICK_RANGES.map((item) => ({ value: item.label, label: item.label })),
              { value: CUSTOM, label: CUSTOM },
            ]}
          />
          {range === CUSTOM && (
            <DatePicker.RangePicker
              aria-label="自定义时间范围"
              showTime
              format={TIME_FORMAT}
              allowClear={false}
              value={custom}
              onCalendarChange={(value) => value[0] && value[1] && setCustom([value[0], value[1]])}
            />
          )}
          <ControlLabel>设备</ControlLabel>
          <Select
            aria-label="查询设备"
            style={{ width: 150 }}
            value={deviceId}
            onChange={setDeviceId}
            options={devices.map((item) => ({ value: item.id, label: item.name }))}
            popupMatchSelectWidth={false}
          />
          <ControlLabel>采样点位</ControlLabel>
          {/* 多选的点位在设计稿里是一串名字，不带标签的框和叉（去掉在下拉里点） */}
          <Select
            aria-label="采样点位"
            className="select-plain"
            mode="multiple"
            style={{ width: 210 }}
            value={selected}
            onChange={setSelected}
            maxTagCount="responsive"
            placeholder="至少选一个点位"
            tagRender={({ label }) => <span>{label}</span>}
            maxTagPlaceholder={(omitted) => (omitted.length > 0 ? `+${omitted.length}` : null)}
            options={params.map((item) => ({ value: item.name, label: item.display || item.name }))}
          />
        </div>
        {/* 查询是主操作；没查到数据之前导出是淡的；右边是最近一次查询的时刻 */}
        <div className="flex items-center gap-2">
          <Button type="primary" icon={<Search />} loading={querying} onClick={() => void query()}>
            查询
          </Button>
          <Button icon={<Download />} disabled={!result?.data.count} loading={exporting} onClick={() => void exportCsv()}>
            导出
          </Button>
          <Button type="text" danger icon={<Trash2 />} disabled={!devices.length} onClick={() => setDeleteOpen(true)}>
            删除数据
          </Button>
          {/* 设计稿里"最近更新"紧跟在按钮后面（隔 24），不是靠右 */}
          {result !== null && updatedAt && <span className="ml-4 text-xs text-fg-secondary">最近更新：{updatedAt}</span>}
        </div>
      </Card>

      <Card
        size="small"
        className="flex min-h-0 flex-1 flex-col"
        title={
          <Space size={8}>
            趋势曲线
            {result && <StatusTag tone="muted">{result.data.count.toLocaleString('en-US')} 条</StatusTag>}
            {/* 点数太多时后台抽样画曲线（导出的仍是全部数据）；告诉看图的人一声 */}
            {result?.data.sampled && <StatusTag tone="muted">曲线抽样</StatusTag>}
          </Space>
        }
        styles={{ body: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', rowGap: 12 } }}
      >
        {result === null ? (
          <EmptyHint icon={<History size={28} />} className="flex-1">
            请点击「查询」加载数据
          </EmptyHint>
        ) : result.data.count === 0 ? (
          <EmptyHint icon={<History size={28} />} className="flex-1">
            无符合条件的数据
          </EmptyHint>
        ) : (
          <>
            {/* 图例：圆点 + 名称，每块 28 高、浅灰底（设计稿） */}
            <div className="flex flex-wrap items-center gap-1.5">
              {series.map((item) => (
                <LegendItem key={item.name} name={item.name} color={item.color ?? palette[0]} />
              ))}
            </div>
            {/* 曲线固定 318 高：上面 16、下面 30 留给刻度；横轴四个时刻。
                读数最大的一条比其余各条都大 10 倍以上时（比如微水 ≈486 对压力 0.4）它单独画在右纵轴上（用户 2026-12-04 选的） */}
            <TrendChart
              series={series}
              yName={only}
              height={318}
              showLegend={false}
              splitRightAxis
              xWindow={
                period?.start_time && period.end_time
                  ? [dayjs(period.start_time).valueOf(), dayjs(period.end_time).valueOf()]
                  : undefined
              }
              xTickCount={4}
              xLabelFormat="hourMinute"
            />
          </>
        )}
      </Card>

      <DeleteHistoryModal
        open={deleteOpen}
        devices={devices}
        defaultDeviceId={deviceId}
        onClose={() => setDeleteOpen(false)}
        onDeleted={deleted}
      />
    </div>
  )
}
