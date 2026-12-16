import type { CSSProperties, ReactNode } from 'react'
import { Card, Space } from 'antd'
import type { ParamDef } from '../api'
import type { Reading } from '../state/monitor'
import { ChevronDown, ChevronUp, CircleCheck, CircleDashed, CircleX, TriangleAlert } from './icons'
import { IconButton, StatusTag } from './ui'

/**
 * 状态监测（实时监控页里的一栏，2026-12-15 用户提的）：参数配置里"状态展示"选了"是"的参数，每个一格，按读数画灯——
 * 是 1 绿灯、是 0 红灯；读数不是 0 / 1（比如 2，或者设备回的 NaN）是黄灯、读数照实写，不算读取失败（用户定的）。
 * 读数用和灯同一个颜色的字再写一遍（颜色永远配文字）。
 * 卡头 = 标题 + 采集中 / 未采样 + 一句汇总（有红灯是红的、列出是哪几个；有没读到或读数不是 0 / 1 但没有红灯是黄的；
 * 全是 1 是绿的勾；还没采样是灰的虚线圈）+ 收起。数据就是实时监控那一次采样，这一栏不另外读串口
 */

/** 一格现在的样子：读到了是灯的颜色（on 是 1 / off 是 0 / odd 不是 0 / 1），没读到是红的叉圈，还没读到过是灰的虚线圈 */
type TileState =
  | { kind: 'on' | 'off'; value: string; at: string }
  | { kind: 'odd'; value: string }
  | { kind: 'fail'; error: string }
  | { kind: 'idle' }

/** 灯和读数的颜色 */
const LAMP: Record<'on' | 'off' | 'odd', string> = {
  on: 'var(--color-success)',
  off: 'var(--color-danger)',
  odd: 'var(--color-warning)'
}

export function StatusStrip({
  params,
  latest,
  lastTick,
  running,
  collapsed,
  onToggle
}: {
  /** "状态展示"是"是"的参数，照参数表里的次序 */
  params: ParamDef[]
  /** 每个点位最新一轮的读数 */
  latest: Record<string, Reading>
  lastTick: number | null
  running: boolean
  collapsed: boolean
  onToggle: () => void
}) {
  const tiles = params.map((param) => ({ param, state: tileState(latest[param.name], lastTick) }))
  const total = tiles.length
  const red = tiles.filter((tile) => tile.state.kind === 'off')
  const failed = tiles.filter((tile) => tile.state.kind === 'fail').length
  const odd = tiles.filter((tile) => tile.state.kind === 'odd').length
  const redNames = red.map((tile) => tile.param.display || tile.param.name).join('、')
  // 汇总红色优先：有红灯就只说红灯；没有红灯才说没读到、读数不对
  const wrong = [failed ? `${failed} 个读取失败` : '', odd ? `${odd} 个读数不是 0 / 1` : ''].filter(Boolean).join('、')
  let summary: ReactNode
  if (total > 0 && tiles.every((tile) => tile.state.kind === 'idle')) {
    summary = (
      <>
        <CircleDashed size={16} className="shrink-0 text-fg-secondary" />
        <span className="text-fg-secondary">{total} 个状态参数还没有采样</span>
      </>
    )
  } else if (red.length) {
    summary = (
      <>
        <CircleX size={16} className="shrink-0" style={{ color: LAMP.off }} />
        <span className="shrink-0" style={{ color: LAMP.off }}>
          {total} 个状态参数里 {red.length} 个是 0（红灯）
        </span>
        <StatusTag tone="danger" className="status-names" title={redNames}>
          {redNames}
        </StatusTag>
      </>
    )
  } else if (wrong) {
    summary = (
      <>
        <TriangleAlert size={16} className="shrink-0" style={{ color: LAMP.odd }} />
        <span className="shrink-0" style={{ color: LAMP.odd }}>
          {total} 个状态参数里 {wrong}
        </span>
      </>
    )
  } else {
    summary = (
      <>
        <CircleCheck size={16} className="shrink-0" style={{ color: LAMP.on }} />
        <span className="shrink-0">{total} 个状态参数都是 1（绿灯）</span>
      </>
    )
  }

  return (
    <Card
      size="small"
      className={collapsed ? 'status-card is-collapsed' : 'status-card'}
      data-testid="status-strip"
      title={<Space size={8}>状态监测<StatusTag tone={running ? 'ok' : 'muted'}>{running ? '采集中' : '未采样'}</StatusTag>{summary}</Space>}
      extra={
        <IconButton
          label={collapsed ? '展开状态监测' : '收起状态监测'}
          className="icon-btn-sm icon-btn-plain"
          onClick={onToggle}
        >
          {collapsed ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
        </IconButton>
      }
    >
      {/* 收起时这一层要留着（只是不显示）：组件库的卡片没有内容就不画卡身，卡头下面那 14 的留白也就没了（和实时点位卡一个做法） */}
      <div className={collapsed ? 'hidden' : 'grid grid-cols-4 gap-3'} data-testid="status-grid">
        {tiles.map(({ param, state }) => (
          <StatusTile key={param.name} label={param.display || param.name} state={state} name={param.name} />
        ))}
      </div>
    </Card>
  )
}

/** 一格：灯 40 在左，右边是名称和一行"读数 + 时刻 / 状态" */
function StatusTile({ label, state, name }: { label: string; state: TileState; name: string }) {
  let lamp: ReactNode
  let value: string
  let valueColor: string | undefined
  let status: string
  let statusTone: string
  switch (state.kind) {
    case 'on':
    case 'off':
    case 'odd':
      lamp = <span className="status-lamp" style={{ '--lamp': LAMP[state.kind] } as CSSProperties} />
      value = state.value
      valueColor = LAMP[state.kind]
      status = state.kind === 'odd' ? '读数不是 0 / 1' : state.at
      statusTone = state.kind === 'odd' ? ' is-warning' : ''
      break
    case 'fail':
      lamp = (
        <span className="status-lamp is-icon" style={{ color: LAMP.off }}>
          <CircleX size={28} />
        </span>
      )
      value = '--'
      status = `读取失败：${state.error}`
      statusTone = ' is-danger'
      break
    default:
      lamp = (
        <span className="status-lamp is-icon" style={{ color: 'var(--color-fg-secondary)' }}>
          <CircleDashed size={28} />
        </span>
      )
      value = '--'
      status = '未采样'
      statusTone = ''
  }
  return (
    <div className="status-tile" data-testid="status-tile" data-param={name} data-state={state.kind}>
      {lamp}
      <span className="status-tile-text">
        <span className="status-tile-name" title={label}>
          {label}
        </span>
        <span className="status-tile-row">
          <span className="status-tile-value" style={valueColor ? { color: valueColor } : undefined}>
            {value}
          </span>
          <span className={`status-tile-status${statusTone}`} title={status}>
            {status}
          </span>
        </span>
      </span>
    </div>
  )
}

/** 按最新一轮的读数定一格的样子 */
function tileState(reading: Reading | undefined, lastTick: number | null): TileState {
  // 还没读到过（没开始采样，或者刚换了设备、换了档位）：灰的虚线圈
  if (!reading) return { kind: 'idle' }
  if (!reading.ok || reading.value === null) return { kind: 'fail', error: reading.error || '无数据' }
  const at = lastTick !== null ? new Date(lastTick).toLocaleTimeString('sv-SE') : ''
  const value = typeof reading.value === 'number' ? reading.value : Number(reading.value)
  if (value === 1) return { kind: 'on', value: '1', at }
  if (value === 0) return { kind: 'off', value: '0', at }
  return { kind: 'odd', value: String(reading.value) }
}
