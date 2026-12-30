"""「设备寄存器」页（2026-12-21 出的设计稿，2026-12-22 实现）：一台设备按它的型号（寄存器管理系统里的产品）带出
它名下全部启用的寄存器，手动读、手动写，不采样、不记历史。参数配置里的参数是从这些寄存器里挑出来让上位机自动采样的几条，
两页各管各的（用户 12-22 定的："先不改"，清单里不标哪些在采样）。

寄存器的定义存一份在本机，不连寄存器管理系统也看得见（读、写要连串口）：config/device_registers.json 是
{"产品 id": {"id", "name", "model", "fetched_at", "registers": […]}}。registers 每条只留用得上的字段
用着这个分类的寄存器有几条：RegisterCache.used（分类管理页列条数、删分类之前查）。

路径由调用方传进来（同 send_history.py）：测试里是临时目录。读不了、写不进都不影响别的，只是清单不进来。
"""
import json
import math
import os
import time

from . import regmgr

FILE_NAME = "device_registers.json"

# 整数类型放大之后（按小数位）能写的范围：一个寄存器、两个寄存器的各有各的上下限
_RANGES = {"uint8": (0, 255), "int16": (-32768, 32767), "uint16": (0, 65535),
           "int32": (-(2 ** 31), 2 ** 31 - 1), "uint32": (0, 2 ** 32 - 1), "bool": (0, 1)}


def load(path: str) -> dict:
    """从文件里读出缓存：{产品 id: {"id", "name", "model", "fetched_at", "registers"}}。没有这个文件、读不了、内容不对，都当空的"""
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict) or not isinstance(data.get("products"), dict):
        return {}
    products: dict[str, dict] = {}
    for key, entry in data["products"].items():
        if not isinstance(entry, dict) or not isinstance(entry.get("registers"), list):
            continue
        registers = [dict(item) for item in entry["registers"] if isinstance(item, dict)]
        products[str(key)] = {
            "id": entry.get("id"),
            "name": str(entry.get("name") or ""),
            "model": str(entry.get("model") or ""),
            "fetched_at": int(entry.get("fetched_at") or 0),
            "registers": registers,
        }
    return products


def brief(product_id: str, entry: dict) -> dict:
    """型号清单里的一项"""
    return {"id": product_id, "name": entry["name"], "model": entry["model"],
            "fetched_at": entry["fetched_at"], "total": len(entry["registers"])}


class RegisterCache:
    """各型号的寄存器清单和它的文件。见模块开头的说明"""

    def __init__(self, path: str):
        self._path = path
        self._products: dict[str, dict] | None = None  # 第一次用到时才读

    def products(self) -> list[dict]:
        """存过清单的型号（id、名字、型号、取回时刻、几条）"""
        return [brief(key, entry) for key, entry in self._all().items()]

    def get(self, product_id) -> dict | None:
        """某个型号存下来的那一份；没存过是 None"""
        return self._all().get(str(product_id))

    def save(self, product: dict, registers: list[dict]) -> dict:
        """重新取过之后存下来。product 是寄存器管理系统的产品（regmgr.fetch_products 的一项）"""
        products = self._all()
        key = str(product.get("id"))
        products[key] = {
            "id": product.get("id"),
            "name": str(product.get("name") or ""),
            "model": str(product.get("model") or ""),
            "fetched_at": int(time.time() * 1000),  # Unix 时间戳（毫秒），和别处给界面的一致
            "registers": [{field: register.get(field) for field in regmgr.REGISTER_FIELDS} for register in registers],
        }
        self._save()
        return dict(products[key])

    def used(self, cat1: str, cat2: str = "") -> int:
        """用着这个分类的寄存器有几条（所有存过的型号合在一起算）。一级分类只给 cat1；二级分类要连它所属的一级分类一起给
        （寄存器管理系统是按"一级名 + 二级名"数的：同一个二级名字挂在别的一级下面不算）。分类管理页列条数、删之前查用这个"""
        total = 0
        for entry in self._all().values():
            for register in entry["registers"]:
                if str(register.get("cat1") or "") == cat1 and (not cat2 or str(register.get("cat2") or "") == cat2):
                    total += 1
        return total

    def _all(self) -> dict[str, dict]:
        if self._products is None:
            self._products = load(self._path)
        return self._products

    def _save(self):
        """写回文件。写不进去就抛出去（OSError）：界面要提示清单没有存下来"""
        os.makedirs(os.path.dirname(self._path), exist_ok=True)
        with open(self._path, "w", encoding="utf-8") as handle:
            json.dump({"products": self._all()}, handle, ensure_ascii=False, indent=2)


def categories(registers: list[dict]) -> list[dict]:
    """一级分类（分段选择用）：名字和各有几条，按在清单里第一次出现的次序；没标分类的（未分类）放最后"""
    order: list[str] = []
    counts: dict[str, int] = {}
    for register in registers:
        name = str(register.get("cat1") or "")
        if name not in counts:
            order.append(name)
        counts[name] = counts.get(name, 0) + 1
    return [{"name": name, "count": counts[name]} for name in sorted(order, key=lambda name: name == "")]


def groups(registers: list[dict], cat1: str) -> list[dict]:
    """某个一级分类下的二级分类分组：[{"name": 二级分类, "items": [寄存器…]}]，按第一次出现的次序；组里的寄存器照清单的次序（按地址）"""
    found: dict[str, list[dict]] = {}
    for register in registers:
        if str(register.get("cat1") or "") != cat1:
            continue
        found.setdefault(str(register.get("cat2") or ""), []).append(register)
    return [{"name": name, "items": items} for name, items in found.items()]


def writable(register: dict) -> bool:
    """这条寄存器能不能写（权限不是只读；和导入成参数时的判断一致）"""
    return regmgr.to_param(register)["access"] != "只读"


def char_hex(register: dict, value) -> str:
    """char 寄存器要写的文字（界面写入框里用户打的 ASCII）转成字节的十六进制（2026-12-29 用户定的："char类型变量用户在
    上位机中的写入值是ASCII，你转换成HEX再写入"）。只认可打印的 ASCII（0x20～0x7E），别的字符不行；不能超过寄存器的长度；
    短的末尾补 0——和设备里存字符串的惯例一样，读的时候末尾的 0 也去掉。不合法时抛 ValueError，原因给用户看"""
    text = str(value if value is not None else "")
    length = int((regmgr.to_param(register) or {}).get("len") or 6)
    if not text:
        raise ValueError(f"要写文字（最多 {length} 个字符）")
    if any(not 0x20 <= ord(char) <= 0x7E for char in text):
        raise ValueError("char 寄存器只能写英文字母、数字和符号（ASCII），不能写中文和别的文字")
    if len(text) > length:
        raise ValueError(f"最多 {length} 个字符（现在是 {len(text)} 个）")
    return (text.encode("ascii") + b"\x00" * (length - len(text))).hex().upper()


def check_value(param: dict, value) -> str | None:
    """要写进去的值合不合这条寄存器的类型（值是界面写入框里的文字）；合法返回 None，不然返回原因。
    整数类型按小数位放大后要是整数、在类型的范围里；float32 是有限的数；字节串是偶数位的十六进制、长度要够"""
    kind = param.get("type")
    text = str(value if value is not None else "").strip()
    if kind == "bytes":
        cleaned = text.replace(" ", "").replace(",", "")
        try:
            length = len(bytes.fromhex(cleaned)) if cleaned else 0
        except ValueError:
            return "内容要是偶数位的十六进制（如 C1C40820）"
        wanted = int(param.get("len") or 6)
        return None if length == wanted else f"长度要是 {wanted} 字节（现在是 {length}）"
    try:
        number = float(text)
    except ValueError:
        return "要写一个数字"
    if kind == "float32":
        return None if math.isfinite(number) else "要写一个有限的数"
    scaled = number * 10 ** int(param.get("decimals", 0))
    rounded = round(scaled)
    if abs(scaled - rounded) > 1e-6:
        return f"这种类型最多写到 {int(param.get('decimals', 0))} 位小数"
    if kind not in _RANGES:
        return None
    low, high = _RANGES[kind]
    if not low <= rounded <= high:
        scale = 10 ** int(param.get("decimals", 0))
        shown = lambda raw: raw / scale if scale > 1 else raw  # noqa: E731
        return f"范围是 {shown(low)} 到 {shown(high)}"
    return None
