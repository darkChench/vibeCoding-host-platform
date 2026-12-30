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
打包出来的 Electron 版默认用的不是这些目录（安装版默认在 `%APPDATA%\vibe-hmi\data`，2026-12-18 的包起能在系统设置页改到别处；便携版在解压出来的文件夹里），但串口同样只能给一个程序用。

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
  `src/service/serial_log.py`，串口页的自动发送和发送历史在 `src/service/serial_auto.py`、`send_history.py`，每台设备最后一次通讯、
  在线 / 离线在 `src/service/presence.py`。这几个文件和
  `src/serial/serial_manager.py`
  不依赖 Qt，新增代码也要保持这样；
  旧界面靠 `src/qt_bridge.py` 把串口事件转成 Qt 信号。界面迁移到哪一页，就在 `api.py` 补哪一组方法，并配测试
- 后台的标准输出只属于协议（一行一条 JSON），业务代码里的 `print` 和异常堆栈必须走标准错误
- 一条消息不能太大：主进程一行最多读 64 MB，超了整条丢掉、界面收到 `too-large`。结果条数没上限的方法要限点数（抽样）、分批给，
  或者让后台把文件写好（`history.query` 抽样到每个参数 4000 个点、`history.export` 直接写 CSV）。2026-12-23 长期运行的机器上
  查"近7天"的历史数据、后台回了 2 GB，把程序撑死过。读历史库要分块读：库不是 WAL 模式，一条查询从头读到尾的整段时间里别人写不进库。
- Electron 界面的分层和约定见 [desktop/README.md](desktop/README.md) 的「三层结构」「要守住的约定」「做一个新页面」
- `store`、`history_db` 在导入的时候就按数据目录算好了文件位置。脚本或测试要往配置或历史库里写东西时，
  必须先 `paths.set_root(临时目录)`、再导入它们，并核对文件路径确实落在临时目录里；不许碰用户真实的 `config/` 和 `save/`
- 串口原始日志（`src/service/serial_log.py`，2026-12-17）只记串口线上真实收发的帧，界面上自己的提示行不进文件；记录器的目录和
  设置文件由 `api.py` 传进去（测试里是临时目录），设置存 `config/serial_log.json`（运行时生成、不分设备、不含密钥）。
  文件跟着终端的 ASCII / HEX 开关写（2026-12-23 用户定的）：界面用 `serial_log.set_display` 把开关告诉记录器，选 ASCII 时能解成
  文字的帧写文字（规则同终端：按 GBK 解得开、不带控制字符）、解不成的照旧 HEX；每一帧按记下它那一刻的开关写。它不进配置文件。
- 串口线上真实收发的帧都要交给 `api.py` 里的 `on_log`（串口页终端一行、串口日志文件一份）：走协议层的已经在里面；国网配置的
  读和写（`gw.*`）由 `api.py` 的 `_gw_transact` 包着 `serial_manager.transact`，每一帧收发也交给它（2026-12-29 用户提的：以前
  这一路直接调 `transact`，终端和日志文件里都没有国网的报文）。以后新加直接调 `transact` 的方法照这样包一层，不要绕过它
- 自动发送的定时（`src/service/serial_auto.py`）和发送历史（`src/service/send_history.py`）也在后台，2026-12-18：切到别的页面照发，
  断开连接才停；终端里的"已启动 / 已停止"两行走 `log.line` 发，文件路径同样由 `api.py` 传进去（`config/send_history.json`，
  和旧界面同一个文件、同一种格式）。
- 扩展指令（`src/service/ext_commands.py`，2026-12-18，同样不依赖 Qt）：每条的指令、按 HEX 还是 ASCII 发、备注存在
  数据目录的 `config/ext_commands.json`（不含密钥），界面整个读、整个写（`serial.ext_commands` / `serial.ext_commands_set`）；
  文件路径由 `api.py` 传进去（测试里是临时目录），先写临时文件再换名，写不进去报错、界面回滚。
- 设备寄存器、设备读写、寄存器分类、国网的自定义波特率（`src/service/devregs.py`、`devrw.py`、`regcats.py`、`gw_baud.py`，
  2026-12-22，同样不依赖 Qt）：文件路径都由 `api.py` 传（`config/device_registers.json`、`devrw_layout.json`、`reg_categories.json`、
  `gw_baud.json`，测试里是临时目录）。**型号是设备的属性**（`store.add_device` / `update_device` 的 `model_id`、`model_name`，
  `device.set_model`）；**参数定义多了两个是 / 否的字段** `button`（按钮展示）、`devrw`（关联到设备读写）：`store.validate_param`
  管——当开关的参数不能是只读的、不能是 bytes，而且必须关联到设备读写；旧界面存的参数没有这两个键，读出来按"否"。
- 字节串（bytes）读数的显示按内容判（`modbus_protocol.format_bytes_value`；2026-12-29 下午用户提的"实时监控中char类型也只
  显示ASCII"——参数分不出原来是 char 还是 uint8）：去掉末尾补的 0x00 之后**全是可打印 ASCII（0x20～0x7E）的当文字、只给文字**
  （"RDM"、"2601Y0001"）；夹着不可打印字节的（表计 ID 这类二进制、中间补 0 的）HEX 为主、附 `（ASCII：…）`——可打印的照写、
  别的字节写一个点；一个看得见的字符都没有的（含只有空格的）只给 HEX。实时监控、设备读写、历史库、设备寄存器是一个规矩
  （历史里存的就是显示的文字）。设备寄存器页（`lib/devregsText.ts`：`charTextOf`、`splitAscii`、`isHexText`、`hexOfText`）：
  像文字的（char 的、uint8 的都一样）只显示一行文字、不显示 HEX，全是 0 显示 `--`；uint8 夹着 0 的分两行（上 HEX、下 ASCII）；
  点当前值填进写入框：char 填文字，uint8 填 HEX（后台只给了文字的用 `hexOfText` 转回字节、末尾补 0）。那一页清单的列宽能拖
  （`useColumnSizes('devregs')` + `fitColumnWidths`，和两张主表同一套、记在同一个地方），写入框贴着格子左边、和"只读"对齐，
  **写入格不换行**（同日下午用户提的"写入按钮和文本框同一行，不要分两行"：写入框和"写入"按钮绑成一组，列窄了写入框让位置、
  最窄 40，结果标签跟在按钮右边、放不下时被格子截掉），结果标签只写短字，失败原因在下面那行红字里。**"读取全部"读哪几条**
  （同日下午用户提的"读取全部按钮只去读当前选择分类中的全部寄存器"）：选着一级分类时只读这一类里的，看"全部"时读整份清单；
  搜索和"只看可写"只藏行、不影响读哪些。**char 按文字写**
  （2026-12-29 用户定的"用户在上位机中的写入值是ASCII，你转换成HEX再写入"）：`devregs.write` 对 char 寄存器先过 `devregs.char_hex`
  （只认可打印的 ASCII、不能超过长度、短的末尾补 0）转成 HEX，再按字节串校验、写入；uint8 照旧写 HEX。参数页的 bytes 参数不分
  char / uint8，照旧写 HEX。实时监控读数卡（`Metric`，数值和单位分开画）的单位经 `lib/format.ts` 的 `shownUnit`：单位是"无"或"-"
  的当没有单位（2026-12-29，和 `valueText` 同一个规矩；国网页的读数卡单位是代码里写死的，不经过它）
- **列宽的算法**（`components/tableColumns.ts` 的 `fitColumnWidths`，两张主表和设备寄存器共用，有单元测试）：拖过的列就是拖到的宽度
  （"占剩下的"列也一样，2026-12-29 修的）；没拖过的按默认宽度，多出来的给"占剩下的"列——先给到各自的上限 `max`，剩下的平分。
  组件库的表格留不了白（`blank` 不传）：唯一"占剩下的"列拖窄了，多出来的还是给它；自己排格子的清单传 `{ blank: true }` 留白。
  设备寄存器的三列（中文名封顶 240、当前值、写入值）都占剩下的
- **在线 / 离线按最后通讯时间判**（2026-12-29 用户定的；`src/service/presence.py`，不依赖 Qt）：离线判定策略原来只存不用，
  "在线设备"是设备总数。现在 `api.py` 里凡是和设备收发成功的地方都要调 `_heard(device_id, values)`（采样的一轮、读 / 写寄存器、
  读 / 写参数、国网页读写；`values` 给了就要求至少一条 ok），它记下 `presence.Presence` 的时刻并立刻 `presence_check()`；
  后台进程每秒再查一次（`build_methods(..., watch_presence=1.0)`，测试里不开）。规矩：串口没连全部离线；策略关着串口连着就算在线；
  策略开着，作用范围里的设备从没通讯过、或者距今超过阈值算离线。`device.list` 每台带 `online` / `last_seen` / `judged`，
  变了推 `device.presence`。**界面不要自己算在不在线**，只认后台给的；新增一条和设备通讯的路径时记得加 `_heard`
- 参数的 int16 / int32 类型按**有符号**读（`modbus_protocol.parse_read_response`，2026-12-22 修的：原来 -5 读成 65531）；
  写入 32 位类型和 bytes 走功能码 16（`encode_write_data`）；发一帧写请求、校验回包在 `_send_write`（写一个、写入全部共用）。
- **32 位类型的字序**（2026-12-25 加的：有的设备把 32 位数低字在前存；起因是用户报的 uint32 写 1000 读成 196608，后来查清是用户
  从机代码的错，设置留着）：参数定义可以带 `word_order`，只有 `"low"`（低字在前）才存，没存的一律高字在前；`store.validate_param`
  只对 int32 / uint32 / float32 放行 high / low。读、写都在 `modbus_protocol._order_words` 里按它换（`parse_read_response`、
  `encode_write_data`、模拟应答都过这一处）。
- **批量写**（`ModbusProtocol.write_params_many`；后台方法 `devrw.write_all` 是任务，tag `devrw.write_all`）：先逐条编码，
  有一条不合法或地址重叠就一条都不发；按地址排序，严格连续的并成一帧（功能码 16，最多 121 个寄存器），只有一个寄存器
  又没挨着的走功能码 06；**一帧失败就停**，后面的标成没有写。整段拿着 `_IO_LOCK`（可重入，采样线程插不进来）。写入报文
  之间的间隔 `write_gap_seconds` = 上一条（请求 + 回包）在总线上传完的时间 × 2，最少 30 毫秒（波特率、每个字节的位数取自
  `SerialManager.line_timing`）；写完接着的读回也等，只读的连发不等。
- `serial_manager.transact` **先清接收缓冲、再发请求**（2026-12-25 改的：原来发完才清，设备回得快时回包开头被清掉）；
  功能码 16 的回包：前 8 个字节 CRC 对就是标准回包，否则头 6 个字节和请求相同就等到和请求一样长（整帧回显的设备）。
- 新界面的页面注册表 `desktop/src/renderer/src/pages/registry.ts` 和旧界面的 `src/page_registry.py` **必须一致**（加页面两边一起加；
  2026-12-22 的三个新页面在旧界面里是占位）。
- 参数定义里**单位可以不填**（2026-12-20 用户提的）：`store.validate_param` 不再拦，`api.py` 的 `_clean_param` 把空的写成 `"-"`；
- 国网协议的表计 ID（`gw.decode_meter_id`）**序列号照实解码**：产品序列号不做范围限制（2026-12-21 用户定的，旧界面写的
  300001～999999 不合适，他的设备序列号就是 0），`encode_meter_id` 只查表计 ID 的 21 位放不放得下（0～2097151，放不下抛
  `ValueError`）——读到的值不许夹，界面照实显示设备里的值。
- 国网配置页**读写成功不弹框、写入前不确认**（2026-12-21 用户定的）：成功看卡片右上角的标签，失败才弹框（原因和报文流水在里面）；
  表计 ID（H / D）在界面上可以直接改（拆回四个字段再写，`GwConfigPage.tsx` 的 `decodeMeterIdH` / `decodeMeterIdD`，
  规则和 `encode_meter_id` 一致——改协议时两边一起改）。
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
