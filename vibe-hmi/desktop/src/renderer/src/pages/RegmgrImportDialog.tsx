import { useEffect, useMemo, useRef, useState, type Key } from 'react'
import { Button, Form, Table } from 'antd'
import type { TableProps } from 'antd'
import { api } from '../api'
import type { RegmgrConfig, RegmgrImportResult, RegmgrItem, RegmgrProduct } from '../api'
import { Dialog, DialogBanner, showDialog } from '../components/Dialog'
import { Check, ChevronLeft, CircleCheck, Download, Inbox, Plug, Save, X } from '../components/icons'
import { EmptyHint, StatusTag } from '../components/ui'
import { useResizableColumns } from '../components/tableSettings'
import type { ColumnBox } from '../components/tableColumns'
import { useFeedback } from '../lib/feedback'
import { errorText } from '../lib/hmi'
import { typeName } from '../lib/format'
import { RegmgrSettingsFields, type RegmgrSettingsForm } from './RegmgrSettingsFields'

/**
 * "从寄存器管理系统导入参数"的对话框（2026-12-16 加的）。寄存器管理系统（局域网里的网页服务）里每个产品名下
 * 录好了寄存器：选一个产品、勾几条，就变成这台设备的参数定义——新建设备之后不用一条条手填。
 *
 * 三种样子，都在这一个框里：
 *   连接设置   第一次用先填服务器地址、用户名、密码（能"测试连接"）。以后不用再填：顶上一行"已连接：地址 · 用户名"，
 *              旁边是"修改"（密码留空就是不改）
 *   选产品     所有产品一行一个（名称、型号、寄存器条数），已停用的排在后面、标出来
 *   勾选寄存器 这个产品名下启用的寄存器按地址排好。能导入的默认都勾上；不能导入的（字符串这类、名字当不了参数名、
 *              名字或地址在这台设备上已被占用）置灰、勾不了，最右边用红字写明原因。列宽能拖，拖过的记在本机
 *              （2026-12-25 用户提的，和设备管理、参数配置两张表一个做法；见 REGISTER_BOXES）
 * 导入之后两边不再联动：寄存器系统里改了，这里不会跟着变。
 *
 * 只在打开的时候才挂上（ParamsPage 里按条件渲染），关掉就卸载。
 */

type Busy = '' | 'test' | 'save' | 'products' | 'registers' | 'import'

const rowKey = (row: RegmgrItem): string => String(row.register.id)
const productKey = (row: RegmgrProduct): string => String(row.id)

/** 勾不了的行：格子里的字都是次要色（最右边那列自己上色） */
const muted = (row: RegmgrItem) => ({ className: row.problem ? 'text-fg-secondary' : '' })

/** "能不能导入"：能导入是绿色的"可以导入"，不能导入是红字的原因（放不下就截断，停上去看全文）。
 *  顶边对齐：按基线排的话行框会被图标撑高 1 像素（和参数关联的挑选框同一个做法） */
function Addable({ row }: { row: RegmgrItem }) {
  if (!row.problem) {
    return (
      <span className="inline-flex items-center gap-1 align-top text-success">
        <Check size={12} className="shrink-0" />
        可以导入
      </span>
    )
  }
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 align-top text-danger" title={row.problem}>
      <X size={12} className="shrink-0" />
      <span className="truncate">{row.problem}</span>
    </span>
  )
}

/** 顶上那一行：连的是哪个地址、哪个账号；右边是"修改"。连得上是绿色的勾和"已连接"，连不上（下面有红条）
 *  就不带勾、只写"连接设置"——不然和红条说的对不上 */
function ConnectionLine({ config, ok, onEdit }: { config: RegmgrConfig | null; ok: boolean; onEdit: () => void }) {
  return (
    <div className="flex items-center gap-2 text-sm">
      {ok && <CircleCheck size={14} className="shrink-0 text-success" />}
      <span className="min-w-0 truncate" title={config?.server_url}>
        {ok ? '已连接' : '连接设置'}：{config?.server_url} · {config?.username}
      </span>
      <Button size="small" type="text" className="ml-auto" onClick={onEdit}>
        修改
      </Button>
    </div>
  )
}

// 产品表：行高用默认的 40（放得下 22 高的"已停用"标签）
const productColumns: TableProps<RegmgrProduct>['columns'] = [
  {
    title: '产品名称',
    key: 'name',
    ellipsis: true,
    render: (_, row) => (
      <span className="inline-flex items-center gap-1.5">
        <span>{row.name || '（没有名称）'}</span>
        {!row.active && <StatusTag tone="muted">已停用</StatusTag>}
      </span>
    ),
  },
  { title: '型号', dataIndex: 'model', key: 'model', width: 200, ellipsis: true, render: (value: string) => value || '—' },
  { title: '寄存器', key: 'total', width: 100, align: 'right', render: (_, row) => `${row.total} 条` },
]

/**
 * 寄存器清单每一列的宽度规矩（和 registerColumns 按 key 对应）：前七列定宽，"能不能导入"占剩下的——原因是这一列的重点，
 * 尽量不截断（232 放得下"地址已被参数「pressure」占用"；参数名更长的，比如 backup_pressure，要 254，放不下就截断、停上去看全文）。
 *
 * 2026-12-25 用户说"列不能拖动，名字长了不能直接看全"。原来宽度是写死的（变量名 136、中文名 104），表头也没有把手。
 * 现在这张表和设备管理、参数配置一样能拖列宽（components/tableSettings.tsx），拖过的记在本机。默认宽度也照真实数据放宽：
 * 寄存器管理系统里的变量名长的有 25 个字符（Roboto Mono 12 号每个 7.2 宽，180）、中文名长的有 15 个汉字（180），
 * 136 / 104 都得截断，所以两列都给 208（180 的字加 24 的内边距，再留 4），对话框跟着 920 → 1100（REGISTER_WIDTH）：
 * 别的列不变，让出来的宽度都给"能不能导入"（原来 228，现在 232）。更长的名字停上去看全文，或者把列拖宽。
 * "导入后的分类"的 100 是 2026-12-16 晚上从 84 加宽的（表头六个字 70 宽，84 的时候压到了右边的内边距）。
 *
 * min 是再挤也不能比它窄的宽度：窗口窄（对话框跟着变窄）、或者把别的列拖宽时各列按比例让，让到这里为止；
 * 都到最窄还放不下，表格比框宽，在清单那一层里横向滚动
 */
const REGISTER_BOXES: ColumnBox[] = [
  { key: 'address', base: 68, min: 68 },
  { key: 'varName', base: 208, min: 136 },
  { key: 'name', base: 208, min: 104 },
  { key: 'type', base: 76, min: 70 },
  { key: 'access', base: 52, min: 48 },
  { key: 'unit', base: 64, min: 60 },
  { key: 'category', base: 100, min: 100 },
  { key: 'addable', base: 232, min: 216, flex: true },
]

// 寄存器清单：每一列多宽在 REGISTER_BOXES 里。地址、变量名、类型用等宽字；放不下的格子截断，停上去看全文（title）
const registerColumns: TableProps<RegmgrItem>['columns'] = [
  {
    title: '地址',
    key: 'address',
    onCell: muted,
    render: (_, row) => <span className="font-mono">{row.register.address}</span>,
  },
  {
    title: '变量名',
    key: 'varName',
    ellipsis: { showTitle: false },
    onCell: muted,
    render: (_, row) => (
      <span className="font-mono" title={row.register.varName}>
        {row.register.varName}
      </span>
    ),
  },
  { title: '中文名', key: 'name', ellipsis: true, onCell: muted, render: (_, row) => row.register.name || '—' },
  {
    title: '类型',
    key: 'type',
    onCell: muted,
    render: (_, row) => <span className="font-mono">{typeName(row.param?.type ?? row.register.type)}</span>,
  },
  { title: '读写', key: 'access', onCell: muted, render: (_, row) => row.param?.access ?? '—' },
  { title: '单位', key: 'unit', ellipsis: true, onCell: muted, render: (_, row) => row.param?.unit ?? '—' },
  { title: '导入后的分类', key: 'category', ellipsis: true, onCell: muted, render: (_, row) => row.param?.category ?? '—' },
  { title: '能不能导入', key: 'addable', render: (_, row) => <Addable row={row} /> },
]

/** 导入完了，有跳过的：另弹一个框列出跳过了哪些、为什么 */
function showSkipped(skipped: RegmgrImportResult['skipped'], added: number): void {
  showDialog((close) => (
    <Dialog
      open
      onClose={close}
      width={560}
      tone="warning"
      title={`有 ${skipped.length} 条没有导入`}
      testId="regmgr-skipped-dialog"
      footer={
        <Button type="primary" onClick={close}>
          知道了
        </Button>
      }
    >
      <div>{added ? `其余 ${added} 条已经导入。` : ''}下面这些没有导入，需要的话在参数配置里手动添加：</div>
      <div className="panel flex max-h-60 flex-col gap-1 overflow-y-auto">
        {skipped.map((item, index) => (
          <div key={`${index}/${item.name}`} className="flex gap-2">
            <span className="shrink-0 font-mono">{item.name}</span>
            <span className="min-w-0 break-words text-fg-secondary">{item.reason}</span>
          </div>
        ))}
      </div>
    </Dialog>
  ))
}

/**
 * 勾选寄存器的那张表（2026-12-25 从对话框里拆出来的）：列宽能拖——表头文字右边有把手，拖过的记在本机，双击把手恢复默认，
 * 和设备管理、参数配置两张表同一个做法（components/tableSettings.tsx）。单独成一个组件是因为量表格有多宽那一步
 * 要在表格挂上来之后做，而对话框从"选产品"走到这一步时它才挂上
 */
function RegisterTable({
  items,
  picked,
  onPicked,
}: {
  items: RegmgrItem[] | null
  picked: Key[]
  onPicked: (keys: Key[]) => void
}) {
  // 勾选那一列 44 宽，不归列宽设置管
  const tableBox = useRef<HTMLDivElement>(null)
  const { columns, scrollX } = useResizableColumns('regmgr-import', registerColumns, REGISTER_BOXES, tableBox, 44)
  return (
    // 拖列宽时的参考线画在 .table-box 上（styles.css）
    <div ref={tableBox} className="table-box">
      {/* 最多露出表头加 7 行，多了在这层里滚动；列拖宽到放不下时也在这层里横向滚动 */}
      <div className="picker-table">
        <Table
          rowKey={rowKey}
          size="small"
          className="rows-36"
          loading={items === null}
          columns={columns}
          dataSource={items ?? []}
          scroll={{ x: scrollX }}
          // 横向滚动交给外面那层：组件库给了 scroll.x 会让 .ant-table-content 自己滚，表头的吸顶就去贴它了，
          // 纵向滚动（在外面那层）时表头不再吸顶；它自己不滚，表头就还是贴着外面那层的顶边
          styles={{ content: { overflow: 'visible' } }}
          pagination={false}
          rowSelection={{
            selectedRowKeys: picked,
            onChange: onPicked,
            columnWidth: 44,
            getCheckboxProps: (row) => ({ disabled: !!row.problem, 'aria-label': `导入 ${row.register.varName}` }),
          }}
        />
      </div>
    </div>
  )
}

/** 寄存器清单那一步对话框多宽：照 REGISTER_BOXES 的默认宽度算出来的，放得下加宽后的"变量名""中文名"，
 *  "能不能导入"还是占 232。选产品那一步还是 920（设计稿） */
const REGISTER_WIDTH = 1100

export function RegmgrImportDialog({
  deviceId,
  deviceName,
  onClose,
  onImported,
}: {
  deviceId: string
  deviceName: string
  onClose: () => void
  /** 导入成功了（哪怕一条都没加进来）：界面重新读一遍（参数表、侧边栏的采样点数、设备表里的参数个数都要跟着变） */
  /** 导入成功之后；带着导进来的参数名（页面靠它翻到新行所在的那一页） */
  onImported: (added: string[]) => Promise<void> | void
}) {
  const { message } = useFeedback()
  const toast = useRef(message)
  toast.current = message
  const close = useRef(onClose)
  close.current = onClose
  const [form] = Form.useForm<RegmgrSettingsForm>()
  const [config, setConfig] = useState<RegmgrConfig | null>(null)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState<Busy>('')
  const [error, setError] = useState<string | null>(null)
  const [products, setProducts] = useState<RegmgrProduct[] | null>(null)
  /** 选产品那一步里选中的那一个（产品 id 变成字符串） */
  const [choice, setChoice] = useState<string | null>(null)
  /** 正在看寄存器清单的那个产品 */
  const [product, setProduct] = useState<RegmgrProduct | null>(null)
  const [items, setItems] = useState<RegmgrItem[] | null>(null)
  const [picked, setPicked] = useState<Key[]>([])
  /** 清单读到的时候它已经不是当前要看的产品了（中途点了"换一个产品"又选了别的）：这份结果丢掉 */
  const request = useRef(0)

  // 每次打开都重新读连接设置：填过了就去读产品，没填过先进连接设置
  useEffect(() => {
    let current = true
    api.regmgr.configGet().then(
      (loaded) => {
        if (!current) return
        setConfig(loaded)
        if (loaded.configured) {
          setEditing(false)
          void loadProducts()
        } else {
          setEditing(true)
        }
      },
      (failure) => {
        if (!current) return
        toast.current.error(`读取连接设置失败：${errorText(failure)}`)
        close.current()
      }
    )
    return () => {
      current = false
    }
  }, [deviceId])

  async function loadProducts(): Promise<void> {
    setBusy('products')
    setError(null)
    try {
      setProducts(await api.regmgr.products())
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy('')
    }
  }

  function startEditing(): void {
    setError(null)
    setEditing(true)
  }

  async function saveSettings(values: RegmgrSettingsForm): Promise<void> {
    setBusy('save')
    try {
      const saved = await api.regmgr.configSave({
        server_url: values.server_url.trim(),
        username: values.username.trim(),
        password: values.password,
      })
      setConfig(saved)
      setEditing(false)
      toast.current.success('连接设置已保存')
      await loadProducts()
    } catch (failure) {
      toast.current.error(`保存失败：${errorText(failure)}`)
    } finally {
      setBusy('')
    }
  }

  /** 用表单里填的（密码留空就是保存过的）登录一次看通不通；结果另弹一个框说（和模型配置的"测试连接"一样） */
  async function testSettings(): Promise<void> {
    let values: RegmgrSettingsForm
    try {
      values = await form.validateFields()
    } catch {
      return // 表单里已经把原因标在字段下面了
    }
    setBusy('test')
    try {
      const result = await api.regmgr.test({
        server_url: values.server_url.trim(),
        username: values.username.trim(),
        password: values.password,
      })
      showDialog((hide) => (
        <Dialog
          open
          onClose={hide}
          width={520}
          tone={result.ok ? 'success' : 'danger'}
          title={result.ok ? '连接成功' : '连接失败'}
          testId="regmgr-test-dialog"
          footer={
            <Button type="primary" onClick={hide}>
              知道了
            </Button>
          }
        >
          {result.ok ? (
            <div>
              登录成功：{result.user?.realName || result.user?.username || values.username.trim()}
              {`（${values.server_url.trim()}）`}
            </div>
          ) : (
            <>
              <div>请检查服务器地址、用户名和密码。</div>
              <pre className="gw-log">{result.error}</pre>
            </>
          )}
        </Dialog>
      ))
    } catch (failure) {
      toast.current.error(`测试失败：${errorText(failure)}`)
    } finally {
      setBusy('')
    }
  }

  /** 选中一个产品，读它名下的寄存器；能导入的默认都勾上 */
  async function openProduct(next: RegmgrProduct): Promise<void> {
    const ticket = ++request.current
    setProduct(next)
    setItems(null)
    setPicked([])
    setError(null)
    setBusy('registers')
    try {
      const list = await api.regmgr.registers({ device_id: deviceId, product_id: String(next.id) })
      if (ticket !== request.current) return
      setItems(list)
      setPicked(list.filter((row) => !row.problem).map(rowKey))
    } catch (failure) {
      if (ticket === request.current) setError(errorText(failure))
    } finally {
      if (ticket === request.current) setBusy('')
    }
  }

  function backToProducts(): void {
    request.current += 1
    setProduct(null)
    setItems(null)
    setPicked([])
    setChoice(null)
    setError(null)
    setBusy('')
  }

  async function submit(): Promise<void> {
    if (!product || !picked.length) return
    setBusy('import')
    try {
      const result = await api.regmgr.import({
        device_id: deviceId,
        product_id: String(product.id),
        register_ids: picked.map(String),
      })
      close.current()
      const { added, skipped } = result
      if (added.length) toast.current.success(`已导入 ${added.length} 条到「${deviceName}」`)
      else toast.current.warning(`一条都没有导入到「${deviceName}」`)
      if (skipped.length) showSkipped(skipped, added.length)
      await onImported(added)
    } catch (failure) {
      toast.current.error(`导入失败：${errorText(failure)}`)
    } finally {
      setBusy('')
    }
  }

  const chosen = useMemo(() => products?.find((row) => productKey(row) === choice) ?? null, [products, choice])
  const importable = items?.filter((row) => !row.problem).length ?? 0
  const blocked = items ? items.length - importable : 0

  const footer = editing ? (
    <>
      {config?.configured && (
        <Button
          onClick={() => {
            setEditing(false)
            setError(null)
          }}
        >
          取消
        </Button>
      )}
      <Button icon={<Plug />} loading={busy === 'test'} onClick={() => void testSettings()}>
        测试连接
      </Button>
      <Button type="primary" icon={<Save />} loading={busy === 'save'} onClick={() => form.submit()}>
        保存
      </Button>
    </>
  ) : product ? (
    <>
      <Button onClick={onClose}>取消</Button>
      <Button type="primary" icon={<Download />} disabled={!picked.length} loading={busy === 'import'} onClick={() => void submit()}>
        {picked.length ? `导入 ${picked.length} 条` : '导入'}
      </Button>
    </>
  ) : (
    <>
      <Button onClick={onClose}>取消</Button>
      <Button type="primary" disabled={!chosen} loading={busy === 'registers'} onClick={() => chosen && void openProduct(chosen)}>
        下一步
      </Button>
    </>
  )

  return (
    <Dialog
      open
      onClose={onClose}
      width={editing ? 560 : product ? REGISTER_WIDTH : 920}
      title="从寄存器管理系统导入参数"
      testId="regmgr-import-dialog"
      footNote={!editing && product ? `已勾选 ${picked.length} 条` : undefined}
      footer={footer}
    >
      {error && <DialogBanner tone="danger">{error}</DialogBanner>}
      {editing ? (
        <>
          {/* 连接设置的三个字段在 RegmgrSettingsFields 里（设备寄存器页、分类管理页也用同一份） */}
          <RegmgrSettingsFields form={form} config={config} onFinish={(values) => void saveSettings(values)} />
        </>
      ) : product ? (
        <>
          <ConnectionLine config={config} ok={!error} onEdit={startEditing} />
          <div className="flex items-center gap-2 text-sm">
            <Button size="small" type="text" icon={<ChevronLeft />} onClick={backToProducts}>
              换一个产品
            </Button>
            <span className="min-w-0 truncate">
              产品：<span className="font-bold">{product.name}</span>
              {product.model ? `（${product.model}）` : ''} · 启用的寄存器 {product.total} 条
            </span>
          </div>
          {/* 工具行的小号按钮是 32 高、12 的字（styles.css 的 .picker-toolbar） */}
          <div className="picker-toolbar flex items-center gap-2">
            <Button size="small" onClick={() => setPicked((items ?? []).filter((row) => !row.problem).map(rowKey))}>
              全选
            </Button>
            <Button size="small" onClick={() => setPicked([])}>
              全不选
            </Button>
            {items && (
              <span className="ml-auto text-xs text-fg-secondary">
                能导入的 {importable} 条{blocked ? `，不能导入的 ${blocked} 条` : ''}
              </span>
            )}
          </div>
          <RegisterTable items={items} picked={picked} onPicked={setPicked} />
        </>
      ) : (
        <>
          <ConnectionLine config={config} ok={!error} onEdit={startEditing} />
          <p>选一个产品：把它名下启用的寄存器导入成「{deviceName}」的参数。</p>
          {products === null ? (
            error ? (
              <div>
                <Button size="small" onClick={() => void loadProducts()}>
                  重新读取
                </Button>
              </div>
            ) : (
              <span className="text-fg-secondary">正在读取产品…</span>
            )
          ) : products.length ? (
            <div className="picker-table">
              <Table
                rowKey={productKey}
                size="small"
                columns={productColumns}
                dataSource={products}
                pagination={false}
                rowSelection={{
                  type: 'radio',
                  selectedRowKeys: choice ? [choice] : [],
                  onChange: (keys) => setChoice(keys.length ? String(keys[0]) : null),
                  columnWidth: 44,
                }}
                onRow={(row) => ({
                  onClick: () => setChoice(productKey(row)),
                  style: { cursor: 'pointer' },
                })}
              />
            </div>
          ) : (
            <EmptyHint icon={<Inbox size={28} />} className="py-4" testId="regmgr-no-products">
              寄存器管理系统里还没有产品：先在那边建好产品、加上寄存器
            </EmptyHint>
          )}
        </>
      )}
    </Dialog>
  )
}
