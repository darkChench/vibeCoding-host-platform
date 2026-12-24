"""
串口页的自动发送（2026-12-18 用户提的：旧界面有、迁到新界面时漏了）。

打开之后立刻往串口发一次发送栏里的内容，之后每隔"间隔"再发一次，直到用户关掉、串口断开、或者发不出去。
定时装在后台而不在界面里（用户定的：切到别的页面照发，断开连接才停）。
间隔最小 100 毫秒（同旧界面，再快没有意义），默认 1000。开着的时候可以改，从改的那一刻起按新的算。

模块里不碰串口：往串口写、每发一帧之后做什么、停下来之后怎么做，都由调用方的回调决定（api.py）。
"""
import threading
import time
import traceback
from typing import Callable

_WAIT_SLICE = 0.1  # 等下一次该发的时刻时按这个粒度切片，改间隔、叫停都能及时响应
MIN_INTERVAL_MS = 100
DEFAULT_INTERVAL_MS = 1000
JOIN_S = 3.0  # 叫停之后最多等线程这么久（写串口卡住时不能一直等）


class AutoSender:
    """隔一段时间往串口发同一帧。见模块开头的说明"""

    def __init__(self, send: Callable[[bytes], bool], on_sent: Callable[[bytes], None],
                 on_stopped: Callable[[str], None]):
        """
        send(data)：往串口写一帧，返回写没写出去
        on_sent(data)：每写出去一帧调用一次，在自动发送的线程里执行
        on_stopped(reason)：从开着变成停了的时候调用一次，在自动发送的线程里执行。reason 是停下的原因：
            用户关的是空串；串口断开是叫停的一方经 stop() 传进来的；发不出去是"发送失败"
        """
        self._send = send
        self._on_sent = on_sent
        self._on_stopped = on_stopped
        # 要发的帧、间隔、停下的原因会被别的线程改，统一用这把锁保护
        self._lock = threading.Lock()
        self._data = b""
        self._interval = DEFAULT_INTERVAL_MS / 1000
        self._due = 0.0  # 下一次该发的时刻（time.monotonic）
        self._reason = ""
        self._thread: threading.Thread | None = None
        # 置位 = 该停了；没置位 = 开着。一开始就是停着的
        self._stop = threading.Event()
        self._stop.set()

    def status(self) -> dict:
        """开没开、间隔多少毫秒"""
        with self._lock:
            return {"on": not self._stop.is_set(), "interval_ms": round(self._interval * 1000)}

    # ===== 启停 =====

    def start(self, data: bytes, interval_ms: int):
        """开始发：线程一起来就发第一帧，之后每隔 interval_ms 毫秒再发"""
        with self._lock:
            self._data = data
            self._interval = interval_ms / 1000
            self._reason = ""
            self._stop.clear()
            self._thread = threading.Thread(target=self._run, daemon=True, name="serial-auto")
            self._thread.start()

    def stop(self, reason: str = ""):
        """叫停，并等线程退出（最多 3 秒）。没在发就什么也不做"""
        self._halt(reason)
        with self._lock:
            thread = self._thread
        if thread and thread is not threading.current_thread():
            thread.join(JOIN_S)

    def set_interval(self, interval_ms: int):
        """改间隔：从现在起按新的算。没开着时只记下，下次开始就用它"""
        with self._lock:
            self._interval = interval_ms / 1000
            self._due = time.monotonic() + self._interval

    def _halt(self, reason: str):
        """记下停下的原因（先记下的算，叫停和发不出去同时发生时留下的是先到的那个）并叫停"""
        with self._lock:
            if not self._stop.is_set():
                self._reason = reason
            self._stop.set()

    def _is_current(self) -> bool:
        """这个线程还是不是在用的那一个（卡住的旧线程会被新的一次开始顶掉）"""
        with self._lock:
            return self._thread is threading.current_thread()

    # ===== 发送循环 =====

    def _run(self):
        reason = ""
        try:
            with self._lock:
                data = self._data
            while self._is_current():
                if not self._send(data):
                    self._halt("发送失败")
                    break
                self._on_sent(data)
                with self._lock:
                    self._due = time.monotonic() + self._interval
                if not self._wait():
                    break
        except Exception:
            traceback.print_exc()
            self._halt("发送时出了错")
        finally:
            # 被顶掉的旧线程什么都不说：现状由新的那一次说了算
            if self._is_current():
                with self._lock:
                    reason = self._reason
                self._on_stopped(reason)

    def _wait(self) -> bool:
        """等到下一次该发的时刻。中途被叫停返回 False"""
        while True:
            with self._lock:
                if self._stop.is_set():
                    return False
                remaining = self._due - time.monotonic()
            if remaining <= 0:
                return True
            if self._stop.wait(min(_WAIT_SLICE, remaining)):
                return False
