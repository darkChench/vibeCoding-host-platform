import { useEffect, useMemo, useRef, useState, type Key } from 'react'
import { Button, Input, Select, Table } from 'antd'
import type { TableProps } from 'antd'
import { api } from '../api'
import type { ParamCandidate } from '../api'
import { Dialog, DialogBanner } from '../components/Dialog'
import { Check, Link, Search, X } from '../components/icons'
import { StatusTag } from '../components/ui'
import { useFeedback } from '../lib/feedback'
import { errorText } from '../lib/hmi'
import { typeName } from '../lib/format'

/**
 * "关联参数"的挑选框（设计稿"06 参数配置.关联参数"）：从别的设备已有的参数里挑，一次可以挑多条。
 * 关联后是同一条定义——以后在任何一台设备上改了它，关联着的设备上那一份一起变。
 *
 * 名字或地址在这台设备上已被占用的行不能勾：勾选框和字都是次要色，最右边用红字写明和谁撞上了。
 * "关联选中的参数"要么全加、要么全不加；选中的两条之间撞了名字或地址时一条都不加，框不关、说清是哪一条。
 *
 * 只在打开的时候才挂上（ParamsPage 里按条件渲染），关掉就卸载，所以不用管"再打开时把上一次的勾选清掉"
 */

/** 一行的标识：这条定义第一次是从哪台设备的哪个参数来的（同一条定义在几台设备上各有一份，这里只算一行） */
const rowKey = (row: ParamCandidate): string => `${row.devices[0]?.id ?? ''}/${row.param.name}`

/** 勾不了的行：格子里的字都是次要色（最右边那列自己上色） */
const muted = (row: ParamCandidate) => ({ className: row.conflict ? 'text-fg-secondary' : '' })

/** "已在这些设备上"：这条定义已经挂在哪几台。名字长的截断，停上去看全名；三台以上只列第一台，后面写"+N"。
 *  外面这一层只有 18 高、顶边对齐（行高不变），标签 22 高、上下各多出 2 */
function Devices({ devices }: { devices: { id: string; name: string }[] }) {
  const first = devices[0]
  const rest = devices.length - 1
  return (
    <span className="inline-flex h-[18px] max-w-full items-center gap-1 align-top" title={devices.map((device) => device.name).join('、')}>
      {first && (
        <StatusTag tone="muted" className="max-w-full truncate">
          {first.name}
        </StatusTag>
      )}
      {rest > 0 && <span className="text-fg-secondary">+{rest}</span>}
    </span>
  )
}

/** "添加到这台设备"：能加是绿色的"可以添加"，不能加是红字的原因（放不下就截断，停上去看全文）。
 *  顶边对齐：按基线排的话行框会被图标撑高 1 像素 */
function Addable({ row }: { row: ParamCandidate }) {
  if (!row.conflict) {
    return (
      <span className="inline-flex items-center gap-1 align-top text-success">
        <Check size={12} className="shrink-0" />
        可以添加
      </span>
    )
  }
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 align-top text-danger" title={row.conflict.text}>
      <X size={12} className="shrink-0" />
      <span className="truncate">{row.conflict.text}</span>
    </span>
  )
}

export function ParamLinkDialog({
  deviceId,
  deviceName,
  onClose,
  onLinked,
}: {
  deviceId: string
  deviceName: string
  onClose: () => void
  /** 关联成功了：界面重新读一遍（侧边栏的采样点数、设备表里的参数个数也要跟着变） */
  /** 关联成功之后；带着新加到这台设备上的参数名（页面靠它翻到新行所在的那一页） */
  onLinked: (added: string[]) => Promise<void> | void
}) {
  const { message } = useFeedback()
  const toast = useRef(message)
  toast.current = message
  const close = useRef(onClose)
  close.current = onClose
  const [rows, setRows] = useState<ParamCandidate[] | null>(null)
  const [picked, setPicked] = useState<Key[]>([])
  const [keyword, setKeyword] = useState('')
  const [source, setSource] = useState('all')
  const [busy, setBusy] = useState(false)
  const [problems, setProblems] = useState<string[]>([])

  // 每次打开都重新读：别的设备上的参数在这期间可能变了
  useEffect(() => {
    let current = true
    api.param.candidates({ device_id: deviceId }).then(
      (list) => {
        if (current) setRows(list)
      },
      (error) => {
        if (!current) return
        toast.current.error(`读取可关联的参数失败：${errorText(error)}`)
        close.current()
      }
    )
    return () => {
      current = false
    }
  }, [deviceId])

  // 能搜参数名、显示名、地址，也能按设备筛
  const shown = useMemo(() => {
    const text = keyword.trim().toLowerCase()
    return (rows ?? []).filter(
      (row) =>
        (source === 'all' || row.devices.some((device) => device.id === source)) &&
        (!text || [row.param.name, row.param.display, row.param.address].some((value) => value.toLowerCase().includes(text)))
    )
  }, [rows, keyword, source])

  // 来源设备的下拉：只列在这些候选里出现过的设备，按第一次出现的次序
  const sources = useMemo(() => {
    const seen = new Map<string, string>()
    for (const row of rows ?? []) for (const device of row.devices) if (!seen.has(device.id)) seen.set(device.id, device.name)
    return [...seen].map(([id, name]) => ({ value: id, label: name }))
  }, [rows])

  // 列宽照设计稿（最后两列之外都定宽，最右边一列占剩下的），是按用户配置里最长的名字量的：参数名放得下 14 个等宽字符
  // （snpm602b_press），显示名放得下"snpm602b压力"，最右边放得下"和 density（1006）地址重叠"。参数名、地址、类型用等宽字
  const columns: TableProps<ParamCandidate>['columns'] = [
    {
      title: '参数名',
      key: 'name',
      width: 136,
      ellipsis: { showTitle: false },
      onCell: muted,
      render: (_, row) => <span className="font-mono">{row.param.name}</span>,
    },
    { title: '显示名', key: 'display', width: 116, ellipsis: true, onCell: muted, render: (_, row) => row.param.display },
    {
      title: '地址',
      key: 'address',
      width: 72,
      ellipsis: { showTitle: false },
      onCell: muted,
      render: (_, row) => <span className="font-mono">{row.param.address}</span>,
    },
    {
      title: '类型',
      key: 'type',
      width: 76,
      onCell: muted,
      render: (_, row) => <span className="font-mono">{typeName(row.param.type)}</span>,
    },
    { title: '单位', key: 'unit', width: 64, ellipsis: true, onCell: muted, render: (_, row) => row.param.unit },
    { title: '已在这些设备上', key: 'devices', width: 136, render: (_, row) => <Devices devices={row.devices} /> },
    { title: '添加到这台设备', key: 'addable', render: (_, row) => <Addable row={row} /> },
  ]

  /** "勾选能添加的"：把现在列表里（搜过、筛过之后）能加的都勾上，原来勾了的保持勾着 */
  function checkAddable(): void {
    setPicked((current) => {
      const keep = new Set(current)
      for (const row of shown) if (!row.conflict) keep.add(rowKey(row))
      return [...keep]
    })
  }

  async function submit(): Promise<void> {
    if (!picked.length) return
    setBusy(true)
    try {
      const result = await api.param.link({
        device_id: deviceId,
        items: [...picked].map((key) => {
          const row = (rows ?? []).find((item) => rowKey(item) === key)
          return { device_id: row?.devices[0]?.id ?? '', name: row?.param.name ?? '' }
        }),
      })
      if (!result.ok) {
        // 选中的里有加不了的（多半是选中的两条之间撞了名字或地址）：一条都没加。说清是哪一条，勾选不动，让他改
        setProblems(result.problems)
        return
      }
      onClose()
      const { added, skipped } = result
      toast.current.success(
        `已关联 ${added.length} 条参数` + (skipped.length ? `（${skipped.length} 条已经在这台设备上，没有重复添加）` : '')
      )
      await onLinked(added.map((param) => param.name))
    } catch (error) {
      toast.current.error(`关联失败：${errorText(error)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      width={920}
      title={`给「${deviceName}」关联参数`}
      testId="param-link-dialog"
      footNote={`已勾选 ${picked.length} 条`}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" icon={<Link />} disabled={!picked.length} loading={busy} onClick={() => void submit()}>
            关联选中的参数
          </Button>
        </>
      }
    >
      {problems.length > 0 && <DialogBanner tone="danger">选中的里有加不了的，一条都没有加：{problems.join('；')}</DialogBanner>}
      <p>从其他设备已有的参数里挑。关联后是同一条定义：以后在任何一台设备上改了它，关联着的设备一起变。</p>
      {/* 工具行的搜索框、下拉框是 32 高、12 的字（styles.css 的 .picker-toolbar） */}
      <div className="picker-toolbar flex items-center gap-2">
        <Input
          aria-label="搜索可关联的参数"
          size="small"
          prefix={<Search size={14} />}
          placeholder="参数名、显示名、地址"
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          style={{ flex: 1 }}
        />
        <Select
          aria-label="来源设备"
          size="small"
          value={source}
          onChange={setSource}
          options={[{ value: 'all', label: '全部设备' }, ...sources]}
          popupMatchSelectWidth={false}
          style={{ width: 120 }}
        />
        <Button size="small" onClick={checkAddable}>
          勾选能添加的
        </Button>
      </div>
      {/* 最多露出表头加 7 行，多了在这层里滚动（styles.css 的 .picker-table） */}
      <div className="picker-table">
        <Table
          rowKey={rowKey}
          size="small"
          className="rows-36"
          loading={rows === null}
          columns={columns}
          dataSource={shown}
          pagination={false}
          rowSelection={{
            selectedRowKeys: picked,
            onChange: setPicked,
            columnWidth: 44,
            getCheckboxProps: (row) => ({ disabled: !!row.conflict, 'aria-label': `关联 ${row.param.name}` }),
          }}
        />
      </div>
    </Dialog>
  )
}
