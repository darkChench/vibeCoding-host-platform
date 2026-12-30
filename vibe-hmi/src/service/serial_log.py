"""
串口原始日志的记录和自动保存（2026-12-17 用户要的：像旧界面那样把串口线上收发的帧自动存到本地，
能设要不要自动存、多少存一次）。

记哪些（用户定的：只记串口线上真实收发的帧）：
  - 协议层收发的请求和响应（轮询这些，走 api.py 的 on_log）
  - 国网配置页的读和写（2026-12-29 加的：gw.* 原来直接用 serial_manager.transact，这一路的帧不进终端也不进文件；
    现在 api.py 的 _gw_transact 把每一帧收发交给 on_log）
  - 串口页手动发送的帧（api.py 的 serial_send）
  - 设备主动推上来的字节（api.py 的 on_data_received）：和界面终端一样按"静默 50 毫秒"分成一帧，
    规则同 desktop/src/main/serialFramer.ts
界面上自己的提示行（"串口未连接，无法发送"这类）、协议层的诊断信息（超时、校验失败）不进文件。

文件和旧界面一个样子：history/serial_log_年-月-日_时分秒.txt，一行是"时间  TX/RX  报文"（时间带毫秒），
所以系统设置页的"清理日志"（maintenance.py）照旧管得到。
文件跟着终端的 ASCII / HEX 开关走（2026-12-23 用户定的；界面用 serial_log.set_display 告诉我）：终端选 ASCII 时，
能解成文字的帧按文字写、解不成的（Modbus 这类二进制帧）照旧写 HEX——和终端里显示的一样；选 HEX 时都写 HEX。
每一帧按记下它那一刻的开关写，所以一个文件里两种都可能有。2026-12-23 之前不管开关是什么，文件里都是 HEX。

攒多少写一个文件：按行数出来的字节数（时间的长 + 方向的长 + 标签的长 + 内容的长 + 8，同旧界面）到了一档
（max_mb 兆）就写一个文件、写完清空。"自动保存"关着时不自动写，只留最近的一档（超了丢最早的），等用户点"立即保存"。
点"立即保存"写完也清空（用户定的），所以每一行只进一个文件。
设置存在 config/serial_log.json，不分设备。

路径都由调用方传进来，模块里不存路径（同 maintenance.py）：测试里是临时目录。
串口读线程、轮询线程、RPC 线程都会往这里送行，所以里面有一把锁；写文件也在锁里（一次最多一档，一百来毫秒），
保证文件里的行和串口上的先后一致。
"""
import json
import os
import re
import threading
import time
from collections import deque
from datetime import datetime, timedelta
from typing import Callable

from . import maintenance

MB_CHOICES = (1, 5, 10, 20, 50)
DEFAULTS = {"auto_save": True, "max_mb": 10}
DISPLAY_MODES = ("ascii", "hex")  # 终端的显示方式；日志文件跟着它走
DEFAULT_DISPLAY = "ascii"  # 同终端的默认值（界面一打开是 ASCII）
FRAME_LABELS = ("TX", "RX")  # 内容是 HEX 帧的行只有这两种标签
SILENCE_S = 0.05  # 一段字节之后这么久没有后续就算一帧
MAX_WAIT_S = 1.0  # 数据连续不断时最多攒这么久
MAX_FRAME_BYTES = 4096  # 或者攒到这么多字节
RETRY_S = 5.0  # 写不进去之后隔这么久再试
LOG_PREFIX = "serial_log_"


def now_text(now: datetime | None = None) -> str:
    """一行的时间：YYYY-MM-DD HH:MM:SS.mmm（同旧界面）"""
    moment = now or datetime.now()
    return f"{moment.strftime('%Y-%m-%d %H:%M:%S')}.{moment.microsecond // 1000:03d}"


def line_size(ts: str, direction: str, label: str, content: str) -> int:
    """一行数出来多少字节（估法同旧界面）。终端选 ASCII 时内容里会有汉字这类字：写进文件是 UTF-8、一个字 3 个字节，照实数"""
    body = len(content) if content.isascii() else len(content.encode("utf-8"))
    return len(ts) + len(direction) + len(label) + body + 8


def spaced_hex(hex_text: str) -> str:
    """"0103AB" → "01 03 AB"（文件里、终端里的帧都是这个写法）"""
    return " ".join(hex_text[i:i + 2] for i in range(0, len(hex_text), 2))


# 文字帧里不许有的字符：除了制表、回车、换行之外的控制字符（同界面终端的规则，state/serialLog.ts 的 decodeText）
_NOT_TEXT = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffd]")


def decode_text(data: bytes) -> str | None:
    """这一段字节按 GBK 解出来的文字；解不开、或者带着上面那些字符的返回 None。
    界面终端用的是浏览器的解码器（认不出、解错的字节会变成 U+FFFD），这里用严格解码、解错就是解不开，两边判定一样"""
    try:
        text = data.decode("gb18030")
    except UnicodeDecodeError:
        return None
    return None if _NOT_TEXT.search(text) else text


def text_of(content: str) -> str:
    """终端选 ASCII 时一帧写到文件里的样子：能解成文字的帧写文字，帧里的回车、换行写成 \\r、\\n（一帧还是一行，
    文件里不会多出没有时间的行）；解不成的照旧给原来的 HEX"""
    try:
        data = bytes.fromhex(content.replace(" ", ""))
    except ValueError:
        return content
    text = decode_text(data)
    if text is None:
        return content
    return text.replace("\r", "\\r").replace("\n", "\\n")


def clean_settings(data) -> dict:
    """把读出来的、传进来的设置补齐成合法的两个值；不对的用默认值"""
    auto = data.get("auto_save") if isinstance(data, dict) else None
    mb = data.get("max_mb") if isinstance(data, dict) else None
    return {
        "auto_save": auto if isinstance(auto, bool) else DEFAULTS["auto_save"],
        "max_mb": mb if isinstance(mb, int) and not isinstance(mb, bool) and mb in MB_CHOICES else DEFAULTS["max_mb"],
    }


def load_settings(path: str) -> dict:
    """从文件里读设置；没有这个文件、读不了、内容不对，都当默认值"""
    try:
        with open(path, encoding="utf-8") as handle:
            return clean_settings(json.load(handle))
    except (OSError, ValueError):
        return dict(DEFAULTS)


class SerialLog:
    """把串口线上收发的帧攒起来、按档写成文件的记录器。见模块开头的说明"""

    def __init__(self, history_dir: str, settings_path: str, on_saved: Callable[[dict], None] | None = None):
        self._dir = history_dir
        self._settings_path = settings_path
        self._on_saved = on_saved
        self._lock = threading.RLock()
        self._lines: deque[tuple[str, str, str]] = deque()  # (时间, 标签, 内容)
        self._size = 0
        self._settings: dict | None = None  # 第一次用到时才读
        self._last_error = ""
        self._retry_at = 0.0
        self._fail_reported = False
        self._closed = False
        # 设备主动推上来的字节：按"静默 50 毫秒"成帧
        self._rx_parts: list[str] = []
        self._rx_bytes = 0
        self._rx_started = 0.0
        self._rx_last = 0.0
        self._rx_timer: threading.Timer | None = None
        self._display = DEFAULT_DISPLAY  # 终端现在的显示方式（界面告诉我）

    # ===== 设置 =====

    @property
    def settings(self) -> dict:
        with self._lock:
            if self._settings is None:
                self._settings = load_settings(self._settings_path)
            return dict(self._settings)

    def _limit(self) -> int:
        """一档是多少字节。要先读过设置（self.settings）再调"""
        return self._settings["max_mb"] * 1024 * 1024

    def update_settings(self, auto_save: bool | None = None, max_mb: int | None = None) -> dict:
        """改设置并存盘（值由调用方先验过）。开着自动保存、而攒着的已经到了新的一档，马上写一个文件"""
        with self._lock:
            current = self.settings
            self._settings = {
                "auto_save": current["auto_save"] if auto_save is None else bool(auto_save),
                "max_mb": current["max_mb"] if max_mb is None else max_mb,
            }
            try:
                os.makedirs(os.path.dirname(self._settings_path) or ".", exist_ok=True)
                with open(self._settings_path, "w", encoding="utf-8") as handle:
                    json.dump(self._settings, handle, ensure_ascii=False)
                self._last_error = ""
            except OSError as e:
                self._last_error = f"串口日志的设置存不进 {self._settings_path}：{e}"
            info = None
            if self._settings["auto_save"] and self._size >= self._limit():
                info = self._write_locked("auto")
        self._report(info)
        return self.status()

    def set_display(self, display: str) -> dict:
        """界面把终端的 ASCII / HEX 开关告诉我（值由调用方先验过）。之后记下的帧按它写（见模块开头）；返回现状"""
        with self._lock:
            self._display = display
        return self.status()

    # ===== 记一行 =====

    def record(self, direction: str, label: str, content: str, now: datetime | None = None) -> dict | None:
        """记一帧。到了一档、而且自动保存开着，这里就写了一个文件（返回写出来的情况），否则返回 None"""
        with self._lock:
            if self._closed:
                return None
            info = self._append_locked(direction, label, content, now)
        self._report(info)
        return info

    def push_rx(self, hex_text: str) -> None:
        """串口上收到一段字节（不带空格的 HEX 串，设备主动推上来的那种）"""
        now = time.monotonic()
        with self._lock:
            if self._closed:
                return
            info = self._drain_rx_locked(now)
            if not self._rx_parts:
                self._rx_started = now
            self._rx_last = now
            self._rx_parts.append(hex_text)
            self._rx_bytes += len(hex_text) // 2
            self._arm_locked(now)
        self._report(info)

    def flush_pending(self) -> None:
        """把攒着的最后半帧当成一帧记下来（串口断开、后台收尾的时候）"""
        with self._lock:
            info = self._take_rx_locked()
        self._report(info)

    def close(self, flush: bool = False) -> dict | None:
        """后台收尾。flush 为 true（正式运行的后台进程）时，自动保存开着就把攒着的行写成一个文件，不然这一段就丢了；
        测试里调用方法表时不传，免得往数据目录里写东西"""
        with self._lock:
            self._closed = True
            if self._rx_timer is not None:
                self._rx_timer.cancel()
                self._rx_timer = None
            info = self._take_rx_locked()
            if flush and self.settings["auto_save"] and self._lines:
                info = self._write_locked("auto")
        return info

    def save_now(self) -> dict | None:
        """立即保存：攒着的行写成一个文件、写完清空。没有可存的返回 None"""
        with self._lock:
            return self._write_locked("manual") if self._lines else None

    def status(self) -> dict:
        """给界面看的现状：设置、攒了多少、目录里有几个日志文件"""
        with self._lock:
            current = self.settings
            result = {
                "auto_save": current["auto_save"],
                "max_mb": current["max_mb"],
                "max_bytes": current["max_mb"] * 1024 * 1024,
                "choices": list(MB_CHOICES),
                "display": self._display,
                "buffered": self._size,
                "dir": self._dir,
                "last_error": self._last_error,
            }
        files = maintenance.log_files(self._dir)
        result["files"] = len(files)
        result["bytes"] = sum(size for _path, _when, size in files)
        result["last"] = os.path.basename(files[-1][0]) if files else ""
        return result

    # ===== 里面 =====

    def _append_locked(self, direction: str, label: str, content: str, now: datetime | None) -> dict | None:
        if label in FRAME_LABELS and self._display == "ascii":
            content = text_of(content)  # 写进文件的是文字，攒了多少也按文字算
        ts = now_text(now)
        self._lines.append((ts, label, content))
        self._size += line_size(ts, direction, label, content)
        if not self.settings["auto_save"]:
            # 关着：只留最近的一档，超了丢最早的
            while self._size > self._limit() and len(self._lines) > 1:
                old_ts, old_label, old_content = self._lines.popleft()
                self._size -= line_size(old_ts, direction, old_label, old_content)
            return None
        info = None
        if self._size >= self._limit() and time.monotonic() >= self._retry_at:
            info = self._write_locked("auto")
        # 写不进去（盘满了、目录没了）时别让内存一直涨：最多攒四档，超了丢最早的
        while self._size >= 4 * self._limit() and len(self._lines) > 1:
            old_ts, old_label, old_content = self._lines.popleft()
            self._size -= line_size(old_ts, direction, old_label, old_content)
        return info

    def _write_locked(self, reason: str) -> dict:
        """把攒着的行写成一个文件。成了返回 ok 和文件的情况（行清空）；没成返回 ok: False 和原因（行留着，隔一会儿再试）"""
        try:
            os.makedirs(self._dir, exist_ok=True)
            path = self._free_path(datetime.now())
            text = "\n".join(f"{ts}  {label}  {content}" for ts, label, content in self._lines)
            # 换行按系统的来（Windows 上写出来是 \r\n），和旧界面写出来的文件一个样子
            with open(path, "w", encoding="utf-8") as handle:
                handle.write(text)
            size = os.path.getsize(path)
        except OSError as e:
            self._last_error = f"串口日志写不进 {self._dir}：{e}"
            self._retry_at = time.monotonic() + RETRY_S
            first = not self._fail_reported
            self._fail_reported = True
            if reason != "auto" or first:
                return {"ok": False, "auto": reason == "auto", "error": self._last_error}
            return None  # 自动保存连着失败：只报第一次，别在终端里刷屏
        info = {
            "ok": True,
            "auto": reason == "auto",
            "path": path,
            "name": os.path.basename(path),
            "bytes": size,
            "lines": len(self._lines),
        }
        self._lines.clear()
        self._size = 0
        self._last_error = ""
        self._fail_reported = False
        return info

    def _free_path(self, moment: datetime) -> str:
        """这一刻的文件名；同一秒里已经存过就往后推一秒（文件名带时间，系统设置页按它清理）"""
        candidate = moment
        while True:
            path = os.path.join(self._dir, f"{LOG_PREFIX}{candidate:%Y-%m-%d_%H%M%S}.txt")
            if not os.path.exists(path):
                return path
            candidate += timedelta(seconds=1)

    def _arm_locked(self, now: float) -> None:
        """到现在还没有下一段的话，再等够静默时间就把攒着的字节当成一帧"""
        if self._rx_timer is not None:
            self._rx_timer.cancel()
        timer = threading.Timer(max(0.0, SILENCE_S - (time.monotonic() - now)), self._flush_rx)
        timer.daemon = True
        self._rx_timer = timer
        timer.start()

    def _flush_rx(self) -> None:
        with self._lock:
            info = self._take_rx_locked()
        self._report(info)

    def _drain_rx_locked(self, now: float) -> dict | None:
        """新的一段到了：前面攒着的已经够一帧（静默够了、或者攒得太久、太多）就先记下来"""
        if self._rx_parts and (
            now - self._rx_last >= SILENCE_S or now - self._rx_started >= MAX_WAIT_S or self._rx_bytes >= MAX_FRAME_BYTES
        ):
            return self._take_rx_locked()
        return None

    def _take_rx_locked(self) -> dict | None:
        if not self._rx_parts:
            return None
        frame = spaced_hex("".join(self._rx_parts).upper())
        self._rx_parts = []
        self._rx_bytes = 0
        return self._append_locked("rx", "RX", frame, None)

    def _report(self, info: dict | None) -> None:
        if info and self._on_saved:
            self._on_saved(info)
