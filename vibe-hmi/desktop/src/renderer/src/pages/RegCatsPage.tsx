import { Fragment, useEffect, useMemo, useRef, useState, type Key } from 'react'
import { Button, Card, Input, Space, Table } from 'antd'
import type { TableProps } from 'antd'
import { api } from '../api'
import type { RegCategory, RegCategoryRemote } from '../api'
import { Dialog, DialogBanner, showDialog } from '../components/Dialog'
import { EmptyHint, PageHeader, StatusTag } from '../components/ui'
import { Check, ChevronDown, ChevronRight, Download, ListTree, Pencil, Plus, Trash2 } from '../components/icons'
import { errorText } from '../lib/hmi'
import { useFeedback } from '../lib/feedback'
import { RegmgrConfigDialog } from './RegmgrConfigDialog'

/**
 * 分类管理页（2026-12-21 出的设计稿、2026-12-22 实现）：上位机自己的寄存器分类，一级、二级两层，
 * 逻辑和页面布局照寄存器管理系统的分类页——一级分类一行，后面写它有几个二级分类；双击那一行（或点箭头）展开 / 收起；
 * 一级那行多一个"添加二级分类"；重命名、删除是文字按钮、靠左排（二级那行的和它对齐）。"用它的寄存器"是条数：
 * 本机存着的寄存器清单里 cat1 / cat2 等于它的条数。在用着的、下面还有二级分类的不能删。
 *
 * 内容的档次：
 *   一级  "新建一级分类"——这一页的主操作
 *   二级  "从寄存器管理系统导入"（把那边的分类树搬过来，本机同一个一级分类下已有同名的不重复建）
 *   三级  每行的"添加二级分类""重命名""删除"
 * 新建 / 重命名是一个框：一个名字，最多 32 个字。
 *
 * TODO：本机的分类树和「设备寄存器」页的分组怎么挂钩还没定（2026-12-22 问过用户，还没说）——现在那一页按寄存器
 * 自己带的 cat1 / cat2 分组；这里改名只改这棵树，不动本机存着的寄存器清单。
 */

export function RegCatsPage() {
  const { message } = useFeedback()
  const toast = useRef(message)
  toast.current = message
  const [tree, setTree] = useState<RegCategory[] | null>(null)
  /** 收起来的一级分类 */
  const [folded, setFolded] = useState<string[]>([])
  const [importer, setImporter] = useState(false)

  useEffect(() => {
    let current = true
    api.regcats
      .list()
      .then((next) => {
        if (current) setTree(next)
      })
      .catch((error) => toast.current.error(`读取分类失败：${errorText(error)}`))
    return () => {
      current = false
    }
  }, [])

  const totals = useMemo(() => {
    const tops = tree ?? []
    return { tops: tops.length, seconds: tops.reduce((sum, node) => sum + (node.children?.length ?? 0), 0) }
  }, [tree])

  function toggleFold(name: string): void {
    setFolded((prev) => (prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name]))
  }

  /** 新建一级分类、添加二级分类、重命名是同一个框 */
  function openNameDialog(mode: 'create' | 'child' | 'rename', target?: RegCategory): void {
    const dialog =
      mode === 'create'
        ? { title: '新建一级分类', label: '一级分类名称', value: '', placeholder: '例如 生产通讯接口', ok: '新建', hint: '最多 32 个字。' }
        : mode === 'child'
          ? {
              title: `在「${target?.name ?? ''}」下添加二级分类`,
              label: '二级分类名称',
              value: '',
              placeholder: '例如 表计信息',
              ok: '新建',
              hint: '最多 32 个字。',
            }
          : {
              title: `重命名分类：${target?.name ?? ''}`,
              label: '新的名称',
              value: target?.name ?? '',
              placeholder: '',
              ok: '保存',
              // 实话实说：改名现在只改这棵树（见文件开头的 TODO）
              hint: '改名只改这一页的分类；本机存着的寄存器清单里还是原来的名字。',
            }
    showDialog((close) => (
      <NameDialog
        {...dialog}
        onClose={close}
        onSubmit={async (name) => {
          const result =
            mode === 'create'
              ? await api.regcats.create(name)
              : mode === 'child'
                ? await api.regcats.create(name, target?.id)
                : await api.regcats.rename(target?.id ?? '', name)
          setTree(result.tree)
          toast.current.success(mode === 'rename' ? `已改名为「${result.item.name}」` : `已新建「${result.item.name}」`)
        }}
      />
    ))
  }

  /** 删除先确认，照寄存器管理系统的规矩说清楚能不能删：还有寄存器用着它的、下面还有二级分类的，确认按钮是灰的 */
  function openDeleteDialog(node: RegCategory): void {
    const children = node.children?.length ?? 0
    const blocked = children
      ? `「${node.name}」下面还有 ${children} 个二级分类，先删掉它们。`
      : node.used
        ? `还有 ${node.used} 条寄存器用着「${node.name}」，不能删。先在寄存器管理系统里把这些寄存器改成别的分类，再刷新清单。`
        : ''
    showDialog((close) => (
      <Dialog
        open
        onClose={close}
        tone="danger"
        title={`删除分类“${node.name}”？`}
        testId="regcat-delete-dialog"
        footer={
          <>
            <Button onClick={close}>取消</Button>
            <Button
              danger
              type="primary"
              disabled={Boolean(blocked)}
              onClick={() => {
                api.regcats
                  .delete(node.id)
                  .then((result) => {
                    setTree(result.tree)
                    toast.current.success(`已删除「${node.name}」`)
                  })
                  .catch((error) => toast.current.error(`删除失败：${errorText(error)}`))
                  .finally(close)
              }}
            >
              删除
            </Button>
          </>
        }
      >
        {blocked || <span>删除后不可恢复。</span>}
      </Dialog>
    ))
  }

  const newButtons = (size: 'small' | 'middle') => (
    <>
      <Button size={size} icon={<Download />} onClick={() => setImporter(true)}>
        从寄存器管理系统导入
      </Button>
      <Button size={size} type="primary" icon={<Plus />} onClick={() => openNameDialog('create')}>
        新建一级分类
      </Button>
    </>
  )

  return (
    <div className="page h-full">
      <PageHeader title="分类管理" subtitle={tree && totals.tops === 0 ? '还没有分类' : '寄存器的功能分组，一级、二级两层；可以直接新建，也可以从寄存器管理系统导入'} />
      <Card
        size="small"
        className="flex min-h-0 flex-1 flex-col"
        styles={{ body: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', rowGap: 12 } }}
        title={
          <Space size={8}>
            分类
            {tree && totals.tops > 0 && <StatusTag tone="primary">{totals.tops}</StatusTag>}
          </Space>
        }
      >
        {/* 工具行：左边两句说明，右边"从寄存器管理系统导入"（次要）和"新建一级分类"（主操作）；空态里按钮在空态自己那一块 */}
        <div className="flex shrink-0 items-center gap-3">
          <span className="text-xs leading-[18px] text-fg-secondary" data-testid="regcats-total">
            共 {totals.tops} 个一级分类{totals.tops ? ` · ${totals.seconds} 个二级分类` : ''}
          </span>
          {totals.tops > 0 && <span className="text-xs leading-[18px] text-fg-secondary">· 双击一级分类那一行可以展开 / 收起</span>}
          <span className="flex-1" />
          {totals.tops > 0 && newButtons('small')}
        </div>
        {tree && totals.tops === 0 ? (
          <EmptyHint className="flex-1" icon={<ListTree size={28} />} testId="regcats-empty" action={<div className="flex items-center gap-2">{newButtons('middle')}</div>}>
            还没有分类
          </EmptyHint>
        ) : (
          <div className="reg-list" data-testid="regcats-list">
            <div className="cat-row cat-head">
              <span />
              <span className="text-xs font-bold text-fg-secondary">分类</span>
              <span className="reg-cell text-xs font-bold text-fg-secondary">用它的寄存器</span>
              <span className="reg-cell text-xs font-bold text-fg-secondary">操作</span>
            </div>
            {(tree ?? []).map((node) => {
              const foldedUp = folded.includes(node.name)
              const children = node.children ?? []
              return (
                <Fragment key={node.id}>
                  <div className="cat-row cat-item" data-testid="regcat-row" data-level="0" onDoubleClick={() => toggleFold(node.name)}>
                    <button
                      type="button"
                      className="reg-fold"
                      aria-label={foldedUp ? `展开 ${node.name}` : `收起 ${node.name}`}
                      onClick={() => toggleFold(node.name)}
                    >
                      {foldedUp ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                    </button>
                    <span className="flex min-w-0 items-center gap-2 text-sm font-bold">
                      <span className="truncate">{node.name}</span>
                      <span className="shrink-0 text-xs font-normal text-fg-secondary">{children.length} 个二级分类</span>
                    </span>
                    <span className="reg-cell text-xs">{node.used}</span>
                    <span className="reg-cell flex items-center gap-1">
                      <Button size="small" type="text" icon={<Plus />} onClick={() => openNameDialog('child', node)}>
                        添加二级分类
                      </Button>
                      <Button size="small" type="text" icon={<Pencil />} onClick={() => openNameDialog('rename', node)}>
                        重命名
                      </Button>
                      <Button size="small" type="text" danger icon={<Trash2 />} onClick={() => openDeleteDialog(node)}>
                        删除
                      </Button>
                    </span>
                  </div>
                  {!foldedUp &&
                    children.map((child) => (
                      // 二级分类往里缩 40；操作和一级那行的对齐
                      <div className="cat-row cat-item is-child" key={child.id} data-testid="regcat-row" data-level="1">
                        <span />
                        <span className="truncate pl-[40px] text-xs">{child.name}</span>
                        <span className="reg-cell text-xs">{child.used}</span>
                        <span className="reg-cell flex items-center gap-1">
                          <Button size="small" type="text" icon={<Pencil />} onClick={() => openNameDialog('rename', child)}>
                            重命名
                          </Button>
                          <Button size="small" type="text" danger icon={<Trash2 />} onClick={() => openDeleteDialog(child)}>
                            删除
                          </Button>
                        </span>
                      </div>
                    ))}
                </Fragment>
              )
            })}
          </div>
        )}
      </Card>
      {importer && (
        <ImportDialog
          onClose={() => setImporter(false)}
          onImported={(next) => {
            setTree(next)
            setImporter(false)
          }}
        />
      )}
    </div>
  )
}

/** 新建 / 重命名都是一个框：一个名字的输入框（最多 32 个字）+ 一句说明 */
function NameDialog({
  title,
  label,
  value,
  placeholder,
  ok,
  hint,
  onClose,
  onSubmit,
}: {
  title: string
  label: string
  value: string
  placeholder: string
  ok: string
  hint: string
  onClose: () => void
  /** 交上去；做不成时抛错（后台给的原因直接显示在框里） */
  onSubmit: (name: string) => Promise<void>
}) {
  const [name, setName] = useState(value)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(): Promise<void> {
    if (!name.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      await onSubmit(name.trim())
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
      title={title}
      testId="regcat-name-dialog"
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" icon={<Check />} disabled={!name.trim()} loading={busy} onClick={() => void submit()}>
            {ok}
          </Button>
        </>
      }
    >
      {error && <DialogBanner tone="danger">{error}</DialogBanner>}
      <div className="flex flex-col gap-1.5">
        <span className="text-xs leading-[18px] text-fg-secondary">{label}</span>
        <Input
          value={name}
          maxLength={32}
          placeholder={placeholder}
          aria-label={label}
          onChange={(event) => setName(event.target.value)}
          onPressEnter={() => void submit()}
        />
      </div>
      <p className="text-xs leading-[18px] text-fg-secondary">{hint}</p>
    </Dialog>
  )
}

/**
 * 从寄存器管理系统导入分类的框（860 宽）：连的是参数配置页那一份连接设置。清单是那边的分类树，一级、二级都能勾；
 * 本机已有同名的是灰的、勾不了，标"已有"；新的默认勾上，标"新增"。勾一个一级分类，它下面的二级一起勾上。
 * 左下角写勾了几个新的，主操作"导入 n 个分类"。
 */
function ImportDialog({
  onClose,
  onImported,
}: {
  onClose: () => void
  onImported: (tree: RegCategory[]) => void
}) {
  const { message } = useFeedback()
  const toast = useRef(message)
  toast.current = message
  const [items, setItems] = useState<RegCategoryRemote[] | null>(null)
  const [server, setServer] = useState('')
  const [error, setError] = useState('')
  const [checked, setChecked] = useState<string[]>([])
  const [busy, setBusy] = useState<'load' | 'import' | ''>('')
  const [configOpen, setConfigOpen] = useState(false)

  async function load(): Promise<void> {
    setBusy('load')
    setError('')
    try {
      const result = await api.regcats.preview()
      setItems(result.items)
      setServer(result.server)
      // 新的默认都勾上
      setChecked(result.items.map((item, index) => (item.exists ? '' : String(index))).filter(Boolean))
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy('')
    }
  }

  useEffect(() => {
    void load()
  }, [])

  /** 某个一级分类下面的二级分类在第几行（紧跟着它的那几行） */
  function childKeys(top: number): string[] {
    const keys: string[] = []
    for (let index = top + 1; items && index < items.length && items[index].cat2; index += 1) keys.push(String(index))
    return keys
  }

  /** 勾选变了：勾上（或去掉）一个一级分类时，它下面的二级分类一起 */
  function flip(keys: Key[]): void {
    const next = new Set(keys.map(String))
    items?.forEach((item, index) => {
      if (item.cat2 || item.exists) return
      const key = String(index)
      const children = childKeys(index)
      if (next.has(key) && !checked.includes(key)) children.forEach((child) => next.add(child))
      else if (!next.has(key) && checked.includes(key)) children.forEach((child) => next.delete(child))
    })
    setChecked([...next])
  }

  async function submit(): Promise<void> {
    const chosen = (items ?? []).filter((_, index) => checked.includes(String(index)))
    if (!chosen.length) return
    setBusy('import')
    try {
      const result = await api.regcats.import(chosen.map((item) => ({ cat1: item.cat1, cat2: item.cat2 })))
      toast.current.success(`已导入 ${result.added} 个分类`)
      onImported(result.tree)
    } catch (failure) {
      toast.current.error(`导入失败：${errorText(failure)}`)
    } finally {
      setBusy('')
    }
  }

  const rowKey = (_: RegCategoryRemote, index?: number): string => String(index)
  const columns: TableProps<RegCategoryRemote>['columns'] = [
    {
      title: '分类',
      key: 'name',
      render: (_, item) => (
        <span className={item.cat2 ? 'text-xs' : 'text-sm font-bold'} style={item.cat2 ? { paddingLeft: 40 } : undefined}>
          {item.cat2 || item.cat1}
        </span>
      ),
    },
    {
      title: '二级分类',
      key: 'children',
      width: 110,
      render: (_, item) => {
        if (item.cat2) return <span className="text-fg-secondary">—</span>
        return <span className="text-xs">{items?.filter((other) => other.cat1 === item.cat1 && other.cat2).length ?? 0} 个</span>
      },
    },
    {
      title: '情况',
      key: 'state',
      width: 110,
      render: (_, item) =>
        item.exists ? <StatusTag tone="muted">已有</StatusTag> : <StatusTag tone="primary">新增</StatusTag>,
    },
  ]
  const existing = items?.filter((item) => item.exists).length ?? 0

  return (
    <Dialog
      open
      onClose={onClose}
      width={860}
      title="从寄存器管理系统导入分类"
      testId="regcats-import-dialog"
      footNote={items ? `已勾选 ${checked.length} 个新的；已有的 ${existing} 个不重复导入` : undefined}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" icon={<Download />} disabled={!checked.length} loading={busy === 'import'} onClick={() => void submit()}>
            {checked.length ? `导入 ${checked.length} 个分类` : '导入'}
          </Button>
        </>
      }
    >
      {error ? (
        <>
          <DialogBanner tone="danger">{error}</DialogBanner>
          <div>
            没配置过时先填寄存器管理系统的连接设置（和参数配置页"从寄存器管理系统导入"用的是同一份）。
            <Button size="small" type="text" onClick={() => setConfigOpen(true)}>
              连接设置
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className="flex items-center gap-1.5 text-xs leading-[18px] text-fg-secondary" data-testid="regcats-import-server">
            <span className="inline-flex h-3.5 w-3.5 items-center justify-center">
              <span className="inline-block h-2 w-2 rounded-full bg-success" />
            </span>
            已连接：{server}
          </div>
          <div className="text-sm">勾选要导入的分类（一级、二级都行）。本机已经有同名的，不重复导入。</div>
          <Table
            size="small"
            rowKey={rowKey}
            columns={columns}
            dataSource={items ?? []}
            pagination={false}
            scroll={{ y: 360 }}
            loading={busy === 'load'}
            rowSelection={{
              selectedRowKeys: checked,
              onChange: flip,
              // 本机已有同名的是灰的、勾不了
              getCheckboxProps: (item) => ({ disabled: item.exists, 'aria-label': `导入 ${item.cat2 || item.cat1}` }),
            }}
          />
        </>
      )}
      {configOpen && (
        <RegmgrConfigDialog
          onClose={() => setConfigOpen(false)}
          onSaved={() => {
            setError('')
            void load()
          }}
        />
      )}
    </Dialog>
  )
}
