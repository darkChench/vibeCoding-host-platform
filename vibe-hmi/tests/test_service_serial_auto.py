"""
串口页"自动发送"和"发送历史"的测试（src/service/serial_auto.py、send_history.py，以及 api.py 里对应的方法和接线；
2026-12-18 用户提的：旧界面有、迁到新界面时漏了）。

前一半只测两个模块：文件在临时目录里，不碰 config/；"往串口写"用替身函数。
后一半走方法表：串口用替身，配置用内存里的假 store，历史库和数据目录（config/ history/）都指到临时目录。

运行：
    cd vibe-hmi
    .venv/Scripts/python.exe -m pytest tests/test_service_serial_auto.py -v
"""
import json
import os
import threading
import time
from types import SimpleNamespace

import pytest

from src import history_db, paths
from src.serial import serial_manager as sm_module
from src.service import api, rpc
from src.service.serial_auto import AutoSender, DEFAULT_INTERVAL_MS, MIN_INTERVAL_MS
from src.service.send_history import MAX_ITEMS, SendHistory, load


def read_text(path):
    with open(path, encoding="utf-8") as handle:
        return handle.read()


def wait_until(predicate, timeout=2.0):
    """等到条件成立；超时返回 False"""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return predicate()


# ===== send_history.py =====

@pytest.fixture
def path(tmp_path):
    return str(tmp_path / "config" / "send_history.json")


def texts(items):
    return [item["text"] for item in items]


class TestSendHistory:
    def test_empty_at_first(self, path):
        assert SendHistory(path).items() == [] and not os.path.exists(path)

    def test_newest_first_and_the_same_text_is_moved_up(self, path):
        history = SendHistory(path)
        history.push("01 03", "HEX", "无")
        history.push("AT+VER?", "ASCII", "\\r\\n")
        assert history.push("01 04", "HEX", "无") == [
            {"text": "01 04", "fmt": "HEX", "ending": "无"},
            {"text": "AT+VER?", "fmt": "ASCII", "ending": "\\r\\n"},
            {"text": "01 03", "fmt": "HEX", "ending": "无"},
        ]
        # 同内容只留一条、挪到最上面，格式和行结束符用这一次的
        assert history.push("01 03", "ASCII", "\\n")[:2] == [
            {"text": "01 03", "fmt": "ASCII", "ending": "\\n"},
            {"text": "01 04", "fmt": "HEX", "ending": "无"},
        ]

    def test_at_most_20_and_the_oldest_are_dropped(self, path):
        history = SendHistory(path)
        for i in range(MAX_ITEMS + 5):
            history.push(f"frame {i:02d}")
        assert MAX_ITEMS == 20 and texts(history.items()) == [f"frame {i:02d}" for i in range(24, 4, -1)]

    def test_blank_text_is_not_recorded(self, path):
        history = SendHistory(path)
        assert history.push("   ") == [] and not os.path.exists(path)

    def test_the_text_is_kept_exactly_as_sent(self, path):
        """ASCII 内容首尾的空格可能是协议的一部分：不去掉，填回去要和发出去的一模一样"""
        assert SendHistory(path).push("SET 5 ", "ASCII") == [{"text": "SET 5 ", "fmt": "ASCII", "ending": "无"}]

    def test_saved_and_read_back_in_the_old_format(self, path):
        SendHistory(path).push("01 03", "HEX", "无")
        SendHistory(path).push("AT", "ASCII", "\\r")
        assert json.loads(read_text(path)) == [
            {"text": "AT", "fmt": "ASCII", "ending": "\\r"},
            {"text": "01 03", "fmt": "HEX", "ending": "无"},
        ]
        assert texts(SendHistory(path).items()) == ["AT", "01 03"]

    def test_older_files_are_understood(self, path):
        """更早的版本存的是纯字符串（当成 HEX、无行结束符）；缺字段、字段不对的补成默认值，别的东西不算"""
        os.makedirs(os.path.dirname(path))
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(["01 03", {"text": "AT"}, {"text": "", "fmt": "ASCII"}, 42, {"text": "L", "fmt": 5}, ["x"]], handle)
        assert SendHistory(path).items() == [
            {"text": "01 03", "fmt": "HEX", "ending": "无"},
            {"text": "AT", "fmt": "HEX", "ending": "无"},
            {"text": "L", "fmt": "HEX", "ending": "无"},
        ]

    def test_a_broken_file_counts_as_empty(self, path):
        os.makedirs(os.path.dirname(path))
        with open(path, "w", encoding="utf-8") as handle:
            handle.write("不是 json")
        assert SendHistory(path).items() == []
        with open(path, "w", encoding="utf-8") as handle:
            json.dump({"text": "不是列表"}, handle)
        assert load(path) == []

    def test_duplicates_in_a_file_keep_the_first(self, path):
        os.makedirs(os.path.dirname(path))
        with open(path, "w", encoding="utf-8") as handle:
            json.dump([{"text": "A", "fmt": "HEX"}, {"text": "B"}, {"text": "A", "fmt": "ASCII"}], handle)
        assert SendHistory(path).items() == [
            {"text": "A", "fmt": "HEX", "ending": "无"}, {"text": "B", "fmt": "HEX", "ending": "无"}]

    def test_remove_and_clear(self, path):
        history = SendHistory(path)
        history.push("A")
        history.push("B")
        assert texts(history.remove("A")) == ["B"]
        assert texts(SendHistory(path).items()) == ["B"]
        assert history.clear() == [] and json.loads(read_text(path)) == []
        # 删一条没有的、再清一次：不报错
        assert texts(history.remove("没有的")) == [] and history.clear() == []

    def test_the_list_given_out_is_a_copy(self, path):
        history = SendHistory(path)
        history.push("A")
        items = history.items()
        items[0]["text"] = "改了"
        items.append("多出来的")
        assert texts(history.items()) == ["A"]

    def test_a_file_that_can_not_be_written_does_not_raise(self, tmp_path):
        """上级是个文件：建不了目录、写不了。不抛错，内存里的列表照常能用"""
        blocker = tmp_path / "不是目录"
        blocker.write_text("x", encoding="utf-8")
        history = SendHistory(str(blocker / "config" / "send_history.json"))
        assert texts(history.push("A")) == ["A"]
        assert texts(history.clear()) == []


# ===== serial_auto.py =====

class FakeLink:
    """替身的"往串口写"：记下每一帧。ok 关掉就写不出去；gate 是一个 Event，置了它就卡在这里"""

    def __init__(self):
        self.frames = []
        self.ok = True
        self.gate = None
        self.entered = threading.Event()
        self._lock = threading.Lock()

    def send(self, data):
        self.entered.set()
        if self.gate is not None:
            self.gate.wait()
        with self._lock:
            self.frames.append(data)
            return self.ok

    def count(self):
        with self._lock:
            return len(self.frames)


@pytest.fixture
def rig():
    """一套自动发送：替身的写，和记下来的两份记录（发了什么、停了没有）"""
    link = FakeLink()
    sent, stopped = [], []
    sender = AutoSender(link.send, sent.append, stopped.append)
    yield SimpleNamespace(link=link, sent=sent, stopped=stopped, sender=sender)
    sender.stop()


class TestAutoSender:
    def test_the_first_frame_goes_out_at_once_then_one_every_interval(self, rig):
        assert rig.sender.status() == {"on": False, "interval_ms": DEFAULT_INTERVAL_MS} == {"on": False, "interval_ms": 1000}
        rig.sender.start(b"\x01\x02", 100)
        assert rig.sender.status() == {"on": True, "interval_ms": 100}
        assert wait_until(lambda: rig.link.count() >= 4), "100 毫秒一帧，2 秒内不止 4 帧"
        assert rig.link.frames == [b"\x01\x02"] * rig.link.count() and rig.sent == rig.link.frames
        assert rig.stopped == [], "开着的时候不说停"
        rig.sender.stop()
        assert rig.sender.status()["on"] is False and rig.stopped == [""]
        count = rig.link.count()
        time.sleep(0.3)
        assert rig.link.count() == count, "停下之后不再发"

    def test_the_reason_given_to_stop_is_passed_on(self, rig):
        rig.sender.start(b"\x01", 1000)
        assert wait_until(rig.link.entered.is_set)
        rig.sender.stop("串口已断开")
        assert rig.stopped == ["串口已断开"]

    def test_stopping_when_it_is_not_running_does_nothing(self, rig):
        rig.sender.stop("串口已断开")
        assert rig.stopped == [] and rig.sender.status()["on"] is False
        assert rig.link.frames == []

    def test_a_frame_that_can_not_be_written_stops_it(self, rig):
        rig.link.ok = False
        rig.sender.start(b"\x01", 100)
        assert wait_until(lambda: rig.stopped == ["发送失败"])
        assert rig.sent == [] and rig.link.count() == 1
        time.sleep(0.3)
        assert rig.link.count() == 1, "发不出去就停，不接着试"

    def test_the_first_cause_is_kept(self, rig):
        """写的时候串口正好断了：先记下的"串口已断开"不被后面的"发送失败"盖掉"""
        seen, stopped = [], []

        def send_then_lose_the_port(data):
            sender.stop("串口已断开")  # 在发送线程里叫停自己：不能等自己退出
            seen.append(data)
            return False

        sender = AutoSender(send_then_lose_the_port, lambda data: None, stopped.append)
        sender.start(b"\x01", 100)
        assert wait_until(lambda: stopped == ["串口已断开"]) and seen == [b"\x01"]

    def test_an_error_inside_a_callback_stops_it_and_says_so(self, rig):
        def broken(data):
            raise RuntimeError("界面没了")

        sender = AutoSender(rig.link.send, broken, rig.stopped.append)
        sender.start(b"\x01", 100)
        assert wait_until(lambda: rig.stopped == ["发送时出了错"])
        sender.stop()

    def test_the_interval_can_be_changed_while_running(self, rig):
        rig.sender.start(b"\x01", 100)
        assert wait_until(lambda: rig.link.count() >= 2)
        rig.sender.set_interval(2000)
        count = rig.link.count()
        time.sleep(0.6)
        assert rig.link.count() == count and rig.sender.status() == {"on": True, "interval_ms": 2000}
        rig.sender.set_interval(100)
        assert wait_until(lambda: rig.link.count() >= count + 2), "改回去又按 100 毫秒发"

    def test_a_new_start_supersedes_a_thread_stuck_in_a_write(self, rig, monkeypatch):
        """上一回的线程卡在写串口里没退干净：新的开始照样生效，旧线程醒来之后不再发、也不说停"""
        monkeypatch.setattr("src.service.serial_auto.JOIN_S", 0.2)
        rig.link.gate = threading.Event()
        rig.sender.start(b"\x01", 1000)
        assert wait_until(rig.link.entered.is_set)
        rig.sender.stop("串口已断开")  # 等不到它退出就返回了
        assert rig.sender.status()["on"] is False
        rig.sender.start(b"\x02", 1000)  # 旧线程还卡着，新的开始照样生效
        rig.link.gate.set()
        assert wait_until(lambda: rig.link.count() == 2)
        time.sleep(0.3)
        assert sorted(rig.link.frames) == [b"\x01", b"\x02"], "旧线程醒来就退，不再按旧内容发"
        assert rig.stopped == [] and rig.sender.status() == {"on": True, "interval_ms": 1000}
        rig.sender.stop()
        assert rig.stopped == [""]

    def test_set_interval_while_off_is_remembered_for_the_next_start(self, rig):
        rig.sender.set_interval(500)
        rig.sender.start(b"\x01", 100)
        rig.sender.stop()
        rig.sender.set_interval(500)
        assert rig.sender.status() == {"on": False, "interval_ms": 500}
        assert MIN_INTERVAL_MS == 100


# ===== 方法表 =====

class FakeSerial:
    """替身串口：能打开，永远不回数据；发出去的帧记在 writes 里"""

    def __init__(self, **kwargs):
        self.portstr = kwargs.get("port")
        self.is_open = True
        self.rx = bytearray()
        self.writes = []
        self._lock = threading.Lock()

    @property
    def in_waiting(self):
        return len(self.rx)

    def read(self, n):
        data = bytes(self.rx[:n])
        del self.rx[:n]
        return data

    def write(self, data):
        with self._lock:
            self.writes.append(bytes(data))
        return len(data)

    def flush(self):
        pass

    def close(self):
        self.is_open = False


class DeadSerial(FakeSerial):
    """替身串口：一写就出错（像设备被拔了）"""

    def write(self, data):
        raise OSError("写不进去")


class FakeStore:
    """一台设备、一个采样参数的内存配置（接口和 store.Store 保持一致；同 test_service_api.py 里那一个）"""

    def __init__(self):
        self.devices = [{"id": "dev-1", "name": "测试设备", "slave_id": 1, "desc": "", "location": ""}]
        self.current_device_id = "dev-1"
        self.params = {"dev-1": [
            {"name": "temperature", "address": "1000", "type": "float32", "decimals": 4, "unit": "℃", "category": "采样参数"},
        ]}
        self.connection_state = "disconnected"
        self.current_port = ""
        self.policy = {"enable": True, "timeout": 10, "unit": "分钟", "scope": "全部设备"}
        self.alarms = []

    def get_device(self, device_id=None):
        did = device_id or self.current_device_id
        return next((d for d in self.devices if d["id"] == did), None)

    def get_slave_id(self, device_id=None):
        return self.get_device(device_id)["slave_id"]

    def _cur_params(self, device_id=None):
        return self.params[device_id or self.current_device_id]

    def sample_params(self, device_id=None):
        return [p for p in self._cur_params(device_id) if p.get("category") == "采样参数"]

    def poll_params(self, device_id=None):
        return [p for p in self._cur_params(device_id) if p.get("category") == "采样参数" or p.get("status") == "是"]


class Capture:
    """协议输出的替身：记下写出去的每一行（推给界面的事件也在里面）"""

    def __init__(self):
        self.lines = []
        self._lock = threading.Lock()

    def write(self, text):
        with self._lock:
            self.lines.append(text)
        return len(text)

    def flush(self):
        pass

    def of(self, event):
        """到目前为止这种事件的所有消息"""
        with self._lock:
            return [json.loads(line) for line in self.lines if json.loads(line).get("event") == event]

    def wait_for(self, event, count=1, timeout=2.0):
        return wait_until(lambda: len(self.of(event)) >= count, timeout)


@pytest.fixture
def backend(monkeypatch, tmp_path):
    """一套隔离的后台：替身串口 + 假配置 + 临时历史库 + 临时的数据目录（config/ history/ 都在里面）"""
    root = tmp_path / "root"
    (root / "config").mkdir(parents=True)
    monkeypatch.setattr(sm_module.serial, "Serial", FakeSerial)
    monkeypatch.setattr(api, "store", FakeStore())
    monkeypatch.setattr(history_db, "_DB_DIR", str(root / "save"))
    monkeypatch.setattr(history_db, "DB_PATH", str(root / "save" / "history.db"))
    monkeypatch.setattr(paths, "app_root", lambda: str(root))
    out = Capture()
    server = rpc.RpcServer(out=out)
    state = SimpleNamespace(root=root, methods=api.build_methods(server), out=out, shutdown=server.on_shutdown)
    # 规矩：碰库之前核对库文件确实在临时目录里
    assert os.path.normcase(str(tmp_path)) in os.path.normcase(history_db.DB_PATH)
    yield state
    state.shutdown()


def frames(port=None):
    """替身串口到目前为止收到几帧。串口快断开时先把它抓住再传进来（断开之后串口管理器里就没有它了）"""
    return len((port or sm_module.serial_manager._serial).writes)


def error_of(method, params):
    with pytest.raises(rpc.RpcError) as caught:
        method(params)
    return caught.value


def auto_view(on, interval_ms, reason="", frame=None):
    """自动发送的现状（方法的返回值、serial.state 里的 auto_send）；事件比它多一个 reason"""
    return {"on": on, "interval_ms": interval_ms, "frame": frame, "reason": reason}


class TestAutoSendMethods:
    def test_it_needs_a_connection_and_a_sane_interval(self, backend):
        methods = backend.methods
        start = methods["serial.auto_start"]
        assert "串口未连接" in str(error_of(start, {"hex": "01", "interval_ms": 100}))
        methods["serial.connect"]({"port": "COM_FAKE"})
        for bad in ({"hex": "01", "interval_ms": 99}, {"hex": "01", "interval_ms": 100.5}, {"hex": "01", "interval_ms": True}):
            assert error_of(start, bad).code == rpc.INVALID_PARAMS
        assert error_of(start, {"hex": "ZZ"}).code == rpc.INVALID_PARAMS
        assert backend.out.of("serial.auto") == [] and frames() == 0, "参数不对就什么都没发生"

    def test_frames_go_out_and_the_ui_is_told(self, backend):
        methods, out = backend.methods, backend.out
        methods["serial.connect"]({"port": "COM_FAKE"})
        assert methods["serial.auto_start"]({"hex": "010300000001", "interval_ms": 100}) == {
            "on": True, "interval_ms": 100, "frame": None}
        assert wait_until(lambda: frames() >= 3)
        # 事件先说开了。终端里的行走 log.line：先是"自动发送已启动"，之后每一帧一行 TX（和轮询的帧一个路子）；
        # 提示行由后台发，才排在 TX 前面（事件是攒一批送给界面的，界面自己写的行会排到 TX 后面）
        assert out.of("serial.auto")[0]["params"] == auto_view(True, 100)
        assert out.wait_for("log.line", 4)
        assert out.of("log.line")[0]["params"] == {
            "direction": "info", "label": "INFO", "content": "自动发送已启动，间隔 100 ms"}
        assert out.of("log.line")[1]["params"] == {"direction": "tx", "label": "TX", "content": "01 03 00 00 00 01"}
        assert methods["serial.get_state"]({})["auto_send"] == {"on": True, "interval_ms": 100, "frame": None}
        # 自动发出去的帧也进串口日志文件；提示行不进
        log_text = read_text(methods["serial_log.save_now"]({})["path"])
        assert log_text.count("  TX  01 03 00 00 00 01") >= 3 and "INFO" not in log_text

        assert methods["serial.auto_stop"]({}) == {"on": False, "interval_ms": 100, "frame": None}
        assert out.wait_for("serial.auto", 2) and out.of("serial.auto")[1]["params"] == auto_view(False, 100)
        assert out.of("log.line")[-1]["params"] == {"direction": "info", "label": "INFO", "content": "自动发送已停止"}
        assert methods["serial.get_state"]({})["auto_send"]["on"] is False
        count = frames()
        time.sleep(0.3)
        assert frames() == count, "关掉之后不再发"
        methods["serial.auto_stop"]({})  # 再关一次不报错

    def test_disconnecting_stops_it_and_says_why(self, backend):
        methods, out = backend.methods, backend.out
        methods["serial.connect"]({"port": "COM_FAKE"})
        port = sm_module.serial_manager._serial
        methods["serial.auto_start"]({"hex": "01", "interval_ms": 1000})
        methods["serial.disconnect"]({})
        assert out.wait_for("serial.auto", 2)
        assert out.of("serial.auto")[1]["params"] == auto_view(False, 1000, "串口已断开")
        assert out.of("log.line")[-1]["params"] == {
            "direction": "info", "label": "INFO", "content": "自动发送已停止（串口已断开）"}
        assert methods["serial.get_state"]({})["auto_send"]["on"] is False
        count = frames(port)
        time.sleep(0.3)
        assert frames(port) == count

    def test_the_interval_can_be_changed_while_it_runs(self, backend):
        methods, out = backend.methods, backend.out
        methods["serial.connect"]({"port": "COM_FAKE"})
        methods["serial.auto_start"]({"hex": "01"})  # 不给间隔就是 1000
        assert wait_until(lambda: frames() >= 1) and frames() == 1, "打开就先发一帧"
        assert methods["serial.auto_set_interval"]({"interval_ms": 100}) == {"on": True, "interval_ms": 100, "frame": None}
        assert out.of("serial.auto")[-1]["params"] == auto_view(True, 100)
        assert wait_until(lambda: frames() >= 3)
        assert error_of(methods["serial.auto_set_interval"], {"interval_ms": 1}).code == rpc.INVALID_PARAMS

    def test_a_frame_that_can_not_be_written_stops_it(self, backend, monkeypatch):
        monkeypatch.setattr(sm_module.serial, "Serial", DeadSerial)
        methods, out = backend.methods, backend.out
        methods["serial.connect"]({"port": "COM_FAKE"})
        methods["serial.auto_start"]({"hex": "01", "interval_ms": 100})
        assert out.wait_for("serial.auto", 2)
        assert out.of("serial.auto")[1]["params"] == auto_view(False, 100, "发送失败")
        assert out.of("log.line")[-1]["params"] == {
            "direction": "info", "label": "INFO", "content": "自动发送已停止（发送失败）"}
        assert methods["serial.get_state"]({})["auto_send"]["on"] is False

    def test_shutdown_stops_it(self, monkeypatch, tmp_path):
        """收尾时停掉自动发送（后台进程退出）。这里不用 backend 那一套：它的收尾会在测试结束时再调一遍"""
        monkeypatch.setattr(sm_module.serial, "Serial", FakeSerial)
        monkeypatch.setattr(api, "store", FakeStore())
        monkeypatch.setattr(paths, "app_root", lambda: str(tmp_path))
        out = Capture()
        server = rpc.RpcServer(out=out)
        methods = api.build_methods(server)
        methods["serial.connect"]({"port": "COM_FAKE"})
        port = sm_module.serial_manager._serial
        methods["serial.auto_start"]({"hex": "01", "interval_ms": 100})
        assert wait_until(lambda: frames(port) >= 2)
        server.on_shutdown()
        count = frames(port)
        time.sleep(0.3)
        assert frames(port) == count


class TestSendHistoryMethods:
    def test_a_frame_sent_with_its_text_is_recorded(self, backend):
        methods = backend.methods
        methods["serial.connect"]({"port": "COM_FAKE"})
        methods["serial.send"]({"hex": "01 03", "text": "01 03", "format": "HEX", "ending": "无"})
        methods["serial.send"]({"hex": "41542b5645523f0d0a", "text": "AT+VER?", "format": "ASCII", "ending": "\\r\\n"})
        assert methods["serial.send_history"]({}) == {"items": [
            {"text": "AT+VER?", "fmt": "ASCII", "ending": "\\r\\n"},
            {"text": "01 03", "fmt": "HEX", "ending": "无"},
        ]}

    def test_only_hex_is_not_recorded(self, backend):
        """只给 hex（轮询、别处的调用）不进发送历史"""
        methods = backend.methods
        methods["serial.connect"]({"port": "COM_FAKE"})
        methods["serial.send"]({"hex": "01 03"})
        methods["serial.send"]({"hex": "01 03", "text": "   "})
        assert methods["serial.send_history"]({}) == {"items": []}
        assert not os.path.exists(backend.root / "config" / "send_history.json")

    def test_a_bad_format_or_ending_is_rejected_before_sending(self, backend):
        methods = backend.methods
        methods["serial.connect"]({"port": "COM_FAKE"})
        for bad in ({"hex": "01", "text": "01", "format": "hex"}, {"hex": "01", "text": "01", "ending": "CRLF"}):
            assert error_of(methods["serial.send"], bad).code == rpc.INVALID_PARAMS
            assert error_of(methods["serial.auto_start"], {**bad, "interval_ms": 100}).code == rpc.INVALID_PARAMS
        assert frames() == 0 and methods["serial.send_history"]({})["items"] == []

    def test_the_frame_of_auto_send_is_recorded_once_and_shown_in_the_state(self, backend):
        """自动发送的那一条记进发送历史（只记一次）；正在发的那一帧的样子随现状给界面，重新加载界面之后发送栏还显示它"""
        methods = backend.methods
        methods["serial.connect"]({"port": "COM_FAKE"})
        frame = {"text": "01 31", "fmt": "HEX", "ending": "无"}
        assert methods["serial.auto_start"]({"hex": "0131", "text": "01 31", "interval_ms": 1000}) == {
            "on": True, "interval_ms": 1000, "frame": frame}
        assert methods["serial.get_state"]({})["auto_send"]["frame"] == frame
        methods["serial.auto_stop"]({})
        assert methods["serial.send_history"]({})["items"] == [frame]

    def test_the_same_text_is_moved_up_not_duplicated(self, backend):
        methods = backend.methods
        methods["serial.connect"]({"port": "COM_FAKE"})
        for text in ("A", "B", "A"):
            methods["serial.send"]({"hex": "01", "text": text})
        assert [item["text"] for item in methods["serial.send_history"]({})["items"]] == ["A", "B"]

    def test_remove_and_clear(self, backend):
        methods = backend.methods
        methods["serial.connect"]({"port": "COM_FAKE"})
        methods["serial.send"]({"hex": "01", "text": "A"})
        methods["serial.send"]({"hex": "01", "text": "B"})
        assert [item["text"] for item in methods["serial.send_history_remove"]({"text": "A"})["items"]] == ["B"]
        assert methods["serial.send_history_clear"]({}) == {"items": []}
        assert json.loads(read_text(backend.root / "config" / "send_history.json")) == []

    def test_history_left_by_the_old_ui_is_still_there_and_written_in_the_same_format(self, backend):
        """数据目录里旧界面留的 send_history.json：读得出来，新记的按同一种格式写回去"""
        path = backend.root / "config" / "send_history.json"
        old = [{"text": "01 03 00 00 00 01", "fmt": "HEX", "ending": "无"}, "AT+VER?"]
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(old, handle, ensure_ascii=False, indent=2)
        methods = backend.methods
        assert methods["serial.send_history"]({})["items"] == [
            {"text": "01 03 00 00 00 01", "fmt": "HEX", "ending": "无"}, {"text": "AT+VER?", "fmt": "HEX", "ending": "无"}]
        methods["serial.connect"]({"port": "COM_FAKE"})
        methods["serial.send"]({"hex": "0104", "text": "01 04"})
        with open(path, encoding="utf-8") as handle:
            assert json.load(handle) == [{"text": "01 04", "fmt": "HEX", "ending": "无"}] + [
                {"text": "01 03 00 00 00 01", "fmt": "HEX", "ending": "无"},
                {"text": "AT+VER?", "fmt": "HEX", "ending": "无"},
            ]
