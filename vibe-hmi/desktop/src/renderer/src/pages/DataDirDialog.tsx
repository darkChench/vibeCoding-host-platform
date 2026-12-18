import { useEffect, useState } from 'react'
import { Button, Progress } from 'antd'
import type { DataDirProgress, DataUsage, Refusal, TargetCheck } from '../../../shared/protocol'
import { Dialog, DialogBanner } from '../components/Dialog'
import { FolderOpen, TriangleAlert } from '../components/icons'
import { useFeedback } from '../lib/feedback'
import { formatBytes } from '../lib/format'
import { errorText, moveDataDir, pickDataDir, showItem } from '../lib/hmi'

/** 核对通过、要去搬的那一种（选的就是现在的位置那种不算） */
type Plan = Extract<TargetCheck, { ok: true; same: false }>

/** 对话框停在哪一步 */
type Stage =
  /** 选好了，等用户点头 */
  | { kind: 'confirm'; target: string; plan: Plan }
  /** 选的文件夹不能用 */
  | { kind: 'refused'; target: string; refusal: Refusal }
  /** 正在搬。copying 为 false 是目标里已经有数据、只切换不复制 */
  | { kind: 'working'; target: string; copying: boolean; progress: DataDirProgress | null }
  | { kind: 'done'; from: string; to: string }

const FOLDER_LABEL: Record<keyof DataUsage, string> = { config: '配置', save: '历史库', history: '串口日志' }

/** "配置 6 个文件、历史库 215 MB、串口日志 0 个文件" */
function describe(usage: DataUsage): string {
  return `配置 ${usage.config.files} 个文件、历史库 ${formatBytes(usage.save.bytes)}、串口日志 ${usage.history.files} 个文件`
}

/** 主进程给的拒绝原因 → 给人看的一句话（设计稿"不能用"那一帧的写法） */
function refusalText(refusal: Refusal): string {
  switch (refusal.code) {
    case 'install':
      return '它在程序自己的安装目录里，升级或卸载程序时会被清掉。换一个安装目录以外的文件夹。'
    case 'inside':
      return '它在现在的数据目录里面，数据没法搬进去。换一个外面的文件夹。'
    case 'readonly':
      return '没有权限往这个文件夹里写东西。换一个文件夹，或者先给它加上写入的权限。'
    case 'missing':
      return '找不到这个文件夹，可能刚被删掉了。重新选一个。'
    case 'blocked':
      return `这个文件夹里已经有一个叫「${refusal.name}」的文件，和数据目录要放的文件夹重名。把它移走，或者换一个文件夹。`
    case 'space':
      return `空间不够：要复制过去的数据有 ${formatBytes(refusal.need)}，这个文件夹所在的盘只剩 ${formatBytes(refusal.free)}。换一个空间够的文件夹。`
    default:
      return refusal.message
  }
}

/** 对话框里"名称  路径"的一行：名称 88 宽、隔 12（和"按时间段清理"里的字段一样），路径是等宽字 */
function PathRow({ label, path }: { label: string; path: string }) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-[88px] shrink-0">{label}</span>
      <span className="min-w-0 truncate" style={{ fontFamily: 'var(--font-mono)' }} title={path} data-testid="data-dir-path">
        {path}
      </span>
    </div>
  )
}

/**
 * "更改数据目录"的对话框（2026-12-17 用户定的，设计稿"10 系统设置"的六帧）：选好文件夹之后的确认框有两种——
 * 目标里没有上位机的数据 → 复制过去、原来的先留着；已经有了 → 不复制、不覆盖，直接改用那里的。
 * 点了"开始"之后这个框不关：复制进度、搬完的提示都在它里面。复制期间不能取消，框也关不掉。
 * 选了不能用的文件夹是另一种框：写明原因，可以"重新选一个"。
 *
 * 这里只管画和说；位置记在哪、怎么复制都在主进程（main/dataDir.ts）。
 *
 * @param pickRequest 页面上每点一次"更改"它加一：这里就去弹系统的文件夹对话框。框开没开由这里自己记
 */
export function DataDirDialog({ pickRequest }: { pickRequest: number }) {
  const [stage, setStage] = useState<Stage | null>(null)
  const { message } = useFeedback()

  useEffect(() => {
    if (pickRequest > 0) void choose()
  }, [pickRequest])

  /** 点"更改"或"重新选一个"：让主进程弹系统的文件夹对话框，选完顺手核对 */
  async function choose(): Promise<void> {
    let pick: Awaited<ReturnType<typeof pickDataDir>>
    try {
      pick = await pickDataDir()
    } catch (error) {
      message.error(`没能打开文件夹对话框：${errorText(error)}`)
      return
    }
    if (pick.canceled) return
    if (pick.check.ok && pick.check.same) {
      message.info('现在用的就是这个位置')
      setStage(null)
      return
    }
    setStage(
      pick.check.ok
        ? { kind: 'confirm', target: pick.target, plan: pick.check }
        : { kind: 'refused', target: pick.target, refusal: pick.check.refusal }
    )
  }

  async function start(target: string, copying: boolean): Promise<void> {
    setStage({ kind: 'working', target, copying, progress: null })
    let result: Awaited<ReturnType<typeof moveDataDir>>
    try {
      result = await moveDataDir(target, (progress) =>
        setStage((now) => (now?.kind === 'working' ? { ...now, progress } : now))
      )
    } catch (error) {
      result = { ok: false, error: errorText(error) }
    }
    if (result.ok) setStage({ kind: 'done', from: result.from, to: result.to })
    else if ('refusal' in result) setStage({ kind: 'refused', target, refusal: result.refusal })
    else {
      // 多半是后台没能从新的位置起来：框关掉之后外壳会换成"后台服务启动失败"和"重试"
      message.error(`更改数据目录失败：${result.error}`)
      setStage(null)
    }
  }

  if (!stage) return null
  // 复制 / 切换进行中不能关
  const close = (): void => {
    if (stage.kind !== 'working') setStage(null)
  }
  // 确认框和复制中那一帧的框头是一个文件夹（设计稿如此），不按语气画
  const folderIcon = <FolderOpen size={20} style={{ color: 'var(--color-primary)' }} />

  if (stage.kind === 'confirm') {
    const useExisting = stage.plan.hasData
    return (
      <Dialog
        open
        onClose={close}
        width={560}
        title="更改数据目录"
        tone={useExisting ? 'warning' : undefined}
        icon={useExisting ? undefined : folderIcon}
        testId="data-dir-dialog-confirm"
        footer={
          <>
            <Button onClick={close}>取消</Button>
            <Button type="primary" onClick={() => void start(stage.target, !useExisting)}>
              {useExisting ? '改用那里的数据' : '开始复制'}
            </Button>
          </>
        }
      >
        {useExisting && (
          <DialogBanner>这个文件夹里已经有上位机的数据，将直接改用那里的数据。现在这边的数据不会复制过去，也不会覆盖那里的。</DialogBanner>
        )}
        <PathRow label="新位置" path={stage.target} />
        <div className="panel flex flex-col gap-1" data-testid="data-dir-summary">
          <div>{(useExisting ? '将改用那里的数据：' : '将复制过去：') + describe(stage.plan.usage)}</div>
          <div className="text-fg-secondary">
            {useExisting
              ? '现在这边的数据还留在原位置，想换回来再选一次原位置就行。'
              : '原位置的数据先留着，确认新位置没问题后可以手动删除。'}
          </div>
          <div className="text-fg-secondary">
            {useExisting ? '切换时' : '复制期间'}后台会停一下：串口连接会断开、采样会停，完成后要重新连接。
          </div>
        </div>
      </Dialog>
    )
  }

  if (stage.kind === 'refused') {
    return (
      <Dialog
        open
        onClose={close}
        width={560}
        tone="danger"
        title="这个文件夹不能用"
        testId="data-dir-dialog-refused"
        footer={
          <>
            <Button onClick={close}>取消</Button>
            <Button type="primary" onClick={() => void choose()}>
              重新选一个
            </Button>
          </>
        }
      >
        <PathRow label="选的文件夹" path={stage.target} />
        {/* 红色的提示条用的是三角（设计稿如此），不是别处那种圆圈叉 */}
        <DialogBanner tone="danger" icon={<TriangleAlert size={16} />}>
          {refusalText(stage.refusal)}
        </DialogBanner>
      </Dialog>
    )
  }

  if (stage.kind === 'working') {
    const progress = stage.progress
    const percent = !progress ? 0 : progress.total > 0 ? Math.min(100, Math.floor((progress.done / progress.total) * 100)) : 100
    return (
      <Dialog open onClose={close} width={560} title="更改数据目录" icon={folderIcon} testId="data-dir-dialog-working"
        footNote={stage.copying ? '复制期间不能取消，请不要关闭程序。' : '切换期间请不要关闭程序。'}>
        {stage.copying ? (
          <>
            <div className="flex items-center justify-between">
              <span>正在把数据复制到新位置</span>
              <span className="font-bold" style={{ color: 'var(--color-primary)' }} data-testid="data-dir-percent">
                {percent}%
              </span>
            </div>
            <Progress
              percent={percent}
              showInfo={false}
              size="small"
              strokeColor="var(--color-primary)"
              trailColor="var(--color-alt)"
              style={{ margin: 0 }}
            />
            <div className="text-xs leading-[18px] text-fg-secondary" data-testid="data-dir-progress">
              {progress
                ? `正在复制${FOLDER_LABEL[progress.file.split('/')[0] as keyof DataUsage] ?? ''} ${progress.file}（${formatBytes(progress.done)} / ${formatBytes(progress.total)}）`
                : '正在准备复制…'}
            </div>
          </>
        ) : (
          <div>正在切换到新的位置…</div>
        )}
      </Dialog>
    )
  }

  return (
    <Dialog
      open
      onClose={close}
      width={560}
      tone="success"
      title="数据目录已更改"
      testId="data-dir-dialog-done"
      footer={
        <>
          <Button icon={<FolderOpen />} onClick={() => showItem(stage.from)}>
            打开原位置
          </Button>
          <Button type="primary" onClick={close}>
            完成
          </Button>
        </>
      }
    >
      <PathRow label="数据目录" path={stage.to} />
      <div className="panel flex flex-col gap-1">
        <div>原位置的数据还留着，确认新位置没问题后可以手动删除。</div>
        <div className="text-fg-secondary">后台已经重新启动，串口连接断开了，要继续采集请重新连接。</div>
      </div>
    </Dialog>
  )
}
