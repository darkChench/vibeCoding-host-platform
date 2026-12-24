import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, App as AntApp, Button, ConfigProvider, Result } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import 'dayjs/locale/zh-cn'
import type { BackendStatusInfo } from '../../shared/protocol'
import type { DeviceSummary, ModelsState, SerialState } from './api'
import { PageTag, SideMenu } from './components/SideMenu'
import { DialogHost } from './components/Dialog'
import { TopBar } from './components/TopBar'
import { ChevronDown } from './components/icons'
import { useFeedback } from './lib/feedback'
import { useStore } from './lib/store'
import { AiAssistantPage } from './pages/AiAssistantPage'
import { AlarmsPage } from './pages/AlarmsPage'
import { DeviceManagePage } from './pages/DeviceManagePage'
import { DevRegsPage } from './pages/DevRegsPage'
import { DevRwPage } from './pages/DevRwPage'
import { GwConfigPage } from './pages/gw/GwConfigPage'
import { HistoryPage } from './pages/HistoryPage'
import { ModelConfigPage } from './pages/ModelConfigPage'
import { MonitorPage } from './pages/MonitorPage'
import { OverviewPage } from './pages/OverviewPage'
import { ParamsPage } from './pages/ParamsPage'
import { PlaceholderPage } from './pages/PlaceholderPage'
import { RegCatsPage } from './pages/RegCatsPage'
import { SerialPage } from './pages/SerialPage'
import { SettingsPage } from './pages/SettingsPage'
import { StatusPolicyPage } from './pages/StatusPolicyPage'
import type { PageId } from './pages/registry'
import { startAssistant } from './state/assistant'
import { startAppInfo } from './state/appInfo'
import { backendStatus, restartBackend, startBackendStatus } from './state/backend'
import { startDataDir } from './state/dataDir'
import { devices, startDevices } from './state/devices'
import { monitorNotice, pollState, pollStopped, startMonitor } from './state/monitor'
import { models, startModels } from './state/models'
import { overview, startOverview, type OverviewData } from './state/overview'
import { startExtCommands } from './state/extCommands'
import { startSerialLog } from './state/serialLog'
import { startSerialLogSave } from './state/serialLogSave'
import { startSerialPorts } from './state/serialPorts'
import { startSerialAuto } from './state/serialAuto'
import { serialState, startSerialState } from './state/serial'
import { startTheme, theme as themeState } from './state/theme'
import { startTerminalDisplay } from './state/terminalDisplay'
import { antdThemeFor } from './theme'

// 和旧界面一样，默认打开设备总览
const DEFAULT_PAGE: PageId = 'overview'

/** 导航栏收起还是展开，记在本机，下次打开还是这样 */
const SIDEBAR_KEY = 'vibe-hmi:sidebar'

/** 主题（组件库的外观和深浅）在这里统一配好，下面所有组件都从这里取颜色 */
export default function App() {
  const dark = useStore(themeState) === 'dark'
  const theme = useMemo(() => antdThemeFor(dark), [dark])

  return (
    // autoInsertSpace: 组件库默认会在两个字的按钮中间插一个空格（"删 除"），关掉，文字按写的那样显示
    // modal.centered: 对话框在整扇窗口里垂直居中（水平方向组件库默认就是居中：左右、上下都以整扇窗口为准，2026-12-12 用户定的）
    // wave: 点按钮时从按钮边上一圈圈晕开的水波纹，设计稿里没有，关掉（也省得它一直重画）
    // select: 所有下拉框右边的箭头换成设计稿用的线稿图标
    <ConfigProvider
      locale={zhCN}
      theme={theme}
      button={{ autoInsertSpace: false }}
      modal={{ centered: true }}
      wave={{ disabled: true }}
      select={{ suffixIcon: <ChevronDown size={16} /> }}
    >
      <AntApp>
        <Shell />
        {/* 代码里弹出来的对话框（确认框、读写结果……）画在这里，才跟着当前的主题走 */}
        <DialogHost />
      </AntApp>
    </ConfigProvider>
  )
}

/**
 * 外壳：左边导航栏（240，可收起到 64），右边主区自上而下是顶栏（64）和内容区。
 * 实心的面：页面是浅灰的底，卡片白底细边；没有底部状态栏——连接状态在顶栏，时间在导航栏底部，
 * 数据目录和版本在系统设置页。
 */
function Shell() {
  const [page, setPage] = useState<PageId>(DEFAULT_PAGE)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(SIDEBAR_KEY) === 'collapsed')
  const status = useStore(backendStatus)
  const serial = useStore(serialState)
  const data = useStore(overview)
  const deviceList = useStore(devices)
  const modelState = useStore(models)
  const polling = useStore(pollState)?.running ?? false
  const tags = useMemo(() => pageTags(serial, data, deviceList, modelState, polling), [serial, data, deviceList, modelState, polling])
  const failed = status.status === 'failed'
  const { message } = useFeedback()
  // 经 ref 取轻提示：message 每次渲染可能不是同一个对象，副作用里直接用会让副作用反复重建
  const toast = useRef(message)
  toast.current = message

  // 各份状态的订阅只建立一次
  useEffect(() => {
    startBackendStatus()
    startSerialState()
    startSerialPorts()
    startSerialLog()
    startSerialLogSave()
    startTerminalDisplay()
    startSerialAuto()
    startExtCommands()
    startDataDir()
    startAppInfo()
    startOverview()
    startDevices()
    startMonitor()
    startModels()
    startAssistant()
    startTheme()
  }, [])

  // 轮询自己停了（串口断开之类）、读采样参数失败：在这里说一声。采样中的数据在页面外面（state/monitor.ts），
  // 人不一定在实时监控页上，所以提示放在外壳
  useEffect(() => {
    const unsubscribeStopped = pollStopped.subscribe(() => {
      const reason = pollStopped.get()?.reason
      if (reason) toast.current.warning(`采样已停止：${reason}`)
    })
    const unsubscribeNotice = monitorNotice.subscribe(() => {
      const notice = monitorNotice.get()
      if (notice) (notice.tone === 'error' ? toast.current.error(notice.text) : toast.current.warning(notice.text))
    })
    return () => {
      unsubscribeStopped()
      unsubscribeNotice()
    }
  }, [])

  // 导航栏收起 / 展开记在 <html> 上：样式表里按它改宽度和对话框的位置
  useEffect(() => {
    document.documentElement.dataset.sidebar = collapsed ? 'collapsed' : 'expanded'
  }, [collapsed])

  function toggleSidebar(): void {
    setCollapsed((value) => {
      localStorage.setItem(SIDEBAR_KEY, value ? 'expanded' : 'collapsed')
      return !value
    })
  }

  return (
    <div className="flex h-screen min-h-0 bg-page">
      <SideMenu current={page} onSelect={setPage} collapsed={collapsed} tags={tags} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar collapsed={collapsed} onToggleCollapse={toggleSidebar} disabled={status.status !== 'ready'} />
        <main className="flex min-h-0 flex-1 flex-col overflow-auto" style={{ padding: '4px 24px 16px' }}>
          {failed ? (
            <BackendFailed info={status} />
          ) : (
            <>
              <BackendBanner info={status} />
              <div className="min-h-0 flex-1">
                {page === 'overview' ? (
                  <OverviewPage onOpen={setPage} />
                ) : page === 'deviceManage' ? (
                  <DeviceManagePage />
                ) : page === 'serial' ? (
                  <SerialPage />
                ) : page === 'statusPolicy' ? (
                  <StatusPolicyPage />
                ) : page === 'params' ? (
                  <ParamsPage onOpen={setPage} />
                ) : page === 'alarms' ? (
                  <AlarmsPage />
                ) : page === 'history' ? (
                  <HistoryPage />
                ) : page === 'monitor' ? (
                  <MonitorPage onOpen={setPage} />
                ) : page === 'devRw' ? (
                  <DevRwPage onOpen={setPage} />
                ) : page === 'gwConfig' ? (
                  <GwConfigPage />
                ) : page === 'devRegs' ? (
                  <DevRegsPage />
                ) : page === 'regCats' ? (
                  <RegCatsPage />
                ) : page === 'settings' ? (
                  <SettingsPage />
                ) : page === 'modelConfig' ? (
                  <ModelConfigPage />
                ) : page === 'aiAssistant' ? (
                  <AiAssistantPage onOpen={setPage} />
                ) : (
                  <PlaceholderPage page={page} />
                )}
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  )
}

/** 后台正在启动或被意外退出、正在自动重启：内容区顶上挂一条提示。功能照常可用，只是连不了串口 */
function BackendBanner({ info }: { info: BackendStatusInfo }) {
  if (info.status === 'starting') return <Alert style={{ marginBottom: 16 }} type="info" showIcon message="后台服务正在启动…" />
  if (info.status === 'restarting') {
    return <Alert style={{ marginBottom: 16 }} type="warning" showIcon message="后台意外退出，正在重启" description={info.message} />
  }
  return null
}

/** 后台起不来（或反复崩溃）：界面没有可用的功能，整块换成原因和处理办法 */
function BackendFailed({ info }: { info: BackendStatusInfo }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-6">
      <Result
        status="error"
        title="后台服务启动失败"
        subTitle={info.message}
        extra={
          <Button type="primary" onClick={() => void restartBackend()}>
            重试
          </Button>
        }
      />
      {info.log && info.log.length > 0 && (
        <pre className="overflow-auto rounded-md bg-alt p-3 font-mono text-xs leading-normal">{info.log.join('\n')}</pre>
      )}
    </div>
  )
}

/**
 * 导航栏每项旁边的状态标签。只放有真实状态可显示的；旧界面里那几个写死的装饰性标签不沿用。
 * 采样中"实时监控"那一项是绿色的"采集中"（2026-12-15 起切到别的页面采样不停，靠它知道还在采）；没在采样时照旧写几个点位
 */
function pageTags(
  serial: SerialState | null,
  data: OverviewData,
  deviceList: DeviceSummary[],
  modelState: ModelsState,
  polling: boolean
): Partial<Record<PageId, PageTag>> {
  const connected = serial?.connected ?? false
  const tags: Partial<Record<PageId, PageTag>> = {
    serial: connected
      ? { text: serial?.port ?? '', tone: 'success' }
      : { text: '未连接', tone: 'warning' }
  }
  // 一台设备都没有时这两项不带标签（设计稿的"设备总览.空态"那一帧；报警的标签照旧）
  if (deviceList.length > 0) tags.deviceManage = { text: `${deviceList.length} 台` }
  if (polling) tags.monitor = { text: '采集中', tone: 'success' }
  if (data.loaded) {
    if (!polling && deviceList.length > 0) tags.monitor = { text: `${data.sampleCount} 点` }
    if (data.alarmCount > 0) tags.alarms = { text: String(data.alarmCount), tone: 'warning' }
  }
  if (data.policy) tags.statusPolicy = { text: `${data.policy.timeout} ${data.policy.unit}` }
  // 模型配置：只放"已配置 / 未配置"。"提供商 · 模型"在 AI 助手页的页头和模型配置页的标题旁
  tags.modelConfig = modelState.active
    ? { text: '已配置', tone: 'success' }
    : { text: '未配置', tone: 'warning' }
  return tags
}
