"""
串口页的"扩展指令"（2026-12-02 加的功能；2026-12-18 用户让它挪到数据目录里）。

存常用的自定义指令：每条是指令、按 HEX 还是 ASCII 发、备注（可不写）。列表的次序就是面板里的次序，最多 100 条。
和发送历史一样是一个 JSON 文件：config/ext_commands.json 是一个列表，每项 {"text", "hex", "note"}。

2026-12-18 之前这份列表存在界面的本机存储（localStorage）里，不在数据目录里——系统设置页"更改数据目录"搬不走它，
换台电脑要重新输。用户定了挪到数据目录：界面第一次连上后台时，本机存储里还有、文件里还没有的，由界面搬过来
（见 desktop/src/renderer/src/state/extCommands.ts）。

路径由调用方传进来（同 send_history.py）：测试里是临时目录。读不了当没有；写不进要告诉界面——用户刚改的东西不能悄悄丢，
所以写失败抛出来，手里的列表也不换。RPC 线程上顺序调用，里面的锁只是防御。
"""
import json
import os
import threading
from contextlib import suppress

MAX_ITEMS = 100
MAX_TEXT = 2048  # 一条指令最多多少个字符
MAX_NOTE = 100  # 备注最多多少个字符


def clean_item(item) -> dict | None:
    """文件里的一项补成合法的三样（没有备注的补成空的）；没有指令的算坏项。太长的截掉"""
    if not isinstance(item, dict) or not isinstance(item.get("text"), str):
        return None
    text = item["text"].strip()
    if not text:
        return None
    note = item.get("note")
    return {
        "text": text[:MAX_TEXT],
        "hex": bool(item.get("hex")),
        "note": note.strip()[:MAX_NOTE] if isinstance(note, str) else "",
    }


def load(path: str) -> list[dict]:
    """从文件里读出列表；没有这个文件、读不了、内容不对，都当没有"""
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return []
    if not isinstance(data, list):
        return []
    items: list[dict] = []
    for raw in data:
        item = clean_item(raw)
        if item:
            items.append(item)
    return items[:MAX_ITEMS]


class ExtCommands:
    """扩展指令的列表和它的文件。见模块开头的说明"""

    def __init__(self, path: str):
        self._path = path
        self._lock = threading.RLock()
        self._items: list[dict] | None = None  # 第一次用到时才读

    def items(self) -> list[dict]:
        """现在的列表（面板里的次序）。给出去的是拷贝，调用方改不到里面"""
        with self._lock:
            if self._items is None:
                self._items = load(self._path)
            return [dict(item) for item in self._items]

    def replace(self, items: list[dict]) -> list[dict]:
        """整个列表换成 items（调用方已经校验过）：先写文件，写成了才换手里的。写不进抛 OSError，原来的文件和列表都不动
        （先写到旁边的临时文件再换过去，写到一半失败不会留下半个文件）"""
        with self._lock:
            os.makedirs(os.path.dirname(self._path), exist_ok=True)
            temporary = self._path + ".tmp"
            try:
                with open(temporary, "w", encoding="utf-8") as handle:
                    json.dump(items, handle, ensure_ascii=False, indent=2)
                os.replace(temporary, self._path)
            except OSError:
                # 没换过去就把临时文件收走，目录里不留半个
                with suppress(OSError):
                    os.remove(temporary)
                raise
            self._items = [dict(item) for item in items]
            return self.items()
