"""
串口页的发送历史（2026-12-18 用户提的：旧界面有、迁到新界面时漏了）。

记哪些（用户定的）：发送栏里手动发出去的、"自动发送"发的那一条（开始自动发送时记一次）、"扩展指令"面板里发出去的——
都走 api.py 里同一个入口，发成功才记。同内容的只留一条、最近的在最上面，最多 20 条。

和旧界面用的是同一个文件、同一种格式：config/send_history.json 是一个列表，每项 {"text", "fmt", "ending"}；
更早的版本存的是纯字符串，也认得（当成 HEX、无行结束符）。所以从旧界面换过来历史还在。

路径由调用方传进来（同 serial_log.py）：测试里是临时目录。读不了、写不进都不影响发送，只是历史不进来。
RPC 线程（手动发送）和自动发送的线程都会来记，所以里面有一把锁。
"""
import json
import os
import threading

MAX_ITEMS = 20
FORMATS = ("HEX", "ASCII")
ENDINGS = ("无", "\\r", "\\n", "\\r\\n")  # 和界面"行结束符"下拉里的文字一致


def clean_entry(item) -> dict | None:
    """文件里的一项补齐成合法的三样；更早的纯字符串当成 HEX、无行结束符。没有内容的算坏项"""
    if isinstance(item, str):
        return {"text": item, "fmt": "HEX", "ending": "无"} if item.strip() else None
    if not isinstance(item, dict) or not isinstance(item.get("text"), str) or not item["text"].strip():
        return None
    return {
        "text": item["text"],
        "fmt": item.get("fmt") if item.get("fmt") in FORMATS else "HEX",
        "ending": item.get("ending") if item.get("ending") in ENDINGS else "无",
    }


def load(path: str) -> list[dict]:
    """从文件里读出列表；没有这个文件、读不了、内容不对，都当没有。文件里万一有重复的，只留最前面那一条"""
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return []
    if not isinstance(data, list):
        return []
    items: list[dict] = []
    for raw in data:
        entry = clean_entry(raw)
        if entry and entry["text"] and all(item["text"] != entry["text"] for item in items):
            items.append(entry)
    return items[:MAX_ITEMS]


class SendHistory:
    """发送历史的列表和它的文件。见模块开头的说明"""

    def __init__(self, path: str):
        self._path = path
        self._lock = threading.RLock()
        self._items: list[dict] | None = None  # 第一次用到时才读

    def items(self) -> list[dict]:
        """现在的列表（最近的在最上面）。给出去的是拷贝，调用方改不到里面"""
        with self._lock:
            if self._items is None:
                self._items = load(self._path)
            return [dict(item) for item in self._items]

    def push(self, text: str, fmt: str = "HEX", ending: str = "无") -> list[dict]:
        """记一条：同内容的老条目挪到最上面（格式、行结束符用这次的）。内容原样存（ASCII 内容里首尾的空格可能是
        协议的一部分，填回去要和发出去的一模一样）；全是空白的不记。返回记完之后的列表"""
        if not text.strip():
            return self.items()
        with self._lock:
            items = self.items()
            self._items = [{"text": text, "fmt": fmt, "ending": ending}] + [
                item for item in items if item["text"] != text]
            del self._items[MAX_ITEMS:]
            self._save()
            return self.items()

    def remove(self, text: str) -> list[dict]:
        """删掉内容是 text 的那一条"""
        with self._lock:
            self._items = [item for item in self.items() if item["text"] != text]
            self._save()
            return self.items()

    def clear(self) -> list[dict]:
        """全删"""
        with self._lock:
            self._items = []
            self._save()
            return self.items()

    def _save(self):
        """写回文件（和旧界面一个格式）。写不进去就算了：不影响发送，下次再写"""
        try:
            os.makedirs(os.path.dirname(self._path), exist_ok=True)
            with open(self._path, "w", encoding="utf-8") as handle:
                json.dump(self._items, handle, ensure_ascii=False, indent=2)
        except OSError:
            pass
