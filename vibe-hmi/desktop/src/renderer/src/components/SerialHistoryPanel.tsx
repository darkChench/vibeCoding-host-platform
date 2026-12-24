import { Button } from 'antd'
import { Eraser, Trash2, X } from './icons'
import { IconButton } from './ui'
import type { SendHistoryItem } from '../api'
import { useFeedback } from '../lib/feedback'
import { errorText } from '../lib/hmi'
import { useStore } from '../lib/store'
import { clearSendHistory, removeSendHistory, SEND_HISTORY_MAX, sendHistory } from '../state/sendHistory'

/**
 * "发送历史"面板（2026-12-18 用户提的：旧界面有、迁到新界面时漏了）：挂在串口页发送栏"历史"按钮上面的浮层里，
 * 从按钮往上弹（发送栏在卡片最下面，下面没地方）。
 * 最近的在最上，列表区固定 5 行高，多了在里面滚动；点一条 = 填回发送栏（内容、格式、行结束符），不直接发，面板关上。
 * 鼠标停在一行上才出现删除；最下面"清空"，不先确认（都是发过的命令，再发一遍就回来了，同旧界面）。
 * 这一块只是面板的内容；记哪些、去重、存在哪个文件都在后台
 */
export function SerialHistoryPanel({
  onPick,
  onClose
}: {
  /** 点了一条：把它填回发送栏 */
  onPick: (item: SendHistoryItem) => void
  onClose: () => void
}) {
  const { message } = useFeedback()
  const items = useStore(sendHistory)
  const empty = items !== null && items.length === 0

  async function remove(text: string): Promise<void> {
    try {
      await removeSendHistory(text)
    } catch (error) {
      message.error(`没删掉：${errorText(error)}`)
    }
  }

  async function clear(): Promise<void> {
    try {
      await clearSendHistory()
    } catch (error) {
      message.error(`没清空：${errorText(error)}`)
    }
  }

  return (
    // 面板 560 宽、里面 16、各行之间 10（浮层的宽度和内边距在串口页的 Popover 上）
    <div className="flex flex-col gap-2.5" data-testid="serial-history">
      <div className="flex items-center gap-2">
        <span className="flex-1 text-sm font-bold">发送历史</span>
        {items !== null && items.length > 0 && (
          <span className="tabular text-xs text-fg-secondary" data-testid="serial-history-count">
            {items.length} / {SEND_HISTORY_MAX}
          </span>
        )}
        <IconButton label="关闭发送历史" className="icon-btn-sm icon-btn-plain" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </div>
      {/* 列表区固定 5 行高（一行 36、间隔 2），条数多了在里面滚动；空态也占同样高：面板的高不随有没有历史变 */}
      <div className="flex h-[188px] flex-col gap-0.5 overflow-y-auto" data-testid="serial-history-list">
        {items === null ? (
          <div className="flex flex-1 items-center justify-center text-xs text-fg-secondary">正在读取…</div>
        ) : items.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-1.5" data-testid="serial-history-empty">
            <span className="text-sm text-fg-secondary">还没有发送过指令</span>
            <span className="text-xs text-fg-secondary">发送栏里发出去的指令都会记在这里</span>
          </div>
        ) : (
          items.map((item) => (
            // 一行 36 高、里面左右各 8；内容和"格式 / 行结束符"之间隔 10；鼠标停在这一行才出现删除
            <div key={item.text} className="ext-row flex h-9 shrink-0 items-center gap-2.5 rounded-md px-2 transition-colors hover:bg-alt">
              <button
                type="button"
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left"
                onClick={() => onPick(item)}
              >
                <span className="min-w-0 flex-1 truncate font-mono text-sm" title={item.text}>
                  {item.text}
                </span>
                <span className="shrink-0 font-mono text-xs text-fg-secondary">
                  {item.fmt} / {item.ending}
                </span>
              </button>
              <IconButton
                className="icon-btn-sm icon-btn-plain ext-delete"
                label={`删除发送历史 ${item.text}`}
                onClick={() => void remove(item.text)}
              >
                <Trash2 size={14} />
              </IconButton>
            </div>
          ))
        )}
      </div>
      <div className="h-px bg-line" />
      {/* 没有历史时这一行是 45% 的淡（设计稿） */}
      <div className={`flex items-center gap-2${empty ? ' opacity-45' : ''}`}>
        <span className="flex-1 text-xs text-fg-secondary">点一条填回发送栏，不直接发送</span>
        <Button size="small" type="text" icon={<Eraser />} disabled={!items || empty} onClick={() => void clear()} data-testid="serial-history-clear">
          清空
        </Button>
      </div>
    </div>
  )
}
