# vibe-hmi Agent 手册

Modbus RTU 上位机。业务逻辑是 Python 3.11 + pyserial + SQLite；界面有两套，迁移期间并存：

- **PySide6 界面**（`main.py`，6.11 + QtCharts）：现在在用的版本，功能完整。
- **Electron 新界面**（`desktop/`，Electron + React + Tailwind + Ant Design）：2026-11-26 起开发，业务逻辑作为 Python 后台进程保留。
  外观 2026-11-27 经用户审定通过（天青蓝的主色，其余按 Element Plus 的设计变量配）；2026-11-30 十二个页面全部迁完，
  安装包和便携 zip 也能打了（`desktop/` 下 `npm run pack`，产物在 `desktop/dist-electron/`，不入库——里面有含 API Key 的配置）。
  还没有人工验收过，详见 [desktop/README.md](desktop/README.md)。

本目录是产品源码，改代码前先读仓库根目录 [AGENTS.md](../AGENTS.md)、[memory-bank/](../memory-bank/) 下的规划文档，
以及[决策与修改记录](../memory-bank/decision-log.md)。

## 常用命令

```bash
# 首次：创建虚拟环境并安装依赖
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt

# 启动 PySide6 界面
.venv\Scripts\python.exe main.py

# 全量测试（协议层 / 串口 / 历史库 / 弹框 / 轻提示 / 后台通信层与服务方法 / 后台进程），改动后必须全部通过
.venv\Scripts\python.exe -m pytest tests/

# 打包 PySide6 版（PyInstaller onedir，产物 dist/vibe-hmi/）
build.bat

# Electron 新界面（需要 Node.js 22.12 以上）
cd desktop
npm install
npm run dev          # 开发模式
npm run build        # 类型检查 + 构建
# 打包 Electron 版：安装包 + 便携 zip，产物在 desktop/dist-electron/（不入库，里面有含 API Key 的配置）
npm run pack         # 或者双击 pack.bat；-- --portable-only 只重做便携 zip
# 改了 theme.ts 或 styles.css 里的颜色之后必须跑：推导组件库的令牌、校验对比度，重新生成两个 JSON
node design/antd-tokens.mjs && python design/check_tokens.py
```

两套界面共用同一份 `config/`、`save/`、`history/`，串口同一时间只能被一个程序占用：不要同时开着两个。
打包出来的 Electron 版默认用的不是这些目录（安装版默认在 `%APPDATA%\vibe-hmi\data`，2026-12-17 起能在系统设置页改到别处；便携版在解压出来的文件夹里），但串口同样只能给一个程序用。

**`desktop/dist-electron/` 永远不提交、不外传**：安装包和便携 zip 里带着 `config/*.json`，其中的 `model_config.json` 含 API Key，
  `register_system.json` 含寄存器管理系统的密码。

## 架构约束

- 分层：UI 层（`src/pages/`）禁止直接访问串口；协议在 `src/protocol/`，串口在 `src/serial/`，轮询在 `src/workers/`，LLM 在 `src/ai/`
- `src/store.py` 是全局状态单例，运行时配置持久化到 `config/*.json`
- 历史采样与报警均存 `save/history.db`（SQLite，含按天过期策略，默认 90 天）
- 弹框统一走 `src/dialogs.py`，轻提示统一走 `src/toast.py`（2026-11-26 用户确认的设计）。文案惯例：标题说"是什么事"，
  说明说"该怎么办"；失败类把报文、异常等细节放进 `detail`。简短的成功反馈用轻提示，不打断操作
- **Python 后台**（给 Electron 界面用）：入口 `src/backend_main.py`，通信在 `src/service/rpc.py`，方法表在 `src/service/api.py`，
  轮询在 `src/service/poller.py`，访问寄存器管理系统的在 `src/service/regmgr.py`，串口原始日志的记录和自动保存在
  `src/service/serial_log.py`。这几个文件和 `src/serial/serial_manager.py`
  不依赖 Qt，新增代码也要保持这样；
  旧界面靠 `src/qt_bridge.py` 把串口事件转成 Qt 信号。界面迁移到哪一页，就在 `api.py` 补哪一组方法，并配测试
- 后台的标准输出只属于协议（一行一条 JSON），业务代码里的 `print` 和异常堆栈必须走标准错误
- Electron 界面的分层和约定见 [desktop/README.md](desktop/README.md) 的「三层结构」「要守住的约定」「做一个新页面」
- `store`、`history_db` 在导入的时候就按数据目录算好了文件位置。脚本或测试要往配置或历史库里写东西时，
  必须先 `paths.set_root(临时目录)`、再导入它们，并核对文件路径确实落在临时目录里；不许碰用户真实的 `config/` 和 `save/`
- 串口原始日志（`src/service/serial_log.py`，2026-12-17）只记串口线上真实收发的帧，界面上自己的提示行不进文件；记录器的目录和
  设置文件由 `api.py` 传进去（测试里是临时目录），设置存 `config/serial_log.json`（运行时生成、不分设备、不含密钥）。
- 数据目录放在哪由 Electron 主进程定（`desktop/src/main/dataDir.ts`，2026-12-17）：安装版的默认位置是用户数据目录下的 `data/`，
  改过的位置记在用户数据目录下的 `data-dir.json`；开发模式默认就是 `vibe-hmi/`，验证"更改"时用 `VIBE_HMI_DATA_DIR`、
  `VIBE_HMI_DATA_DIR_FILE`、`VIBE_HMI_DATA_DIR_PICK` 把它们指到临时目录——**这三个变量会把后台的 `--root` 换掉，脚本和测试
  不许把它们指到用户真实的目录**。`dataDir.ts` 只依赖 Node（不 import 别的源码，只 `import type`），
  `desktop/test/dataDir.test.mjs` 直接跑它，改它时保持这样；改到"便携版的标记""安装目录里面不能选"这几样（`index.ts` 的
  `dataDirConfig`）之后要重新打包，并在打出来的程序里实测（安装模式和便携版各一遍）。
- Electron 界面的外观遵守 [desktop/design/DESIGN.md](desktop/design/DESIGN.md)：控件用组件库的，颜色、圆角、字号走
  `theme.ts` 里的主题令牌，自己写的元素只用 Tailwind 的档位；一屏只有一个主操作；读数的地方不透明，文字不直接放在壁纸上

## 记录要求

- 本目录的每一次修改完成后，必须追加到仓库根目录的[决策与修改记录](../memory-bank/decision-log.md)，包括 Agent 自行做出的判断；细则见根目录 AGENTS.md 第 9 节

## 禁止事项

- 禁止提交 `config/model_config.json`（含 API Key）和 `config/register_system.json`（含寄存器管理系统的密码）
- `config/`、`save/`、`history/`、`build/`、`dist/`、`.venv/` 均为运行时/构建产物，禁止提交
- 禁止删除或跳过 `tests/` 现有测试用例
- 禁止直接使用 `QMessageBox`，也不要新开独立的弹窗窗口：都用 `src/dialogs.py`（遮罩 + 卡片是主窗口的子控件）
- 新界面验收之前不要删除旧的 PySide6 界面；Electron 界面的主进程里不要写业务逻辑（放在 Python 后台）
- `desktop/node_modules/`、`desktop/out/` 是依赖和构建产物，禁止提交；`desktop/package-lock.json` 要提交
- Electron 界面里禁止写手调的样式值（`#36cefe`、`p-[13px]` 这类）：缺什么加令牌，见 `desktop/design/DESIGN.md` 第 10 节；做列表、表单、确认框照同文件第 8 节
- `desktop/design/antd-tokens.json`、`desktop/design/design-tokens.json` 是脚本生成的，不要手改；
  改了 `theme.ts` 或 `styles.css` 里的颜色之后运行上面那两行命令重新生成
- 提交前在仓库根目录运行 `make lint` 通过
