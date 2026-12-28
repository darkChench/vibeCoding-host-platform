"""
串口管理器统计测试

验证通信统计（丢包率等）按"连接会话"统计：新建连接清零，
连接失败/断开后保留上次会话数据。用替身串口模拟，不依赖真实硬件。

运行：
    cd vibe-hmi
    .venv/Scripts/python.exe -m pytest tests/test_serial_manager.py -v
"""
import pytest

import src.serial.serial_manager as sm_module
from src.protocol.modbus_protocol import append_crc, build_read_frame, build_write_multiple_frame, verify_crc
from src.serial.serial_manager import SerialManager


class FakeSerial:
    """替身串口：模拟一个已打开、永远无数据的 COM 口。"""

    def __init__(self, **kwargs):
        self.is_open = True
        self.in_waiting = 0
        self.port = kwargs.get("port")

    def read(self, n):
        return b""

    def write(self, data):
        return len(data)

    def flush(self):
        pass

    def close(self):
        self.is_open = False


class BrokenSerial:
    """替身串口：打开即失败（端口不存在）。"""

    def __init__(self, **kwargs):
        raise sm_module.serial.SerialException("could not open port 'COM_NONE'")


def _fake_bad_session(m: SerialManager):
    """伪造一段丢包率 100% 的历史会话（协议层每次请求失败都会累加这些计数器）。"""
    m.tx_frames = 100
    m.tx_failures = 100
    m.tx_bytes = 800
    m.rx_bytes = 0
    m.rx_frames = 0
    m.crc_errors = 3


class TestStatsResetOnReconnect:
    def test_reconnect_resets_stats(self, monkeypatch):
        """复现用户症状：上次连接丢包率 100%，断开重连后统计应清零。"""
        monkeypatch.setattr(sm_module.serial, "Serial", FakeSerial)
        m = SerialManager()
        assert m.connect("COM_FAKE")
        _fake_bad_session(m)

        m.disconnect()
        assert m.connect("COM_FAKE")

        stats = m.get_stats()
        assert stats["tx_frames"] == 0
        assert stats["tx_failures"] == 0
        assert stats["crc_errors"] == 0
        assert stats["tx_bytes"] == 0
        m.disconnect()

    def test_failed_connect_keeps_last_session_stats(self, monkeypatch):
        """连接失败不清零：上次会话的统计保留供查看。"""
        monkeypatch.setattr(sm_module.serial, "Serial", FakeSerial)
        m = SerialManager()
        assert m.connect("COM_FAKE")
        _fake_bad_session(m)
        m.disconnect()

        monkeypatch.setattr(sm_module.serial, "Serial", BrokenSerial)
        assert not m.connect("COM_NONE")

        stats = m.get_stats()
        assert stats["tx_frames"] == 100
        assert stats["tx_failures"] == 100


class ScriptedSerial(FakeSerial):
    """替身串口：每写出去一帧，回包马上整帧到齐（replies 按次序给）；stale 是一开始就堆在接收缓冲里的残留。
    sent 记发出去的请求，events 记读、写的先后（2026-12-25 加的）"""

    def __init__(self, replies=(), stale=b"", **line):
        self.is_open = True
        self.port = None
        self.replies = list(replies)
        self.buffer = bytearray(stale)
        self.sent = []
        self.events = []
        self.baudrate = line.get("baudrate", 115200)
        self.bytesize = line.get("bytesize", 8)
        self.parity = line.get("parity", "N")
        self.stopbits = line.get("stopbits", 1)

    @property
    def in_waiting(self):
        return len(self.buffer)

    def read(self, n):
        self.events.append(("read", n))
        data = bytes(self.buffer[:n])
        del self.buffer[:n]
        return data

    def write(self, data):
        self.events.append(("write", bytes(data)))
        self.sent.append(bytes(data))
        self.buffer += self.replies.pop(0)
        return len(data)


def _connected(replies=(), stale=b"", **line):
    """一个连着替身串口的 SerialManager"""
    m = SerialManager()
    m._serial = ScriptedSerial(replies, stale, **line)
    m._is_connected = True
    return m


class TestTransactFraming:
    """收发的两处（2026-12-25 改的）：先清接收缓冲再发请求；功能码 16 的回包认整帧回显"""

    def test_stale_bytes_are_cleared_before_the_request_goes_out(self):
        """以前是发完请求才清接收缓冲：设备回得快时，回包开头（甚至整帧）会被当成残留清掉"""
        request = build_read_frame(1, "100", 1)
        reply = append_crc([1, 0x03, 0x02, 0x00, 0x05])
        m = _connected([bytes(reply)], stale=b"\x01\x03\x02\x00\x01\x79\x84")
        assert m.transact(bytes(request)) == bytes(reply)
        # 次序：先读掉 7 个字节的残留 → 发请求 → 读回 7 个字节的回包
        assert m._serial.events == [("read", 7), ("write", bytes(request)), ("read", 7)]
        assert m._serial.sent == [bytes(request)]

    def test_function_16_takes_the_eight_byte_ack_or_a_whole_echo(self):
        request = build_write_multiple_frame(1, "3702", [0x00, 0x00, 0x03, 0xE8])
        ack = append_crc(request[:6])
        assert _connected([bytes(ack)]).transact(bytes(request)) == bytes(ack)
        # 整帧回显：以前只取前 8 个字节，校验必然报 CRC 错误（其实设备已经写进去了）
        echoed = _connected([bytes(request)]).transact(bytes(request))
        assert echoed == bytes(request) and len(echoed) == 13 and verify_crc(list(echoed))
        # 回包和请求对不上（别的设备的、残留的）：还是按 8 个字节算，好早点报校验错误
        other = append_crc([1, 0x10, 0x0E, 0x74, 0x00, 0x02])
        assert _connected([bytes(other)]).transact(bytes(request)) == bytes(other)

    def test_line_timing_is_the_baud_rate_and_bits_per_byte(self):
        assert _connected().line_timing == (115200, 10)
        assert _connected(parity="E", stopbits=2).line_timing == (115200, 12)
        assert SerialManager().line_timing is None
