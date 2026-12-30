"""
后台对界面暴露的方法（JSON-RPC），按页面分组。

每个方法收一个 params 字典、返回能转成 JSON 的结果：
参数不对抛 invalid_params，业务上做不了抛 RpcError（消息会原样显示给用户）。
界面迁移到哪一页，就补哪一组方法。目前有：应用信息、串口、串口日志、自动发送、发送历史、扩展指令、设备、参数、状态策略、
报警、历史数据、国网配置、设备读写、设备寄存器、寄存器分类、轮询、系统设置、模型配置、AI 助手。

所有方法都在 rpc 的分发线程上被顺序调用（见 rpc.py 的线程模型）；要联网、可能很慢的（测试模型连接、AI 对话）用 start_job 放到工作线程。
"""
import os
import platform as platform_module
import re
import sys
import threading
import time
import traceback
from datetime import datetime
from typing import Any, Callable

from .. import history_db, history_export, paths
from ..store import DEFAULT_POLICY, _parse_addr, store
from ..serial.serial_manager import serial_manager
from ..protocol.modbus_protocol import CONFIG, WIDE_TYPES, ModbusProtocol
from . import (assistant, devregs, devrw, ext_commands, gw, gw_baud, maintenance, model_config, presence, regcats, regmgr,
               rpc, send_history, serial_auto, serial_log)
from .poller import Poller

APP_NAME = "multi-protocol-hmi"
APP_VERSION = "0.1.0"
# 后台进程启动的时刻（Unix 时间戳，秒）
_STARTED_AT = time.time()

# 轮询间隔的下限：再快也没有意义（一次串口请求本身就要几十毫秒），还会挤占串口
_MIN_INTERVAL = 0.2

# pyserial 认的校验位设置
_PARITIES = ("N", "E", "O", "M", "S")

# 状态策略的取值范围
_POLICY_UNITS = ("分钟", "秒")
_POLICY_SCOPES = ("全部设备", "仅采样设备", "自定义设备")
# 参数定义里两个字段的取值范围（其余字段的校验在 store.validate_param 里）
_PARAM_CATEGORIES = ("采样参数", "配置参数")
_PARAM_CURVES = ("是", "否")

# 历史数据保留天数：0 是永久保留
_MAX_RETENTION_DAYS = 99999


def _int(params: dict, key: str, default: int) -> int:
    """取一个整数参数；给了但不是整数就报参数错误"""
    value = params.get(key)
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, int):
        raise rpc.invalid_params(f"{key} 必须是整数")
    return value


def _float(params: dict, key: str, default: float) -> float:
    value = params.get(key)
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise rpc.invalid_params(f"{key} 必须是数字")
    return float(value)


def _text(params: dict, key: str) -> str:
    """取一个字符串参数，去掉首尾空白；没给或不是字符串都算空"""
    value = params.get(key)
    return value.strip() if isinstance(value, str) else ""


def _number_or_text(value: Any) -> Any:
    """参数范围的最小值、最大值：能当成数字的就存成数字（和默认参数表一致），否则原样存；空串表示没填"""
    if value is None:
        return ""
    if isinstance(value, (bool, int, float)):
        return value
    text = str(value).strip()
    if not text:
        return ""
    try:
        number = float(text)
    except ValueError:
        return text
    return int(number) if number.is_integer() else number


def _address_value(address: Any) -> int | None:
    """参数地址换算成整数：十进制 1000 和 16 进制 0x03E8 是同一个地址。解析不了算 None"""
    if not isinstance(address, str):
        return None
    try:
        return _parse_addr(address)
    except ValueError:
        return None


def _required_id(params: dict, key: str = "device_id") -> str:
    """取一个必填的设备 id，并确认这台设备存在"""
    device_id = _text(params, key)
    if not device_id or not store.get_device(device_id):
        raise rpc.RpcError("设备不存在，可能已经被删除")
    return device_id


def _id_list(params: dict, key: str = "ids") -> list[int]:
    """取一个非空的整数列表（报警记录的 id）"""
    value = params.get(key)
    if not isinstance(value, list) or not value or any(isinstance(i, bool) or not isinstance(i, int) for i in value):
        raise rpc.invalid_params(f"{key} 必须是非空的整数列表")
    return value


def _hex_to_bytes(text: Any) -> bytes:
    """"01 03 00 00" → b"\\x01\\x03\\x00\\x00"（空格和逗号可有可无）"""
    if not isinstance(text, str):
        raise rpc.invalid_params("hex 必须是字符串")
    cleaned = text.replace(" ", "").replace(",", "")
    try:
        return bytes.fromhex(cleaned)
    except ValueError:
        raise rpc.invalid_params("HEX 格式非法，请输入如 01 03 00 00") from None


def _history_entry(params: dict) -> dict | None:
    """发送一帧时要不要顺手记进发送历史：给了内容才记，返回那一条；格式、行结束符不对就报参数错误"""
    text = params.get("text")
    if not isinstance(text, str) or not text.strip():
        return None
    fmt = params.get("format", "HEX")
    ending = params.get("ending", "无")
    if fmt not in send_history.FORMATS:
        raise rpc.invalid_params("format 必须是 HEX 或 ASCII")
    if ending not in send_history.ENDINGS:
        raise rpc.invalid_params("ending 必须是 " + " / ".join(send_history.ENDINGS) + " 之一")
    return {"text": text, "fmt": fmt, "ending": ending}


def _auto_interval(params: dict) -> int:
    """自动发送的间隔（毫秒）。最小 100（再快没有意义，同旧界面）"""
    interval_ms = _int(params, "interval_ms", serial_auto.DEFAULT_INTERVAL_MS)
    if interval_ms < serial_auto.MIN_INTERVAL_MS:
        raise rpc.invalid_params(f"interval_ms 不能小于 {serial_auto.MIN_INTERVAL_MS}")
    return interval_ms


def _ext_items(params: dict) -> list[dict]:
    """serial.ext_commands_set 的参数：整个列表（添加、修改、删除、勾选、排序都是界面把整个列表送过来）。
    条数、每一项的样子不对就报参数错误，一样都不存；返回规范化之后的列表（指令、备注去掉首尾空白）"""
    raw = params.get("items")
    if not isinstance(raw, list):
        raise rpc.invalid_params("items 必须是一个列表")
    if len(raw) > ext_commands.MAX_ITEMS:
        raise rpc.invalid_params(f"最多 {ext_commands.MAX_ITEMS} 条")
    items: list[dict] = []
    for index, entry in enumerate(raw):
        where = f"第 {index + 1} 条"
        if not isinstance(entry, dict):
            raise rpc.invalid_params(f"{where}不是对象")
        text = entry.get("text")
        if not isinstance(text, str) or not text.strip():
            raise rpc.invalid_params(f"{where}没有指令")
        if len(text) > ext_commands.MAX_TEXT:
            raise rpc.invalid_params(f"{where}的指令太长（最多 {ext_commands.MAX_TEXT} 个字符）")
        if not isinstance(entry.get("hex"), bool):
            raise rpc.invalid_params(f"{where}的 hex 必须是 true 或 false")
        note = entry.get("note", "")
        if not isinstance(note, str):
            raise rpc.invalid_params(f"{where}的备注必须是文字")
        if len(note) > ext_commands.MAX_NOTE:
            raise rpc.invalid_params(f"{where}的备注太长（最多 {ext_commands.MAX_NOTE} 个字符）")
        items.append({"text": text.strip(), "hex": entry["hex"], "note": note.strip()})
    return items


def _file_size(path: str) -> int:
    """文件占了多少字节；不存在或者读不到算 0"""
    try:
        return os.path.getsize(path)
    except OSError:
        return 0


class _Ticker(threading.Thread):
    """每隔一段时间调用一次 emit。用来在连接期间定期把串口状态推给界面"""
    INTERVAL = 1.0

    def __init__(self, emit):
        super().__init__(daemon=True, name="serial-stats")
        self._emit = emit
        self._stop = threading.Event()

    def run(self):
        while not self._stop.wait(self.INTERVAL):
            self._emit()

    def stop(self):
        self._stop.set()


class _StartupPurge(threading.Thread):
    """启动一会儿之后，按保留天数清理一次过期的历史数据和报警。

    和旧界面一样延后执行（VACUUM 会重写整个库文件，不能拖慢启动），而且放在单独的线程里，
    不挡着界面这时候发来的调用。只在真的删了东西时才通知界面。
    """

    def __init__(self, delay: float, purge: Callable[[int], dict], emit: Callable[[dict], None]):
        super().__init__(daemon=True, name="startup-purge")
        self._delay = delay
        self._purge = purge
        self._emit = emit
        self._stop = threading.Event()

    def run(self):
        if self._stop.wait(self._delay):
            return  # 还没到时间后台就要退出了
        try:
            result = self._purge(retention_days())
            if result["samples"] or result["alarms"]:
                self._emit(result)
        except Exception:
            traceback.print_exc()  # 清理失败不影响后台运行

    def stop(self):
        self._stop.set()


class _PresenceWatcher(threading.Thread):
    """每隔一段时间按离线判定策略查一遍每台设备在不在在线（2026-12-29 用户定的；文件见 presence.py）。
    离线是"时间到了"才变的，没有事件可跟，只能定时查；查到变了才推 device.presence。
    """

    def __init__(self, interval: float, check: Callable[[], list]):
        super().__init__(daemon=True, name="presence")
        self._interval = interval
        self._check = check
        self._stop = threading.Event()

    def run(self):
        while not self._stop.wait(self._interval):
            self._safely()

    def _safely(self):
        try:
            self._check()
        except Exception:
            traceback.print_exc()  # 查状态失败不影响后台运行

    def stop(self):
        self._stop.set()


def retention_days() -> int:
    """策略里的历史数据保留天数（0 是永久保留）"""
    return int(store.policy.get("history_retention_days", DEFAULT_POLICY["history_retention_days"]))


def platform_name() -> str:
    """"Windows 10 (10.0.19045)" 这样的运行平台"""
    return f"{platform_module.system()} {platform_module.release()} ({platform_module.version()})"


def build_methods(server: rpc.RpcServer, purge_on_start: float | None = None,
                  flush_serial_log: bool = False, watch_presence: float | None = None) -> dict[str, Callable[[dict], Any]]:
    """把方法表和后台里的线程、串口事件接到 rpc 服务器上，返回"方法名 → 函数"的表。

    purge_on_start 给一个秒数，启动这么久之后自动清理一次过期的历史数据（后台进程入口用）；
    不给就不清理，测试里调用方法表时不会碰任何库。
    flush_serial_log 为 true（后台进程入口用）时，收尾把串口日志里攒着的行写成一个文件（自动保存开着时）；
    不给就不写，测试里调用方法表不会往数据目录里写东西。
    watch_presence 给一个秒数，就每隔这么久按离线判定策略查一遍每台设备在不在在线、变了推 device.presence
    （后台进程入口给 1 秒）；不给就只在通讯时记、不定时查。
    """
    # ===== 串口原始日志的记录器（2026-12-17 用户要的：像旧界面那样自动把串口线上收发的帧存到本地；见 serial_log.py）=====
    def log_saved(info: dict):
        """自动保存写完（或写不进去）一个文件：告诉界面，终端里加一行"已自动保存"的提示"""
        server.emit("serial_log.saved", info)

    root = paths.app_root()
    recorder = serial_log.SerialLog(os.path.join(root, "history"), os.path.join(root, "config", "serial_log.json"),
                                    on_saved=log_saved)

    # ===== 发送历史、自动发送（2026-12-18 用户提的：旧界面有、迁到新界面时漏了；见 send_history.py、serial_auto.py）=====
    # 和旧界面用同一个文件、同一种格式，换过来历史还在
    history = send_history.SendHistory(os.path.join(root, "config", "send_history.json"))

    # 正在自动发送的这一帧在发送栏里的样子（内容、格式、行结束符）：只是记着给界面看，发送用的是 hex
    auto_frame: dict | None = None

    def auto_view() -> dict:
        """自动发送的现状：开没开、间隔多少、正在发的那一帧"""
        return {**auto_sender.status(), "frame": dict(auto_frame) if auto_frame else None}

    def auto_state(reason: str = ""):
        """把自动发送的现状推给界面（打开、关掉、改间隔都是这一个事件）。reason 是停下的原因，用户关的是空串"""
        server.emit("serial.auto", {**auto_view(), "reason": reason})

    def auto_stopped(reason: str):
        """自动发送停了：终端里留一行原因，再把现状推给界面。提示行和 TX 走同一条事件流（log.line），
        界面收到的先后顺序才和串口上的对得上（事件是攒一批送过去的，同一批里界面自己写的行会排错）"""
        on_log("info", "INFO", f"自动发送已停止（{reason}）" if reason else "自动发送已停止")
        auto_state(reason)

    # 自动发出去的帧和手动发的一样对待：终端里一行 TX（走 log.line），也进串口日志文件
    auto_sender = serial_auto.AutoSender(
        send=serial_manager.send,
        on_sent=lambda data: on_log("tx", "TX", serial_log.spaced_hex(data.hex().upper())),
        on_stopped=auto_stopped,
    )

    def on_log(direction: str, label: str, content: str):
        server.emit("log.line", {"direction": direction, "label": label, "content": content})
        # 真实收发的帧（TX / RX）才进串口日志文件；超时、校验失败这些诊断信息不进（用户定的）
        if direction in ("tx", "rx") and label in ("TX", "RX"):
            recorder.record(direction, label, content)

    # ===== 在线 / 离线（2026-12-29 用户定的：离线判定策略原来只存不用；规矩见 presence.py）=====
    presence_log = presence.Presence()  # 每台设备最后一次有效通讯的时刻
    presence_lock = threading.Lock()
    presence_shown: dict[str, dict] = {}  # 上一次算出来的状态：变了才推给界面

    def _heard(device_id: str | None, values: dict | None = None) -> None:
        """这台设备刚回了一次有效的数据（采样的一轮、读 / 写寄存器、读 / 写参数、国网页读写）：记下时刻，不在在线的话立刻推它上线。
        values 给了就要求至少有一条读到了。记状态只是附带的事，出错不能把正事带倒"""
        try:
            if not device_id:
                return
            if values is not None and not any(isinstance(info, dict) and info.get("ok") for info in values.values()):
                return
            presence_log.seen(device_id)
            presence_check()
        except Exception:
            traceback.print_exc()

    def _presence_of(device_id: str, at: int | None = None) -> dict:
        snapshot = poller.snapshot()
        return presence_log.state(device_id, connected=serial_manager.is_connected,
                                  policy=getattr(store, "policy", {}) or {}, at=at,
                                  sampled_id=snapshot["device_id"] if snapshot["running"] else None)

    def presence_check() -> list[dict]:
        """按策略把每台设备算一遍，和上次推给界面的不一样（在线 / 离线变了、归不归策略管变了）才推 device.presence。
        后台进程每隔一秒调一次：没有新通讯时不会有事件，离线是"时间到了"才变的。返回这次变了的"""
        changed = []
        with presence_lock:
            alive = {device["id"] for device in store.devices}
            for device in list(store.devices):
                state = _presence_of(device["id"])
                shown = presence_shown.get(device["id"])
                if shown is None or shown["online"] != state["online"] or shown["judged"] != state["judged"]:
                    changed.append({"device_id": device["id"], **state})
                presence_shown[device["id"]] = state
            for gone in [device_id for device_id in presence_shown if device_id not in alive]:
                presence_shown.pop(gone, None)
        for item in changed:
            server.emit("device.presence", item)
        return changed

    # ===== 轮询线程 =====
    def on_tick(result: dict) -> None:
        _heard(result.get("device_id"), result.get("values"))
        server.emit("poll.tick", result)

    poller = Poller(
        on_tick=on_tick,
        on_log=on_log,
        on_stopped=lambda reason: server.emit("poll.stopped", {"reason": reason}),
    )

    # ===== 串口事件 → 推送给界面 =====
    def serial_state() -> dict:
        return {
            "connected": serial_manager.is_connected,
            "port": serial_manager.port,
            "stats": serial_manager.get_stats(),
            "auto_send": auto_view(),
        }

    def on_connection_changed(connected: bool):
        nonlocal ticker
        if not connected:
            auto_sender.stop("串口已断开")  # 定时装在后台，界面切走也在发；只有断开连接才停（用户定的）
            was_running = poller.is_running()
            poller.stop()  # 串口断开后轮询读不到真数据，停下来
            # 用户主动断开时轮询是被叫停的，它自己来不及发这个事件；界面靠这个事件知道采样停了
            if was_running:
                server.emit("poll.stopped", {"reason": "串口已断开"})
        store.connection_state = "connected" if connected else "disconnected"
        store.current_port = serial_manager.port
        server.emit("serial.state", serial_state())
        # 串口连上 / 断开，每台设备在不在在线跟着变：马上推一遍，不等定时查
        try:
            presence_check()
        except Exception:
            traceback.print_exc()
        # 连接期间每秒推一次状态：收发字节数、丢包率一直在变，却没有事件可跟。
        # 界面的串口状态只认这个事件（事件有先后顺序），不用再轮询
        if ticker:
            ticker.stop()
            ticker = None
        if connected:
            ticker = _Ticker(lambda: server.emit("serial.state", serial_state()))
            ticker.start()

    def on_data_received(data: bytes):
        server.emit("serial.data", {"hex": data.hex().upper()})
        # 设备主动推上来的字节也进串口日志（按"静默 50 毫秒"成帧，和界面终端一样）
        recorder.push_rx(data.hex().upper())

    ticker: _Ticker | None = None
    serial_manager.connection_changed.connect(on_connection_changed)
    serial_manager.data_received.connect(on_data_received)

    # ===== 应用 =====
    def app_ping(_params: dict) -> dict:
        return {"pong": True}

    def app_info(_params: dict) -> dict:
        """软件信息和后台进程的情况。started_at 是后台进程启动的时刻（Unix 时间戳，毫秒）"""
        return {"name": APP_NAME, "version": APP_VERSION, "root": paths.app_root(),
                "python": sys.version.split()[0], "pid": os.getpid(),
                "platform": platform_name(), "started_at": int(_STARTED_AT * 1000)}

    # ===== 串口 =====
    def serial_list_ports(_params: dict) -> dict:
        return {"ports": serial_manager.refresh_ports()}

    def serial_connect(params: dict) -> dict:
        """参数一律先验完再碰串口：不对就报参数错误，不悄悄换成默认值去连"""
        port = params.get("port")
        if not isinstance(port, str) or not port.strip():
            raise rpc.invalid_params("port 必须是非空的字符串")
        parity = params.get("parity", "N")
        if not isinstance(parity, str) or parity.upper() not in _PARITIES:
            raise rpc.invalid_params("parity 必须是 N / E / O / M / S 之一")
        stopbits = _float(params, "stopbits", 1)
        if stopbits not in (1, 1.5, 2):
            raise rpc.invalid_params("stopbits 必须是 1 / 1.5 / 2")
        ok = serial_manager.connect(
            port.strip(),
            baudrate=_int(params, "baudrate", 115200),
            bytesize=_int(params, "bytesize", 8),
            parity=parity.upper(),
            stopbits=stopbits,
        )
        return {"ok": ok, "error": "" if ok else serial_manager.last_error}

    def serial_disconnect(_params: dict) -> dict:
        serial_manager.disconnect()
        return {"ok": True}

    def serial_get_state(_params: dict) -> dict:
        return serial_state()

    def serial_send(params: dict) -> dict:
        """手动发送一帧（串口页的发送栏、"扩展指令"面板）。设备主动上报的数据走 serial.data 事件。
        带上 text / format / ending 就把这一条记进发送历史（发成功才记；用户定的：扩展指令里发出去的也记）"""
        if not serial_manager.is_connected:
            raise rpc.RpcError("串口未连接")
        data = _hex_to_bytes(params.get("hex"))
        entry = _history_entry(params)
        ok = serial_manager.send(data)
        if ok:
            # 发出去的这一帧进串口日志（界面终端里的那一行 TX 是界面自己记的）
            recorder.record("tx", "TX", serial_log.spaced_hex(data.hex().upper()))
            if entry:
                history.push(entry["text"], entry["fmt"], entry["ending"])
        return {"ok": ok}

    # ===== 自动发送（串口页发送栏里的开关；线程在 serial_auto.py）=====
    def serial_auto_start(params: dict) -> dict:
        """开始自动发送：这一帧先发一次，之后每隔 interval_ms 毫秒再发，直到关掉或者串口断开。
        带上 text / format / ending：记进发送历史（用户定的：自动发送的那一条也记），也随现状一起给界面看。
        返回现状（开没开、间隔、正在发的那一帧）"""
        nonlocal auto_frame
        if not serial_manager.is_connected:
            raise rpc.RpcError("串口未连接")
        interval_ms = _auto_interval(params)
        data = _hex_to_bytes(params.get("hex"))
        entry = _history_entry(params)
        auto_frame = entry
        # 先告诉界面"开了"再起线程：万一第一帧就发不出去，"停了"一定排在"开了"后面（线程还没起，间隔要在这里给出来）
        on_log("info", "INFO", f"自动发送已启动，间隔 {interval_ms} ms")
        server.emit("serial.auto", {**auto_view(), "on": True, "interval_ms": interval_ms, "reason": ""})
        auto_sender.start(data, interval_ms)
        if entry:
            history.push(entry["text"], entry["fmt"], entry["ending"])
        return auto_view()

    def serial_auto_stop(_params: dict) -> dict:
        """关掉自动发送。"停了"的事件由发送线程发（on_stopped），和发不出去、串口断开走同一条路"""
        auto_sender.stop()
        return auto_view()

    def serial_auto_set_interval(params: dict) -> dict:
        """改自动发送的间隔：开着就从现在起按新的算，没开只记下。改完的现状推给界面"""
        interval_ms = _auto_interval(params)
        auto_sender.set_interval(interval_ms)
        auto_state()
        return auto_view()

    # ===== 发送历史（串口页的"历史"面板；文件和格式见 send_history.py）=====
    def serial_send_history(_params: dict) -> dict:
        """发送历史的列表，最近的在最上"""
        return {"items": history.items()}

    def serial_send_history_remove(params: dict) -> dict:
        """删掉一条（按内容）"""
        return {"items": history.remove(_text(params, "text"))}

    def serial_send_history_clear(_params: dict) -> dict:
        """全删"""
        return {"items": history.clear()}

    # ===== 扩展指令（串口页的面板；文件和格式见 ext_commands.py。2026-12-18 从界面的本机存储挪到数据目录）=====
    ext_list = ext_commands.ExtCommands(os.path.join(root, "config", "ext_commands.json"))

    def serial_ext_commands(_params: dict) -> dict:
        """扩展指令的列表，面板里的次序。文件还没有就是空的"""
        return {"items": ext_list.items()}

    def serial_ext_commands_set(params: dict) -> dict:
        """整个列表换掉：写进文件才返回；写不进报错，界面手里的不动"""
        items = _ext_items(params)
        try:
            return {"items": ext_list.replace(items)}
        except OSError as error:
            raise rpc.RpcError(f"扩展指令没保存上：文件写不进去（{error.strerror or error}）") from None

    # ===== 串口日志（串口页的"日志保存"面板；文件、档位、自动保存见 serial_log.py）=====
    def serial_log_get(_params: dict) -> dict:
        """串口日志的设置和现状"""
        return recorder.status()

    def serial_log_set_settings(params: dict) -> dict:
        """改"要不要自动保存"和"多少存一次"（至少给一个），存进 config/serial_log.json。返回改完之后的现状"""
        auto = params.get("auto_save")
        if auto is not None and not isinstance(auto, bool):
            raise rpc.invalid_params("auto_save 必须是 true、false 或者不给")
        mb = params.get("max_mb")
        if mb is not None and (isinstance(mb, bool) or not isinstance(mb, int) or mb not in serial_log.MB_CHOICES):
            raise rpc.invalid_params("max_mb 必须是 " + " / ".join(str(v) for v in serial_log.MB_CHOICES) + " 之一")
        if auto is None and mb is None:
            raise rpc.invalid_params("auto_save 和 max_mb 至少给一个")
        return recorder.update_settings(auto, mb)

    def serial_log_set_display(params: dict) -> dict:
        """界面把终端的 ASCII / HEX 开关告诉我（2026-12-23 用户定的：日志文件跟着这个开关走，见 serial_log.py）。返回现状"""
        display = params.get("display")
        if not isinstance(display, str) or display not in serial_log.DISPLAY_MODES:
            raise rpc.invalid_params("display 必须是 ascii 或 hex")
        return recorder.set_display(display)

    def serial_log_save_now(_params: dict) -> dict:
        """立即保存：攒着的行写成一个文件（写完清空，所以每一行只进一个文件）。没有可存的报错"""
        info = recorder.save_now()
        if info is None:
            raise rpc.RpcError("还没有可保存的串口数据")
        if not info["ok"]:
            raise rpc.RpcError(info["error"])
        return info

    # ===== 状态策略 =====
    def policy_get(_params: dict) -> dict:
        """离线判定策略（离线阈值等）和默认值"""
        return {"policy": dict(store.policy), "defaults": dict(DEFAULT_POLICY)}

    def policy_update(params: dict) -> dict:
        """保存离线判定策略。只改这四项，策略里的其它项（如历史数据保留天数）不动"""
        enable = params.get("enable")
        if not isinstance(enable, bool):
            raise rpc.invalid_params("enable 必须是 true 或 false")
        timeout = _int(params, "timeout", 0)
        if timeout <= 0:
            raise rpc.RpcError("超时时间必须是大于 0 的整数")
        unit = params.get("unit")
        if unit not in _POLICY_UNITS:
            raise rpc.invalid_params("unit 必须是 " + " / ".join(_POLICY_UNITS) + " 之一")
        scope = params.get("scope")
        if scope not in _POLICY_SCOPES:
            raise rpc.invalid_params("scope 必须是 " + " / ".join(_POLICY_SCOPES) + " 之一")
        store.update_policy(enable=enable, timeout=timeout, unit=unit, scope=scope)
        return {"policy": dict(store.policy)}

    def policy_set_retention(params: dict) -> dict:
        """只改历史数据保留天数（系统设置页），策略里的其它项不动"""
        days = _retention_days(params)
        store.policy["history_retention_days"] = days
        store.save_policy()
        return {"policy": dict(store.policy)}

    # ===== 报警（设备总览页要显示未确认的条数；报警记录页用下面的方法） =====
    def alarms_unack_count(_params: dict) -> dict:
        """还没确认的报警条数：只算现在还有的设备的（设备删了以后它的报警留在库里，但不再往总览和侧栏的数字里算；2026-12-03 用户决定）"""
        return {"count": store.unack_count(existing_only=True)}

    def alarms_list(params: dict) -> dict:
        """报警记录，最新的在前。可以按设备、级别、是否未确认、时间范围过滤"""
        device_id = _text(params, "device_id") or None
        level = _text(params, "level") or None
        unacknowledged = params.get("unacknowledged")
        if unacknowledged is not None and not isinstance(unacknowledged, bool):
            raise rpc.invalid_params("unacknowledged 必须是 true 或 false")
        rows = history_db.query_alarms(
            device_id=device_id, level=level, unacknowledged=unacknowledged,
            start_time=_text(params, "start_time") or None, end_time=_text(params, "end_time") or None,
        )
        # 报警里记的是设备 id；界面要显示设备名，设备已经删了的就还显示 id
        names = {d["id"]: d["name"] for d in store.devices}
        for row in rows:
            row["device_name"] = names.get(row["device_id"], row["device_id"])
        return {"alarms": rows, "unack_count": store.unack_count()}

    def alarms_acknowledge(params: dict) -> dict:
        """确认报警（不可逆）。已经确认过的再确认一次不算数"""
        updated = store.acknowledge(_id_list(params), _text(params, "user") or "工程师")
        return {"updated": updated, "unack_count": store.unack_count()}

    def alarms_delete(params: dict) -> dict:
        ids = _id_list(params)
        deleted = sum(1 for alarm_id in ids if store.delete_alarm(alarm_id))
        return {"deleted": deleted, "unack_count": store.unack_count()}

    # ===== 设备 =====
    def _device_fields(params: dict) -> tuple[str, int, str, str, str, str]:
        """新增、修改设备共用的字段：名称必填，从站地址 1～247。
        型号是寄存器管理系统里的产品（id 和名字），没选是空串（2026-12-22 加的：设备寄存器页按型号带出寄存器清单）"""
        name = _text(params, "name")
        if not name:
            raise rpc.RpcError("设备名称不能为空")
        slave_id = _int(params, "slave_id", 0)
        if not (1 <= slave_id <= 247):
            raise rpc.RpcError("从站地址应在 1 到 247 之间")
        return (name, slave_id, _text(params, "desc"), _text(params, "location"),
                _text(params, "model_id"), _text(params, "model_name"))

    def device_list(_params: dict) -> dict:
        # 每台带着在不在在线、最后一次通讯是什么时候（2026-12-29 用户定的：按离线判定策略算，见 presence.py）
        return {"devices": [dict(d, param_count=store.param_count(d["id"]), **_presence_of(d["id"])) for d in store.devices]}

    def device_get_current(_params: dict) -> dict:
        return {"device_id": store.current_device_id}

    def device_set_current(params: dict) -> dict:
        """切换当前设备（监控、参数配置等页面共用的那个全局选择）"""
        device_id = params.get("device_id") or ""
        if device_id and not store.get_device(device_id):
            raise rpc.RpcError("设备不存在")
        store.current_device_id = device_id or (store.devices[0]["id"] if store.devices else "")
        return {"device_id": store.current_device_id}

    def device_add(params: dict) -> dict:
        name, slave_id, desc, location, model_id, model_name = _device_fields(params)
        device_id = store.add_device(name, slave_id, desc, location, model_id, model_name)
        return {"device": dict(store.get_device(device_id), param_count=0)}

    def device_update(params: dict) -> dict:
        device_id = _required_id(params)
        name, slave_id, desc, location, model_id, model_name = _device_fields(params)
        store.update_device(device_id, name, slave_id, desc, location, model_id, model_name)
        return {"device": dict(store.get_device(device_id), param_count=store.param_count(device_id))}

    def device_set_model(params: dict) -> dict:
        """只改设备的型号（设备寄存器页里给还没选型号的设备补选时用，2026-12-22 加的）"""
        device_id = _required_id(params)
        store.set_model(device_id, _text(params, "model_id"), _text(params, "model_name"))
        return {"device": dict(store.get_device(device_id), param_count=store.param_count(device_id))}

    def device_delete(params: dict) -> dict:
        """删除设备，连同它的参数定义。历史采样和报警记录留在库里"""
        value = params.get("ids")
        if not isinstance(value, list) or not value or any(not isinstance(i, str) for i in value):
            raise rpc.invalid_params("ids 必须是非空的字符串列表")
        missing = [device_id for device_id in value if not store.get_device(device_id)]
        if missing:
            raise rpc.RpcError("设备不存在，可能已经被删除")
        for device_id in value:
            store.delete_device(device_id)
            layout.reset(device_id)  # 它在设备读写页排过的排列一起删掉
            baud_in_use.pop(device_id, None)
            presence_log.forget(device_id)  # 它最后一次通讯的记录一起删
        # 被删的设备可能和别的设备关联着参数：组里只剩一台时，剩下那一份的关联自动去掉
        if store.prune_links():
            store.save_params()
        # 正在轮询的设备被删了：停下来，下一轮就找不到它的参数了
        if poller.snapshot()["device_id"] in value:
            poller.stop()
        return {"deleted": len(value), "device_id": store.current_device_id}

    def device_move(params: dict) -> dict:
        """把一台设备上移或下移一位（2026-12-16 加的，和参数的上移下移一样）。
        设备的次序是各页设备下拉框、总览设备列表共用的那一份"""
        device_id = _required_id(params)
        direction = params.get("direction")
        if direction not in ("up", "down"):
            raise rpc.invalid_params("direction 必须是 up 或 down")
        position = next(i for i, d in enumerate(store.devices) if d["id"] == device_id)
        target = position - 1 if direction == "up" else position + 1
        if not (0 <= target < len(store.devices)):
            return {"moved": False}
        store.devices[position], store.devices[target] = store.devices[target], store.devices[position]
        store.save_devices()
        return {"moved": True}

    # ===== 参数 =====
    def param_list(params: dict) -> dict:
        """某设备的参数表；category 给 "采样参数" / "配置参数" 就只返回那一类"""
        device_id = params.get("device_id") or None
        category = params.get("category")
        if category == "采样参数":
            items = store.sample_params(device_id)
        elif category in (None, "", "all"):
            items = list(store._cur_params(device_id))
        else:
            items = [p for p in store._cur_params(device_id) if p.get("category") == category]
        # 每条带上 link_devices：还和哪些设备关联着（同一条定义在别的哪些设备上也有）；没关联的是空列表
        names = {d["id"]: d["name"] for d in store.devices}
        owner = device_id or store.current_device_id

        def decorated(p: dict) -> dict:
            item = dict(p)
            item.setdefault("status", "否")  # 旧版本存下来的参数没有"状态展示"这个字段
            item.setdefault("button", "否")  # "按钮展示""关联到设备读写"也一样（2026-12-22 加的字段）
            item.setdefault("devrw", "否")
            item["link_devices"] = [names.get(d, d) for d, _ in store.linked_members(p["link"], exclude=owner)] if p.get("link") else []
            return item

        return {"params": [decorated(p) for p in items]}

    def param_write(args: dict) -> dict:
        """写一个字节串参数（功能码 16 写多寄存器）。只有 bytes 类型、权限不是只读的参数能写（2026-12-21 用户定的）"""
        device_id = args.get("device_id") or store.current_device_id
        name = _text(args, "name")
        value = _text(args, "value")
        param = next((p for p in store._cur_params(device_id) if p.get("name") == name), None)
        if param is None:
            raise rpc.invalid_params("没有这个参数")
        if param.get("type") != "bytes":
            raise rpc.invalid_params("只有字节串（bytes）参数支持从参数页写入")
        if param.get("access") == "只读":
            raise rpc.invalid_params("只读参数不能写入")
        _, slave = _gw_target({"device_id": device_id})
        if not serial_manager.is_connected:
            raise rpc.RpcError("串口未连接")

        def do(transact):
            protocol = ModbusProtocol(slave_id=slave, connection_state="connected")
            protocol.set_serial_transport(serial_manager)
            return protocol.write_param(param, value)

        return _gw(do, device_id)

    def _clean_param(data: dict) -> dict:
        """把界面交上来的参数定义整理成存进 params.json 的样子：字段齐全，数字是数字"""
        if data.get("category") not in _PARAM_CATEGORIES:
            raise rpc.invalid_params("参数分类必须是 " + " / ".join(_PARAM_CATEGORIES) + " 之一")
        curve = data.get("curve") or "否"  # 没给（空值）按"否"存，和参数表的默认值一致
        if curve not in _PARAM_CURVES:
            raise rpc.invalid_params("曲线展示必须是 是 / 否")
        status = data.get("status") or "否"  # "状态展示"（2026-12-15 加的）：选"是"的参数在实时监控页按读数 0 / 1 画灯；没给按"否"存
        if status not in _PARAM_CURVES:
            raise rpc.invalid_params("状态展示必须是 是 / 否")
        # "按钮展示""关联到设备读写"（2026-12-22 加的）：设备读写页上画成开关的、出现在设备读写页上的；没给按"否"存。
        # 两者搭不搭（当开关的要能写、要关联到设备读写）在 store.validate_param 里查，错误标在表单上
        button = data.get("button") or "否"
        if button not in _PARAM_CURVES:
            raise rpc.invalid_params("按钮展示必须是 是 / 否")
        linked = data.get("devrw") or "否"
        if linked not in _PARAM_CURVES:
            raise rpc.invalid_params("关联到设备读写必须是 是 / 否")
        cleaned = {
            "name": _text(data, "name"),
            "display": _text(data, "display"),
            "address": _text(data, "address"),
            "category": data["category"],
            "type": data.get("type"),
            "access": data.get("access"),
            "curve": curve,
            "status": status,
            "button": button,
            "devrw": linked,
            # 没填单位的存成 "-"（2026-12-20 用户提的：不强制填）——各处照常显示单位，旧的 PySide6 界面也认得
            "unit": _text(data, "unit") or "-",
            "decimals": int(data.get("decimals") or 0),
            "min": _number_or_text(data.get("min")),
            "max": _number_or_text(data.get("max")),
            "desc": _text(data, "desc"),
        }
        if cleaned["type"] == "bytes":
            # 字节串参数的长度（字节数）：没给默认 6（meterID 的实际长度），参数配置里随时可改（2026-12-21 用户定的）。
            # 这一段原来写在 return 的后面，走不到：从参数表单存的、从寄存器管理系统导入的字节串参数长度都丢了、回落成 6
            # （2026-12-22 改的）
            try:
                cleaned["len"] = max(1, min(246, int(data.get("len") or 6)))
            except (TypeError, ValueError):
                cleaned["len"] = 6
        if cleaned["type"] in WIDE_TYPES and data.get("word_order") == "low":
            # 字序（2026-12-25 用户提的）：占两个寄存器的参数，两个寄存器里是高字在前（Modbus 常见的写法）还是低字在前
            # （有的设备这样存）。只有选了"低字在前"才存这个键——没存的（老的参数也是）都按高字在前；
            # 别的值在 store.validate_param 里拦下，错误标在表单上
            cleaned["word_order"] = "low"
        return cleaned

    def _linked_conflicts(data: dict, siblings: list) -> dict | None:
        """改一条关联着的参数之前，在关联着的每台设备上查名字和地址（把它们自己那一份排除在外）。
        siblings 是 store.linked_members 的结果。有一台冲突就返回 {"devices": [设备名…], "errors": {字段: "在「设备名」上：原因"}}"""
        names = {d["id"]: d["name"] for d in store.devices}
        errors: dict[str, str] = {}
        devices: list[str] = []
        for device_id, position in siblings:
            checked = store.validate_param(data, device_id=device_id,
                                           exclude_name=store.params[device_id][position]["name"])
            if checked["ok"]:
                continue
            devices.append(names.get(device_id, device_id))
            for field, reason in checked["errors"].items():
                errors.setdefault(field, f"在「{names.get(device_id, device_id)}」上：{reason}")
        return {"devices": devices, "errors": errors} if errors else None

    def param_save(params: dict) -> dict:
        """新增或修改一条参数定义。给了 original_name 就是修改那一条（可以顺便改名）。
        校验不过不抛异常，返回 ok: False 和每个字段的原因，界面好标在表单上。
        改的是一条关联着的参数时，关联着的别的设备上那一份一起改（返回 linked_devices 是哪几台）"""
        device_id = _required_id(params)
        data = params.get("param")
        if not isinstance(data, dict):
            raise rpc.invalid_params("param 必须是一个对象")
        original = _text(params, "original_name") or None
        current = store._cur_params(device_id)
        index = None
        if original:
            index = next((i for i, p in enumerate(current) if p["name"] == original), None)
            if index is None:
                raise rpc.RpcError("要修改的参数不存在，可能已经被删除")
        checked = store.validate_param(data, device_id=device_id, exclude_name=original)
        if not checked["ok"]:
            return {"ok": False, "errors": checked["errors"]}
        cleaned = _clean_param(data)
        # 这一条关联着别的设备（同一条定义）：改它，那些设备上的那一份一起改。先在每一台上查名字和地址，
        # 有一台冲突就整次不保存（照寄存器管理系统改寄存器的做法）
        link = current[index].get("link") if index is not None else None
        siblings = store.linked_members(link, exclude=device_id) if link else []
        conflicts = _linked_conflicts(data, siblings)
        if conflicts:
            return {"ok": False, "errors": conflicts["errors"], "conflict_devices": conflicts["devices"]}
        names = {d["id"]: d["name"] for d in store.devices}
        for other_id, position in siblings:
            store.params[other_id][position] = dict(cleaned, link=link)
        if link:
            cleaned["link"] = link
        if index is None:
            current.append(cleaned)
        else:
            current[index] = cleaned
        store.save_params()
        result = {"ok": True, "param": cleaned}
        if siblings:
            result["linked_devices"] = [names.get(d, d) for d, _ in siblings]
        return result

    def param_delete(params: dict) -> dict:
        device_id = _required_id(params)
        names = params.get("names")
        if not isinstance(names, list) or not names or any(not isinstance(n, str) for n in names):
            raise rpc.invalid_params("names 必须是非空的字符串列表")
        current = store._cur_params(device_id)
        kept = [p for p in current if p["name"] not in names]
        removed = len(current) - len(kept)
        if removed:
            # 删的只是这台设备上的那一份，关联着的别的设备不动；组里只剩一台时，剩下那一份的关联自动去掉
            gone_links = [p["link"] for p in current if p["name"] in names and p.get("link")]
            current[:] = kept
            store.prune_links(gone_links)
            store.save_params()
        return {"removed": removed}

    def param_move(params: dict) -> dict:
        """把一条参数上移或下移一位。给了 category 就是在筛选后的列表里移：和相邻的同类参数换位置"""
        device_id = _required_id(params)
        name = _text(params, "name")
        direction = params.get("direction")
        if direction not in ("up", "down"):
            raise rpc.invalid_params("direction 必须是 up 或 down")
        category = _text(params, "category")
        current = store._cur_params(device_id)
        visible = [p for p in current if not category or category == "all" or p.get("category") == category]
        position = next((i for i, p in enumerate(visible) if p["name"] == name), None)
        if position is None:
            raise rpc.RpcError("要移动的参数不存在，可能已经被删除")
        target = position - 1 if direction == "up" else position + 1
        if not (0 <= target < len(visible)):
            return {"moved": False}
        # 参数定义是字典，相等的字典分不出谁是谁，所以按"是不是同一个对象"找它在完整列表里的位置
        first = next(i for i, p in enumerate(current) if p is visible[position])
        second = next(i for i, p in enumerate(current) if p is visible[target])
        current[first], current[second] = current[second], current[first]
        store.save_params()
        return {"moved": True}

    def param_candidates(params: dict) -> dict:
        """可以关联到某台设备的参数：别的设备上的每一条定义（关联着的几份算一条），按设备表的顺序。
        每条带着它已经在哪些设备上（devices），以及能不能加到这台设备上——名字或地址在这台设备上已被占用的不能加
        （conflict：{field, text}）；已经在这台设备上的定义不列"""
        device_id = _required_id(params)
        mine = store._cur_params(device_id)
        by_name = {p["name"] for p in mine}
        by_address = {}
        for p in mine:
            value = _address_value(p.get("address"))
            if value is not None:
                by_address.setdefault(value, p)
        names = {d["id"]: d["name"] for d in store.devices}
        candidates, seen = [], set()
        for device in store.devices:
            other_id = device["id"]
            if other_id == device_id:
                continue
            for p in store.params.get(other_id, []):
                link = p.get("link")
                key = ("link", link) if link else ("own", other_id, p["name"])
                if key in seen:
                    continue
                seen.add(key)
                members = [d for d, _ in store.linked_members(link)] if link else [other_id]
                if device_id in members:
                    continue  # 这条定义已经在这台设备上了
                conflict = None
                value = _address_value(p.get("address"))
                if p["name"] in by_name:
                    conflict = {"field": "name", "text": f"名字已被本设备的 {p['name']} 占用"}
                elif value is not None and value in by_address:
                    conflict = {"field": "address",
                                "text": f"和 {by_address[value]['name']}（{by_address[value]['address']}）地址重叠"}
                candidates.append({"param": dict(p), "devices": [{"id": d, "name": names.get(d, d)} for d in members],
                                   "conflict": conflict})
        return {"candidates": candidates}

    def param_link(params: dict) -> dict:
        """把别的设备上的参数关联到这台设备，一次可以多条。关联后是同一条定义：以后在任何一台设备上改了它，
        关联着的设备一起变。要么全加、要么全不加——选中的有一条在这台设备上名字或地址被占用，就一条都不加，
        并说清是哪一条（照寄存器管理系统"添加寄存器"的做法）。
        items：[{device_id, name}]，每项指明"哪台设备上的哪个参数"；同一条定义选了两次算一次；已经在这台设备上的跳过"""
        device_id = _required_id(params)
        items = params.get("items")
        if not isinstance(items, list) or not items or any(not isinstance(i, dict) for i in items):
            raise rpc.invalid_params("items 必须是非空的列表，每项是 {device_id, name}")
        names = {d["id"]: d["name"] for d in store.devices}
        picked, skipped, seen = [], [], set()
        for item in items:
            source_id, name = _text(item, "device_id"), _text(item, "name")
            position = next((i for i, p in enumerate(store.params.get(source_id, [])) if p["name"] == name), None)
            if position is None:
                raise rpc.RpcError(f"要关联的参数不存在：{names.get(source_id, source_id)} 的 {name}，可能已经被删除")
            source = store.params[source_id][position]
            link = source.get("link")
            key = ("link", link) if link else ("own", source_id, name)
            if key in seen:
                continue
            seen.add(key)
            members = [d for d, _ in store.linked_members(link)] if link else [source_id]
            if device_id in members:
                skipped.append(name)
            else:
                picked.append((source, names.get(source_id, source_id)))
        # 冲突：先和这台设备上已有的比，再和选中的几条之间比。这里只查不改，查完了才动参数表
        mine = store._cur_params(device_id)
        taken_names = {p["name"]: "" for p in mine}  # 名字 → 占着它的那条是不是选中的（是就写它来自哪台设备）
        taken_addresses = {}  # 地址 → (占着它的参数名, 同上)
        for p in mine:
            value = _address_value(p.get("address"))
            if value is not None:
                taken_addresses.setdefault(value, (p["name"], ""))
        problems = []
        for source, source_name in picked:
            label = f"{source['name']}（{source_name}）"
            address = _address_value(source.get("address"))
            if source["name"] in taken_names:
                where = "这台设备上已有" if not taken_names[source["name"]] else "选中的另一条（来自" + taken_names[source["name"]] + "）"
                problems.append(f"{label}：名字和{where}的参数相同")
            elif address is not None and address in taken_addresses:
                holder, holder_from = taken_addresses[address]
                where = "这台设备上已有" if not holder_from else "选中的另一条（来自" + holder_from + "）"
                problems.append(f"{label}：地址和{where}的 {holder} 相同")
            else:
                taken_names[source["name"]] = source_name
                if address is not None:
                    taken_addresses[address] = (source["name"], source_name)
        if problems:
            return {"ok": False, "problems": problems}
        added = []
        for source, _ in picked:
            link = source.get("link")
            if not link:
                # 源参数原来是自己一条：给它和新的这一份同一个关联组号
                link = store.next_link()
                source["link"] = link
            mine.append(dict(source, link=link))
            added.append(mine[-1])
        store.save_params()
        return {"ok": True, "added": added, "skipped": skipped}

    def param_unlink(params: dict) -> dict:
        """解除一条参数的关联：这台设备上的那一份改成独立的一份，别的设备不动。
        组里只剩一台时，剩下那一份的关联也一起去掉（它已经没有关联的对象了）"""
        device_id = _required_id(params)
        name = _text(params, "name")
        target = next((p for p in store._cur_params(device_id) if p["name"] == name), None)
        if target is None:
            raise rpc.RpcError("要解除关联的参数不存在，可能已经被删除")
        if target.get("link"):
            store.prune_links([target.pop("link")])
            store.save_params()
        return {"ok": True, "param": dict(target)}

    # ===== 历史数据 =====
    def _time_range(params: dict, required: bool) -> tuple[str | None, str | None]:
        """取起止时间（YYYY-MM-DD HH:MM:SS，本地时间）。required 为真时两个都必须给。

        结束时间只写到秒时算到那一秒的最后一毫秒（含）：库里的时刻带着毫秒，不补的话这一秒里带毫秒的记录会漏在范围外
        """
        start = _text(params, "start_time")
        end = _text(params, "end_time")
        for value in (start, end):
            if value and not re.match(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}", value):
                raise rpc.invalid_params("时间的格式应是 YYYY-MM-DD HH:MM:SS")
        if required and not (start and end):
            raise rpc.invalid_params("start_time 和 end_time 都要给")
        if start and end and start >= end:
            raise rpc.RpcError("开始时间必须早于结束时间")
        # 先比先后、再补毫秒：补了之后"开始和结束是同一秒"也比不出相等
        if end and re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}", end):
            end += ".999"
        return start or None, end or None

    def history_devices(_params: dict) -> dict:
        """能查历史数据的设备：现存设备在前，已经删了但库里还有数据的在后"""
        items = [{"id": d["id"], "name": d.get("name") or d["id"], "deleted": False} for d in store.devices]
        known = {item["id"] for item in items}
        items += [{"id": did, "name": f"{did}（已删除）", "deleted": True}
                  for did in history_db.get_devices() if did not in known]
        return {"devices": items}

    def _history_items(device_id: str) -> list[dict]:
        """某设备能画的采样参数：现存设备取参数定义；设备删了之后定义也没了，用库里存过的参数名"""
        if store.get_device(device_id):
            return [{"name": p["name"], "display": p.get("display") or p["name"], "unit": p.get("unit") or ""}
                    for p in store.sample_params(device_id)]
        return [{"name": name, "display": name, "unit": ""} for name in history_db.get_param_names(device_id)]

    def history_params(params: dict) -> dict:
        device_id = _text(params, "device_id")
        if not device_id:
            raise rpc.invalid_params("device_id 不能为空")
        return {"params": _history_items(device_id)}

    def _history_target(params: dict) -> tuple[str, list[str], str, str]:
        """查询和导出共用的参数：设备、采样点位、起止时间（两个都要给）"""
        device_id = _text(params, "device_id")
        names = params.get("param_names")
        if not device_id:
            raise rpc.invalid_params("device_id 不能为空")
        if not isinstance(names, list) or not names or any(not isinstance(n, str) for n in names):
            raise rpc.invalid_params("param_names 必须是非空的字符串列表")
        start, end = _time_range(params, required=True)
        return device_id, names, start, end

    def history_query(params: dict) -> dict:
        """给历史页的曲线取数据（任务 tag 是 "history.query"）：每个参数两条并列的数组 times（毫秒）和 values，
        点数不超过上限（见 history_db.query_series）。一条采样一个对象全给的话，长期运行的机器上"近7天"有两千多万条、
        2 GB，2026-12-22 把上位机撑死过。要扫过全段的采样，放到工作线程里做"""
        device_id, names, start, end = _history_target(params)

        def run() -> dict:
            return history_db.query_series(device_id, names, start, end)

        return {"job_id": server.start_job(run, tag="history.query")}

    def history_export_csv(params: dict) -> dict:
        """把一段时间里的采样导出成 CSV（任务 tag 是 "history.export"）：path 是界面用"另存为"选好的文件，
        后台边读库边写、不把整段数据放进内存（见 history_export.py）。列照 param_names 的顺序，
        这段时间里一条数据都没有的参数不出列。任务的结果是 {"rows", "times", "params"}"""
        device_id, names, start, end = _history_target(params)
        path = _text(params, "path")
        if not path:
            raise rpc.invalid_params("path 不能为空")
        device = store.get_device(device_id)
        device_name = (device.get("name") or device_id) if device else f"{device_id}（已删除）"
        labels = {item["name"]: f"{item['display']}({item['unit']})" if item["unit"] else item["display"]
                  for item in _history_items(device_id)}
        columns = [(name, labels.get(name, name)) for name in names]

        def run() -> dict:
            try:
                return history_export.write_csv(path, device_id, device_name, columns, start, end)
            except OSError as e:
                raise rpc.RpcError(f"CSV 写不进去：{e.strerror or e}（{path}）") from e

        return {"job_id": server.start_job(run, tag="history.export")}

    def history_count(params: dict) -> dict:
        """删除前预览：某设备（在某段时间内）有多少条采样、报警，其中未确认的报警几条"""
        device_id = _text(params, "device_id")
        if not device_id:
            raise rpc.invalid_params("device_id 不能为空")
        start, end = _time_range(params, required=False)
        return history_db.count_device_data(device_id, start, end)

    def history_delete(params: dict) -> dict:
        """删除某设备（在某段时间内）的采样和报警，同一个事务。删完重新读一遍报警，界面上的未确认数才对"""
        device_id = _text(params, "device_id")
        if not device_id:
            raise rpc.invalid_params("device_id 不能为空")
        start, end = _time_range(params, required=False)
        result = history_db.delete_device_data(device_id, start, end)
        store.reload_alarms()
        return dict(result, unack_count=store.unack_count())

    def history_summary(_params: dict) -> dict:
        """历史库的概况（系统设置页显示当前数据量）"""
        return dict(history_db.summary(), db_bytes=_file_size(history_db.DB_PATH))

    def history_count_range(params: dict) -> dict:
        """系统设置页"按时间段清理"的预览：这段时间内所有设备有多少条采样、报警，其中未确认的报警几条"""
        start, end = _time_range(params, required=True)
        return history_db.count_range_data(start, end)

    def history_delete_range(params: dict) -> dict:
        """删除这段时间内所有设备的采样和报警，同一个事务。不可恢复。删完重新读一遍报警，界面上的未确认数才对"""
        start, end = _time_range(params, required=True)
        result = history_db.delete_range_data(start, end)
        store.reload_alarms()
        return dict(result, unack_count=store.unack_count())

    def history_expired_count(params: dict) -> dict:
        """按保留天数算，已经过期的采样、报警各有多少条（清理之前先看一眼）"""
        return history_db.expired_counts(_retention_days(params))

    def purge_expired(days: int) -> dict:
        """删掉过期的采样和报警（启动时自动做一次；系统设置页的"立即清理"也是它）。
        删完重新读一遍报警，界面上的未确认数才对"""
        result = {"days": days, "samples": history_db.purge_expired(days),
                  "alarms": history_db.purge_expired_alarms(days)}
        if result["alarms"]:
            store.reload_alarms()
        return result

    def history_purge_expired(params: dict) -> dict:
        """立即清理过期的采样和报警。不可恢复"""
        return dict(purge_expired(_retention_days(params)), unack_count=store.unack_count(),
                    summary=history_summary({}))

    def _retention_days(params: dict) -> int:
        days = params.get("days")
        if isinstance(days, bool) or not isinstance(days, int):
            raise rpc.invalid_params("days 必须是整数")
        if not (0 <= days <= _MAX_RETENTION_DAYS):
            raise rpc.RpcError(f"保留天数应在 0 到 {_MAX_RETENTION_DAYS} 之间")
        return days

    # ===== 国网配置 =====
    def _gw_target(params: dict) -> tuple[str, int]:
        """国网配置的操作对象：要读写的设备（默认是当前设备）和它现在的从机地址"""
        device_id = _text(params, "device_id") or store.current_device_id
        device = store.get_device(device_id) if device_id else None
        if not device:
            raise rpc.RpcError("设备不存在，可能已经被删除")
        return device_id, int(device.get("slave_id", 1))

    def _gw_transact(request: bytes) -> bytes | None:
        """国网的一帧收发。发出去的请求、收回来的回包各记一行，进串口页的终端和串口日志文件，和 Modbus 协议层一个格式
        （2026-12-29 用户提的：以前直接用 serial_manager.transact，这一路的帧只放在返回结果的报文流水里，
        终端和文件里都没有）"""
        on_log("tx", "TX", gw.hex_of(request))
        response = serial_manager.transact(request)
        if not response:
            on_log("rx", "TIMEOUT", f"等待 {CONFIG['timeout_ms']}ms 无响应")  # 诊断信息：只进终端，不进文件
        else:
            on_log("rx", "RX", gw.hex_of(response))
        return response

    def _gw(run, device_id: str | None = None) -> dict:
        """和设备收发一次：没连接、设备没应答、要写的值不合法，各自变成界面上能显示的结果。
        device_id 给了（国网页的读写都知道是哪台设备）：设备应了就记一次有效通讯（在线 / 离线按它判）"""
        if not serial_manager.is_connected:
            raise rpc.RpcError("串口未连接")
        try:
            result = run(_gw_transact)
        except gw.GwError as e:
            return {"ok": False, "reason": e.reason, "lines": e.lines}
        except ValueError as e:
            raise rpc.invalid_params(str(e)) from None
        if result.get("ok"):
            _heard(device_id)
        return result

    def _gw_int(params: dict, key: str) -> int:
        value = params.get(key)
        if isinstance(value, bool) or not isinstance(value, int):
            raise rpc.invalid_params(f"{key} 必须是整数")
        return value

    def gw_read_comm(params: dict) -> dict:
        device_id, slave = _gw_target(params)
        result = _gw(lambda transact: gw.read_comm(transact, slave), device_id)
        # 读回来的通信地址就是设备现在的地址：记到设备列表里，以后发帧都用它
        if result["ok"]:
            store.set_slave_id(result["addr"], device_id)
            baud_in_use[device_id] = result["baud_code"]  # 它现在的波特率代码：删自定义项之前要看
        return result

    def gw_write_comm(params: dict) -> dict:
        device_id, slave = _gw_target(params)
        when = params.get("datetime")
        if not isinstance(when, list) or any(isinstance(part, bool) or not isinstance(part, int) for part in when):
            raise rpc.invalid_params("datetime 必须是整数列表（年、月、日、时、分、秒）")
        addr, baud_code, parity_code = (_gw_int(params, key) for key in ("addr", "baud_code", "parity_code"))
        result = _gw(lambda transact: gw.write_comm(transact, slave, addr, baud_code, parity_code, when,
                                                    serial_manager.set_baudrate, baud_rates=baud_table.rates()), device_id)
        # 改址成功后设备只认新地址
        if result["ok"]:
            if addr != slave:
                store.set_slave_id(addr, device_id)
            baud_in_use[device_id] = baud_code
        return result

    # 自定义波特率（2026-12-22 用户提的："表计通信标识的波特率新增 4（波特率 115200）作为用户扩展"；文件见 gw_baud.py）
    baud_table = gw_baud.BaudTable(os.path.join(root, "config", "gw_baud.json"))
    baud_in_use: dict[str, int] = {}  # 设备 id → 最近一次读回来、写进去的波特率代码（只在内存里）

    def gw_baud_options(_params: dict) -> dict:
        """波特率下拉的选项：标准的四项 + 用户自己加的（custom 是真），每一项带着编码和波特率"""
        return {"options": baud_table.options()}

    def gw_baud_add(params: dict) -> dict:
        """加一项自定义的：编码 0～255、不能重复，波特率是正整数。不能加的原因直接给用户看"""
        code, rate = _gw_int(params, "code"), _gw_int(params, "rate")
        try:
            baud_table.add(code, rate)
        except ValueError as e:
            raise rpc.RpcError(str(e)) from None
        return {"options": baud_table.options()}

    def gw_baud_remove(params: dict) -> dict:
        """删一项自己加的。有设备正在用这个代码的不能删（删了下拉里就选不回它现在的波特率了）"""
        code = _gw_int(params, "code")
        users = [d["name"] for d in store.devices if baud_in_use.get(d["id"]) == code]
        if users:
            raise rpc.RpcError("设备 " + "、".join(users) + " 正在用这个波特率，不能删")
        try:
            baud_table.remove(code)
        except ValueError as e:
            raise rpc.RpcError(str(e)) from None
        return {"options": baud_table.options()}

    def gw_read_device(params: dict) -> dict:
        device_id, slave = _gw_target(params)
        return _gw(lambda transact: gw.read_device(transact, slave), device_id)

    def gw_write_device(params: dict) -> dict:
        """写设备基本信息。表计 ID 由厂商代码、版本标签、版本号、产品序列号在这里算出来，和界面显示的是同一套规则"""
        device_id, slave = _gw_target(params)
        meter = gw.encode_meter_id(_text(params, "vendor"), _text(params, "ver_label"),
                                   _text(params, "ver_num"), _gw_int(params, "serial"))
        model = params.get("model")
        if not isinstance(model, str):
            raise rpc.invalid_params("model 必须是字符串")
        return _gw(lambda transact: gw.write_device(transact, slave, meter["meter_id_h"], model.strip()), device_id)

    def gw_read_sensor(params: dict) -> dict:
        device_id, slave = _gw_target(params)
        return _gw(lambda transact: gw.read_sensor(transact, slave), device_id)

    def gw_read_realtime(params: dict) -> dict:
        device_id, slave = _gw_target(params)
        return _gw(lambda transact: gw.read_realtime(transact, slave), device_id)

    def gw_read_thresholds(params: dict) -> dict:
        device_id, slave = _gw_target(params)
        return _gw(lambda transact: gw.read_thresholds(transact, slave), device_id)

    def gw_write_thresholds(params: dict) -> dict:
        device_id, slave = _gw_target(params)
        values = params.get("values")
        if not isinstance(values, dict):
            raise rpc.invalid_params("values 必须是一个对象")
        return _gw(lambda transact: gw.write_thresholds(transact, slave, values), device_id)

    # ===== 轮询（实时监控页的数据来源）=====
    def poll_configure(params: dict) -> dict:
        """设置轮询的设备和间隔；运行中的话下一轮生效"""
        device_id = params.get("device_id") or store.current_device_id
        if not device_id:
            raise rpc.RpcError("还没有设备，请先在设备管理里添加")
        interval = _float(params, "interval_s", poller.snapshot()["interval_s"])
        if interval < _MIN_INTERVAL:
            raise rpc.invalid_params(f"interval_s 不能小于 {_MIN_INTERVAL}")
        poller.configure(store.poll_params(device_id), store.get_slave_id(device_id),
                         device_id, interval)
        return poller.snapshot()

    def poll_start(params: dict) -> dict:
        if not serial_manager.is_connected:
            raise rpc.RpcError("串口未连接")
        # 先看有没有采样参数、再去动轮询：只有"状态展示"参数的设备采不了（界面也是空态，2026-12-15）；
        # 先 poll_configure 再拒绝的话，正在跑的轮询已经被改成读这台设备了
        device_id = params.get("device_id") or store.current_device_id
        if not device_id:
            raise rpc.RpcError("还没有设备，请先在设备管理里添加")
        if not store.sample_params(device_id):
            raise rpc.RpcError("当前设备没有采样参数")
        poll_configure(params)
        poller.start()
        return poller.snapshot()

    def poll_stop(_params: dict) -> dict:
        poller.stop()
        return poller.snapshot()

    def poll_get_state(_params: dict) -> dict:
        return poller.snapshot()

    # ===== 系统设置 =====
    def maintenance_storage(_params: dict) -> dict:
        """数据目录下 config/ save/ history/ 各自占了多少空间"""
        return maintenance.storage(paths.app_root())

    def _log_days(params: dict) -> int:
        """清理日志时保留最近几天（默认 7 天）"""
        days = _int(params, "days", maintenance.DEFAULT_LOG_DAYS)
        if not (1 <= days <= maintenance.MAX_LOG_DAYS):
            raise rpc.RpcError(f"保留天数应在 1 到 {maintenance.MAX_LOG_DAYS} 之间")
        return days

    def maintenance_scan_logs(params: dict) -> dict:
        """清理串口日志之前先看一眼：会删掉几个文件、多少字节"""
        return maintenance.scan_logs(os.path.join(paths.app_root(), "history"), _log_days(params))

    def maintenance_clean_logs(params: dict) -> dict:
        """删掉 days 天之前保存的串口日志（只动 history/ 下我们自己命名的那些文件）"""
        return maintenance.clean_logs(os.path.join(paths.app_root(), "history"), _log_days(params))

    def maintenance_export_diagnostics(_params: dict) -> dict:
        """把诊断信息打成一个 zip（软件信息、串口统计、历史库概况、三份不含密钥的配置文件），放在 save/diagnostics/ 下"""
        facts = {
            "导出时间": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "软件名称": APP_NAME,
            "应用版本": APP_VERSION,
            "运行平台": platform_name(),
            "Python": sys.version.split()[0],
            "后台进程": os.getpid(),
            "后台启动于": datetime.fromtimestamp(_STARTED_AT).strftime("%Y-%m-%d %H:%M:%S"),
            "数据目录": paths.app_root(),
            "历史数据保留天数": retention_days(),
            "历史库": history_summary({}),
            "串口": serial_state(),
            "说明": "config/model_config.json 里有 API Key，config/register_system.json 里有寄存器系统的密码，都没有打包进来。",
        }
        return maintenance.export_diagnostics(paths.app_root(), facts)

    # ===== 模型配置 =====
    def _find_model(config_id: str) -> dict | None:
        return next((cfg for cfg in store.model_config if cfg.get("id") == config_id), None)

    def _models_state() -> dict:
        """提供商列表（密钥是打码的）和当前启用的那一个"""
        active = store.active_model_config()
        return {"models": [model_config.public(cfg) for cfg in store.model_config],
                "active": model_config.public(active) if active else None}

    def model_list(_params: dict) -> dict:
        return _models_state()

    def model_save(params: dict) -> dict:
        """新增或者修改一个提供商配置，给了 id 就是修改那一条。

        密钥留空表示不改（界面从来拿不到完整的密钥）；启用一个会把其它的都取消启用（AI 助手用的是启用的那一个）
        """
        config_id = _text(params, "id") or None
        existing = _find_model(config_id) if config_id else None
        if config_id and existing is None:
            raise rpc.RpcError("要修改的提供商配置不存在，可能已经被删除")
        provider = _text(params, "provider") or "自定义"
        base_url = _text(params, "base_url")
        api_key = _text(params, "api_key")
        model = _text(params, "model")
        enabled = params.get("enabled", False)
        if not isinstance(enabled, bool):
            raise rpc.invalid_params("enabled 必须是 true 或 false")
        kept_key = (existing or {}).get("api_key") or ""
        try:
            model_config.check(base_url, model, has_key=bool(api_key or kept_key))
        except ValueError as e:
            raise rpc.RpcError(str(e)) from None
        if enabled:
            for cfg in store.model_config:
                cfg["enabled"] = False
        if existing:
            store.update_model_config(config_id, provider, base_url, api_key or kept_key, model, enabled)
        else:
            config_id = store.add_model_config(provider, base_url, api_key, model, enabled)
        # 模型换了，旧的对话会误导新模型（比如接着自称上一个模型的名字）
        store.ai_messages.clear()
        return dict(_models_state(), saved=model_config.public(_find_model(config_id)))

    def model_delete(params: dict) -> dict:
        """删除提供商配置（连同密钥）"""
        ids = params.get("ids")
        if not isinstance(ids, list) or not ids or any(not isinstance(i, str) or not i for i in ids):
            raise rpc.invalid_params("ids 必须是非空的字符串列表")
        missing = [config_id for config_id in ids if _find_model(config_id) is None]
        if missing:
            raise rpc.RpcError("要删除的提供商配置不存在，可能已经被删除")
        for config_id in ids:
            store.delete_model_config(config_id)
        store.ai_messages.clear()
        return dict(_models_state(), deleted=len(ids))

    def model_test(params: dict) -> dict:
        """测试连接。要联网，放到工作线程里做：这里只登记任务，结果走 job.done（tag 是 "model.test"）"""
        base_url = _text(params, "base_url")
        api_key = _text(params, "api_key")
        model = _text(params, "model")
        config_id = _text(params, "id") or None
        if not api_key and config_id:
            existing = _find_model(config_id)
            if existing:
                api_key = existing.get("api_key") or ""
        if not (base_url and api_key and model):
            raise rpc.RpcError("请先填写 Base URL、API Key 和模型，再测试连接")
        job_id = server.start_job(lambda: model_config.test_connection(base_url, api_key, model), tag="model.test")
        return {"job_id": job_id}

    # ===== 从寄存器管理系统导入参数 =====
    def _regmgr_settings() -> tuple[dict, regmgr.Client]:
        """按保存的连接设置建一个客户端；还没有配置好就直接报错"""
        config = regmgr.load_config()
        if not regmgr.public(config)["configured"]:
            raise rpc.RpcError("还没有填写寄存器管理系统的连接设置")
        return config, regmgr.Client(config["server_url"], config["username"], config["password"])

    def regmgr_config_get(_params: dict) -> dict:
        """连接设置（密码是打码的）"""
        return regmgr.public(regmgr.load_config())

    def regmgr_config_save(params: dict) -> dict:
        """保存寄存器管理系统的连接设置。密码留空表示不改（界面从来拿不到完整的密码）"""
        server_url = _text(params, "server_url")
        username = _text(params, "username")
        password = _text(params, "password")
        kept = regmgr.load_config().get("password") or ""
        try:
            regmgr.check(server_url, username, has_password=bool(password or kept))
            regmgr.save_config(server_url, username, password or kept)
        except (ValueError, regmgr.RegmgrError) as e:
            raise rpc.RpcError(str(e)) from None
        return regmgr.public(regmgr.load_config())

    def regmgr_test(params: dict) -> dict:
        """测试连接。带上表单里刚填的设置（密码留空用保存过的），都不给就用保存过的。
        要联网，放到工作线程里做：这里只登记任务，结果走 job.done（tag 是 "regmgr.test"）"""
        saved = regmgr.load_config()
        server_url = _text(params, "server_url") or saved.get("server_url") or ""
        username = _text(params, "username") or saved.get("username") or ""
        password = _text(params, "password") or saved.get("password") or ""
        if not (server_url and username and password):
            raise rpc.RpcError("请先填写服务器地址、用户名和密码，再测试连接")
        job_id = server.start_job(lambda: regmgr.test_connection(server_url, username, password), tag="regmgr.test")
        return {"job_id": job_id}

    def regmgr_products(_params: dict) -> dict:
        """寄存器系统里的所有产品（要联网：任务 tag 是 "regmgr.products"）"""
        _config, client = _regmgr_settings()
        return {"job_id": server.start_job(lambda: {"products": regmgr.fetch_products(client)}, tag="regmgr.products")}

    def regmgr_registers(params: dict) -> dict:
        """某个产品名下启用的寄存器，每条带着对应出来的参数和能不能导入（要联网：任务 tag 是 "regmgr.registers"）"""
        device_id = _required_id(params)
        product_id = _text(params, "product_id")
        if not product_id:
            raise rpc.invalid_params("product_id 不能为空")
        _config, client = _regmgr_settings()

        def run() -> dict:
            registers = regmgr.fetch_registers(client, product_id)
            return {"items": regmgr.list_items(registers, list(store._cur_params(device_id)))}

        return {"job_id": server.start_job(run, tag="regmgr.registers")}

    def regmgr_import(params: dict) -> dict:
        """把勾选的寄存器导入成这台设备的参数（要联网：任务 tag 是 "regmgr.import"）。
        按产品重新取一遍寄存器（列清单之后那边可能改过），逐条校验（列清单之后这台设备上可能加过参数），
        加不了的跳过并说清原因；校验全部做完才一起加进参数表、存一次盘，不会只写一半"""
        device_id = _required_id(params)
        product_id = _text(params, "product_id")
        ids = params.get("register_ids")
        if not product_id:
            raise rpc.invalid_params("product_id 不能为空")
        valid_ids = isinstance(ids, list) and bool(ids) and all(
            not isinstance(i, bool) and isinstance(i, (int, str)) and str(i) != "" for i in ids)
        if not valid_ids:
            raise rpc.invalid_params("register_ids 必须是非空的列表")
        _config, client = _regmgr_settings()

        def run() -> dict:
            chosen, missing = regmgr.picked(regmgr.fetch_registers(client, product_id), ids)
            current = store._cur_params(device_id)
            # 勾了但那边已经没有的（不在清单里出现过）放在跳过清单的最后；其余照地址次序
            gone = [{"name": str(one), "reason": "这条寄存器在系统里已经不存在，或者被停用了"} for one in missing]
            skipped: list[dict] = []
            accepted: list[dict] = []
            for register in chosen:
                draft = regmgr.to_param(register)
                reason = regmgr.problem(register, draft, current + accepted)
                if reason is None:
                    checked = store.validate_param(draft, device_id=device_id)
                    reason = "；".join(checked["errors"].values()) if not checked["ok"] else None
                if reason:
                    skipped.append({"name": draft["name"] if draft else str(register.get("varName") or ""),
                                    "reason": reason})
                    continue
                accepted.append(_clean_param(draft))
            # 下面两行是这个任务里唯一改内存状态的地方。对话框开着的时候没有别的操作会改这台设备的参数表
            # （对话框是模态的），不会和分发线程上的 param.* 撞上；以后要是加了会自己改参数表的东西，
            # 得把这两行挪回分发线程（rpc.py 的线程模型）
            if accepted:
                current.extend(accepted)
                store.save_params()
            return {"added": [param["name"] for param in accepted], "skipped": skipped + gone}

        return {"job_id": server.start_job(run, tag="regmgr.import")}

    # ===== 设备读写（2026-12-22 用户提的：一条参数一张卡片，能拖着排；文件见 devrw.py） =====
    layout = devrw.LayoutStore(os.path.join(root, "config", "devrw_layout.json"))

    def _target(params: dict) -> tuple[str, int]:
        """要读写的设备（device_id 必填）和它现在的从站地址"""
        device_id = _required_id(params)
        return device_id, int(store.get_device(device_id).get("slave_id", 1))

    def _protocol(slave: int) -> ModbusProtocol:
        """按从站地址建一个协议实例，走串口收发；超时这些日志行也进串口终端（同轮询）"""
        protocol = ModbusProtocol(slave_id=slave, connection_state="connected")
        protocol.set_serial_transport(serial_manager)
        protocol.set_log_callback(on_log)
        return protocol

    def devrw_list(params: dict) -> dict:
        """这一页的参数（关联到设备读写的）按排好的次序。custom 是真：这份排列是用户自己拖出来的（能"恢复默认排列"）"""
        device_id = _required_id(params)
        saved = layout.get(device_id)
        ordered = devrw.arrange(store.devrw_params(device_id), saved)
        return {"device_id": device_id, "params": ordered, "layout": [p["name"] for p in ordered],
                "custom": bool(saved)}

    def devrw_layout_save(params: dict) -> dict:
        """记下这台设备上卡片的排列（names 是这一页全部参数名的次序）。多出来的名字丢掉，漏掉的接在后面，不算错"""
        device_id = _required_id(params)
        names = params.get("names")
        if not isinstance(names, list) or not all(isinstance(name, str) for name in names):
            raise rpc.invalid_params("names 必须是字符串列表")
        known = [p["name"] for p in store.devrw_params(device_id)]
        ordered = [name for index, name in enumerate(names) if name in known and name not in names[:index]]
        ordered += [name for name in known if name not in ordered]
        return {"layout": layout.save(device_id, ordered), "custom": True}

    def devrw_layout_reset(params: dict) -> dict:
        """恢复默认排列（参数配置里的次序）"""
        device_id = _required_id(params)
        layout.reset(device_id)
        return {"layout": devrw.names_of(store.devrw_params(device_id)), "custom": False}

    def devrw_read(params: dict) -> dict:
        """读这一页上的参数（names 给了只读那几条），地址挨着的并成一帧。每条各自带着读到了没、值、失败原因"""
        device_id, slave = _target(params)
        wanted = store.devrw_params(device_id)
        names = params.get("names")
        if isinstance(names, list) and names:
            chosen = {name for name in names if isinstance(name, str)}
            wanted = [p for p in wanted if p["name"] in chosen]
        if not wanted:
            return {"device_id": device_id, "at": int(time.time() * 1000), "values": {}}
        if not serial_manager.is_connected:
            raise rpc.RpcError("串口未连接")
        values = Poller._for_ui(_protocol(slave).read_params_batch(wanted))
        _heard(device_id, values)
        return {"device_id": device_id, "at": int(time.time() * 1000), "values": values}

    def _write_value(param: dict, value) -> Any:
        """界面交上来要写的值，按参数的类型整理好（开关的 true / false 换成 1 / 0，文字换成数字）。
        和类型、小数位、参数的量程对不上的报参数错误；字节串原样给（HEX 文本），长度在这里查"""
        if param.get("type") == "bytes":
            if not isinstance(value, str):
                raise rpc.invalid_params("字节串参数要写十六进制的文字")
            why = devregs.check_value(param, value)
            if why:
                raise rpc.invalid_params(why)
            return value
        if isinstance(value, bool):
            number: float = 1 if value else 0
        elif isinstance(value, (int, float)):
            number = value
        elif isinstance(value, str) and value.strip():
            try:
                number = float(value.strip())
            except ValueError:
                raise rpc.invalid_params("要写一个数字") from None
        else:
            raise rpc.invalid_params("没有给要写的值")
        why = devregs.check_value(param, number)
        if why:
            raise rpc.invalid_params(why)
        # 量程（参数配置里的最小值、最大值）：填了数字的才查
        low, high = (_number_or_text(param.get(key)) for key in ("min", "max"))
        too_low = isinstance(low, (int, float)) and number < low
        too_high = isinstance(high, (int, float)) and number > high
        if too_low or too_high:
            shown = lambda value: value if isinstance(value, (int, float)) else "不限"  # noqa: E731
            raise rpc.invalid_params(f"超出参数的量程（{shown(low)} ～ {shown(high)}）")
        return int(number) if float(number).is_integer() else number

    def _write_and_read(protocol: ModbusProtocol, param: dict, value) -> dict:
        """写一个参数，写成了顺手读回来（value 是读回来的值，读不回来是 None、原因在 read_error）。
        写入不确认（用户定的），结果直接返回。写和读回之间串口一直被占着（采样线程插不进来）"""
        result = protocol.write_param_then_read(param, value)
        if not result["ok"]:
            return {"ok": False, "error": result["error"]}
        read = Poller._for_ui({param["name"]: result["read"]})[param["name"]]
        return {"ok": True, "value": read["value"], "read_error": "" if read["ok"] else read["error"]}

    def devrw_write(params: dict) -> dict:
        """写这一页上的一个参数：开关写 0 / 1，别的写写入框里的值。只读的不能写"""
        device_id, slave = _target(params)
        name = _text(params, "name")
        param = next((p for p in store.devrw_params(device_id) if p.get("name") == name), None)
        if param is None:
            raise rpc.invalid_params("这个参数不在设备读写页上")
        if param.get("access") == "只读":
            raise rpc.RpcError("只读参数不能写入")
        value = _write_value(param, params.get("value"))
        if not serial_manager.is_connected:
            raise rpc.RpcError("串口未连接")
        result = _write_and_read(_protocol(slave), param, value)
        if result["ok"]:
            _heard(device_id)  # 设备应了这一次写入
        return result

    def devrw_write_all(params: dict) -> dict:
        """设备读写页的"写入全部"（2026-12-25 用户提的）：items 是 [{name, value}]，写这一页上的几条参数。
        每一条都先过一遍 _write_value——只读的、值和类型、量程对不上的记在 errors 里，有一条不对就一条都不发。
        都合法才写：地址连续的并成一帧、不连续的拆开，一帧失败就停，写成了的那些马上读回来。
        可能要发不少帧，放到工作线程里（任务 tag 是 "devrw.write_all"）"""
        device_id, slave = _target(params)
        items = params.get("items")
        if not isinstance(items, list) or not items:
            raise rpc.invalid_params("items 要是 [{name, value}] 的列表")
        page = {p["name"]: p for p in store.devrw_params(device_id)}
        writes: list[tuple[dict, Any]] = []
        for item in items:
            if not isinstance(item, dict) or not isinstance(item.get("name"), str):
                raise rpc.invalid_params("items 里每一项要是 {name, value}")
            param = page.get(item["name"])
            if param is None:
                raise rpc.invalid_params("这个参数不在设备读写页上")
            if any(existing is param for existing, _ in writes):
                raise rpc.invalid_params(f"参数「{item['name']}」给了两遍")  # 不猜该写哪个值
            writes.append((param, item.get("value")))
        if not serial_manager.is_connected:
            raise rpc.RpcError("串口未连接")

        def run() -> dict:
            errors: dict[str, str] = {}
            valid: list[tuple[dict, Any]] = []
            for param, raw in writes:
                if param.get("access") == "只读":
                    errors[param["name"]] = "只读参数不能写入"
                    continue
                try:
                    valid.append((param, _write_value(param, raw)))
                except rpc.RpcError as e:
                    errors[param["name"]] = str(e)
            if errors:
                return {"ok": False, "errors": errors, "results": {}, "values": {}, "frames": []}
            outcome = _protocol(slave).write_params_many(valid, read_back=True)
            values = Poller._for_ui(outcome["values"])
            _heard(device_id, values)
            return {**outcome, "values": values, "at": int(time.time() * 1000)}

        return {"job_id": server.start_job(run, tag="devrw.write_all")}

    # ===== 设备寄存器（2026-12-21 出的设计稿、2026-12-22 实现：按型号带出全部寄存器，手动读、写；文件见 devregs.py） =====
    registers = devregs.RegisterCache(os.path.join(root, "config", devregs.FILE_NAME))

    def _devregs_view(device_id: str) -> dict:
        """一台设备在这一页要的数据：型号、本机存着的清单、一级分类（带条数）。没选型号、没存过清单的 registers 是空的"""
        device = store.get_device(device_id)
        model_id = str(device.get("model_id") or "")
        entry = registers.get(model_id) if model_id else None
        items = list(entry["registers"]) if entry else []
        return {
            "device_id": device_id,
            # 型号的名字：本机存过清单的用清单里记的（那边改过名，重新取清单之后就是新的）
            "model": {"id": model_id, "name": entry["name"] if entry else str(device.get("model_name") or "")},
            "fetched_at": entry["fetched_at"] if entry else None,
            "registers": items,
            "categories": devregs.categories(items),
        }

    def devregs_products(_params: dict) -> dict:
        """本机存过清单的型号（设备寄存器页补选型号、连不上寄存器管理系统时列它；不联网）"""
        return {"products": registers.products()}

    def devregs_load(params: dict) -> dict:
        """某一台设备的寄存器清单（本机存着的那份）"""
        return _devregs_view(_required_id(params))

    def devregs_refresh(params: dict) -> dict:
        """按设备的型号重新取一遍寄存器清单、存到本机（要联网：任务 tag 是 "devregs.refresh"）。结果和 devregs.load 一样"""
        device_id = _required_id(params)
        model_id = str(store.get_device(device_id).get("model_id") or "")
        if not model_id:
            raise rpc.RpcError("这台设备还没有选型号")
        _config, client = _regmgr_settings()

        def run() -> dict:
            product = next((p for p in regmgr.fetch_products(client) if str(p["id"]) == model_id), None)
            if product is None:
                raise regmgr.RegmgrError("寄存器管理系统里没有这个型号了，请到设备管理里给设备重新选型号")
            registers.save(product, regmgr.fetch_registers(client, model_id))
            return _devregs_view(device_id)

        return {"job_id": server.start_job(run, tag="devregs.refresh")}

    def devregs_read(params: dict) -> dict:
        """读本机清单里的寄存器：ids 给了只读那几条（寄存器的 id），不给读全部。地址挨着的并成一帧；
        读全部要发不少帧，放到工作线程里（任务 tag 是 "devregs.read"）。values 按寄存器的 id 给"""
        device_id, slave = _target(params)
        items = _devregs_view(device_id)["registers"]
        ids = params.get("ids")
        if isinstance(ids, list) and ids:
            chosen = {str(one) for one in ids}
            items = [register for register in items if str(register.get("id")) in chosen]
        if not items:
            raise rpc.RpcError("这台设备还没有寄存器清单：先选型号，再点“刷新清单”")
        usable = [(register, param) for register in items for param in [regmgr.to_param(register)] if param]
        if not serial_manager.is_connected:
            raise rpc.RpcError("串口未连接")

        def run() -> dict:
            values = Poller._for_ui(_protocol(slave).read_params_batch([param for _, param in usable]))
            _heard(device_id, values)
            return {"device_id": device_id, "at": int(time.time() * 1000),
                    "values": {str(register.get("id")): values.get(param["name"], {"ok": False, "value": None, "error": "没有读到"})
                               for register, param in usable}}

        return {"job_id": server.start_job(run, tag="devregs.read")}

    def devregs_write(params: dict) -> dict:
        """写一条寄存器（value 是写入框里的值）。只读的不能写。char 的按文字写（2026-12-29 用户定的）：
        界面给的是 ASCII 文字，这里转成字节、末尾补 0，再按字节串写"""
        device_id, slave = _target(params)
        wanted = params.get("id")  # 寄存器的 id 那边给的是数字，界面也可能给成文字：按文字比
        wanted = "" if isinstance(wanted, bool) or not isinstance(wanted, (int, str)) else str(wanted)
        register = next((r for r in _devregs_view(device_id)["registers"] if str(r.get("id")) == wanted), None)
        if register is None:
            raise rpc.invalid_params("清单里没有这条寄存器")
        param = regmgr.to_param(register)
        if param is None:
            raise rpc.RpcError("这种类型的寄存器上位机不能写")
        if param["access"] == "只读":
            raise rpc.RpcError("这条寄存器是只读的")
        if register.get("type") == "char":
            try:
                params = dict(params, value=devregs.char_hex(register, params.get("value")))
            except ValueError as e:
                raise rpc.invalid_params(str(e)) from None
        value = _write_value(param, params.get("value"))
        if not serial_manager.is_connected:
            raise rpc.RpcError("串口未连接")
        result = _write_and_read(_protocol(slave), param, value)
        if result["ok"]:
            _heard(device_id)  # 设备应了这一次写入
        return result

    # ===== 分类管理（2026-12-21 出的设计稿、2026-12-22 实现：上位机自己的两级分类；文件见 regcats.py） =====
    categories = regcats.CategoryTree(os.path.join(root, "config", "reg_categories.json"))

    def _categories_view() -> list[dict]:
        """两级分类的树，每一项带着用它的寄存器有几条（本机存着的清单里数的）"""
        items = categories.items()
        names = {item["id"]: item["name"] for item in items}
        tree = []
        for item in items:
            if item["parent"]:
                continue
            children = [dict(other, used=_in_use(other["name"], names[other["parent"]]))
                        for other in items if other["parent"] == item["id"]]
            tree.append(dict(item, used=_in_use(item["name"]), children=children))
        return tree

    def _regcats_edit(action) -> dict:
        """新建、改名、删除共用的：做不成的原因（regcats.CategoryError）转成给用户看的错误"""
        try:
            result = action()
        except (regcats.CategoryError, OSError) as e:
            raise rpc.RpcError(str(e)) from None
        return dict(result, tree=_categories_view())

    def regcats_list(_params: dict) -> dict:
        return {"tree": _categories_view()}

    def regcats_create(params: dict) -> dict:
        """新建一个一级分类（parent_id 不给），或者某个一级分类下面的二级分类"""
        return _regcats_edit(lambda: {"item": categories.create(_text(params, "name"), _text(params, "parent_id"))})

    def regcats_rename(params: dict) -> dict:
        """改一个分类的名字"""
        return _regcats_edit(lambda: {"item": categories.rename(_text(params, "id"), _text(params, "name"))})

    def _in_use(name: str, parent_name: str = "") -> int:
        """用着一个分类的寄存器有几条：一级分类只看 cat1，二级分类连它所属的一级分类一起看"""
        return registers.used(parent_name, name) if parent_name else registers.used(name)

    def regcats_delete(params: dict) -> dict:
        """删一个分类：下面还有二级分类的、还有寄存器在用的不能删"""
        return _regcats_edit(lambda: {"removed": categories.delete(_text(params, "id"), used=_in_use)})

    def regcats_preview(_params: dict) -> dict:
        """取寄存器管理系统那边的分类树，标出本机有没有（要联网：任务 tag 是 "regcats.preview"）"""
        _config, client = _regmgr_settings()

        def run() -> dict:
            items = categories.items()
            names = {item["id"]: item["name"] for item in items}
            tops = {item["name"] for item in items if not item["parent"]}
            seconds = {(names[item["parent"]], item["name"]) for item in items if item["parent"]}
            return {"server": client.server, "items": [
                {"cat1": first, "cat2": second, "exists": (first, second) in seconds if second else first in tops}
                for first, second in regcats.flatten_remote(regmgr.fetch_categories(client))]}

        return {"job_id": server.start_job(run, tag="regcats.preview")}

    def regcats_import(params: dict) -> dict:
        """把勾选的并进来：items 是 [{cat1, cat2}]（二级分类要连它的一级分类一起给，一级分类的 cat2 是空串）。
        本机同一个一级分类下已有同名的不重复建。不联网"""
        items = params.get("items")
        if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
            raise rpc.invalid_params("items 必须是列表，每项是 {cat1, cat2}")
        flat = [(_text(item, "cat1"), _text(item, "cat2")) for item in items]
        if any(not first for first, _ in flat):
            raise rpc.invalid_params("每一项都要有一级分类")
        return _regcats_edit(lambda: {"added": categories.merge(flat)})

    # ===== AI 助手 =====
    assistant_lock = threading.Lock()
    assistant_busy = False  # 有一轮对话正在进行（同一时间只谈一轮）

    def _active_model() -> dict | None:
        active = store.active_model_config()
        return model_config.public(active) if active else None

    def assistant_state(_params: dict) -> dict:
        """对话历史（只有用户和助手的文字）、现在是不是正在回答、用的是哪个模型"""
        with assistant_lock:
            busy = assistant_busy
        return {"messages": [dict(item) for item in store.ai_messages], "busy": busy, "active": _active_model()}

    def assistant_send(params: dict) -> dict:
        """用户说了一句。登记一个任务（tag 是 assistant.send）：任务的结果是助手最终说的话，
        中间调用了哪些工具走 ai.tool 事件"""
        nonlocal assistant_busy
        text = _text(params, "text")
        if not text:
            raise rpc.invalid_params("text 不能是空")
        if not store.active_model_config():
            raise rpc.RpcError("尚未配置 AI 模型，请先在「模型配置」页添加并启用一个")
        with assistant_lock:
            if assistant_busy:
                raise rpc.RpcError("AI 正在回答上一个问题，请稍候")
            assistant_busy = True
        # 先记下用户的话，再开始回答；助手的话等回答完了再记
        store.ai_messages.append({"role": "user", "content": text})

        def on_tool(name, args, status, summary=""):
            server.emit("ai.tool", {"name": name, "args": args, "status": status, "summary": summary})

        def run() -> dict:
            nonlocal assistant_busy
            try:
                answer = assistant.converse(text, store.active_model_config(), store.ai_messages, on_tool)
                store.ai_messages.append({"role": "assistant", "content": answer["content"]})
                return answer
            finally:
                with assistant_lock:
                    assistant_busy = False

        return {"job_id": server.start_job(run, tag="assistant.send")}

    def assistant_clear(_params: dict) -> dict:
        """清空对话历史"""
        with assistant_lock:
            if assistant_busy:
                raise rpc.RpcError("AI 正在回答，等它说完再清空")
            store.ai_messages.clear()
        return {"messages": []}

    # ===== 启动后自动清理过期的历史数据（旧界面也是启动 3 秒后做一次） =====
    startup_purge = None
    if purge_on_start is not None:
        startup_purge = _StartupPurge(purge_on_start, purge_expired,
                                      lambda result: server.emit("history.purged", result))
        startup_purge.start()

    # ===== 定时查在线 / 离线（2026-12-29 用户定的；后台进程每秒一次，测试里不开）=====
    presence_watcher = None
    if watch_presence:
        presence_watcher = _PresenceWatcher(watch_presence, presence_check)
        presence_watcher.start()

    # ===== 收尾 =====
    def shutdown():
        auto_sender.stop()
        poller.stop()
        if ticker:
            ticker.stop()
        if startup_purge:
            startup_purge.stop()
        if presence_watcher:
            presence_watcher.stop()
        # 先退订再断串口：收尾时不往已经在关闭的界面推状态
        serial_manager.connection_changed.disconnect(on_connection_changed)
        serial_manager.data_received.disconnect(on_data_received)
        serial_manager.disconnect()
        # 串口日志收尾：正式运行的后台进程把攒着的行写成一个文件（自动保存开着时），测试里不写
        recorder.close(flush=flush_serial_log)

    server.on_shutdown = shutdown

    return {
        "app.ping": app_ping,
        "app.info": app_info,
        "serial.list_ports": serial_list_ports,
        "serial.connect": serial_connect,
        "serial.disconnect": serial_disconnect,
        "serial.get_state": serial_get_state,
        "serial.send": serial_send,
        "serial.auto_start": serial_auto_start,
        "serial.auto_stop": serial_auto_stop,
        "serial.auto_set_interval": serial_auto_set_interval,
        "serial.send_history": serial_send_history,
        "serial.send_history_remove": serial_send_history_remove,
        "serial.send_history_clear": serial_send_history_clear,
        "serial.ext_commands": serial_ext_commands,
        "serial.ext_commands_set": serial_ext_commands_set,
        "serial_log.get": serial_log_get,
        "serial_log.set_settings": serial_log_set_settings,
    "serial_log.set_display": serial_log_set_display,
        "serial_log.save_now": serial_log_save_now,
        "device.list": device_list,
        "device.get_current": device_get_current,
        "device.set_current": device_set_current,
        "device.add": device_add,
        "device.update": device_update,
        "device.delete": device_delete,
        "device.move": device_move,
        "device.set_model": device_set_model,
        "devrw.list": devrw_list,
        "devrw.read": devrw_read,
        "devrw.write": devrw_write,
        "devrw.write_all": devrw_write_all,
        "devrw.layout_save": devrw_layout_save,
        "devrw.layout_reset": devrw_layout_reset,
        "devregs.products": devregs_products,
        "devregs.load": devregs_load,
        "devregs.refresh": devregs_refresh,
        "devregs.read": devregs_read,
        "devregs.write": devregs_write,
        "regcats.list": regcats_list,
        "regcats.create": regcats_create,
        "regcats.rename": regcats_rename,
        "regcats.delete": regcats_delete,
        "regcats.preview": regcats_preview,
        "regcats.import": regcats_import,
        "param.list": param_list,
        "param.save": param_save,
        "param.write": param_write,
        "param.delete": param_delete,
        "param.move": param_move,
        "param.candidates": param_candidates,
        "param.link": param_link,
        "param.unlink": param_unlink,
        "policy.get": policy_get,
        "policy.update": policy_update,
        "policy.set_retention": policy_set_retention,
        "alarms.unack_count": alarms_unack_count,
        "alarms.list": alarms_list,
        "alarms.acknowledge": alarms_acknowledge,
        "alarms.delete": alarms_delete,
        "history.devices": history_devices,
        "history.params": history_params,
        "history.query": history_query,
        "history.export": history_export_csv,
        "history.count": history_count,
        "history.delete": history_delete,
        "history.summary": history_summary,
        "history.count_range": history_count_range,
        "history.delete_range": history_delete_range,
        "history.expired_count": history_expired_count,
        "history.purge_expired": history_purge_expired,
        "gw.read_comm": gw_read_comm,
        "gw.write_comm": gw_write_comm,
        "gw.read_device": gw_read_device,
        "gw.write_device": gw_write_device,
        "gw.read_sensor": gw_read_sensor,
        "gw.read_realtime": gw_read_realtime,
        "gw.read_thresholds": gw_read_thresholds,
        "gw.write_thresholds": gw_write_thresholds,
        "gw.baud_options": gw_baud_options,
        "gw.baud_add": gw_baud_add,
        "gw.baud_remove": gw_baud_remove,
        "poll.configure": poll_configure,
        "poll.start": poll_start,
        "poll.stop": poll_stop,
        "poll.get_state": poll_get_state,
        "maintenance.storage": maintenance_storage,
        "maintenance.scan_logs": maintenance_scan_logs,
        "maintenance.clean_logs": maintenance_clean_logs,
        "maintenance.export_diagnostics": maintenance_export_diagnostics,
        "model.list": model_list,
        "model.save": model_save,
        "model.delete": model_delete,
        "model.test": model_test,
        "regmgr.config_get": regmgr_config_get,
        "regmgr.config_save": regmgr_config_save,
        "regmgr.test": regmgr_test,
        "regmgr.products": regmgr_products,
        "regmgr.registers": regmgr_registers,
        "regmgr.import": regmgr_import,
        "assistant.state": assistant_state,
        "assistant.send": assistant_send,
        "assistant.clear": assistant_clear,
    }
