/**
 * Electron 主进程入口：建窗口、拉起 Python 后台、在两者之间转发调用和事件。
 *
 * 本进程只做"壳"：窗口、生命周期、IPC 转发。业务逻辑全部在 Python 后台（../src/service/）。
 */
import { app, BrowserWindow, nativeTheme, shell } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { Backend, type BackendOptions } from './backend'
import { DataLocation, type DataDirConfig } from './dataDir'
import { registerIpc } from './ipc'

// 窗口标题就是产品名（导航栏左上角显示的也是它，见 renderer 的 components/ui.tsx）
const WINDOW_TITLE = '多参量多协议系统'
/**
 * 开发模式下的调试开关（环境变量；打包版不读）：
 * - VIBE_HMI_PYTHON：换一个 Python 可执行文件
 * - VIBE_HMI_BACKEND_ARGS：换一组后台的启动参数（JSON 数组），例如用脚本起一个带模拟串口的后台
 * - VIBE_HMI_DATA_DIR_FILE：记"改到了哪个目录"的文件；设了它开发模式才有"更改"（打包版固定在用户数据目录下）
 * - VIBE_HMI_DATA_DIR：换一个数据目录的默认位置（默认是 vibe-hmi/）。设了它，后台就跟着"现在用的是哪个目录"走
 *   （--root 用的是它），VIBE_HMI_BACKEND_ARGS 不再生效；验证"更改"的端到端要把上面两个和它一起设
 * - VIBE_HMI_DATA_DIR_PICK：一个文本文件，点"更改"不去弹系统的文件夹对话框、直接读它里面写的路径（端到端用）
 * - VIBE_HMI_DEVTOOLS=1：打开开发者工具
 * - VIBE_HMI_BACKEND_LOG=1：把后台的错误输出转到主进程的终端上
 */
const DEVTOOLS = process.env.VIBE_HMI_DEVTOOLS === '1'

let mainWindow: BrowserWindow | null = null
let backend: Backend | null = null
/** 数据目录现在放在哪（启动时定，用户改过之后跟着变） */
let dataDir: DataLocation
let quitting = false

/** 后台的启动参数：默认直接跑源码，数据目录就是 vibe-hmi/；写错了的环境变量退回默认值 */
function backendArgs(projectDir: string): string[] {
  const custom = process.env.VIBE_HMI_BACKEND_ARGS
  if (custom) {
    try {
      const parsed: unknown = JSON.parse(custom)
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) return parsed
    } catch {
      // 不是合法的 JSON：用默认参数
    }
  }
  return ['-m', 'src.backend_main', '--root', projectDir]
}

/** 开发模式：用 vibe-hmi/.venv 里的 Python 跑源码，数据目录就是 vibe-hmi/（和旧界面共用配置） */
function devBackendOptions(): BackendOptions | string {
  const projectDir = resolve(app.getAppPath(), '..')
  const venvPython =
    process.platform === 'win32'
      ? join(projectDir, '.venv', 'Scripts', 'python.exe')
      : join(projectDir, '.venv', 'bin', 'python')
  const python = process.env.VIBE_HMI_PYTHON ?? venvPython
  if (!existsSync(python)) {
    return (
      `找不到 Python：${python}\n` +
      '请先在 vibe-hmi/ 目录下创建虚拟环境并安装依赖：\n' +
      'python -m venv .venv，然后 .venv\\Scripts\\pip install -r requirements.txt'
    )
  }
  // 验证"更改数据目录"的那几轮端到端（给了 VIBE_HMI_DATA_DIR）：后台跟着"现在用的是哪个目录"走
  const args = process.env.VIBE_HMI_DATA_DIR
    ? ['-m', 'src.backend_main', '--root', dataDir.current]
    : backendArgs(projectDir)
  return { command: python, args, cwd: projectDir }
}

/** 便携版的标记：程序旁边放着这个文件，数据目录就用程序所在的目录 */
const PORTABLE_MARKER = 'portable.flag'

/**
 * 数据目录的默认位置、记录文件放哪、哪些文件夹不能选（做法见 dataDir.ts）：
 * - 便携版（程序旁边放着 portable.flag）：程序所在的目录，不提供"更改"——整个文件夹拷走，配置和历史就跟着走
 * - 安装版：用户数据目录下的 data/（Windows 上是 %APPDATA%\vibe-hmi\data），改过的位置记在用户数据目录下的
 *   data-dir.json。安装目录在升级、卸载时会被整个换掉，里面的文件夹不能选
 * - 开发模式：默认就是 vibe-hmi/，不提供"更改"；验证这一功能时用环境变量把它们指到临时目录（见文件开头）
 */
function dataDirConfig(): DataDirConfig {
  if (app.isPackaged) {
    const exeDir = dirname(process.execPath)
    if (existsSync(join(exeDir, PORTABLE_MARKER))) return { defaultDir: exeDir, pointerFile: null, forbidden: [] }
    const userData = app.getPath('userData')
    return {
      defaultDir: join(userData, 'data'),
      pointerFile: join(userData, 'data-dir.json'),
      forbidden: [{ dir: exeDir, code: 'install' }]
    }
  }
  return {
    defaultDir: process.env.VIBE_HMI_DATA_DIR ? resolve(process.env.VIBE_HMI_DATA_DIR) : resolve(app.getAppPath(), '..'),
    // 空字符串也算没设
    pointerFile: process.env.VIBE_HMI_DATA_DIR_FILE || null,
    forbidden: []
  }
}

/**
 * 第一次运行时用随包带的配置铺一份：数据目录的 config/ 里还没有的文件，从随包的 config-defaults/ 拷过去。
 * 已经有的不动（升级不会把用户改过的配置冲掉）。
 */
function seedConfig(root: string): void {
  const defaults = join(process.resourcesPath, 'config-defaults')
  if (!existsSync(defaults)) return
  const target = join(root, 'config')
  mkdirSync(target, { recursive: true })
  for (const name of readdirSync(defaults)) {
    const source = join(defaults, name)
    const destination = join(target, name)
    if (name.endsWith('.json') && existsSync(source) && !existsSync(destination)) copyFileSync(source, destination)
  }
}

/**
 * 打包模式：PyInstaller 打好的后台程序在资源目录的 backend/vibe-hmi-backend/ 下；
 * 数据目录是 dataDir 现在指的那个（启动时定，用户改过之后跟着变），每次拉起后台先用随包带的配置铺一份
 */
function packagedBackendOptions(): BackendOptions | string {
  const executable = join(process.resourcesPath, 'backend', 'vibe-hmi-backend', 'vibe-hmi-backend.exe')
  if (!existsSync(executable)) return `找不到后台程序：${executable}`
  const root = dataDir.current
  try {
    seedConfig(root)
  } catch (error) {
    // 铺不了配置不算 fatal：后台起来后用默认值，界面照样能用；原因打在主进程的输出里
    console.error(`没能用随包带的配置铺 ${join(root, 'config')}：${String(error)}`)
  }
  return { command: executable, args: ['--root', root] }
}

function createBackend(): Backend {
  // 每次启动都重新问一遍"怎么启动"：环境不对时返回的是给用户看的说明，状态会记为 failed
  return new Backend(app.isPackaged ? packagedBackendOptions : devBackendOptions)
}

function createWindow(): void {
  const window = new BrowserWindow({
    // 宽高按内容区算（不算标题栏）：设计稿画的是 1280×800 的内容区
    width: 1280,
    height: 800,
    useContentSize: true,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    autoHideMenuBar: true,
    title: WINDOW_TITLE,
    // 底色跟随系统主题，避免窗口出现时先白一下（和界面的页面底色一致，见 renderer 的 styles.css）
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#12161c' : '#f2f4f7',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false
    }
  })
  mainWindow = window
  window.once('ready-to-show', () => window.show())
  window.on('closed', () => {
    mainWindow = null
  })
  // 界面里不打开新窗口，也不在窗口内跳到外部网址：外部链接交给系统浏览器
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== window.webContents.getURL()) {
      event.preventDefault()
      if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    }
  })
  // 开发时页面来自 electron-vite 的开发服务器；打包后是本地文件
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (!app.isPackaged && devUrl) void window.loadURL(devUrl)
  else void window.loadFile(join(__dirname, '../renderer/index.html'))
  if (!app.isPackaged && DEVTOOLS) window.webContents.openDevTools({ mode: 'detach' })
}

/** 退出前先停掉后台（它会断开串口），停完再真正退出 */
async function shutdown(): Promise<void> {
  if (quitting) return
  quitting = true
  try {
    await backend?.stop()
  } finally {
    app.quit()
  }
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  // 已经开着一个了：串口同一时间只能被一个程序占用，配置也是同一份，不再开第二个
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  app.whenReady().then(async () => {
    dataDir = await DataLocation.load(dataDirConfig())
    backend = createBackend()
    registerIpc(backend, () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null), {
      location: dataDir,
      isQuitting: () => quitting,
      // 那个文本文件只是开发模式验证用的：打包版一律弹真的文件夹对话框
      pickFile: app.isPackaged ? null : process.env.VIBE_HMI_DATA_DIR_PICK || null
    })
    createWindow()
    // 起不来也不拦界面：原因通过状态事件告诉界面，由界面显示"重试"
    void backend.start().catch(() => {})
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
  app.on('window-all-closed', () => {
    void shutdown()
  })
  app.on('before-quit', (event) => {
    // 系统要求退出（注销、关机）时也走同一条路：先停后台
    if (!quitting) {
      event.preventDefault()
      void shutdown()
    }
  })
}
