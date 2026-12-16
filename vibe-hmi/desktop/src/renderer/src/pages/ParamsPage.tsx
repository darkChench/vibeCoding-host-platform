import { useCallback, useEffect, useMemo, useRef, useState, type Key } from 'react'
import { Button, Card, Form, Input, InputNumber, Select, Space, Table } from 'antd'
import type { InputRef, TableProps } from 'antd'
import { ArrowDown, ArrowUp, Download, Inbox, Link, LinkOff, Pencil, Plus, Save, Trash2 } from '../components/icons'
import { api } from '../api'
import type { ParamDef, ParamInput } from '../api'
import { DeviceSelect } from '../components/DeviceSelect'
import { ControlLabel, EmptyHint, PageHeader, StatusTag } from '../components/ui'
import { errorText } from '../lib/hmi'
import { useFeedback } from '../lib/feedback'
import { useStore } from '../lib/store'
import { currentDevice, devices, setCurrentDevice } from '../state/devices'
import { refreshOverview } from '../state/overview'
import { ParamLinkDialog } from './ParamLinkDialog'
import { RegmgrImportDialog } from './RegmgrImportDialog'
import type { PageId } from './registry'

/**
 * 参数配置页：上面是当前设备的参数定义表，下面是新增 / 编辑参数的表单。
 *
 * 内容的档次：
 *   一级  表单的"保存定义"——本页唯一的主操作
 *   二级  页头的"从寄存器管理系统导入"、卡头的增删改、关联参数、上移下移、分类筛选、设备切换（这些按钮不置灰：没勾选就点了，提示先勾选）
 *   三级  卡片标题旁的"已同步 / 未保存"
 * 校验做两遍：表单里先拦一遍（必填、格式），后台保存时再按"同一台设备内名称、地址唯一"查一遍，
 * 后台查出来的问题标回表单对应的字段上。
 *
 * 参数关联（2026-12-14）：新设备要用的参数在别的设备上已经配过时，用卡头的"关联参数"挑过来（设备一条参数都没有时列表里
 * 直接给入口）。关联 = 同一条定义：在任何一台设备上改了它，关联着的设备上那一份一起改；哪台要不一样就"解除关联"。
 * 勾一条点"编辑勾选"，表单里写明保存后哪几台一起改、右下角是"解除关联"。
 *
 * 从寄存器管理系统导入（2026-12-16）：参数在寄存器管理系统里已经录好时，用页头的"从寄存器管理系统导入"选产品、勾寄存器，
 * 一次导成这台设备的参数（pages/RegmgrImportDialog.tsx）。导入之后两边不再联动。按钮在页头右边（卡头放不下）。
 */

const CATEGORIES = ['采样参数', '配置参数']
const TYPES = ['uint8', 'int16', 'uint16', 'int32', 'uint32', 'float32', 'bool']
const ACCESSES = ['只读', '只写', '读写']
// 筛选的名字并进了下拉框（第一项是"全部分类"）：卡头多了"关联参数"之后，带着标签放不下
const CATEGORY_FILTERS = [{ value: 'all', label: '全部分类' }, ...CATEGORIES.map((item) => ({ value: item, label: item }))]

/** 新建参数时表单的初始值（和旧界面一致） */
const BLANK: ParamInput = {
  name: '',
  display: '',
  address: '',
  category: '采样参数',
  type: 'uint16',
  access: '只读',
  curve: '否',
  status: '否',
  unit: '',
  decimals: 0,
  min: '',
  max: '',
  desc: '',
}

type CategoryFilter = 'all' | string

/** "关联 N 台"：N 是别的设备的台数；停上去说是哪几台 */
function LinkedTag({ names }: { names: string[] }) {
  const title = `和${names.map((name) => `「${name}」`).join('')}上的参数是同一条定义：在任何一台设备上改了，其余几台一起改`
  return (
    <StatusTag tone="primary" className="shrink-0" title={title}>
      关联 {names.length} 台
    </StatusTag>
  )
}

export function ParamsPage({ onOpen }: { onOpen: (page: PageId) => void }) {
  const { message, confirm } = useFeedback()
  const toast = useRef(message)
  toast.current = message
  const deviceList = useStore(devices)
  const deviceId = useStore(currentDevice)
  const [form] = Form.useForm<ParamInput>()
  const nameInput = useRef<InputRef>(null)
  const [category, setCategory] = useState<CategoryFilter>('all')
  const [params, setParams] = useState<ParamDef[] | null>(null)
  /** 这台设备一条参数都没有（不是被分类筛选筛空的）：列表里画空态 */
  const [isEmpty, setIsEmpty] = useState(false)
  const [selected, setSelected] = useState<Key[]>([])
  /** 正在修改的那一条的参数名；null 表示新增 */
  const [original, setOriginal] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [picker, setPicker] = useState(false)
  /** "从寄存器管理系统导入参数"的对话框开没开 */
  const [importer, setImporter] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    if (!deviceId) {
      setParams([])
      setIsEmpty(true)
      return
    }
    try {
      const list = await api.param.list({ device_id: deviceId, category })
      // 筛选出空不等于这台设备没有参数：不带筛选再读一遍，真的一条都没有才画空态
      const empty = !list.length && !(await api.param.list({ device_id: deviceId })).length
      setParams(list)
      setIsEmpty(empty)
    } catch (error) {
      // 不把 message 写进依赖（它每次渲染可能不是同一个对象，否则这个函数会跟着变、下面的副作用会反复触发）
      toast.current.error(`读取参数失败：${errorText(error)}`)
    }
  }, [deviceId, category])

  // 切换设备或筛选之后重读；表单回到新增（表单是针对某台设备的）
  useEffect(() => {
    setSelected([])
    form.resetFields()
    setOriginal(null)
    setDirty(false)
    void load()
  }, [load, form])

  /** 没勾就点了要勾选的按钮：说一句该怎么办（设计稿里这些按钮不置灰） */
  function pick(): ParamDef | null {
    if (selected.length > 1) {
      message.info('只能勾选一条参数')
      return null
    }
    const target = params?.find((param) => param.name === selected[0])
    if (!target) message.info('请先在列表里勾选一条参数')
    return target ?? null
  }

  /** 回到新增（表单清空）；focus 时把光标放进"参数名" */
  function startNew(focus = false): void {
    form.resetFields()
    setOriginal(null)
    setDirty(false)
    setSelected([])
    if (focus) {
      // 等表单重置画完再放光标，顺带把它滚到看得见的地方
      requestAnimationFrame(() => {
        nameInput.current?.nativeElement?.scrollIntoView({ block: 'nearest' })
        nameInput.current?.focus({ cursor: 'all' })
      })
    }
  }

  function editSelected(): void {
    const target = pick()
    if (!target) return
    form.setFieldsValue({ ...target, status: target.status ?? '否' })  // 旧版本的参数没有"状态展示"，按"否"带出来
    setOriginal(target.name)
    setDirty(false)
  }

  async function save(values: ParamInput): Promise<void> {
    if (!deviceId) return
    setSaving(true)
    try {
      const result = await api.param.save({
        device_id: deviceId,
        param: values,
        original_name: original ?? undefined,
      })
      if (!result.ok) {
        // 后台按"同一台设备内唯一"查出来的问题，标到对应的字段上
        form.setFields(
          Object.entries(result.errors).map(([name, text]) => ({
            name: name as keyof ParamInput,
            errors: [text],
          }))
        )
        // 改的是关联着的参数、在别的设备上撞了名字或地址：整次没保存（字段上写着"在「××」上：…"），再说一声
        if (result.conflict_devices?.length) {
          message.error(`没有保存：在关联着的${result.conflict_devices.map((name) => `「${name}」`).join('')}上会和已有的参数冲突`)
        }
        return
      }
      const label = result.param.display || result.param.name
      if (!original) {
        message.success('已添加参数')
      } else if (result.linked_devices?.length) {
        message.success(`已保存参数「${label}」，关联着的 ${result.linked_devices.length} 台设备一起改了`)
      } else {
        message.success(`已保存参数「${label}」`)
      }
      startNew()
      await Promise.all([load(), refreshOverview()])
    } catch (error) {
      message.error(`保存失败：${errorText(error)}`)
    } finally {
      setSaving(false)
    }
  }

  async function deleteSelected(): Promise<void> {
    if (!selected.length) {
      message.info('请先在列表里勾选要删除的参数')
      return
    }
    const targets = params?.filter((param) => selected.includes(param.name)) ?? []
    if (!targets.length || !deviceId) return
    const names = targets.map((param) => `「${param.display || param.name}」`).join('、')
    const ok = await confirm({
      title: `删除 ${targets.length} 条参数？`,
      content: `将删除 ${names}，删除后需要重新添加。`,
      okText: '删除',
      danger: true,
    })
    if (!ok) return
    try {
      // 只删这台设备上的那一份；关联着的别的设备不动（组里只剩一台时，后台自动把剩下那一份的关联去掉）
      await api.param.delete({
        device_id: deviceId,
        names: targets.map((param) => param.name),
      })
      setSelected([])
      if (original && targets.some((param) => param.name === original)) startNew()
      await Promise.all([load(), refreshOverview()])
    } catch (error) {
      message.error(`删除失败：${errorText(error)}`)
    }
  }

  async function move(direction: 'up' | 'down'): Promise<void> {
    const target = pick()
    if (!target || !deviceId) return
    const index = params?.findIndex((param) => param.name === target.name) ?? -1
    const last = (params?.length ?? 1) - 1
    if ((direction === 'up' && index <= 0) || (direction === 'down' && index >= last)) {
      message.info(direction === 'up' ? '这条已经在最上面了' : '这条已经在最下面了')
      return
    }
    try {
      await api.param.move({
        device_id: deviceId,
        name: target.name,
        direction,
        category,
      })
      await load()
    } catch (error) {
      message.error(`移动失败：${errorText(error)}`)
    }
  }

  async function switchDevice(next: string | undefined): Promise<void> {
    if (!next) return
    try {
      await setCurrentDevice(next)
      // 侧边栏"实时监控 N 点"是当前设备的采样参数个数：换了设备要重新读一遍，不然停在上一台的数上
      await refreshOverview()
    } catch (error) {
      message.error(`切换设备失败：${errorText(error)}`)
    }
  }

  /** 别的设备上有参数，才有东西可以关联 */
  const othersHaveParams = deviceList.some((device) => device.id !== deviceId && device.param_count > 0)

  function openPicker(): void {
    if (!deviceId) return
    if (!othersHaveParams) {
      message.info('别的设备上还没有参数，没有可以关联的：先在别的设备上配好参数，或者在这里自己新增')
      return
    }
    setPicker(true)
  }

  /** 从寄存器管理系统导入：对着当前这台设备，所以得先有设备（页面标题下面选的那一个） */
  function openImporter(): void {
    if (!deviceId) return
    setImporter(true)
  }

  /** 关联成功之后：重新读一遍（表里多了几行，侧边栏的采样点数、设备表里的参数个数也跟着变） */
  async function reloadAll(): Promise<void> {
    setSelected([])
    await Promise.all([load(), refreshOverview()])
  }

  /** 解除这一条的关联：这台设备上的那一份改成独立的，以后各改各的；别的设备上那一份不变 */
  async function unlink(): Promise<void> {
    if (!deviceId || !original || !edited?.link) return
    try {
      await api.param.unlink({ device_id: deviceId, name: original })
      message.success(`已解除关联：「${edited.display || edited.name}」在这台设备上改成独立的一份，以后各改各的`)
      await Promise.all([load(), refreshOverview()])
    } catch (error) {
      message.error(`解除关联失败：${errorText(error)}`)
    }
  }

  // 前九列定宽（和设计稿一样），说明占剩下的；参数名、地址、类型用等宽字。
  // 参数名那一格不带"关联 N 台"的标签了（2026-12-15 用户去掉的；要看一条参数关联着哪几台，勾上点"编辑勾选"）；
  // 名字太长时截断，停上去看全名
  const columns = useMemo<TableProps<ParamDef>['columns']>(
    () => [
      {
        title: '参数名',
        dataIndex: 'name',
        key: 'name',
        width: 176,
        ellipsis: { showTitle: false },
        render: (name: string) => (
          <span className="font-mono" title={name}>
            {name}
          </span>
        ),
      },
      {
        title: '显示名',
        dataIndex: 'display',
        key: 'display',
        width: 110,
        ellipsis: true,
      },
      {
        title: '地址',
        dataIndex: 'address',
        key: 'address',
        width: 76,
        onCell: () => ({ className: 'font-mono' }),
      },
      { title: '分类', dataIndex: 'category', key: 'category', width: 84 },
      {
        title: '类型',
        dataIndex: 'type',
        key: 'type',
        width: 80,
        onCell: () => ({ className: 'font-mono' }),
      },
      { title: '权限', dataIndex: 'access', key: 'access', width: 60 },
      { title: '单位', dataIndex: 'unit', key: 'unit', width: 72 },
      {
        title: '小数',
        dataIndex: 'decimals',
        key: 'decimals',
        align: 'right',
        width: 56,
      },
      {
        title: '范围',
        key: 'range',
        width: 130,
        render: (_, row) => (row.min === '' && row.max === '' ? '—' : `${row.min} ~ ${row.max}`),
      },
      {
        title: '说明',
        dataIndex: 'desc',
        key: 'desc',
        ellipsis: true,
        render: (value: string) => value || '—',
      },
    ],
    []
  )

  if (!deviceList.length) {
    return (
      <div className="page h-full">
        <PageHeader title="参数配置" subtitle="Modbus RTU 参数定义" />
        <Card
          size="small"
          className="flex min-h-0 flex-1 flex-col"
          title="Modbus RTU 参数定义"
          styles={{ body: { flex: 1, minHeight: 0, display: 'flex' } }}
        >
          <EmptyHint
            icon={<Inbox size={28} />}
            action={
              <Button type="primary" icon={<Plus />} onClick={() => onOpen('deviceManage')}>
                去添加设备
              </Button>
            }
          >
            还没有设备：先添加一台设备，才能为它配置参数
          </EmptyHint>
        </Card>
      </div>
    )
  }

  const deviceName = deviceList.find((item) => item.id === deviceId)?.name ?? ''
  // 正在修改的那一条（读的是最新的参数表：解除关联、保存之后标签和说明跟着变）
  const edited = original ? params?.find((param) => param.name === original) : undefined
  const linkedDevices = edited?.link_devices ?? []

  return (
    <div className="page h-full">
      <PageHeader
        title="参数配置"
        subtitle={deviceName ? `${deviceName} · Modbus RTU 参数定义` : 'Modbus RTU 参数定义'}
        actions={[
          <Button key="import" icon={<Download />} onClick={openImporter}>
            从寄存器管理系统导入
          </Button>,
          <ControlLabel key="label">设备</ControlLabel>,
          <DeviceSelect
            key="select"
            ariaLabel="当前设备"
            value={deviceId}
            onChange={(next) => void switchDevice(next)}
            width={200}
          />,
        ]}
      />
      {/* 操作都在卡头右边（设计稿）：六个按钮、分类筛选（它的标签并进了下拉框）。
          "从寄存器管理系统导入"不在卡头里：卡头本来就快满了，1280 宽的窗口里再放一个这么长名字的按钮会把标题压住，
          所以放在页头右边、设备下拉框的左边（2026-12-16） */}
      <Card
        size="small"
        title={
          <Space size={8}>
            Modbus RTU 参数定义
            <StatusTag tone={dirty ? 'warn' : 'ok'}>{dirty ? '未保存' : '已同步'}</StatusTag>
          </Space>
        }
        extra={
          <>
            <Button size="small" icon={<Plus />} onClick={() => startNew()}>
              新增参数
            </Button>
            <Button size="small" icon={<Link />} onClick={openPicker}>
              关联参数
            </Button>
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
            <Select
              aria-label="分类筛选"
              style={{ width: 112 }}
              value={category}
              onChange={setCategory}
              options={CATEGORY_FILTERS}
            />
          </>
        }
      >
        {isEmpty ? (
          // 一条参数都没有：列表里是空态，直接给两个入口（别的设备上有参数才给"关联"）。两个都是次要按钮——这一页的主按钮是表单的"保存定义"
          <EmptyHint
            icon={<Inbox size={28} />}
            testId="params-empty"
            action={
              <div className="flex gap-2">
                {othersHaveParams && (
                  <Button icon={<Link />} onClick={openPicker}>
                    从其他设备关联参数
                  </Button>
                )}
                <Button icon={<Plus />} onClick={() => startNew(true)}>
                  自己新增一条
                </Button>
              </div>
            }
          >
            「{deviceName}」还没有参数
          </EmptyHint>
        ) : (
          // 卡片包住全部的行，参数多了整页滚动；表头贴着滚动区的顶边
          <div>
            <Table
              sticky
              rowKey="name"
              size="small"
              className="rows-36"
              loading={params === null}
              columns={columns}
              dataSource={params ?? []}
              pagination={false}
              rowSelection={{
                selectedRowKeys: selected,
                onChange: setSelected,
                columnWidth: 44,
              }}
            />
          </div>
        )}
      </Card>

      <Card
        size="small"
        title={
          <Space size={8}>
            {original ? `编辑参数：${original}` : '新增参数'}
            {linkedDevices.length ? <LinkedTag names={linkedDevices} /> : null}
            <StatusTag tone="muted">表单</StatusTag>
            {linkedDevices.length ? (
              <span className="text-xs font-normal text-fg-secondary">
                保存后，{linkedDevices.map((name) => `「${name}」`).join('')}上的这条参数一起改。
              </span>
            ) : null}
          </Space>
        }
      >
        <Form
          form={form}
          layout="vertical"
          className="form-stacked"
          initialValues={BLANK}
          onFinish={(values) => void save(values)}
          onValuesChange={() => setDirty(true)}
          requiredMark={false}
        >
          {/* 标签在控件上面、一行四个、每列等宽，列之间 16、行之间 12（设计稿的排法） */}
          <div className="grid grid-cols-4 gap-x-4">
            <Form.Item
              name="name"
              label="参数名"
              rules={[
                { required: true, whitespace: true, message: '请填写参数名' },
                {
                  pattern: /^[A-Za-z_][A-Za-z0-9_]*$/,
                  message: '仅允许字母数字下划线，且不以数字开头',
                },
              ]}
            >
              <Input ref={nameInput} placeholder="如：temperature" aria-label="参数名" />
            </Form.Item>
            <Form.Item
              name="display"
              label="显示名"
              rules={[{ required: true, whitespace: true, message: '请填写显示名' }]}
            >
              <Input placeholder="如：温度" aria-label="显示名" />
            </Form.Item>
            <Form.Item
              name="address"
              label="Modbus 地址"
              rules={[
                { required: true, whitespace: true, message: '请填写地址' },
                {
                  pattern: /^(0x[0-9a-fA-F]{1,4}|\d{1,5})$/,
                  message: '十进制如 1000，或 16 进制如 0x03E8',
                },
              ]}
            >
              <Input placeholder="0x0000 或 4096" aria-label="Modbus 地址" />
            </Form.Item>
            <Form.Item name="category" label="参数分类" rules={[{ required: true, message: '请选择分类' }]}>
              <Select options={CATEGORIES.map((item) => ({ value: item }))} aria-label="参数分类" />
            </Form.Item>
            <Form.Item name="type" label="数据类型" rules={[{ required: true, message: '请选择类型' }]}>
              <Select options={TYPES.map((item) => ({ value: item }))} aria-label="数据类型" />
            </Form.Item>
            <Form.Item name="access" label="访问权限" rules={[{ required: true, message: '请选择权限' }]}>
              <Select options={ACCESSES.map((item) => ({ value: item }))} aria-label="访问权限" />
            </Form.Item>
            <Form.Item
              name="unit"
              label="单位"
              rules={[
                {
                  required: true,
                  whitespace: true,
                  message: '请填写单位，没有单位填 -',
                },
              ]}
            >
              <Input placeholder="如：℃" aria-label="单位" />
            </Form.Item>
            <Form.Item name="decimals" label="小数位数" rules={[{ required: true, message: '请填写小数位数' }]}>
              <InputNumber
                style={{ width: '100%' }}
                min={0}
                max={6}
                precision={0}
                placeholder="0"
                aria-label="小数位数"
              />
            </Form.Item>
            <Form.Item name="min" label="最小值">
              <Input placeholder="可不填" aria-label="最小值" />
            </Form.Item>
            <Form.Item name="max" label="最大值">
              <Input placeholder="可不填" aria-label="最大值" />
            </Form.Item>
            <Form.Item name="curve" label="曲线展示">
              <Select options={['否', '是'].map((item) => ({ value: item }))} aria-label="曲线展示" />
            </Form.Item>
            {/* 状态展示（2026-12-15）：选"是"的参数在实时监控页的"状态监测"一栏按读数 0 / 1 画灯；和"曲线展示"互不影响 */}
            <Form.Item name="status" label="状态展示">
              <Select options={['否', '是'].map((item) => ({ value: item }))} aria-label="状态展示" />
            </Form.Item>
            {/* 说明独占第四行（设计稿） */}
            <Form.Item name="desc" label="说明" className="col-span-4">
              <Input placeholder="可选" aria-label="说明" />
            </Form.Item>
          </div>
          <div className="flex gap-2">
            <Button type="primary" htmlType="submit" icon={<Save />} loading={saving}>
              保存定义
            </Button>
            {(original || dirty) && (
              <Button type="text" onClick={() => startNew()}>
                取消修改
              </Button>
            )}
            {/* 正在改的是关联着的参数：右下角给它"解除关联"（这台设备的那一份改成独立的） */}
            {edited?.link && (
              <Button type="text" className="ml-auto" icon={<LinkOff />} onClick={() => void unlink()}>
                解除关联
              </Button>
            )}
          </div>
        </Form>
      </Card>

      {picker && deviceId && (
        <ParamLinkDialog
          deviceId={deviceId}
          deviceName={deviceName}
          onClose={() => setPicker(false)}
          onLinked={reloadAll}
        />
      )}
      {importer && deviceId && (
        <RegmgrImportDialog
          deviceId={deviceId}
          deviceName={deviceName}
          onClose={() => setImporter(false)}
          onImported={reloadAll}
        />
      )}
    </div>
  )
}
