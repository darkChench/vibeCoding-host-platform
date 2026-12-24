import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { Button, Checkbox, Input } from 'antd'
import { ArrowUp, GripVertical, Plus, Trash2, X } from './icons'
import { IconButton } from './ui'
import type { ExtCommandItem } from '../api'
import { errorText } from '../lib/hmi'
import { useFeedback } from '../lib/feedback'
import { useStore } from '../lib/store'
import { commitExtCommands, EXT_MAX, extCommands, loadExtCommands, parseEntry } from '../state/extCommands'

/**
 * 扩展指令：存常用的自定义指令，每条前面的复选框决定它按 HEX 还是 ASCII 发。
 * 2026-12-18 用户说加错了改不了：双击一行可以修改（指令、备注），按住行首的把手上下拖排序，
 * 每条可以带一条备注（添加框里写成"指令 // 备注"，用户定的），排在指令的右边。
 * 最多 100 条，多了滚动；列表存在数据目录里（state/extCommands.ts），这里只管画和改。
 * 这一块只是面板的内容，挂在串口页"扩展指令"按钮下面的浮层里；真正发送由串口页做（onSend）
 */

/** 正在编辑的那一行 */
interface Editing {
  index: number
  text: string
  note: string
}

/** 正在拖：from 是被拖的那一行，to 是它现在落到了第几行，dy 是跟着鼠标挪了多少像素 */
interface Dragging {
  from: number
  to: number
  dy: number
}

/** 按住把手之后的状态：被拖的是第几行、鼠标从按下到现在挪了多少、拖没拖起来 */
interface Grip {
  index: number
  startY: number
  clientY: number
  started: boolean
  frame: number
}

/** 一行 40 高、行距 2 */
const ROW_STEP = 42
/** 鼠标挪了这么多像素才算拖：只是点一下把手，什么都不发生 */
const DRAG_THRESHOLD = 4
/** 拖到列表上下这么窄的一条里，列表自己滚动 */
const EDGE = 28

export function ExtCommands({
  connected,
  onSend,
  onClose
}: {
  /** 没连上串口时"发送"是灰的 */
  connected: boolean
  onSend: (text: string, hex: boolean) => void
  onClose: () => void
}) {
  const { message } = useFeedback()
  const list = useStore(extCommands)
  const [text, setText] = useState('')
  const [editing, setEditing] = useState<Editing | null>(null)
  const [dragging, setDragging] = useState<Dragging | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const editRowRef = useRef<HTMLDivElement>(null)
  // 拖动的过程中、面板关掉的时候要用到最新的值：不放 state
  const editingRef = useRef(editing)
  editingRef.current = editing
  const draggingRef = useRef<Dragging | null>(null)
  const grip = useRef<Grip | null>(null)
  const dragHandlers = useRef<{ move: (event: PointerEvent) => void; end: () => void } | null>(null)

  const items = list ?? []
  const full = items.length >= EXT_MAX

  useEffect(
    () => () => {
      // 面板关掉的时候：正在编辑的那一行存下来，拖到一半的放下。只在卸载的时候跑
      finishEdit(editingRef.current)
      stopDrag()
    },
    []
  )

  /** 后台的消息已经说清了是什么没保存上、为什么（文件写不进去、后台没就绪） */
  async function persist(next: ExtCommandItem[]): Promise<void> {
    try {
      await commitExtCommands(next)
    } catch (error) {
      message.error(errorText(error))
    }
  }

  /** 把正在编辑的那一行存下来（指令清空了的不算）。面板关掉、别的操作之前都要走一遍，所以值从参数来、不读 state */
  function finishEdit(current: Editing | null = editingRef.current): void {
    setEditing(null)
    if (!current) return
    const latest = extCommands.get()
    if (!latest || current.index >= latest.length) return
    const cmd = current.text.trim()
    if (!cmd) return
    // 勾选框在编辑的时候照常能点：hex 用列表里现在的
    void persist(latest.map((item, index) => (index === current.index ? { ...item, text: cmd, note: current.note.trim() } : item)))
  }

  /** 焦点离开了编辑行就保存。等一步再看焦点落在了哪里：挪到同一行的另一个框、按钮上不算离开 */
  function blurEdit(index: number) {
    return () => {
      setTimeout(() => {
        if (editingRef.current?.index === index && !editRowRef.current?.contains(document.activeElement)) finishEdit()
      }, 0)
    }
  }

  function editKeys(event: KeyboardEvent<HTMLInputElement>): void {
    // 输入法选字时的回车不算
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') finishEdit()
    else if (event.key === 'Escape') {
      // 只取消这一行的编辑，别往上冒：组件库的浮层把 Esc 当成"把我关掉"
      event.stopPropagation()
      event.preventDefault()
      setEditing(null)
    }
  }

  function startEdit(index: number): void {
    if (grip.current) return
    finishEdit()
    const item = extCommands.get()?.[index]
    if (item) setEditing({ index, text: item.text, note: item.note })
  }

  /** 双击一行进入编辑。双击落在按钮、复选框上不算：那是想连点两下"发送"、或者点复选框 */
  function onRowDoubleClick(event: ReactMouseEvent<HTMLDivElement>, index: number): void {
    if ((event.target as HTMLElement).closest('button, input, label, a')) return
    startEdit(index)
  }

  /** 列表还没读回来（面板刚打开、后台慢）就先读：不然这一次改动会把文件里原有的冲掉 */
  async function ready(): Promise<void> {
    if (extCommands.get() === null) await loadExtCommands()
  }

  function toggleHex(index: number, hex: boolean): void {
    void ready().then(() => persist((extCommands.get() ?? []).map((item, i) => (i === index ? { ...item, hex } : item))))
  }

  /** 回车或点"添加"：加到最前面 */
  async function add(): Promise<void> {
    const value = text.trim()
    if (!value || full) return
    await ready()
    finishEdit()
    void persist([parseEntry(value), ...(extCommands.get() ?? [])])
    setText('')
  }

  function remove(index: number): void {
    // 删掉一行之后行号会变：先把正在编辑的存下来，再按行号删
    finishEdit()
    void ready().then(() => {
      const latest = extCommands.get() ?? []
      if (index < latest.length) void persist(latest.filter((_, i) => i !== index))
    })
  }

  // ===== 拖动排序 =====
  // 不用 setPointerCapture（点到把手上之后鼠标移出按钮也收得到事件），直接在 window 上等：合成的事件没有真的指针，捕获会报错

  function onGripDown(event: ReactPointerEvent<HTMLButtonElement>, index: number): void {
    if (event.button !== 0 || editingRef.current || dragHandlers.current) return
    if (!listRef.current?.querySelectorAll('.ext-row')[index]) return
    // 不然按一下会把旁边的字选中
    event.preventDefault()
    grip.current = { index, startY: event.clientY, clientY: event.clientY, started: false, frame: 0 }
    const handlers = { move: onGripMove, end: onGripEnd }
    dragHandlers.current = handlers
    window.addEventListener('pointermove', handlers.move)
    window.addEventListener('pointerup', handlers.end)
    window.addEventListener('pointercancel', handlers.end)
  }

  function onGripMove(event: PointerEvent): void {
    const start = grip.current
    if (!start) return
    start.clientY = event.clientY
    if (!start.started) {
      if (Math.abs(event.clientY - start.startY) < DRAG_THRESHOLD) return
      start.started = true
      document.body.classList.add('ext-dragging')
      start.frame = requestAnimationFrame(edgeScroll)
    }
    updateDrag()
  }

  /** 被拖的那一行挪了 dy 像素，就算落到了第几行，画出来。行都一样高、间距也一样，按挪了几格算
   * （别用行的 offsetTop 去量：它的参照是外面定位过的浮层，不是列表） */
  function updateDrag(): void {
    const start = grip.current
    if (!start?.started) return
    const count = extCommands.get()?.length ?? 0
    if (count === 0) return
    const dy = start.clientY - start.startY
    const to = Math.min(Math.max(start.index + Math.round(dy / ROW_STEP), 0), count - 1)
    draggingRef.current = { from: start.index, to, dy }
    setDragging(draggingRef.current)
  }

  /** 拖到列表的顶上、底下时列表自己滚动（每帧一点），滚了就重算落到了第几行 */
  function edgeScroll(): void {
    const start = grip.current
    const box = listRef.current
    if (!start?.started || !box) return
    const rect = box.getBoundingClientRect()
    const step = start.clientY < rect.top + EDGE ? -8 : start.clientY > rect.bottom - EDGE ? 8 : 0
    if (step !== 0 && box.scrollHeight > box.clientHeight) {
      const before = box.scrollTop
      box.scrollTop = before + step
      if (box.scrollTop !== before) updateDrag()
    }
    start.frame = requestAnimationFrame(edgeScroll)
  }

  function onGripEnd(): void {
    const current = draggingRef.current
    const moved = grip.current?.started === true && current !== null && current.to !== current.from
    stopDrag()
    if (!moved || !current) return
    const latest = extCommands.get() ?? []
    if (current.from >= latest.length) return
    const next = [...latest]
    const [row] = next.splice(current.from, 1)
    next.splice(Math.min(current.to, next.length), 0, row)
    void persist(next)
  }

  function stopDrag(): void {
    const handlers = dragHandlers.current
    if (handlers) {
      window.removeEventListener('pointermove', handlers.move)
      window.removeEventListener('pointerup', handlers.end)
      window.removeEventListener('pointercancel', handlers.end)
      dragHandlers.current = null
    }
    if (grip.current?.frame) cancelAnimationFrame(grip.current.frame)
    grip.current = null
    draggingRef.current = null
    document.body.classList.remove('ext-dragging')
    setDragging(null)
  }

  return (
    // 面板 600 宽、里面 16、各行之间 10（浮层的宽度和内边距在串口页的 Popover 上）。
    // 拖动中面板带 ext-drag-active：让位的行才有过渡，松手之后是直接落位、没有回弹
    <div className={`flex flex-col gap-2.5${dragging ? ' ext-drag-active' : ''}`} data-testid="ext-commands">
      <div className="flex items-center gap-2">
        <span className="flex-1 text-sm font-bold">扩展指令</span>
        <span className="tabular text-xs text-fg-secondary">
          {items.length} / {EXT_MAX}
        </span>
        <IconButton label="关闭扩展指令" className="icon-btn-sm icon-btn-plain" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </div>
      <span className="ext-hint">勾选 = 按 HEX 发送；不勾 = 按 ASCII 发送</span>
      <div className="flex items-center gap-2">
        <Input
          aria-label="新指令"
          className="font-mono"
          value={text}
          placeholder={full ? `已经存了 ${EXT_MAX} 条，先删几条` : '输入指令，回车添加；要备注就写成 指令 // 备注'}
          disabled={full}
          onChange={(event) => setText(event.target.value)}
          onPressEnter={add}
        />
        <Button size="small" icon={<Plus />} disabled={full || text.trim().length === 0} onClick={add}>
          添加
        </Button>
      </div>
      {/* 列表固定 250 高（正好 6 行），条数多了在里面滚动；滚动条放在面板右边的留白里，不占行宽 */}
      <div ref={listRef} className="ext-list flex h-[250px] flex-col gap-0.5 overflow-y-auto" data-testid="ext-list">
        {list === null && <div className="py-6 text-center text-xs text-fg-secondary">正在读取…</div>}
        {list !== null && list.length === 0 && (
          <div className="py-6 text-center text-xs text-fg-secondary">还没有保存的指令：在上面输入一条，回车添加</div>
        )}
        {items.map((item, index) =>
          editing?.index === index && editing ? (
            // 编辑中（浅蓝底）：把手变淡不能拖，指令、备注各一个框，右边换成"保存""取消"。一行 40 高、里面左右各 8
            <div
              key={`edit-${index}`}
              ref={editRowRef}
              className="ext-row ext-row-edit flex h-10 shrink-0 items-center gap-2 rounded-md px-2"
              data-testid="ext-row-edit"
            >
              <button type="button" className="ext-grip" aria-label="编辑中不能拖动" disabled>
                <GripVertical size={14} />
              </button>
              <Checkbox
                aria-label={`${item.text} 按 HEX 发送`}
                checked={item.hex}
                onChange={(event) => toggleHex(index, event.target.checked)}
              />
              <Input
                aria-label="修改指令"
                className="ext-edit-text font-mono"
                value={editing.text}
                autoFocus
                onChange={(event) => setEditing({ ...editing, text: event.target.value })}
                onKeyDown={editKeys}
                onBlur={blurEdit(index)}
              />
              <Input
                aria-label="修改备注"
                className="ext-edit-note"
                placeholder="备注，可不填"
                value={editing.note}
                onChange={(event) => setEditing({ ...editing, note: event.target.value })}
                onKeyDown={editKeys}
                onBlur={blurEdit(index)}
              />
              {/* 小号按钮：32 高、12 的字，同设计稿 */}
              <Button size="small" onClick={() => finishEdit()}>
                保存
              </Button>
              <Button size="small" type="text" onClick={() => setEditing(null)}>
                取消
              </Button>
            </div>
          ) : (
            // 一行 40 高、里面左右各 8，把手、复选框、指令、备注、发送、删除之间各隔 10；鼠标停在这一行才出现删除
            <div
              key={index}
              className={`ext-row flex h-10 shrink-0 items-center gap-2.5 rounded-md px-2 hover:bg-alt${dragging?.from === index ? ' ext-row-drag' : ''}`}
              style={
                dragging?.from === index
                  ? { transform: `translateY(${dragging.dy}px)` }
                  : dragging && index !== dragging.from && shifted(dragging, index)
                    ? // 让开一格：被拖的那一行往下走，它经过的行往上让；往上走，经过的行往下让
                      { transform: `translateY(${index > dragging.from ? -ROW_STEP : ROW_STEP}px)` }
                    : undefined
              }
              onDoubleClick={(event) => onRowDoubleClick(event, index)}
              data-testid="ext-row"
              data-text={item.text}
            >
              <button
                type="button"
                className="ext-grip"
                aria-label={`拖动排序 ${item.text}`}
                onPointerDown={(event) => onGripDown(event, index)}
              >
                <GripVertical size={14} />
              </button>
              <Checkbox
                aria-label={`${item.text} 按 HEX 发送`}
                checked={item.hex}
                onChange={(event) => toggleHex(index, event.target.checked)}
              />
              <span className="ext-text font-mono text-sm" title={item.text}>
                {item.text}
              </span>
              {item.note && (
                <span className="ext-note" title={item.note}>
                  {item.note}
                </span>
              )}
              <Button size="small" type="text" icon={<ArrowUp />} disabled={!connected} onClick={() => onSend(item.text, item.hex)}>
                发送
              </Button>
              <IconButton
                className="icon-btn-sm icon-btn-plain ext-delete"
                label={`删除指令 ${item.text}`}
                onClick={() => remove(index)}
              >
                <Trash2 size={14} />
              </IconButton>
            </div>
          )
        )}
      </div>
      <span className="ext-hint">双击一条可以修改；按住左边的把手拖动排序</span>
      <span className="ext-hint">最多 {EXT_MAX} 条，存在数据目录里，下次打开还在</span>
    </div>
  )
}

/** 拖动中第 index 行要不要让位 */
function shifted(dragging: Dragging, index: number): boolean {
  return dragging.from < index ? index <= dragging.to : index >= dragging.to
}
