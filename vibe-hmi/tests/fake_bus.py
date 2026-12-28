"""测试里串口那一头的替身：一个按 Modbus 协议回包的从站（协议层、设备读写页、设备寄存器页的测试共用）。

里面是一排保持寄存器（地址 → 16 位的值）。功能码 03 读、06 写一个、16 写多个，都照协议回包：
06 的回包就是请求帧原样；16 的回包是从站、功能码、起始地址、寄存器数量这 6 个字节加 CRC（8 个字节）。
refuse 里的地址写的时候回异常响应（Modbus 异常 04）。全程不碰串口。

echo=True 是这样一种设备：功能码 16 的回包不是 8 个字节，是把整条请求原样回显（2026-12-25 加的）。
baudrate / bytesize / parity / stopbits 是这条线的参数，line_timing 照它们算（协议层按它算写入报文之间的间隔）。
"""
from src.protocol.modbus_protocol import append_crc


class FakeBus:
    def __init__(self, registers=None, refuse=(), echo=False):
        self.registers = dict(registers or {})
        self.refuse = set(refuse)
        self.echo = echo
        self.received: list[list[int]] = []
        self.is_connected = True
        self.baudrate = 9600
        self.bytesize = 8
        self.parity = "N"
        self.stopbits = 1

    @property
    def line_timing(self):
        """(波特率, 每个字节的位数)，和真的 SerialManager.line_timing 一个算法"""
        return self.baudrate, int(round(1 + self.bytesize + (0 if self.parity == "N" else 1) + self.stopbits))

    @property
    def writes(self):
        return [frame for frame in self.received if frame[1] != 0x03]

    def transact(self, data: bytes) -> bytes:
        frame = list(data)
        self.received.append(frame)
        slave, function = frame[0], frame[1]
        address = (frame[2] << 8) | frame[3]
        if function == 0x03:
            count = (frame[4] << 8) | frame[5]
            payload = []
            for offset in range(count):
                payload += list(divmod(self.registers.get(address + offset, 0), 256))
            return bytes(append_crc([slave, function, count * 2] + payload))
        if address in self.refuse:
            return bytes(append_crc([slave, function | 0x80, 0x04]))
        if function == 0x06:
            self.registers[address] = (frame[4] << 8) | frame[5]
            return bytes(frame)
        assert function == 0x10, f"意料之外的功能码：{frame}"
        count = (frame[4] << 8) | frame[5]
        payload = frame[7:7 + frame[6]]
        for offset in range(count):
            self.registers[address + offset] = (payload[2 * offset] << 8) | payload[2 * offset + 1]
        return bytes(frame) if self.echo else bytes(append_crc(frame[:6]))
