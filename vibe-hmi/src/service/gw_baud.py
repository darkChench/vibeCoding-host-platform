"""国网配置里用户自己加的波特率（2026-12-22 用户提的："表计通信标识的波特率新增 4（波特率 115200）作为用户扩展"）。

标准的四项（0 = 2400、1 = 4800、2 = 9600、3 = 19200）在 gw.py 的 BAUD_RATE_OF 里，不往文件里存。
设备手册里还有别的代码时，用户在国网配置页的波特率下拉里自己加一项，记在这台电脑的 config/gw_baud.json：
[{"code": 4, "rate": 115200}, …]，按编码从小到大。写进设备的是编码；写入成功后上位机的串口切到这一项的波特率
（和标准的一样，见 gw.write_comm）。

路径由调用方传进来（同 send_history.py）：测试里是临时目录。读不了、写不进都不影响别的，只是自己加的那几项不进来。
"""
import json
import os

from . import gw

MAX_CODE = 255  # 写进设备的是一个字节
MIN_RATE = 50  # 波特率的合理范围（bps）
MAX_RATE = 4_000_000


def clean_entry(item) -> dict | None:
    """文件里的一项整理成 {"code", "rate"}；样子不对的算坏项"""
    if not isinstance(item, dict):
        return None
    code, rate = item.get("code"), item.get("rate")
    if isinstance(code, bool) or not isinstance(code, int) or not 0 <= code <= MAX_CODE:
        return None
    if isinstance(rate, bool) or not isinstance(rate, int) or not MIN_RATE <= rate <= MAX_RATE:
        return None
    return {"code": code, "rate": rate}


def load(path: str) -> list[dict]:
    """从文件里读出自定义的那几项（按编码从小到大）。没有这个文件、读不了、内容不对，都当没有；重复的编码只留第一条"""
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return []
    items: list[dict] = []
    for raw in data if isinstance(data, list) else []:
        entry = clean_entry(raw)
        if entry and entry["code"] not in gw.BAUD_RATE_OF and all(item["code"] != entry["code"] for item in items):
            items.append(entry)
    return sorted(items, key=lambda item: item["code"])


def reason(entries: list[dict], code, rate) -> str | None:
    """这一项不能加的原因（直接给用户看）；能加返回 None。entries 是已经加了的"""
    if isinstance(code, bool) or not isinstance(code, int):
        return "编码要是整数"
    if not 0 <= code <= MAX_CODE:
        return f"编码要在 0 到 {MAX_CODE} 之间"
    if code in gw.BAUD_RATE_OF:
        return f"编码 {code} 是标准的波特率（{gw.BAUD_RATE_OF[code]}），不用加"
    if any(entry["code"] == code for entry in entries):
        return f"编码 {code} 已经加过了"
    if isinstance(rate, bool) or not isinstance(rate, int):
        return "波特率要是整数"
    if not MIN_RATE <= rate <= MAX_RATE:
        return f"波特率要在 {MIN_RATE} 到 {MAX_RATE} 之间"
    return None


class BaudTable:
    """标准的四项 + 用户自己加的。见模块开头的说明"""

    def __init__(self, path: str):
        self._path = path
        self._custom: list[dict] | None = None  # 第一次用到时才读

    def custom(self) -> list[dict]:
        """用户自己加的那几项，按编码从小到大。给出去的是拷贝"""
        if self._custom is None:
            self._custom = load(self._path)
        return [dict(entry) for entry in self._custom]

    def options(self) -> list[dict]:
        """下拉里的全部选项：标准的在前，自己加的在后（各自按编码从小到大）。custom 说明这一项能不能删"""
        items = [{"code": code, "rate": rate, "custom": False} for code, rate in sorted(gw.BAUD_RATE_OF.items())]
        return items + [dict(entry, custom=True) for entry in self.custom()]

    def rates(self) -> dict[int, int]:
        """编码 → 波特率的全表（写入时校验编码、切串口用）"""
        return {item["code"]: item["rate"] for item in self.options()}

    def add(self, code, rate) -> list[dict]:
        """加一项。不能加抛 ValueError，消息可以直接给用户看。返回加完之后自己加的那几项"""
        why = reason(self.custom(), code, rate)
        if why:
            raise ValueError(why)
        self._custom = sorted(self.custom() + [{"code": code, "rate": rate}], key=lambda item: item["code"])
        self._save()
        return self.custom()

    def remove(self, code) -> list[dict]:
        """删掉自己加的一项。标准的删不了（抛 ValueError）。返回删完之后自己加的那几项"""
        if code in gw.BAUD_RATE_OF:
            raise ValueError("标准的波特率不能删")
        custom = self.custom()
        if all(entry["code"] != code for entry in custom):
            raise ValueError("这一项已经不在了")
        self._custom = [entry for entry in custom if entry["code"] != code]
        self._save()
        return self.custom()

    def _save(self):
        """写回文件。写不进去就算了：这一回还在内存里，下次启动就没了"""
        try:
            os.makedirs(os.path.dirname(self._path), exist_ok=True)
            with open(self._path, "w", encoding="utf-8") as handle:
                json.dump(self._custom, handle, ensure_ascii=False, indent=2)
        except OSError:
            pass
