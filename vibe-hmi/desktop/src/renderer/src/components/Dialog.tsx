import type { ReactNode } from 'react'
import { Fragment } from 'react'
import { Button, Modal, theme } from 'antd'
import { CircleCheck, CircleX, Info, TriangleAlert } from './icons'
import { createStore, useStore } from '../lib/store'

/**
 * 对话框（设计稿里的 Dialog）：白底、圆角 10、里面四周 24；标题行是"20 的图标 + 18 粗的标题"，
 * 标题行、内容、按钮行之间各隔 16；按钮靠右、互相隔 12，主操作在最右。没有右上角的叉，靠按钮关。
 * 宽度默认 520（国网读写的结果 680、按时间段清理 560、参数关联的挑选框 920）。
 * footNote 是按钮行左边的一句小字（挑选框写"已勾选 n 条"，2026-12-14 加的）。
 *
 * 位置：所有的框都弹在同一个地方——在整扇窗口里水平、垂直都居中（连同左侧导航栏和顶栏一起算；水平是组件库的默认，垂直是
 * `centered`），没有例外。用户 2026-12-12 要求"核对全部弹框位置，弹出后需要居中对齐"，并选定以整扇窗口为准；在此之前
 * 左右是按导航栏右边的主区居中（比窗口中心偏右半个导航栏），历史数据的"删除数据"还贴着上面放（离顶边 150）。
 */

export type DialogTone = 'primary' | 'success' | 'warning' | 'danger'

/** 标题行前面的图标：成功是绿的对勾圈，危险和提醒是三角，其余是蓝色的问号圈 */
export function DialogIcon({ tone }: { tone: DialogTone }) {
  const { token } = theme.useToken()
  const color =
    tone === 'success'
      ? token.colorSuccessText
      : tone === 'danger'
        ? token.colorErrorText
        : tone === 'warning'
          ? token.colorWarningText
          : token.colorPrimary
  const Icon = tone === 'success' ? CircleCheck : tone === 'primary' ? Info : TriangleAlert
  return <Icon size={20} style={{ color }} />
}

export function Dialog({
  open,
  onClose,
  width = 520,
  tone,
  icon,
  title,
  children,
  footer,
  footNote,
  testId,
}: {
  open: boolean
  onClose: () => void
  width?: number
  /** 图标的语气；不给就没有图标 */
  tone?: DialogTone
  /** 自己指定标题行前面的图标（给了就不按 tone 画）：更改数据目录的框头是一个文件夹 */
  icon?: ReactNode
  title: ReactNode
  children?: ReactNode
  /** 右下角的按钮，从左到右 */
  footer?: ReactNode
  /** 按钮行左边的一句小字（次要色、12 的字）；没有按钮时它单独占一行（复制进度那一帧） */
  footNote?: ReactNode
  testId?: string
}) {
  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={width}
      centered
      footer={null}
      closable={false}
      maskClosable={false}
      className="hmi-dialog"
      // 关掉就把里面的控件卸掉：日期选择器内部记着上一次选的时间，不重建的话再次打开时新敲的时间段不生效
      destroyOnHidden
    >
      {/* 这一块可以拿到焦点：对话框一打开，焦点落在它上面，而不是落在第一个输入框上（那会带着选中色的边，设计稿里是普通的边）。
          按 Tab 照样进到里面的控件，按 Esc 关框 */}
      <div className="flex flex-col gap-4 outline-none" tabIndex={0} data-testid={testId}>
        <div className="dialog-title flex items-center gap-2.5">
          {icon !== undefined ? icon : tone ? <DialogIcon tone={tone} /> : null}
          <span className="text-lg leading-[26px] font-bold">{title}</span>
        </div>
        {children}
        {(footer || footNote) && (
          <div className="dialog-footer flex items-center justify-end gap-3">
            {/* 小字占满左边的剩余宽度，按钮还是靠右 */}
            {footNote && <span className="dialog-foot-note mr-auto text-xs leading-[18px] text-fg-secondary">{footNote}</span>}
            {footer}
          </div>
        )}
      </div>
    </Modal>
  )
}

/** 顶上的提示条：浅色的底、同色的图标和字（"删除后不可恢复"这类话）。icon 自己指定左边的图标（默认：三角；危险的是圆圈叉） */
export function DialogBanner({
  tone = 'warning',
  icon,
  children,
}: {
  tone?: 'warning' | 'danger'
  icon?: ReactNode
  children: ReactNode
}) {
  return (
    <div className={`dialog-banner is-${tone}`}>
      {icon !== undefined ? icon : tone === 'danger' ? <CircleX size={16} /> : <TriangleAlert size={16} />}
      <span>{children}</span>
    </div>
  )
}

interface Request {
  id: number
  node: ReactNode
}

const queue = createStore<Request[]>([])
let sequence = 0

/**
 * 在代码里弹一个对话框（按钮点了之后要等结果的那种）：render 拿到一个 close，用它把框关掉。
 * 对话框由 DialogHost 画出来，所以要挂在应用的根上（和组件库的 App.useApp 一个道理，这样才跟着当前的主题走）
 */
export function showDialog(render: (close: () => void) => ReactNode): () => void {
  const id = ++sequence
  const close = (): void => queue.set(queue.get().filter((item) => item.id !== id))
  queue.set([...queue.get(), { id, node: render(close) }])
  return close
}

export function DialogHost() {
  const list = useStore(queue)
  return (
    <>
      {list.map((item) => (
        <Fragment key={item.id}>{item.node}</Fragment>
      ))}
    </>
  )
}

export interface ConfirmOptions {
  title: ReactNode
  /** 正文：要说的事 */
  content?: ReactNode
  /** 正文下面一句次要色的话（补充说明） */
  note?: ReactNode
  okText?: string
  cancelText?: string
  /** 危险操作：图标和确定按钮都是红的 */
  danger?: boolean
  /** 图标的语气；不给时按 danger 定（红三角 / 蓝色的信息圈） */
  tone?: DialogTone
}

/** 确认框：标题 + 正文 + 右下角"取消"和确定。返回用户点了哪个 */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  const danger = options.danger ?? false
  return new Promise((resolve) => {
    showDialog((close) => {
      // 框只关一次：结果也只交一次
      let done = false
      const finish = (ok: boolean) => {
        if (done) return
        done = true
        resolve(ok)
        close()
      }
      return (
        <Dialog
          open
          onClose={() => finish(false)}
          tone={options.tone ?? (danger ? 'danger' : 'primary')}
          title={options.title}
          testId="confirm-dialog"
          footer={
            <>
              <Button onClick={() => finish(false)}>{options.cancelText ?? '取消'}</Button>
              <Button type="primary" danger={danger} onClick={() => finish(true)}>
                {options.okText ?? '确定'}
              </Button>
            </>
          }
        >
          {options.content && <div>{options.content}</div>}
          {options.note && <div className="text-fg-secondary">{options.note}</div>}
        </Dialog>
      )
    })
  })
}
