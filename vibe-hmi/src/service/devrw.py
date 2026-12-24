"""「设备读写」页（2026-12-22 用户提的）：一条参数一张卡片，卡片能在网格里拖着排；排列按设备记。

参数本身在参数配置里（"关联到设备读写"选"是"的才出现在这一页，见 store.devrw_params），这里只管排列。
config/devrw_layout.json 是 {设备 id: [参数名, …]}，列表的次序就是卡片在网格里的次序（一行三张，从左到右、从上到下）。
没存过、或者存的是空的，就是默认排列：参数配置里的次序。

路径由调用方传进来（同 send_history.py）：测试里是临时目录。读不了、写不进都不影响别的，只是排过的次序不进来。
"""
import json
import os
import threading


def load(path: str) -> dict[str, list[str]]:
    """从文件里读出每台设备的排列。没有这个文件、读不了、内容不对，都当没存过"""
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict):
        return {}
    return {str(device_id): list(names) for device_id, names in data.items()
            if isinstance(names, list) and all(isinstance(name, str) for name in names)}


def arrange(params: list[dict], layout) -> list[dict]:
    """把这一页的参数按排列放好。layout 是参数名的次序：里面已经删掉的、不再关联的参数不算；
    新关联上、还不在排列里的接在后面（照参数配置里的次序）。layout 不是列表（没存过）就是默认排列"""
    wanted = {p["name"]: p for p in params}
    ordered = [wanted.pop(name) for name in layout if name in wanted] if isinstance(layout, list) else []
    return ordered + [p for p in params if p["name"] in wanted]


def names_of(params: list[dict]) -> list[str]:
    """默认排列：参数配置里的次序"""
    return [p["name"] for p in params]


class LayoutStore:
    """每台设备的排列和它的文件。见模块开头的说明"""

    def __init__(self, path: str):
        self._path = path
        self._lock = threading.RLock()
        self._layout: dict[str, list[str]] | None = None  # 第一次用到时才读

    def get(self, device_id: str) -> list[str] | None:
        """这台设备存过的排列；没存过是 None（用默认排列）"""
        with self._lock:
            if self._layout is None:
                self._layout = load(self._path)
            return list(self._layout[device_id]) if device_id in self._layout else None

    def save(self, device_id: str, names) -> list[str]:
        """记下这台设备的排列（names 要是字符串列表；给出去的是整理过的一份）"""
        if not isinstance(names, list) or not all(isinstance(name, str) for name in names):
            raise ValueError("names 必须是字符串列表")
        with self._lock:
            self._layout = dict(self.get_all())
            self._layout[device_id] = list(names)
            self._save()
            return list(names)

    def reset(self, device_id: str) -> None:
        """恢复默认排列：删掉这台设备存过的那份"""
        with self._lock:
            self._layout = dict(self.get_all())
            self._layout.pop(device_id, None)
            self._save()

    def get_all(self) -> dict[str, list[str]]:
        if self._layout is None:
            self._layout = load(self._path)
        return self._layout

    def _save(self):
        """写回文件。写不进去就算了：这一回还在内存里，下次启动就回到没存过的样子"""
        try:
            os.makedirs(os.path.dirname(self._path), exist_ok=True)
            with open(self._path, "w", encoding="utf-8") as handle:
                json.dump(self._layout, handle, ensure_ascii=False, indent=2)
        except OSError:
            pass
