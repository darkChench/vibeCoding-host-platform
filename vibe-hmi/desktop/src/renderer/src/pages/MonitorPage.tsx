import { useEffect, useMemo, useState } from 'react'
import { Button, Card, Space } from 'antd'
import dayjs from 'dayjs'
import { ChevronDown, ChevronUp, Plug, Plus, SkipForward } from '../components/icons'

import type { SpecialValue } from '../../../shared/protocol'
import { DeviceSelect } from '../components/DeviceSelect'
import { StatusStrip } from '../components/StatusStrip'
import { TrendArea } from '../components/trend/TrendArea'
import { useTrend } from '../components/trend/TrendController'
import { POLL_INTERVALS, TIME_RANGES } from '../components/trend/timeRanges'
import { ControlLabel, EmptyHint, IconButton, Metric, PageHeader, StatusTag } from '../components/ui'
import { useFeedback } from '../lib/feedback'
import { shownUnit } from '../lib/format'
import { errorText } from '../lib/hmi'
import { useStore } from '../lib/store'
import { devices, setCurrentDevice } from '../state/devices'
import {
  clearMonitor,
  monitorData,
  pollInterval,
  pollState,
  refreshMonitor,
  setMonitorRange,
  setPollInterval,
  startPolling,
  stopPolling,
  trendController,
  type Reading
} from '../state/monitor'
import { refreshOverview } from '../state/overview'
import { serialState } from '../state/serial'
import { theme as themeState } from '../state/theme'
import { chartColors } from '../theme'
import type { PageId } from './registry'

/**
 * 实时监控页：实时点位卡 → 状态监测（参数配置里"状态展示"选了"是"的参数，没有就不画）→ 短周期趋势卡。
 *
 * 2026-12-15 起页头固定、卡片按内容撑开、整页上下滚动（用户定的：中间加了状态监测，一屏放不下）——图卡全排出来，图区不再自己滚动。
 *
 * 趋势区 2026-12-04 按用户给的需求重做（components/trend/）：不同量纲的曲线各画各的（分组独立分图，默认），
 * 另有叠加、归一化两种画法；所有图共用一个时间窗口，悬浮时同一条准线、一个提示框，缩放、平移同步；每张图自己的纵轴量程。
 * 分组、显隐、量程这些设置由 TrendController 存在本机。
 *
 * 内容的档次：
 *   一级  "开始采样"——没开始时它是这一页唯一的主操作；开始以后变成"暂停"
 *   二级  画法、曲线、自动量程、时间范围、通讯间隔、"清除"
 * 轮询在后台里跑，采样中的数据、趋势区的状态都放在页面外面（state/monitor.ts）：切到别的页面采样不停，导航栏那一项显示"采集中"；
 * 回到这一页是离开时的样子。要停就回到这一页按"暂停"
 */

/** 实时点位卡收起没有，存在界面的本地存储里（和设备无关） */
const TILES_KEY = 'vibe-hmi:monitor:tiles'
/** 状态监测那一栏收起没有（2026-12-15） */
const STATUS_KEY = 'vibe-hmi:monitor:status'

export function MonitorPage({ onOpen }: { onOpen: (page: PageId) => void }) {
  const { message } = useFeedback()
  const connected = useStore(serialState)?.connected ?? false
  const deviceList = useStore(devices)
  const running = useStore(pollState)?.running ?? false
  const dark = useStore(themeState) === 'dark'
  const { deviceId, params, statusParams, latest, lastTick, range } = useStore(monitorData)
  const interval = useStore(pollInterval)
  const trendState = useTrend(trendController)

  const palette = useMemo(() => chartColors(dark), [dark])
  useEffect(() => {
    trendController.setPalette(palette)
  }, [palette])
  // 回到这一页时重读一遍参数：参数配置里可能加过参数（数据、曲线不动）
  useEffect(() => {
    refreshMonitor()
  }, [])

  // 两张卡的收起没有：记在本机，下次打开还是这样
  const [tilesCollapsed, setTilesCollapsed] = useState(() => readFlag(TILES_KEY))
  const [statusCollapsed, setStatusCollapsed] = useState(() => readFlag(STATUS_KEY))
  useEffect(() => {
    writeFlag(TILES_KEY, tilesCollapsed)
  }, [tilesCollapsed])
  useEffect(() => {
    writeFlag(STATUS_KEY, statusCollapsed)
  }, [statusCollapsed])

  async function start(): Promise<void> {
    if (!deviceId) return
    try {
      await startPolling(deviceId)
    } catch (error) {
      message.error(`没能开始采样：${errorText(error)}`)
    }
  }

  async function pause(): Promise<void> {
    try {
      await stopPolling()
    } catch (error) {
      message.error(`没能停止采样：${errorText(error)}`)
    }
  }

  // 换设备：正在采样的话不用先停——读完新设备的参数就换成采它（state/monitor.ts 里做的）。
  // 顺带把总览那份数据重读一遍：导航栏"实时监控 N 点"写的是当前设备的采样参数个数（别的页面换设备后也是这么做的）
  async function changeDevice(next: string | undefined): Promise<void> {
    if (!next) return
    try {
      await Promise.all([setCurrentDevice(next), refreshOverview()])
    } catch (error) {
      message.error(`切换设备失败：${errorText(error)}`)
    }
  }

  const device = deviceList.find((item) => item.id === deviceId)
  const deviceName = device?.name
  // 页头的设备下拉要放得下"设备名 (slave 地址)"：名字长的时候跟着变宽，最窄 200（设计稿）
  const deviceSelectWidth = useMemo(() => (device ? fitSelectWidth(`${device.name} (slave ${device.slave_id})`) : 200), [device])

  return (
    <div className="page page-fill h-full">
      <PageHeader
        title="实时监控"
        subtitle={
          deviceName
            ? `${deviceName} · ${params.length ? `${params.length} 个采样点位` : '还没有采样参数'}`
            : '先选一台设备'
        }
        actions={[
          <ControlLabel key="label">设备</ControlLabel>,
          <DeviceSelect
            key="select"
            ariaLabel="监控的设备"
            value={deviceId}
            onChange={(next) => void changeDevice(next)}
            width={deviceSelectWidth}
          />,
        ]}
      />

      {/* 卡片放在滚动区里，页头不动 */}
      <div className="monitor-scroll" data-testid="monitor-scroll">
        {!connected || !params.length ? (
          <Card
            size="small"
            className="monitor-empty flex min-h-0 flex-1 flex-col"
            title={
              <Space size={8}>
                实时点位
                <StatusTag tone="muted">未采样</StatusTag>
              </Space>
            }
            styles={{ body: { flex: 1, minHeight: 0, display: 'flex' } }}
          >
            <EmptyHint
              className="flex-1"
              icon={<Plug size={28} />}
              action={
                connected && !params.length ? (
                  <Button type="primary" icon={<Plus />} onClick={() => onOpen('params')}>
                    去参数配置
                  </Button>
                ) : undefined
              }
            >
              {!connected
                ? '串口未连接：在右上角连接串口后，就能开始采样'
                : '这台设备还没有采样参数：先在参数配置里加上"采样参数"，才能监控'}
            </EmptyHint>
          </Card>
        ) : (
          <>
            <Card
              size="small"
              className={tilesCollapsed ? 'tiles-card is-collapsed' : 'tiles-card'}
              title={
                <Space size={8}>
                  实时点位
                  <StatusTag tone={running ? 'ok' : 'muted'}>{running ? '采集中' : '未采样'}</StatusTag>
                </Space>
              }
              extra={
                <IconButton
                  label={tilesCollapsed ? '展开点位' : '收起点位'}
                  className="icon-btn-sm icon-btn-plain"
                  onClick={() => setTilesCollapsed((value) => !value)}
                >
                  {tilesCollapsed ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
                </IconButton>
              }
            >
              <div className={tilesCollapsed ? 'hidden' : 'grid grid-cols-4 gap-3'}>
                {params.map((param) => (
                  <Metric
                    key={param.name}
                    label={param.display || param.name}
                    unit={shownUnit(param.unit)}
                    value={metricValue(latest[param.name], param.decimals)}
                    status={metricStatus(latest[param.name], lastTick)}
                    error={metricError(latest[param.name])}
                    testId="metric-value"
                  />
                ))}
              </div>
            </Card>

            {/* 这台设备没有"状态展示"是"是"的参数时整栏不出现（用户定的） */}
            {statusParams.length ? (
              <StatusStrip
                params={statusParams}
                latest={latest}
                lastTick={lastTick}
                running={running}
                collapsed={statusCollapsed}
                onToggle={() => setStatusCollapsed((value) => !value)}
              />
            ) : null}

            <Card
              size="small"
              className="trend-card"
              title="短周期趋势"
              // 跟着最新时右边是操作提示；缩放、拖动过之后写现在看的窗口，旁边是"回到最新"（2026-12-17 从工具行挪过来的：
              // 它和窗口说明说的是同一件事，挪走之后工具行才放得下两个下拉框的名字）。按钮 22 高（styles.css 的 .trend-latest），
              // 卡头在缩放前后不变高，图区不会上下跳
              extra={
                trendState.follow ? (
                  <span className="text-xs text-fg-secondary">滚轮缩放 · 拖动平移 · 双击回到最新</span>
                ) : (
                  <>
                    <span className="text-xs" style={{ color: 'var(--color-primary)' }} data-testid="trend-window">
                      {formatWindow(trendState.window)}
                    </span>
                    <Button
                      size="small"
                      type="text"
                      className="trend-latest"
                      icon={<SkipForward size={14} />}
                      onClick={() => trendController.followLatest()}
                      data-testid="trend-latest"
                    >
                      回到最新
                    </Button>
                  </>
                )
              }
            >
              <TrendArea
                controller={trendController}
                ranges={TIME_RANGES}
                range={range}
                onChangeRange={setMonitorRange}
                intervals={POLL_INTERVALS}
                interval={interval}
                onChangeInterval={setPollInterval}
                running={running}
                onStart={() => void start()}
                onPause={() => void pause()}
                onClear={clearMonitor}
              />
            </Card>
          </>
        )}
      </div>
    </div>
  )
}

/** 一个开关存在本机没有（拿不到本地存储时当作没存过） */
function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

function writeFlag(key: string, value: boolean): void {
  try {
    window.localStorage.setItem(key, value ? '1' : '0')
  } catch {
    // 存不下就算了，这一回照样能用
  }
}

/** 一个下拉框放得下这段文字要多宽：文字的宽 + 两头的内边距和右边的箭头（组件库默认样式的下拉框，一共 48），再留 4 的余量
 *  （文字正好贴着边时设计稿里同样的字会折成两行；2026-12-15 对照时从 48 改成 52）。最窄 200 */
function fitSelectWidth(text: string): number {
  const context = document.createElement('canvas').getContext('2d')
  if (!context) return 200
  context.font = `14px ${getComputedStyle(document.body).fontFamily}`
  return Math.max(200, Math.ceil(context.measureText(text).width) + 52)
}

/** 缩放、拖动之后的窗口说明："已缩放：14:31:20 ～ 14:31:40（20 秒）" */
function formatWindow(window: [number, number]): string {
  const seconds = Math.round((window[1] - window[0]) / 1000)
  const duration =
    seconds % 3600 === 0 ? `${seconds / 3600} 小时` : seconds % 60 === 0 ? `${seconds / 60} 分钟` : `${seconds} 秒`
  return `已缩放：${dayjs(window[0]).format('HH:mm:ss')} ～ ${dayjs(window[1]).format('HH:mm:ss')}（${duration}）`
}

/** 读到了的读数：数字，或者设备回的 NaN 这样的文字；没读到（这一轮读失败，或者还没读过）是 undefined */
function readValue(reading: Reading | undefined): number | SpecialValue | undefined {
  if (!reading?.ok || reading.value === null || reading.value === undefined) return undefined
  return reading.value
}

/** 一个点位的读数：读到了就按小数位格式化，没读到是 --；设备回的 NaN 照实写 */
function metricValue(reading: Reading | undefined, decimals: number): string {
  const value = readValue(reading)
  if (value === undefined) return '--'
  return typeof value === 'string' ? value : value.toFixed(decimals)
}

/** 读数卡的状态行：读到了写"更新于"，还没读过写"还没有读到数据"，读失败时不写（由原因顶替） */
function metricStatus(reading: Reading | undefined, at: number | null): string | undefined {
  if (!reading) return '还没有读到数据'
  if (readValue(reading) !== undefined) {
    return `更新于 ${at !== null ? new Date(at).toLocaleTimeString('sv-SE') : ''}`
  }
  return undefined
}

/** 读数卡读失败的原因（有它时状态行用红色显示它） */
function metricError(reading: Reading | undefined): string | undefined {
  if (!reading || readValue(reading) !== undefined) return undefined
  return `读取失败：${reading.error || '无数据'}`
}
