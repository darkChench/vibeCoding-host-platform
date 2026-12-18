import { Button, Select, Switch } from 'antd'
import { FolderOpen, Save, X } from './icons'
import { IconButton } from './ui'
import { type SerialLogStatus } from '../api'
import { formatBytes } from '../lib/format'
import { useFeedback } from '../lib/feedback'
import { errorText, showItem } from '../lib/hmi'
import { useStore } from '../lib/store'
import { saveSerialLogNow, serialLogSave, setSerialLogSettings } from '../state/serialLogSave'

/**
 * "日志保存"面板：挂在串口页"日志保存"按钮下面的浮层里（2026-12-17 用户提的：像旧界面那样自动把串口数据存到本地）。
 * 上面两行是设置（自动保存的开关、多少兆存一次），细线下面是目录里的情况，最下面是"打开本地保存"和"立即保存"。
 * "立即保存"不做主色：这一页的主操作是"发送"。
 * 这一块只是面板的内容；记录、写文件、设置都在后台
 */
export function SerialLogSavePanel({ onClose }: { onClose: () => void }) {
  const { message } = useFeedback()
  const state = useStore(serialLogSave)
  const status: SerialLogStatus | null = state.status
  const busy = state.busy

  async function change(settings: { auto_save?: boolean; max_mb?: number }): Promise<void> {
    try {
      await setSerialLogSettings(settings)
    } catch (error) {
      message.error(`设置没保存上：${errorText(error)}`)
    }
  }

  async function saveNow(): Promise<void> {
    try {
      const file = await saveSerialLogNow()
      message.success(
        <span>
          已保存 {file.lines} 行到 {file.name}。
          <Button type="link" size="small" onClick={() => showItem(file.path)}>
            打开所在位置
          </Button>
        </span>
      )
    } catch (error) {
      // "还没有可保存的串口数据"也从这里出来：知道就行，不是出了错
      message.warning(errorText(error))
    }
  }

  /** 在资源管理器里显示最近的一个文件（一个文件都还没有就显示 history 目录） */
  function openFolder(): void {
    if (!status) return
    const separator = status.dir.includes('\\') ? '\\' : '/'
    showItem(status.last ? `${status.dir}${separator}${status.last}` : status.dir)
  }

  return (
    // 面板 400 宽、里面 16、各行之间 12（浮层的宽度和内边距在串口页的 Popover 上）
    <div className="flex flex-col gap-3" data-testid="serial-log-save">
      <div className="flex items-center gap-2">
        <span className="flex-1 text-sm font-bold">保存串口日志</span>
        <IconButton label="关闭日志保存" className="icon-btn-sm icon-btn-plain" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm leading-[22px]">自动保存</span>
        <Switch
          aria-label="自动保存"
          checked={status?.auto_save ?? true}
          loading={busy}
          disabled={!status}
          onChange={(checked) => void change({ auto_save: checked })}
        />
      </div>
      {/* 自动保存关着时这一行变淡、不能改（它只管自动保存；"立即保存"不看它）。
          整行已经是 45% 的淡，组件库"不可用"的灰底和更淡的字在 styles.css 里改回原样（.serial-save-size），不然叠得太淡 */}
      <div className={`serial-save-size flex items-center gap-2${status?.auto_save === false ? ' opacity-45' : ''}`}>
        <span className="text-sm">每</span>
        <Select
          aria-label="每档大小"
          style={{ width: 104 }}
          value={status?.max_mb ?? 10}
          disabled={!status || !status.auto_save}
          loading={busy}
          options={(status?.choices ?? [1, 5, 10, 20, 50]).map((mb) => ({ value: mb, label: `${mb} MB` }))}
          onChange={(mb) => void change({ max_mb: mb })}
        />
        <span className="text-sm">保存一次</span>
      </div>
      {status?.auto_save === false && (
        <span className="text-xs leading-[18px] text-fg-secondary">关着时后台照样记着最近的一档，点"立即保存"能存下来</span>
      )}
      <div className="h-px bg-line" />
      {status?.last_error ? (
        <span className="text-xs leading-[18px] text-danger" data-testid="serial-save-error">
          保存失败：{status.last_error}
        </span>
      ) : (
        <div className="flex flex-col gap-0.5 text-xs leading-[18px] text-fg-secondary">
          <span data-testid="serial-save-files">
            {status && status.files > 0 ? `已保存 ${status.files} 个文件，共 ${formatBytes(status.bytes)}` : '还没有保存过日志文件'}
          </span>
          {/* 文件在数据目录的 history\ 里；鼠标停上去能看到完整的路径 */}
          <span className="truncate font-mono" title={status?.dir}>
            {status?.last ? `history\\${status.last}` : status?.dir ?? ''}
          </span>
        </div>
      )}
      <div className="flex items-center justify-end gap-2">
        <Button type="text" icon={<FolderOpen />} disabled={!status} onClick={openFolder} data-testid="serial-save-open">
          打开本地保存
        </Button>
        <Button icon={<Save />} loading={busy} disabled={!status} onClick={() => void saveNow()} data-testid="serial-save-now">
          立即保存
        </Button>
      </div>
    </div>
  )
}
