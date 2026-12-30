"""
协议层测试

测试断言来自原型 jsdom 测试的翻译，用已知的 Modbus 报文值验证。
协议层是纯 Python，不依赖 Qt/PySide6。

运行：
    cd vibe-hmi
    .venv/Scripts/python.exe -m pytest tests/test_protocol.py -v
"""
import struct
from types import SimpleNamespace

import pytest

from fake_bus import FakeBus
from src.protocol import modbus_protocol as mp
from src.protocol.modbus_protocol import (
    crc16,
    append_crc,
    build_read_frame,
    build_write_frame,
    build_write_multiple_frame,
    type_to_reg_count,
    param_reg_count,
    format_bytes_value,
    float32_to_bytes,
    bytes_to_float32,
    verify_crc,
    simulate_read_response,
    parse_read_response,
    encode_write_data,
    write_gap_seconds,
    WRITE_GAP_MIN_S,
    MAX_WRITE_REGS,
    ModbusProtocol,
    build_gw_write_addr_frame,
    build_gw_write_baud_frame,
    build_gw_write_parity_frame,
    build_gw_write_datetime_frame,
    GW_WRITE_HEADER_ADDR,
    GW_WRITE_HEADER_BAUD,
    GW_WRITE_HEADER_PARITY,
    GW_WRITE_HEADER_DT,
    GW_WRITE_SUB_ADDR,
    GW_WRITE_SUB_BAUD,
    GW_WRITE_SUB_PARITY,
    GW_WRITE_SUB_DT,
)


# ========== CRC16 ==========

class TestCRC16:
    def test_known_frame_crc(self):
        """读帧 01 03 00 00 00 01 的 CRC 应为 0x840A（低字节 0x84 在前）"""
        frame = [0x01, 0x03, 0x00, 0x00, 0x00, 0x01]
        crc = crc16(frame)
        # Modbus CRC16 低字节在前：crc & 0xFF = 0x84, (crc >> 8) & 0xFF = 0x0A
        assert (crc & 0xFF) == 0x84
        assert ((crc >> 8) & 0xFF) == 0x0A

    def test_crc_returns_int(self):
        assert isinstance(crc16([0x01, 0x03]), int)


# ========== append_crc ==========

class TestAppendCrc:
    def test_appends_two_bytes(self):
        frame = [0x01, 0x03, 0x00, 0x00, 0x00, 0x01]
        result = append_crc(frame.copy())
        assert len(result) == 8
        assert result[-2] == 0x84  # CRC 低字节
        assert result[-1] == 0x0A  # CRC 高字节

    def test_does_not_mutate_input(self):
        frame = [0x01, 0x03]
        original = frame.copy()
        append_crc(frame.copy())
        assert frame == original


# ========== build_read_frame ==========

class TestBuildReadFrame:
    def test_temperature_read_frame(self):
        """读 temperature(0x0000, uint16=1寄存器), slaveId=1 → 01 03 00 00 00 01 84 0A"""
        frame = build_read_frame(slave_id=1, address="0x0000", reg_count=1)
        assert frame == [0x01, 0x03, 0x00, 0x00, 0x00, 0x01, 0x84, 0x0A]

    def test_float32_read_frame_reg_count_2(self):
        """float32 占 2 寄存器 → 帧含 00 02"""
        frame = build_read_frame(slave_id=1, address="0x0000", reg_count=2)
        assert frame[4] == 0x00
        assert frame[5] == 0x02

    def test_slave_id_2_first_byte(self):
        """slaveId=2 时帧首字节 02"""
        frame = build_read_frame(slave_id=2, address="0x0000", reg_count=1)
        assert frame[0] == 0x02

    def test_frame_length_8(self):
        frame = build_read_frame(slave_id=1, address="0x0000", reg_count=1)
        assert len(frame) == 8


# ========== build_write_frame ==========

class TestBuildWriteFrame:
    def test_write_frame_format(self):
        """写 sample_period(0x0010)=1000ms(0x03E8) → 01 06 00 10 03 E8 + CRC"""
        frame = build_write_frame(slave_id=1, address="0x0010", value=0x03E8)
        assert frame[:6] == [0x01, 0x06, 0x00, 0x10, 0x03, 0xE8]
        assert len(frame) == 8  # 6 + 2 CRC


# ========== type_to_reg_count ==========

class TestTypeToRegCount:
    @pytest.mark.parametrize("type_name,expected", [
        ("uint8", 1), ("int16", 1), ("uint16", 1), ("bool", 1),
        ("uint32", 2), ("int32", 2), ("float32", 2),
    ])
    def test_reg_count(self, type_name, expected):
        assert type_to_reg_count(type_name) == expected


# ========== float32 编解码 ==========

class TestFloat32:
    def test_encode_decode_roundtrip(self):
        """编解码往返：25.5 → bytes → 25.5"""
        original = 25.5
        encoded = float32_to_bytes(original)
        decoded = bytes_to_float32(encoded)
        assert abs(decoded - original) < 0.01

    def test_negative_value(self):
        """float32 支持负值（temperature -40~125）"""
        original = -15.3
        encoded = float32_to_bytes(original)
        decoded = bytes_to_float32(encoded)
        assert abs(decoded - original) < 0.01

    def test_encode_returns_4_bytes(self):
        assert len(float32_to_bytes(1.0)) == 4


# ========== verify_crc ==========

class TestVerifyCrc:
    def test_valid_frame(self):
        frame = build_read_frame(slave_id=1, address="0x0000", reg_count=1)
        assert verify_crc(frame) is True

    def test_corrupted_frame(self):
        frame = build_read_frame(slave_id=1, address="0x0000", reg_count=1)
        frame[-1] ^= 0xFF  # 破坏 CRC
        assert verify_crc(frame) is False


# ========== simulate_read_response ==========

class TestSimulateReadResponse:
    def test_response_format(self):
        """模拟回包格式：[slaveId, 0x03, byteCount, data..., crc...]"""
        frame = build_read_frame(slave_id=1, address="0x0000", reg_count=2)
        param = {"type": "float32", "min": -40, "max": 125, "decimals": 1}
        result = simulate_read_response(frame, param)
        resp = result["resp"]
        assert resp[0] == 1         # slaveId
        assert resp[1] == 0x03      # 功能码
        assert resp[2] == 4         # byteCount = regCount * 2 = 4
        assert len(resp) >= 7       # slaveId + fc + byteCount + 4 data + 2 crc
        assert verify_crc(resp)     # 回包 CRC 校验通过

    def test_value_in_range(self):
        frame = build_read_frame(slave_id=1, address="0x0000", reg_count=2)
        param = {"type": "float32", "min": 0, "max": 60, "decimals": 2}
        result = simulate_read_response(frame, param)
        assert 0 <= result["eng_value"] <= 60


# ========== parse_read_response ==========

class TestParseReadResponse:
    def test_float32_parse(self):
        """float32 回包解析：构造已知值的回包，验证解析结果"""
        # 构造回包：slaveId=1, fc=03, byteCount=4, data=25.5 的 IEEE754, CRC
        data = float32_to_bytes(25.5)
        resp = append_crc([0x01, 0x03, 0x04] + data)
        param = {"type": "float32", "decimals": 1}
        result = parse_read_response(resp, param)
        assert abs(result["eng_value"] - 25.5) < 0.1

    def test_uint16_parse(self):
        """uint16 回包解析：raw=250, decimals=1 → 25.0"""
        resp = append_crc([0x01, 0x03, 0x02, 0x00, 0xFA])
        param = {"type": "uint16", "decimals": 1}
        result = parse_read_response(resp, param)
        assert result["raw_value"] == 250
        assert result["eng_value"] == 25.0


# ========== ModbusProtocol 集成（mock transport） ==========

class TestModbusProtocol:
    """测试 ModbusProtocol 类的 read_param/write_param，用 mock transport（不依赖真实串口）"""

    def _make_param(self, **kwargs):
        """构造测试参数"""
        defaults = {
            "name": "temperature", "display": "温度",
            "address": "0x0000", "type": "float32",
            "access": "只读", "unit": "℃",
            "decimals": 1, "min": -40, "max": 125,
        }
        defaults.update(kwargs)
        return defaults

    def test_read_param_success(self):
        """read_param 正常路径：返回 ok=True + value 在范围内"""
        proto = ModbusProtocol(slave_id=1, connection_state="connected")
        proto.set_mock_transport(True)  # 启用模拟回包
        param = self._make_param()
        result = proto.read_param(param)
        assert result["ok"] is True
        assert -40 <= result["value"] <= 125
        assert "frame" in result
        assert "response" in result
        assert isinstance(result["retried"], int)

    def test_read_param_disconnected(self):
        """断线时 read_param 返回 ok=False"""
        proto = ModbusProtocol(slave_id=1, connection_state="disconnected")
        proto.set_mock_transport(True)
        param = self._make_param()
        result = proto.read_param(param)
        assert result["ok"] is False
        assert "未连接" in result["error"]

    def test_write_param_success(self):
        """write_param 正常路径：echo 回包"""
        proto = ModbusProtocol(slave_id=1, connection_state="connected")
        proto.set_mock_transport(True)
        param = self._make_param(name="sample_period", address="0x0010", type="uint16",
                                 access="读写", unit="ms", decimals=0, min=200, max=5000)
        result = proto.write_param(param, 1000)
        assert result["ok"] is True
        # 写响应 = echo 请求帧
        assert result["response"] == result["frame"]

    def test_bytes_param_read_and_write(self):
        """字节串参数（2026-12-21 用户定的）：像文字的读数只给文字，别的 HEX 附 ASCII，写用功能码 16、长度要和 len 一致"""
        proto = ModbusProtocol(slave_id=1, connection_state="connected")
        proto.set_mock_transport(True)
        param = self._make_param(name="meter_id", address="2000", type="bytes",
                                 access="读写", unit="-", decimals=0, len=6)

        assert param_reg_count(param) == 3
        # 2026-12-29 下午用户提的"实时监控中 char 类型也只显示 ASCII"：参数分不出 char / uint8，按内容判——去掉末尾补的 0 之后
        # 全是可打印字符的当文字、只给文字。夹着不可打印字节的（表计 ID 这类二进制、中间补 0 的）照旧 HEX 附 ASCII：
        # 有一个看得见的字符就附（同日上午改的），不可打印的写一个点、末尾补的 0 不写；一个看得见的字符都没有的不附
        parsed = parse_read_response([1, 0x03, 6, 0x43, 0x31, 0x43, 0x34, 0x08, 0x20], param)
        assert parsed["eng_value"] == "43 31 43 34 08 20（ASCII：C1C4. ）"
        assert format_bytes_value([0x43, 0x31, 0x43, 0x34]) == "C1C4"
        assert format_bytes_value([0x01, 0x02]) == "01 02"          # 一个看得见的字符都没有（表计 ID 这类二进制）就不附
        assert format_bytes_value([0xC1, 0xC4, 0x08, 0x20]) == "C1 C4 08 20"    # 只有末尾一个空格，也不附
        assert format_bytes_value([0x20, 0x20]) == "20 20"          # 只有空格的不算文字
        assert format_bytes_value([]) == ""
        model = list(b"RDM") + [0] * 13                               # char[16]："RDM" 后面补 0
        assert format_bytes_value(model) == "RDM"
        assert format_bytes_value(list(b"2601Y0001") + [0]) == "2601Y0001"
        assert format_bytes_value([0x52, 0x44, 0x00, 0x4D, 0, 0]) == "52 44 00 4D 00 00（ASCII：RD.M）"  # 中间的 0 是点，只去末尾的
        assert format_bytes_value([0x00, 0x41]) == "00 41（ASCII：.A）"                    # 开头的 0 也是点

        result = proto.write_param(param, "c1c4 0820 0004")            # 带空格、小写都收
        assert result["ok"] is True
        assert result["frame"][1] == 0x10                              # 功能码 16 写多寄存器
        assert result["frame"][2:4] == [0x07, 0xD0]                    # 地址 2000
        assert result["frame"][4:6] == [0x00, 0x03]                    # 3 个寄存器
        assert bytes(result["frame"][7:13]) == bytes.fromhex("C1C408200004")

        bad = proto.write_param(param, "C1C4")                          # 长度不对
        assert bad["ok"] is False and "长度要是 6 字节" in bad["error"]
        bad = proto.write_param(param, "XYZ")                           # 不是十六进制
        assert bad["ok"] is False and "十六进制" in bad["error"]

    def test_bytes_param_short_read_pads(self):
        """回包数据不足 len 时补零，别越界（字节用不可打印的：像文字的只给文字，看不出补的 0）"""
        param = self._make_param(name="meter_id", address="2000", type="bytes", access="读写", len=6)
        parsed = parse_read_response([1, 0x03, 2, 0xC1, 0xC4], param)
        assert parsed["eng_value"] == "C1 C4 00 00 00 00"

    def test_write_param_disconnected(self):
        """断线时 write_param 返回 ok=False"""
        proto = ModbusProtocol(slave_id=1, connection_state="disconnected")
        proto.set_mock_transport(True)
        param = self._make_param()
        result = proto.write_param(param, 100)
        assert result["ok"] is False

    def test_no_qt_dependency(self):
        """协议层不 import PySide6（纯 Python，可独立 pytest）"""
        import src.protocol.modbus_protocol as mod
        import inspect
        src = inspect.getsource(mod)
        # 检查 import 语句（文档字符串里提到 PySide6 不算依赖）
        import_lines = [line for line in src.split("\n") if line.strip().startswith("import") or line.strip().startswith("from")]
        for line in import_lines:
            assert "PySide6" not in line, f"协议层不应 import PySide6：{line}"
            assert "QtWidgets" not in line, f"协议层不应 import QtWidgets：{line}"


# ========== 国网写帧 sub_id 钉死测试 ==========
# 防止再次写错 sub_id：ADDR=0x01 / BAUD=0x02 / PARITY=0x03 / DT=0x04
# 子项 ID 与头部常量必须一一对应。

def _param(**fields):
    """一条最简单的参数：uint16、地址 100"""
    return dict({"name": "p", "type": "uint16", "address": "100", "decimals": 0}, **fields)


class TestWriteParam:
    """写参数走按协议回包的替身（2026-12-22 改的：设备读写页、设备寄存器页要写数值参数）"""

    def test_function_16_response_is_accepted(self):
        """功能码 16 的回包不是整帧原样回来：是从站、功能码、地址、数量这 6 个字节加 CRC。
        以前只认整帧原样，真设备回 16 的回包时每次都被判成「写响应与请求不匹配」"""
        bus = FakeBus()
        protocol = ModbusProtocol(slave_id=1)
        protocol.set_serial_transport(bus)
        result = protocol.write_param(_param(type="bytes", len=4), "C1C40820")
        assert result["ok"] is True and bus.registers == {100: 0xC1C4, 101: 0x0820}
        assert len(bus.received) == 1 and bus.received[0][1] == 0x10

    def test_wide_types_are_written_as_two_registers(self):
        """int32 / uint32 / float32 占两个寄存器：功能码 16、4 个字节（以前走 06，只写出去低 16 位）"""
        bus = FakeBus()
        protocol = ModbusProtocol(slave_id=2)
        protocol.set_serial_transport(bus)
        assert protocol.write_param(_param(type="uint32"), 70000)["ok"] is True
        assert bus.received[0][1] == 0x10 and bus.registers == {100: 0x0001, 101: 0x1170}
        assert protocol.write_param(_param(type="int16"), -2)["ok"] is True
        assert bus.received[1] == build_write_frame(2, "100", 0xFFFE) and bus.registers[100] == 0xFFFE
        assert protocol.write_param(_param(type="float32"), -1.5)["ok"] is True
        assert [bus.registers[100], bus.registers[101]] == [0xBFC0, 0x0000]
        assert protocol.write_param(_param(type="uint16", decimals=2), "1.5")["ok"] is True
        assert bus.received[-1] == build_write_frame(2, "100", 150) and bus.registers[100] == 150

    def test_values_that_are_not_numbers_are_reported_and_nothing_is_sent(self):
        bus = FakeBus()
        protocol = ModbusProtocol(slave_id=1)
        protocol.set_serial_transport(bus)
        for param, value in ((_param(), "abc"), (_param(type="float32"), 1e40), (_param(), None)):
            assert protocol.write_param(param, value) == {"ok": False, "error": "要写的值得是数字", "retried": 0}
        assert bus.received == []

    def test_device_refusal_is_reported_and_not_retried(self):
        bus = FakeBus(refuse={100})
        protocol = ModbusProtocol(slave_id=1)
        protocol.set_serial_transport(bus)
        result = protocol.write_param(_param(), 5)
        assert result == {"ok": False, "error": "设备拒绝了这次写入（Modbus 异常 04：设备故障）", "retried": 0}
        assert len(bus.received) == 1

    def test_injected_port_that_is_not_connected_does_not_simulate(self):
        """注入了串口管理器、但串口没连上：按没应答处理，不去走纯模拟（以前会回编出来的数）"""
        protocol = ModbusProtocol(slave_id=1)
        protocol.set_serial_transport(SimpleNamespace(is_connected=False))
        assert protocol.read_param(_param())["ok"] is False
        assert protocol.read_params_batch([_param()])["p"]["ok"] is False
        assert protocol.write_param(_param(), 1)["ok"] is False

    def test_batch_read_splits_groups_longer_than_125_registers(self):
        """连着的一长串寄存器按 125 个一组切开：以前整组截到 125，后面那些报「数据长度不足」"""
        bus = FakeBus({address: address for address in range(100, 400)})
        protocol = ModbusProtocol(slave_id=1)
        protocol.set_serial_transport(bus)
        params = [_param(name=f"p{address}", address=str(address)) for address in range(100, 400, 2)]
        result = protocol.read_params_batch(params)
        assert all(info["ok"] for info in result.values()) and len(result) == 150
        assert result["p100"]["value"] == 100 and result["p298"]["value"] == 298 and result["p398"]["value"] == 398
        assert [(frame[2] << 8) | frame[3] for frame in bus.received] == [100, 226, 352]
        assert [(frame[4] << 8) | frame[5] for frame in bus.received] == [125, 125, 47]


class TestWordOrder:
    """字序（2026-12-25 加的：有的设备把 32 位数低字在前存。用户当时报的 uint32 写 1000 显示 196608，后来查清是从机代码的错）。
    参数的 word_order 是 "low" 时两个寄存器里低字在前；读和写都按它来，两头互逆"""

    def test_low_word_first_round_trips_for_every_wide_type(self):
        bus = FakeBus()
        protocol = ModbusProtocol(slave_id=1)
        protocol.set_serial_transport(bus)
        # 小数位只对整数类型有放大作用：float32 按它保留读回来的小数
        cases = (("uint32", 1000, [0x03E8, 0x0000], 0), ("int32", -2, [0xFFFE, 0xFFFF], 0),
                 ("float32", -1.5, [0x0000, 0xBFC0], 2))
        for kind, value, registers, decimals in cases:
            param = _param(type=kind, word_order="low", decimals=decimals)
            assert protocol.write_param(param, value)["ok"] is True
            # 设备里存的是低字在前
            assert [bus.registers[100], bus.registers[101]] == registers, kind
            assert protocol.read_param(param)["value"] == value

    def test_no_word_order_means_high_word_first(self):
        """没写字序的参数（老的参数都是）按高字在前：寄存器 [3, 0] 读成 196608；写了 low 的读成 3。
        16 位的、字节串的不看字序"""
        bus = FakeBus({100: 3, 101: 0})
        protocol = ModbusProtocol(slave_id=1)
        protocol.set_serial_transport(bus)
        assert protocol.read_param(_param(type="uint32"))["value"] == 196608
        assert protocol.read_param(_param(type="uint32", word_order="high"))["value"] == 196608
        assert protocol.read_param(_param(type="uint32", word_order="low"))["value"] == 3
        assert protocol.read_param(_param(type="uint16", word_order="low"))["value"] == 3
        assert protocol.read_param(_param(type="bytes", len=4, word_order="low"))["value"] == "00 03 00 00"
        assert encode_write_data(_param(type="uint32", word_order="low"), 1000) == [0x03, 0xE8, 0x00, 0x00]
        assert encode_write_data(_param(type="uint32"), 1000) == [0x00, 0x00, 0x03, 0xE8]
        # 模拟模式（没接设备）也按字序存：低字在前的参数读回来还是 1000
        low = _param(type="uint32", word_order="low", min=1000, max=1000)
        simulated = simulate_read_response(build_read_frame(1, "100", 2), low)["resp"]
        assert parse_read_response(simulated, low)["eng_value"] == 1000

    def test_batch_read_honours_the_word_order(self):
        bus = FakeBus({100: 5, 101: 0x03E8, 102: 0x0000})
        protocol = ModbusProtocol(slave_id=1)
        protocol.set_serial_transport(bus)
        result = protocol.read_params_batch([_param(name="count", address="100"),
                                             _param(name="time", type="uint32", address="101", word_order="low")])
        assert result["count"]["value"] == 5 and result["time"]["value"] == 1000


class TestWriteParamsMany:
    """写入全部（2026-12-25 用户提的）：地址严格连续的并成一帧、不连续的拆开；一条不合法一条都不发；一帧失败就停"""

    def test_consecutive_addresses_share_a_frame_and_gaps_split_them(self):
        bus = FakeBus()
        protocol = ModbusProtocol(slave_id=1)
        protocol.set_serial_transport(bus)
        outcome = protocol.write_params_many([
            (_param(name="time", type="uint32", address="3702"), 1000),
            (_param(name="count", address="3700"), 3),
            (_param(name="rate", address="3704"), 7),
            (_param(name="lone", address="9000"), 1),
        ])
        assert outcome["ok"] is True and all(item["ok"] and item["sent"] for item in outcome["results"].values())
        # 3700 单独一帧（只有一个寄存器，和单条写入一样走功能码 06）；3702～3704 连着，一帧功能码 16；9000 又是单独的 06
        assert [(frame[1], (frame[2] << 8) | frame[3]) for frame in bus.writes] == [(0x06, 3700), (0x10, 3702), (0x06, 9000)]
        assert (bus.writes[1][4] << 8) | bus.writes[1][5] == 3 and bus.writes[1][6] == 6
        assert bus.registers == {3700: 3, 3702: 0x0000, 3703: 1000, 3704: 7, 9000: 1}
        assert [entry["names"] for entry in outcome["frames"]] == [["count"], ["time", "rate"], ["lone"]]

    def test_long_runs_are_capped_at_121_registers(self):
        bus = FakeBus()
        protocol = ModbusProtocol(slave_id=1)
        protocol.set_serial_transport(bus)
        outcome = protocol.write_params_many([(_param(name=f"p{n}", address=str(n)), n) for n in range(130)])
        assert outcome["ok"] is True and len(outcome["results"]) == 130
        assert [(frame[4] << 8) | frame[5] for frame in bus.writes] == [MAX_WRITE_REGS, 130 - MAX_WRITE_REGS]
        assert bus.registers[129] == 129

    def test_one_bad_value_or_overlapping_addresses_means_nothing_is_sent(self):
        bus = FakeBus()
        protocol = ModbusProtocol(slave_id=1)
        protocol.set_serial_transport(bus)
        outcome = protocol.write_params_many([
            (_param(name="time", type="uint32", address="100"), 1000),
            (_param(name="other", address="101"), 1),
            (_param(name="bad", address="200"), "abc"),
        ])
        assert outcome["ok"] is False and bus.received == []
        assert outcome["invalid"] == {"other": "地址和参数「time」重叠", "bad": "要写的值得是数字"}
        assert all(not item["sent"] for item in outcome["results"].values())
        assert outcome["results"]["time"]["error"] == "有别的参数不合法，一条都没有写"

    def test_a_failed_frame_stops_the_rest(self):
        bus = FakeBus(refuse={200})
        protocol = ModbusProtocol(slave_id=1)
        protocol.set_serial_transport(bus)
        outcome = protocol.write_params_many([(_param(name="a", address="100"), 5), (_param(name="b", address="200"), 6),
                                              (_param(name="c", address="300"), 7)], read_back=True)
        assert outcome["ok"] is False and len(bus.writes) == 2
        assert outcome["results"] == {"a": {"ok": True, "sent": True, "error": ""},
                                      "b": {"ok": False, "sent": True, "error": "设备拒绝了这次写入（Modbus 异常 04：设备故障）"},
                                      "c": {"ok": False, "sent": False, "error": "前面的一条写入失败，这一条没有写"}}
        # 写成了的那一条读回来了；被拒的那一帧的回包留在流水里
        assert outcome["values"]["a"]["value"] == 5 and list(outcome["values"]) == ["a"]
        assert len(outcome["frames"]) == 2 and outcome["frames"][1]["names"] == ["b"] and outcome["frames"][1]["response"]
        assert "串口未连接" in ModbusProtocol(slave_id=1, connection_state="closed").write_params_many(
            [(_param(), 1)])["results"]["p"]["error"]

    def test_a_device_that_echoes_the_whole_request_is_accepted(self):
        bus = FakeBus(echo=True)
        protocol = ModbusProtocol(slave_id=1)
        protocol.set_serial_transport(bus)
        assert protocol.write_params_many([(_param(name="a", address="100"), 5), (_param(name="b", address="101"), 6)])["ok"] is True
        assert bus.registers == {100: 5, 101: 6}


class TestWriteGap:
    """写入报文之间的间隔（2026-12-25 用户定的）：上一条（请求加回包）在总线上传完的时间 × 2，最少 30 毫秒"""

    def test_gap_follows_baud_rate_and_frame_length(self):
        assert write_gap_seconds(13, 8, 9600, 10) == pytest.approx(2 * 21 * 10 / 9600)  # 约 44 毫秒
        assert write_gap_seconds(13, 8, 115200, 10) == WRITE_GAP_MIN_S
        assert write_gap_seconds(209, 8, 9600, 10) == pytest.approx(2 * 217 * 10 / 9600)  # 写 100 个寄存器，约 450 毫秒
        assert write_gap_seconds(13, 8, 0, 10) == WRITE_GAP_MIN_S and write_gap_seconds(13, 8, 9600, 0) == WRITE_GAP_MIN_S

    def test_the_frame_after_a_write_waits(self, monkeypatch):
        slept = []
        monkeypatch.setattr(mp.time, "sleep", slept.append)
        bus = FakeBus()
        protocol = ModbusProtocol(slave_id=1)
        protocol.set_serial_transport(bus)
        protocol.write_params_many([(_param(name="a", address="100"), 1), (_param(name="b", address="200"), 2)])
        # 第一条是功能码 06（请求、回包都是 8 个字节），9600 的线上传完 160 位：等它的 2 倍
        assert len(slept) == 1 and slept[0] == pytest.approx(2 * 16 * 10 / 9600, abs=0.004)
        slept.clear()
        # 单条写入 + 读回（换一个新的协议实例）：读回那一帧也等；之后只读不写的连发不等
        protocol = ModbusProtocol(slave_id=1)
        protocol.set_serial_transport(bus)
        protocol.write_param_then_read(_param(name="a", address="100"), 3)
        assert len(slept) == 1 and slept[0] == pytest.approx(2 * 16 * 10 / 9600, abs=0.004)
        protocol.read_params_batch([_param(name="a", address="100"), _param(name="b", address="101")])
        assert len(slept) == 1

    def test_slow_lines_wait_longer(self, monkeypatch):
        slept = []
        monkeypatch.setattr(mp.time, "sleep", slept.append)
        bus = FakeBus()
        bus.baudrate = 1200
        protocol = ModbusProtocol(slave_id=1)
        protocol.set_serial_transport(bus)
        protocol.write_params_many([(_param(name="a", address="100"), 1), (_param(name="b", address="200"), 2)])
        assert slept[0] == pytest.approx(2 * 16 * 10 / 1200, abs=0.004)  # 约 267 毫秒


class TestGwWriteSubIds:
    """子项 ID 与头部常量的一致性"""

    def test_sub_id_constants(self):
        assert GW_WRITE_SUB_ADDR == 0x01
        assert GW_WRITE_SUB_BAUD == 0x02
        assert GW_WRITE_SUB_PARITY == 0x03
        assert GW_WRITE_SUB_DT == 0x04

    def test_header_sub_id_matches_name(self):
        # 头部第 3 字节（index 2）就是 sub_id
        assert GW_WRITE_HEADER_ADDR[2] == GW_WRITE_SUB_ADDR
        assert GW_WRITE_HEADER_BAUD[2] == GW_WRITE_SUB_BAUD
        assert GW_WRITE_HEADER_PARITY[2] == GW_WRITE_SUB_PARITY
        assert GW_WRITE_HEADER_DT[2] == GW_WRITE_SUB_DT


class TestGwWriteFrames:
    """国网协议写帧字节级断言（数据字节 + 头 sub_id）"""

    def test_write_addr_sub_id_and_value(self):
        # slave=2, addr=1 → 02 66 06 02 20 01 20 01 01 <CRC>
        frame = build_gw_write_addr_frame(2, 1)
        # 数据字节之前的部分：[slave, FC, byteCount, header[5]]
        assert frame[:3] == [0x02, 0x66, 0x06]
        assert frame[3:8] == GW_WRITE_HEADER_ADDR      # 子项 0x01
        assert frame[8] == 0x01                        # 数据字节 = 地址 1
        assert verify_crc(frame)

    def test_write_baud_sub_id_and_value(self):
        # slave=2, baud=9600(2) → 02 66 06 02 20 02 20 01 02 <CRC>
        frame = build_gw_write_baud_frame(2, 2)
        assert frame[:3] == [0x02, 0x66, 0x06]
        assert frame[3:8] == GW_WRITE_HEADER_BAUD      # 子项 0x02
        assert frame[8] == 0x02                        # 数据字节 = 9600
        assert verify_crc(frame)

    def test_write_parity_sub_id_and_value(self):
        # slave=2, parity=0(无校验) → 02 66 06 02 20 03 20 01 00 <CRC>
        frame = build_gw_write_parity_frame(2, 0)
        assert frame[:3] == [0x02, 0x66, 0x06]
        assert frame[3:8] == GW_WRITE_HEADER_PARITY    # 子项 0x03
        assert frame[8] == 0x00                        # 数据字节 = 无校验
        assert verify_crc(frame)

    def test_write_datetime_sub_id_and_len(self):
        # slave=2, 2021-07-29 15:33:58 →
        #   02 66 0C 02 20 04 40 07 E5 07 07 1D 0F 21 3A 78 76
        frame = build_gw_write_datetime_frame(2, 2021, 7, 29, 15, 33, 58)
        assert frame[:3] == [0x02, 0x66, 0x0C]                 # byteCount = 0x0C
        assert frame[3:8] == GW_WRITE_HEADER_DT                # 子项 0x04
        # 数据 = 7 字节：年LE 月 日 时 分 秒
        assert frame[8:15] == [0xE5, 0x07, 0x07, 0x1D, 0x0F, 0x21, 0x3A]
        assert verify_crc(frame)

    def test_parity_value_out_of_range(self):
        """parity_code 必须在 0/1/2 之间"""
        with pytest.raises(ValueError):
            build_gw_write_parity_frame(2, 3)

    def test_baud_value_out_of_range(self):
        """baud_code 写进设备的是一个字节：0～255（标准的 0～3，用户自己加的可以是别的，2026-12-22）；超出不让写"""
        assert build_gw_write_baud_frame(2, 4)[8] == 4
        for code in (256, -1, "4", True):
            with pytest.raises(ValueError):
                build_gw_write_baud_frame(2, code)

    def test_addr_value_out_of_range(self):
        """addr 必须在 1~247 之间"""
        with pytest.raises(ValueError):
            build_gw_write_addr_frame(2, 0)
        with pytest.raises(ValueError):
            build_gw_write_addr_frame(2, 248)
