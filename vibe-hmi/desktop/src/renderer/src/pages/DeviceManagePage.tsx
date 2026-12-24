import { useMemo, useRef, useState, type Key } from 'react'
import { Button, Card, Form, Input, InputNumber, Select, Space, Table } from 'antd'
import type { TableProps } from 'antd'
import { ArrowDown, ArrowUp, Pencil, Save, Trash2 } from '../components/icons'
import { api } from '../api'
import type { DeviceFields, DeviceSummary } from '../api'
import { PageHeader, StatusTag } from '../components/ui'
import { errorText } from '../lib/hmi'
import { useFeedback } from '../lib/feedback'
import { useStore } from '../lib/store'
import { devices, refreshDevices } from '../state/devices'
import { useDeviceModels, modelLabel } from '../state/deviceModels'
import { refreshOverview } from '../state/overview'
import { TablePagination, useCopyCell, usePagedRows, useResizableColumns } from '../components/tableSettings'
import type { ColumnBox } from '../components/tableColumns'

/**
 * 设备管理页：上面是设备列表（撑满，设备多了在卡片里滚动），下面是新增 / 编辑设备的表单。
 *
 * 内容的档次：
 *   一级  表单的"保存设备"——本页唯一的主操作
 *   二级  卡片头上的"编辑勾选""删除勾选""上移""下移"
 * 勾选一行再点"编辑勾选"，这一台就填进下面的表单；保存后表单清空，回到新增。
 * 勾选一行点"上移""下移"和相邻的一台换位置（2026-12-16 加的，和参数配置页一样）：设备的次序是各页设备下拉框、
 * 总览设备列表共用的那一份，换完各处都跟着变。
 * 型号（2026-12-22 加的）：寄存器管理系统里的产品，「设备寄存器」页按它带出寄存器清单。表单第一行多了"型号"下拉，
 * 可以不选；选项来自寄存器管理系统（连不上时只有本机存过清单的型号，state/deviceModels.ts）。
 * 表格 2026-12-16 起分页（每页 10 / 20 / 30 / 100 条，默认 10，记在本机；分页条在滚动区的外面）、列宽能拖、双击一格复制
 * （components/tableSettings.tsx）。新增之后翻到新加的那一台所在的一页；上移 / 下移跨页时跟着那一台走
 */
/**
 * 每一列的宽度规矩（和表格的列按 key 对应）：前四列定宽，描述占剩下的。
 * min 是再挤也不能比它窄的宽度——把某一列拖宽、放不下时别的列按比例让，让到这里为止
 */
const COLUMN_BOXES: ColumnBox[] = [
  { key: 'name', base: 240, min: 140 },
  { key: 'slave_id', base: 110, min: 80 },
  { key: 'param_count', base: 110, min: 80 },
  { key: 'location', base: 150, min: 96 },
  { key: 'desc', base: 200, min: 100, flex: true }
]

export function DeviceManagePage() {
  const { message, confirm } = useFeedback()
  const list = useStore(devices)
  const [form] = Form.useForm<DeviceFields>()
  const [selected, setSelected] = useState<Key[]>([])
  /** 正在编辑的那一台；null 表示新增 */
  const [editing, setEditing] = useState<DeviceSummary | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  /** 表格分页（每页几条记在本机） */
  const paging = usePagedRows('devices', list)
  /** 型号的清单（进页面读一次） */
  const models = useDeviceModels()

  function resetForm(): void {
    form.resetFields()
    setEditing(null)
    setDirty(false)
    setSelected([])
  }

  /** 没勾就点了"编辑勾选""上移""下移"：说一句该怎么办（设计稿里卡头的按钮都不置灰） */
  function pickFirst(): DeviceSummary | null {
    const target = list.find((device) => device.id === selected[0])
    if (!target) message.info('请先在列表里勾选设备')
    return target ?? null
  }

  function editSelected(): void {
    const target = pickFirst()
    if (!target) return
    form.setFieldsValue({
      name: target.name,
      slave_id: target.slave_id,
      location: target.location,
      desc: target.desc,
      model_id: target.model_id || undefined,
    })
    setEditing(target)
    setDirty(false)
  }

  /** 勾一行点"上移""下移"：和相邻的一台换位置。已经在头上（或尾上）就只说一声，不动 */
  async function move(direction: 'up' | 'down'): Promise<void> {
    const target = pickFirst()
    if (!target) return
    const index = list.findIndex((device) => device.id === target.id)
    if ((direction === 'up' && index <= 0) || (direction === 'down' && index >= list.length - 1)) {
      message.info(direction === 'up' ? '这台已经在最上面了' : '这台已经在最下面了')
      return
    }
    try {
      await api.device.move({ device_id: target.id, direction })
      // 勾选留着（按 id 认行，换了位置还在这一台上）；总览的设备表每次进页面重读，这里不用另外刷新。
      // 换到了相邻的一页时跟着这一台走（留在这一页就看不见它了）
      const latest = await refreshDevices()
      paging.showRow(latest.findIndex((device) => device.id === target.id))
    } catch (error) {
      message.error(`移动失败：${errorText(error)}`)
    }
  }

  async function deleteSelected(): Promise<void> {
    if (!selected.length) {
      message.info('请先在列表里勾选要删除的设备')
      return
    }
    const targets = list.filter((device) => selected.includes(device.id))
    if (!targets.length) return
    const names = targets.map((device) => `「${device.name}」`).join('、')
    const ok = await confirm({
      title: `删除 ${targets.length} 个设备？`,
      content: <>将删除 {names}，它们的全部参数会一并删除。</>,
      // 补充的一句用次要色（设计稿）
      note: '历史采样与报警数据会保留在库里（报警记录里还能查到），但不再计入总览和侧栏的数字。',
      okText: '删除',
      danger: true
    })
    if (!ok) return
    try {
      await api.device.delete(targets.map((device) => device.id))
      message.success(`已删除 ${targets.length} 个设备`)
      // 正在编辑的那一台被删了，表单跟着清空
      if (editing && selected.includes(editing.id)) resetForm()
      else setSelected([])
      await refreshOverview()
    } catch (error) {
      message.error(`删除失败：${errorText(error)}`)
    }
  }

  async function save(values: DeviceFields): Promise<void> {
    // 型号的名字跟着选项走；选项里没有这一个了（那边删了产品、或者连不上）：编辑时留着原来的名字
    const model = models.items.find((item) => item.id === values.model_id)
    const fields: DeviceFields = {
      ...values,
      model_id: values.model_id ?? '',
      model_name: model?.name ?? (editing && editing.model_id === values.model_id ? editing.model_name : ''),
    }
    setSaving(true)
    try {
      const added = editing ? null : await api.device.add(fields)
      if (editing) await api.device.update(editing.id, fields)
      message.success(editing ? '已保存修改' : `已添加设备「${values.name}」`)
      resetForm()
      // 新加的那一台排在最后：翻到它所在的那一页，让它看得见
      const latest = await refreshDevices()
      if (added) paging.showRow(latest.findIndex((device) => device.id === added.id))
      await refreshOverview()
    } catch (error) {
      message.error(`保存失败：${errorText(error)}`)
    } finally {
      setSaving(false)
    }
  }

  // 和总览的设备表是同一组列（少了"状态"）。宽度只是默认值：表头能拖（宽度规矩见 COLUMN_BOXES）
  const columns = useMemo<TableProps<DeviceSummary>['columns']>(
    () => [
      { title: '设备名称', dataIndex: 'name', key: 'name', width: 240, ellipsis: true },
      { title: '从站地址', dataIndex: 'slave_id', key: 'slave_id', align: 'right', width: 110 },
      { title: '参数数量', dataIndex: 'param_count', key: 'param_count', align: 'right', width: 110 },
      { title: '设备位置', dataIndex: 'location', key: 'location', width: 150, ellipsis: true, render: (value: string) => value || '—' },
      { title: '描述', dataIndex: 'desc', key: 'desc', ellipsis: true, render: (value: string) => value || '—' }
    ],
    []
  )
  // 列宽能拖（拖过的记在本机）、双击一格复制；tableBox 量表格有多宽
  const tableBox = useRef<HTMLDivElement>(null)
  const { columns: sizedColumns, scrollX } = useResizableColumns('devices', columns, COLUMN_BOXES, tableBox, 44)
  const copyCell = useCopyCell()

  return (
    <div className="page h-full">
      <PageHeader title="设备管理" subtitle={`${list.length} 台设备 · 参数在「参数配置」里定义`} />
      <Card
        size="small"
        className="flex min-h-0 flex-1 flex-col"
        styles={{ body: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } }}
        title={
          <Space size={8}>
            设备列表
            <StatusTag tone="muted">{list.length} 台</StatusTag>
          </Space>
        }
        extra={
          <Space size={8}>
            <Button size="small" icon={<Pencil />} onClick={editSelected}>
              编辑勾选
            </Button>
            <Button size="small" type="text" danger icon={<Trash2 />} onClick={() => void deleteSelected()}>
              删除勾选
            </Button>
            <Button size="small" type="text" icon={<ArrowUp />} onClick={() => void move('up')}>
              上移
            </Button>
            <Button size="small" type="text" icon={<ArrowDown />} onClick={() => void move('down')}>
              下移
            </Button>
          </Space>
        }
      >
        {/* 设备多了在卡片里滚动，表头用组件库的 sticky 贴在卡片顶上；分页条在滚动区的外面，始终看得见 */}
        <div className="min-h-0 flex-1 overflow-auto">
          <div ref={tableBox} className="table-box">
            <Table
              sticky
              rowKey="id"
              size="small"
              columns={sizedColumns}
              dataSource={paging.shown}
              scroll={{ x: scrollX }}
              pagination={false}
              rowSelection={{
                // 勾选跨页保留：翻到别的页再回来还勾着；"删除勾选"对跨页勾的都生效
                selectedRowKeys: selected,
                onChange: setSelected,
                columnWidth: 44,
                preserveSelectedRowKeys: true
              }}
              onRow={() => ({ onDoubleClick: copyCell })}
            />
          </div>
        </div>
        <TablePagination
          total={paging.total}
          page={paging.page}
          pageSize={paging.pageSize}
          onPage={paging.setPage}
          onPageSize={paging.setPageSize}
          testId="devices-pagination"
        />
      </Card>

      <Card
        size="small"
        title={
          <Space size={8}>
            {editing ? `编辑设备：${editing.name}` : '新增设备'}
            <StatusTag tone="muted">表单</StatusTag>
          </Space>
        }
      >
        {/* form-compact：字段行之间 12（设计稿），标签列 100（标签 88 + 间隔 12） */}
        <Form
          className="form-compact form-label-12"
          form={form}
          layout="horizontal"
          labelAlign="left"
          labelCol={{ flex: '100px' }}
          wrapperCol={{ flex: 'auto' }}
          initialValues={{ slave_id: 1 }}
          onFinish={(values) => void save(values)}
          onValuesChange={() => setDirty(true)}
          requiredMark={false}
        >
          {/* 第一行三个字段（设备名称、从站地址、型号），第二行设备位置占一格、描述占两格（设计稿的排法，表单不变高） */}
          <div className="grid grid-cols-3 gap-x-6">
            <Form.Item name="name" label="设备名称" rules={[{ required: true, whitespace: true, message: '请填写设备名称' }]}>
              <Input placeholder="如：1 号主变" aria-label="设备名称" />
            </Form.Item>
            <Form.Item
              name="slave_id"
              label="从站地址"
              rules={[{ required: true, message: '请填写从站地址' }, { type: 'integer', min: 1, max: 247, message: '从站地址应在 1 到 247 之间' }]}
            >
              <InputNumber style={{ width: '100%' }} min={1} max={247} precision={0} placeholder="1-247" aria-label="从站地址" />
            </Form.Item>
            <Form.Item name="model_id" label="型号">
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="可选：寄存器管理系统里的产品"
                aria-label="型号"
                loading={models.loading}
                options={[
                  ...models.items.map((item) => ({ value: item.id, label: modelLabel(item), disabled: !item.active })),
                  // 正在编辑的这一台选着的型号不在清单里了（那边删了产品、或者连不上）：也列出来，不然下拉框里只显示一个编号
                  ...(editing?.model_id && !models.items.some((item) => item.id === editing.model_id)
                    ? [{ value: editing.model_id, label: `${editing.model_name || editing.model_id}（清单里已经没有这个型号）` }]
                    : []),
                ]}
                popupMatchSelectWidth={false}
              />
            </Form.Item>
            <Form.Item name="location" label="设备位置">
              <Input placeholder="如：1 号车间" aria-label="设备位置" />
            </Form.Item>
            <Form.Item name="desc" label="描述" className="col-span-2">
              <Input placeholder="可选" aria-label="描述" />
            </Form.Item>
          </div>
          {models.source === 'local' && (
            <p className="mb-3 text-xs leading-[18px] text-warning" title={models.note} data-testid="device-models-local">
              连不上寄存器管理系统，型号只列出本机存过清单的那几个
            </p>
          )}
          <div className="flex gap-2">
            <Button type="primary" htmlType="submit" icon={<Save />} loading={saving}>
              保存设备
            </Button>
            {(editing || dirty) && <Button type="text" onClick={resetForm}>取消修改</Button>}
          </div>
        </Form>
      </Card>
    </div>
  )
}
