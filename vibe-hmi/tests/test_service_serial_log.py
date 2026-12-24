"""
串口原始日志自动保存的测试（src/service/serial_log.py，以及 api.py 里对应的四个方法和接线；2026-12-17）。
2026-12-23 起文件跟着终端的 ASCII / HEX 开关走（TestDisplay）：所以只管分帧、自动保存的那些测试先把记录器切到 HEX——
它们的假帧（"AB CD"、"AA AA …"）正好能按 GBK 解成文字。

前一半只测记录器：目录都在临时目录里，不碰 config/ history/。
后一半走方法表：串口用替身，配置用内存里的假 store，历史库和数据目录（config/ save/ history/）都指到临时目录。

运行：
    cd vibe-hmi
    .venv/Scripts/python.exe -m pytest tests/test_service_serial_log.py -v
"""
import json
import os
import re
import struct
import threading
import time
from datetime import datetime
from types import SimpleNamespace

import pytest

from src import history_db, paths
from src import store as store_module
from src.protocol import modbus_protocol as mp
from src.serial import serial_manager as sm_module
from src.service import api, rpc
from src.service.serial_log import (
    DEFAULT_DISPLAY, DEFAULTS, DISPLAY_MODES, MAX_FRAME_BYTES, MB_CHOICES, SerialLog, line_size, now_text, spaced_hex, text_of,
)

LIMIT_1MB = 1024 * 1024


def read_text(path):
    with open(path, encoding="utf-8") as handle:
        return handle.read()


def log_names(folder):
    """目录里的串口日志文件名（目录还没有就是空的）"""
    try:
        return sorted(name for name in os.listdir(folder) if name.startswith("serial_log_"))
    except OSError:
        return []


def feed(recorder, count, size=2000, start=0):
    """记 count 行，每行的内容约 size 个字符（"序号 + AAA…"），返回每行的内容"""
    contents = []
    for i in range(start, start + count):
        head = f"{i:08d} "
        content = head + "A" * max(0, size - len(head))
        recorder.record("tx", "TX", content)
        contents.append(content)
    return contents


@pytest.fixture
def log(tmp_path):
    """一个指向临时目录的记录器，和它报出来的"写完了"（自动保存才会报）"""
    reported = []
    history = tmp_path / "history"
    settings = tmp_path / "config" / "serial_log.json"
    recorder = SerialLog(str(history), str(settings), on_saved=reported.append)
    return SimpleNamespace(recorder=recorder, history=history, settings=settings, reported=reported)


class TestHelpers:
    def test_line_size_and_spaced_hex(self):
        assert line_size("2026-12-17 09:15:00.000", "tx", "TX", "01 03") == 23 + 2 + 2 + 5 + 8
        assert spaced_hex("0103AB") == "01 03 AB" and spaced_hex("") == ""
        assert now_text(datetime(2026, 12, 17, 9, 15, 0, 123456)) == "2026-12-17 09:15:00.123"
        # 终端选 ASCII 时文件里会有汉字：按写进文件的 UTF-8 字节数（一个汉字 3 个），不然一档会估小
        assert line_size("2026-12-17 09:15:00.000", "rx", "RX", "中国") == 23 + 2 + 2 + 6 + 8

    def test_text_of_follows_the_terminal_rule(self):
        """和终端里"是不是文字帧"一个规矩：按 GBK 解得开、不带控制字符（制表、回车、换行除外）才是文字"""
        assert text_of(spaced_hex("54454D503D32352E330D0A")) == "TEMP=25.3\\r\\n"  # 回车、换行写成符号，一帧还是一行
        assert text_of(spaced_hex("D6D0B9FA")) == "中国"
        assert text_of("09") == "\t"  # 制表符照留
        assert text_of("01 03 02 00 2B") == "01 03 02 00 2B"  # Modbus 帧：带控制字符，不是文字
        assert text_of("41 42 FF") == "41 42 FF"  # 解不开的字节
        assert text_of("不是 HEX") == "不是 HEX"  # 本来就不是帧，原样给回


class TestSettings:
    def test_defaults_when_there_is_no_file(self, log):
        assert log.recorder.settings == DEFAULTS
        assert log.recorder.status()["choices"] == list(MB_CHOICES) == [1, 5, 10, 20, 50]

    def test_update_is_written_and_read_back(self, log):
        status = log.recorder.update_settings(auto_save=False, max_mb=5)
        assert (status["auto_save"], status["max_mb"], status["max_bytes"]) == (False, 5, 5 * LIMIT_1MB)
        assert json.loads(read_text(log.settings)) == {"auto_save": False, "max_mb": 5}
        assert SerialLog(str(log.history), str(log.settings)).settings == {"auto_save": False, "max_mb": 5}
        # 只给一个，另一个不变
        assert log.recorder.update_settings(max_mb=20)["auto_save"] is False

    def test_broken_file_falls_back_to_defaults(self, log):
        log.settings.parent.mkdir(parents=True)
        log.settings.write_text("不是 json", encoding="utf-8")
        assert SerialLog(str(log.history), str(log.settings)).settings == DEFAULTS
        log.settings.write_text(json.dumps({"auto_save": "yes", "max_mb": 3}), encoding="utf-8")
        assert SerialLog(str(log.history), str(log.settings)).settings == DEFAULTS


class TestSave:
    def test_save_now_writes_the_old_format_and_clears(self, log):
        when = datetime(2026, 12, 17, 9, 15, 0)
        log.recorder.record("tx", "TX", "01 03 00 00 00 01", now=when)
        log.recorder.record("rx", "RX", "01 03 02 00 2B", now=when)
        info = log.recorder.save_now()
        assert info["ok"] is True and info["auto"] is False and info["lines"] == 2
        # 文件名是保存那一刻的时间（同旧界面），系统设置页的清理按它算
        assert re.fullmatch(r"serial_log_\d{4}-\d\d-\d\d_\d\d\d\d\d\d\.txt", info["name"]) and info["bytes"] > 0
        assert read_text(info["path"]) == (
            "2026-12-17 09:15:00.000  TX  01 03 00 00 00 01\n2026-12-17 09:15:00.000  RX  01 03 02 00 2B")
        # 写完清空：没有可存的了；手动保存不报事件（界面自己给反馈）
        assert log.recorder.save_now() is None and log.reported == []
        assert log.recorder.status()["buffered"] == 0

    def test_two_saves_in_one_second_get_different_names(self, log):
        log.recorder.record("tx", "TX", "01")
        first = log.recorder.save_now()
        log.recorder.record("tx", "TX", "02")
        second = log.recorder.save_now()
        assert first["name"] != second["name"] and len(log_names(log.history)) == 2
        # 文件名还是系统设置页认得的那种
        assert second["name"].startswith("serial_log_20") and second["name"].endswith(".txt")

    def test_auto_save_writes_when_one_chunk_is_full(self, log):
        log.recorder.update_settings(max_mb=1)
        for _ in range(2000):
            log.recorder.record("tx", "TX", "A" * 2000)
            if log.reported:
                break
        assert len(log.reported) == 1 and log.reported[0]["ok"] is True and log.reported[0]["auto"] is True
        info = log.reported[0]
        # 文件比一档略小（每行数出来的比写出来的多 6 个字节），不会差太多
        assert LIMIT_1MB * 0.9 <= info["bytes"] < LIMIT_1MB * 1.05
        text = read_text(info["path"])
        assert text.count("\n") == info["lines"] - 1
        assert log.recorder.status()["buffered"] < LIMIT_1MB

    def test_manual_save_clears_so_no_line_is_written_twice(self, log):
        log.recorder.update_settings(max_mb=1)
        log.recorder.set_display("hex")  # "BBBB…" 能解成文字，这一条只管"保存完清空"，按 HEX 记
        first_lines = feed(log.recorder, 10)
        first = log.recorder.save_now()
        for _ in range(2000):
            log.recorder.record("rx", "RX", "B" * 2000)
            if log.reported:
                break
        second = log.reported[0]
        second_text = read_text(second["path"])
        assert first_lines[-1] in read_text(first["path"])
        assert first_lines[-1] not in second_text
        assert len(second_text.split("\n")) == second["lines"] and "B" * 2000 in second_text

    def test_off_keeps_only_the_latest_chunk_and_nothing_is_written(self, log):
        log.recorder.update_settings(auto_save=False, max_mb=1)
        contents = feed(log.recorder, 1500, size=2000)  # 约 3 MB
        assert log.reported == [] and log_names(log.history) == []
        assert 0 < log.recorder.status()["buffered"] <= LIMIT_1MB
        info = log.recorder.save_now()
        lines = read_text(info["path"]).split("\n")
        assert lines[-1].endswith(contents[-1]), "最近的一行还在"
        assert lines[0].endswith(contents[len(contents) - info["lines"]]), "留下的是连着的最后一段"
        assert info["lines"] < len(contents), "最早的那一段已经丢掉了"

    def test_write_failure_is_reported_once_and_lines_are_kept(self, log, monkeypatch):
        monkeypatch.setattr("src.service.serial_log.RETRY_S", 0.0)
        log.history.write_text("这不是目录", encoding="utf-8")  # history 是个文件：建不了目录、写不了
        log.recorder.update_settings(max_mb=1)
        for _ in range(2000):
            log.recorder.record("tx", "TX", "C" * 2000)
            if log.reported:
                break
        assert len(log.reported) == 1 and log.reported[0]["ok"] is False and "串口日志写不进" in log.reported[0]["error"]
        for _ in range(100):
            log.recorder.record("tx", "TX", "C" * 2000)
        assert len(log.reported) == 1, "连着失败只报一次"
        assert log.recorder.status()["last_error"].startswith("串口日志写不进")
        assert log.recorder.status()["buffered"] >= LIMIT_1MB, "写不进去的行留着"
        # 目录能用了：下一行到来就补写出去
        log.history.unlink()
        log.recorder.record("tx", "TX", "D")
        assert log.reported[-1]["ok"] is True and len(log_names(log.history)) == 1
        assert log.recorder.status()["last_error"] == ""

    def test_memory_does_not_grow_without_limit_when_writes_keep_failing(self, log, monkeypatch):
        monkeypatch.setattr("src.service.serial_log.RETRY_S", 1000.0)
        log.history.write_text("这不是目录", encoding="utf-8")
        log.recorder.update_settings(max_mb=1)
        feed(log.recorder, 3000, size=2000)  # 约 6 MB
        assert log.recorder.status()["buffered"] < 4 * LIMIT_1MB + 3000

    def test_manual_save_failure_comes_back_as_ok_false(self, log):
        log.history.write_text("这不是目录", encoding="utf-8")
        log.recorder.record("tx", "TX", "01")
        info = log.recorder.save_now()
        assert info["ok"] is False and "串口日志写不进" in info["error"]
        assert log.reported == []


class TestUnsolicitedData:
    def wait_buffered(self, recorder, at_least=1, timeout=2.0):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if recorder.status()["buffered"] >= at_least:
                return True
            time.sleep(0.01)
        return False

    def test_chunks_within_silence_are_one_frame(self, log):
        log.recorder.push_rx("0103")
        log.recorder.push_rx("abcd")
        assert self.wait_buffered(log.recorder)
        info = log.recorder.save_now()
        assert read_text(info["path"]).endswith("  RX  01 03 AB CD") and info["lines"] == 1

    def test_a_pause_splits_frames(self, log):
        log.recorder.set_display("hex")  # "AB CD" 能解成文字；这一条只管分帧
        log.recorder.push_rx("0103")
        time.sleep(0.09)
        log.recorder.push_rx("abcd")
        time.sleep(0.15)  # 第二段静默够了，定时器把它当成第二帧
        lines = read_text(log.recorder.save_now()["path"]).split("\n")
        assert [line.split("  ")[-1] for line in lines] == ["01 03", "AB CD"]

    def test_flush_pending_takes_the_rest(self, log):
        log.recorder.push_rx("0103")
        log.recorder.flush_pending()
        info = log.recorder.save_now()
        assert read_text(info["path"]).endswith("  RX  01 03")

    def test_a_frame_is_cut_at_4096_bytes(self, log):
        log.recorder.set_display("hex")  # 全是 AA、BB 的帧能解成文字；这一条只管 4096 字节处切开
        log.recorder.push_rx("AA" * MAX_FRAME_BYTES)
        log.recorder.push_rx("BB" * 4)
        log.recorder.flush_pending()
        lines = read_text(log.recorder.save_now()["path"]).split("\n")
        assert len(lines) == 2 and lines[0].endswith("AA") and lines[1].endswith("BB BB BB BB")

    def test_rx_frames_auto_save_too(self, log):
        log.recorder.update_settings(max_mb=1)
        log.recorder.set_display("hex")  # "CC CC …" 能解成文字；这一条只管设备推上来的帧也会自动保存
        for _ in range(2000):
            log.recorder.push_rx("CC" * 600)
            time.sleep(0.001)
            if log.reported:
                break
        assert log.reported and log.reported[0]["auto"] is True


class TestDisplay:
    """文件跟着终端的 ASCII / HEX 开关走（2026-12-23 用户定的）"""
    TEXT = spaced_hex("54454D503D32352E330D0A")  # "TEMP=25.3\r\n"
    BINARY = "01 03 02 00 2B"  # Modbus 的回包：带控制字符，解不成文字

    def test_defaults_to_ascii_like_the_terminal(self, log):
        assert log.recorder.status()["display"] == "ascii" == DEFAULT_DISPLAY
        assert DISPLAY_MODES == ("ascii", "hex")

    def test_ascii_writes_text_frames_as_text_and_binary_as_hex(self, log):
        log.recorder.record("tx", "TX", self.TEXT)
        log.recorder.record("rx", "RX", self.BINARY)
        lines = read_text(log.recorder.save_now()["path"]).split("\n")
        assert [line.split("  ", 2)[2] for line in lines] == ["TEMP=25.3\\r\\n", "01 03 02 00 2B"]
        # 攒了多少按写进去的文字算（13 个字符），不是按 HEX 的 32 个
        log.recorder.record("tx", "TX", self.TEXT)
        assert log.recorder.status()["buffered"] == 23 + 2 + 2 + 13 + 8

    def test_hex_writes_hex(self, log):
        log.recorder.set_display("hex")
        assert log.recorder.status()["display"] == "hex"
        log.recorder.record("tx", "TX", self.TEXT)
        assert read_text(log.recorder.save_now()["path"]).endswith("  TX  " + self.TEXT)

    def test_each_frame_follows_the_switch_at_that_moment(self, log):
        """一个文件里两种都可能有：每一帧按记下它那一刻的开关写"""
        log.recorder.record("tx", "TX", self.TEXT)
        log.recorder.set_display("hex")
        log.recorder.record("tx", "TX", self.TEXT)
        log.recorder.set_display("ascii")
        log.recorder.record("tx", "TX", self.TEXT)
        lines = read_text(log.recorder.save_now()["path"]).split("\n")
        assert [line.endswith("TEMP=25.3\\r\\n") for line in lines] == [True, False, True]
        assert lines[1].endswith(self.TEXT)

    def test_pushed_bytes_follow_the_switch_too(self, log):
        log.recorder.push_rx("D6D0B9FA")
        log.recorder.flush_pending()
        log.recorder.set_display("hex")
        log.recorder.push_rx("D6D0B9FA")
        log.recorder.flush_pending()
        lines = read_text(log.recorder.save_now()["path"]).split("\n")
        assert lines[0].endswith("  RX  中国") and lines[1].endswith("  RX  D6 D0 B9 FA")

    def test_newlines_in_a_frame_do_not_split_the_line(self, log):
        """文字帧里的回车、换行写成 \r \n：文件里一帧还是一行"""
        log.recorder.record("rx", "RX", spaced_hex("0D0A41420D430D0A"))
        text = read_text(log.recorder.save_now()["path"])
        assert len(text.split("\n")) == 1 and text.endswith("  RX  \\r\\nAB\\rC\\r\\n")


class TestClose:
    def test_close_flushes_when_auto_save_is_on(self, log):
        log.recorder.record("tx", "TX", "01")
        info = log.recorder.close(flush=True)
        assert info["ok"] is True and info["auto"] is True and len(log_names(log.history)) == 1
        assert log.reported == [], "收尾时写的那个文件不用再告诉界面（界面快没了）"
        assert log.recorder.record("tx", "TX", "02") is None and log.recorder.status()["buffered"] == 0

    def test_close_writes_nothing_when_auto_save_is_off(self, log):
        log.recorder.update_settings(auto_save=False)
        log.recorder.record("tx", "TX", "01")
        assert log.recorder.close(flush=True) is None and log_names(log.history) == []

    def test_close_without_flush_writes_nothing(self, log):
        log.recorder.record("tx", "TX", "01")
        assert log.recorder.close() is None and log_names(log.history) == []


# ===== 方法表 =====

class FakeSerial:
    """替身串口：能打开，永远不回数据（除非测试往 rx 里放）"""

    def __init__(self, **kwargs):
        self.portstr = kwargs.get("port")
        self.is_open = True
        self.rx = bytearray()

    @property
    def in_waiting(self):
        return len(self.rx)

    def read(self, n):
        data = bytes(self.rx[:n])
        del self.rx[:n]
        return data

    def write(self, data):
        return len(data)

    def flush(self):
        pass

    def close(self):
        self.is_open = False


class EchoSerial(FakeSerial):
    """替身串口：对 Modbus 读请求过 5 毫秒回一帧合法响应（float32 = 12.5）"""

    VALUE = 12.5

    def write(self, data):
        threading.Timer(0.005, self._respond, args=(bytes(data),)).start()
        return len(data)

    def _respond(self, request):
        if len(request) >= 8 and request[0] == 1 and request[1] == 0x03:
            payload = list(struct.pack(">f", self.VALUE))
            self.rx += bytes(mp.append_crc([request[0], 0x03, len(payload)] + payload))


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

    def wait_for(self, predicate, timeout=2.0):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            with self._lock:
                for line in list(self.lines):
                    message = json.loads(line)
                    if predicate(message):
                        return message
            time.sleep(0.005)
        return None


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
    monkeypatch.setitem(mp.CONFIG, "timeout_ms", 80)
    monkeypatch.setitem(mp.CONFIG, "max_retries", 0)
    out = Capture()
    server = rpc.RpcServer(out=out)
    state = SimpleNamespace(root=root, methods=api.build_methods(server), out=out, shutdown=server.on_shutdown)
    # 规矩：碰库之前核对库文件确实在临时目录里
    assert os.path.normcase(str(tmp_path)) in os.path.normcase(history_db.DB_PATH)
    yield state
    state.shutdown()


def error_of(method, params):
    with pytest.raises(rpc.RpcError) as caught:
        method(params)
    return caught.value


class TestSerialLogMethods:
    def test_get_reports_defaults_and_counts_files(self, backend):
        methods = backend.methods
        status = methods["serial_log.get"]({})
        assert status["auto_save"] is True and status["max_mb"] == 10 and status["choices"] == [1, 5, 10, 20, 50]
        assert (status["files"], status["bytes"], status["last"], status["buffered"], status["last_error"]) == (0, 0, "", 0, "")
        assert os.path.normcase(status["dir"]) == os.path.normcase(str(backend.root / "history"))
        # 目录里原有的日志（旧界面存的、别处拷来的）也算得进来；名字不对的文件不算
        history = backend.root / "history"
        history.mkdir()
        (history / "serial_log_2026-11-25_165036.txt").write_bytes(b"0" * 45739)
        (history / "别的文件.txt").write_bytes(b"0" * 10)
        status = methods["serial_log.get"]({})
        assert (status["files"], status["bytes"], status["last"]) == (1, 45739, "serial_log_2026-11-25_165036.txt")

    def test_set_settings_checks_its_arguments(self, backend):
        methods = backend.methods
        assert error_of(methods["serial_log.set_settings"], {"auto_save": "yes"}).code == rpc.INVALID_PARAMS
        assert error_of(methods["serial_log.set_settings"], {"max_mb": 3}).code == rpc.INVALID_PARAMS
        assert error_of(methods["serial_log.set_settings"], {"max_mb": True}).code == rpc.INVALID_PARAMS
        assert error_of(methods["serial_log.set_settings"], {}).code == rpc.INVALID_PARAMS
        assert error_of(methods["serial_log.set_settings"], {"auto_save": 1}).code == rpc.INVALID_PARAMS
        status = methods["serial_log.set_settings"]({"auto_save": False, "max_mb": 20})
        assert status["auto_save"] is False and status["max_mb"] == 20
        with open(backend.root / "config" / "serial_log.json", encoding="utf-8") as handle:
            assert json.load(handle) == {"auto_save": False, "max_mb": 20}

    def test_save_now_without_anything_to_save_is_an_error(self, backend):
        error = error_of(backend.methods["serial_log.save_now"], {})
        assert "还没有可保存的串口数据" in str(error)

    def test_a_frame_sent_by_hand_is_recorded(self, backend):
        methods = backend.methods
        methods["serial.connect"]({"port": "COM_FAKE"})
        methods["serial.send"]({"hex": "010300000001"})
        info = methods["serial_log.save_now"]({})
        assert info["ok"] is True and info["lines"] == 1 and os.path.isfile(info["path"])
        assert read_text(info["path"]).endswith("  TX  01 03 00 00 00 01")

    def test_data_the_device_pushes_is_recorded(self, backend):
        methods = backend.methods
        methods["serial_log.set_display"]({"display": "hex"})  # "AB CD" 能解成文字；这一条只管设备推上来的字节也进文件
        methods["serial.connect"]({"port": "COM_FAKE"})
        sm_module.serial_manager._serial.rx += b"\xab\xcd"
        deadline = time.monotonic() + 2
        while methods["serial_log.get"]({})["buffered"] == 0 and time.monotonic() < deadline:
            time.sleep(0.01)
        info = methods["serial_log.save_now"]({})
        assert read_text(info["path"]).endswith("  RX  AB CD")

    def test_polling_frames_are_recorded(self, backend, monkeypatch):
        monkeypatch.setattr(sm_module.serial, "Serial", EchoSerial)
        methods, out = backend.methods, backend.out
        methods["serial.connect"]({"port": "COM_FAKE"})
        methods["poll.start"]({"interval_s": 0.2})
        try:
            assert out.wait_for(lambda m: m.get("event") == "log.line" and m["params"]["label"] == "RX")
        finally:
            methods["poll.stop"]({})
        text = read_text(methods["serial_log.save_now"]({})["path"])
        assert "  TX  01 03 03 E8 00 02" in text and "  RX  01 03 04 41 48 00 00" in text

    def test_diagnostics_are_not_recorded(self, backend):
        """设备不回话：协议层报超时，那是诊断信息，不进串口日志文件；发出去的请求照样记"""
        methods, out = backend.methods, backend.out
        methods["serial.connect"]({"port": "COM_FAKE"})
        methods["poll.start"]({"interval_s": 0.2})
        try:
            assert out.wait_for(lambda m: m.get("event") == "log.line" and m["params"]["label"] == "TIMEOUT")
        finally:
            methods["poll.stop"]({})
        text = read_text(methods["serial_log.save_now"]({})["path"])
        assert "  TX  " in text and "TIMEOUT" not in text

    def test_auto_save_tells_the_ui(self, backend):
        methods, out = backend.methods, backend.out
        methods["serial_log.set_display"]({"display": "hex"})  # "AB AB …" 能解成文字；这一条只管自动保存发事件
        methods["serial_log.set_settings"]({"max_mb": 1})
        methods["serial.connect"]({"port": "COM_FAKE"})
        chunk = "AB " * 1000
        for _ in range(600):
            methods["serial.send"]({"hex": chunk})
            if methods["serial_log.get"]({})["files"] >= 1:
                break
        event = out.wait_for(lambda m: m.get("event") == "serial_log.saved")
        assert event is not None, "攒够一档应该自动保存并发事件"
        params = event["params"]
        assert params["ok"] is True and params["auto"] is True and params["lines"] > 0 and params["bytes"] > 0
        assert os.path.isfile(params["path"])

    def test_set_display_checks_its_argument(self, backend):
        methods = backend.methods
        assert methods["serial_log.get"]({})["display"] == "ascii"
        for bad in ("ASCII", "text", "", None, True, 1):
            assert error_of(methods["serial_log.set_display"], {"display": bad}).code == rpc.INVALID_PARAMS
        assert error_of(methods["serial_log.set_display"], {}).code == rpc.INVALID_PARAMS
        assert methods["serial_log.set_display"]({"display": "hex"})["display"] == "hex"
        assert methods["serial_log.get"]({})["display"] == "hex"
        # 它跟着界面终端的开关走，不是设置：不进配置文件
        assert not (backend.root / "config" / "serial_log.json").exists()

    def test_the_file_follows_the_terminal_switch(self, backend, monkeypatch):
        """终端选着 ASCII（默认）：手发的 "TEMP=25.3" 和轮询收回的帧里，文字帧写文字、Modbus 帧还是 HEX；切到 HEX 后都写 HEX"""
        monkeypatch.setattr(sm_module.serial, "Serial", EchoSerial)
        methods = backend.methods
        methods["serial.connect"]({"port": "COM_FAKE"})
        methods["serial.send"]({"hex": "54454D503D32352E330D0A"})
        methods["poll.start"]({"interval_s": 0.2})
        try:
            assert backend.out.wait_for(lambda m: m.get("event") == "log.line" and m["params"]["label"] == "RX")
        finally:
            methods["poll.stop"]({})
        lines = [line.split("  ", 2)[1:] for line in read_text(methods["serial_log.save_now"]({})["path"]).split("\n")]
        assert lines[0] == ["TX", "TEMP=25.3\\r\\n"]
        assert lines[1][0] == "TX" and lines[1][1].startswith("01 03 03 E8 00 02 ")  # 轮询发出去的、收回来的还是 HEX
        assert lines[2][0] == "RX" and lines[2][1].startswith("01 03 04 41 48 00 00 ") and re.fullmatch(r"[0-9A-F ]+", lines[2][1])
        methods["serial_log.set_display"]({"display": "hex"})
        methods["serial.send"]({"hex": "54454D503D32352E330D0A"})
        lines = [line.split("  ", 2)[1:] for line in read_text(methods["serial_log.save_now"]({})["path"]).split("\n")]
        assert lines == [["TX", "54 45 4D 50 3D 32 35 2E 33 0D 0A"]]

    def test_shutdown_writes_only_when_the_process_entry_asks_for_it(self, monkeypatch, tmp_path):
        monkeypatch.setattr(sm_module.serial, "Serial", FakeSerial)
        monkeypatch.setattr(api, "store", FakeStore())
        monkeypatch.setattr(paths, "app_root", lambda: str(tmp_path))
        for flush in (False, True):
            out = Capture()
            server = rpc.RpcServer(out=out)
            methods = api.build_methods(server, flush_serial_log=flush)
            methods["serial.connect"]({"port": "COM_FAKE"})
            methods["serial.send"]({"hex": "01"})
            server.on_shutdown()
            assert len(log_names(tmp_path / "history")) == (1 if flush else 0)
