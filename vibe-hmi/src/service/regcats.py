"""「分类管理」页（2026-12-21 出的设计稿，2026-12-22 实现）：上位机自己的两级分类，做法照寄存器管理系统的分类页——
一级分类一行，下面挂着二级分类；可以新建、重命名、删除，也可以从寄存器管理系统导入。

存在 config/reg_categories.json：[{"id": "rc-0001", "name": "表计信息", "parent": ""}, {"id": "rc-0002", "name": "通信参数",
"parent": "rc-0001"}, …]，parent 是上一级的 id（一级分类是空串），列表的次序就是显示的次序。

寄存器上记的是分类的名字（寄存器管理系统的 cat1 / cat2 也是名字，不是 id），所以同一个上一级下面名字不能重复；
"用它的寄存器"是条数：本机存着的寄存器清单里 cat1 / cat2 等于这个名字的条数（devregs.RegisterCache.used_counts）。
在用着的、下面还有二级分类的不能删。

路径由调用方传进来（同 send_history.py）：测试里是临时目录。
"""
import json
import os

MAX_NAME = 32  # 名字最多 32 个字（和寄存器管理系统一样）


class CategoryError(ValueError):
    """不能建、不能改、不能删的原因（消息直接给用户看）"""


def _clean_name(name) -> str:
    text = str(name or "").strip()
    if not text:
        raise CategoryError("名字不能为空")
    if len(text) > MAX_NAME:
        raise CategoryError(f"名字最多 {MAX_NAME} 个字")
    return text


def load(path: str) -> list[dict]:
    """从文件里读出分类。没有这个文件、读不了、内容不对，都当还没有分类"""
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return []
    if not isinstance(data, list):
        return []
    items = [{"id": str(item.get("id") or ""), "name": str(item.get("name") or ""), "parent": str(item.get("parent") or "")}
             for item in data if isinstance(item, dict) and item.get("id") and item.get("name")]
    ids = {item["id"] for item in items}
    # 上一级已经不在了的二级分类，提升成一级的
    return [dict(item, parent=item["parent"] if item["parent"] in ids else "") for item in items]


def flatten_remote(nodes) -> list[tuple[str, str]]:
    """寄存器管理系统的分类树（GET /api/categories：[{id, name, parentId, children: […]]}]）摊平成 [(一级, 二级)]，
    二级分类的二级是空串。照那边的次序"""
    flat: list[tuple[str, str]] = []
    for node in nodes if isinstance(nodes, list) else []:
        if not isinstance(node, dict) or not node.get("name"):
            continue
        first = str(node["name"]).strip()
        flat.append((first, ""))
        for child in node.get("children") if isinstance(node.get("children"), list) else []:
            if isinstance(child, dict) and child.get("name"):
                flat.append((first, str(child["name"]).strip()))
    return flat


class CategoryTree:
    """两级分类和它的文件。见模块开头的说明"""

    def __init__(self, path: str):
        self._path = path
        self._items: list[dict] | None = None  # 第一次用到时才读

    def items(self) -> list[dict]:
        """全部分类（平的，带上一级的 id），照文件里的次序"""
        return [dict(item) for item in self._all()]

    def create(self, name, parent_id: str = "") -> dict:
        """新建一个分类。parent_id 给了就是那个一级分类下面的二级分类。返回新建的这一条"""
        text = _clean_name(name)
        items = self._all()
        parent = str(parent_id or "")
        if parent:
            if self._find(parent) is None:
                raise CategoryError("上一级分类已经不在了")
            if self._find(parent)["parent"]:
                raise CategoryError("分类只有两级，二级分类下面不能再建")
        if any(item["name"] == text and item["parent"] == parent for item in items):
            where = "这个一级分类下" if parent else ""
            raise CategoryError(f"{where}已经有叫「{text}」的分类")
        item = {"id": self._next_id(), "name": text, "parent": parent}
        items.append(item)
        self._save()
        return dict(item)

    def rename(self, node_id: str, name) -> dict:
        """改一个分类的名字。只改这棵树；本机存的寄存器清单里的 cat1 / cat2 还是那边的名字，重新取清单时会跟着那边变
        （TODO：本机的分类树和设备寄存器页的分组怎么挂钩，等用户定）"""
        text = _clean_name(name)
        item = self._require(node_id)
        if any(other["name"] == text and other["parent"] == item["parent"] and other["id"] != node_id
               for other in self._all()):
            raise CategoryError(f"已经有叫「{text}」的分类")
        item["name"] = text
        self._save()
        return dict(item)

    def delete(self, node_id: str, used=None) -> dict:
        """删一个分类。下面还有二级分类的、还有寄存器在用的不能删。
        used(名字, 所属一级分类的名字) 返回用着它的寄存器条数（一级分类的第二个参数是空串）；不给就不查在不在用"""
        item = self._require(node_id)
        children = [other for other in self._all() if other["parent"] == node_id]
        if children:
            raise CategoryError(f"「{item['name']}」下面还有 {len(children)} 个二级分类，先删掉它们")
        parent = self._find(item["parent"]) if item["parent"] else None
        count = int(used(item["name"], parent["name"] if parent else "") or 0) if used else 0
        if count:
            raise CategoryError(f"有 {count} 条寄存器在用「{item['name']}」，不能删")
        self._items = [other for other in self._all() if other["id"] != node_id]
        self._save()
        return dict(item)

    def merge(self, flat: list[tuple[str, str]]) -> int:
        """导入：按 [(一级, 二级)] 合并进来，同名的（同一个一级分类下）不重复建。返回新建了几个"""
        items = self._all()
        added = 0
        for first, second in flat:
            first = _clean_name(first)  # 那边的名字也按这边的规矩整理一遍（去掉首尾空白、不能太长）
            second = _clean_name(second) if second else ""
            parent = next((item for item in items if not item["parent"] and item["name"] == first), None)
            if parent is None:
                parent = {"id": self._next_id(), "name": first, "parent": ""}
                items.append(parent)
                added += 1
            if not second:
                continue
            if not any(item["parent"] == parent["id"] and item["name"] == second for item in items):
                items.append({"id": self._next_id(), "name": second, "parent": parent["id"]})
                added += 1
        if added:
            self._save()
        return added

    def _next_id(self) -> str:
        numbers = [int(item["id"][3:]) for item in self._all() if item["id"].startswith("rc-") and item["id"][3:].isdigit()]
        return f"rc-{(max(numbers) if numbers else 0) + 1:04d}"

    def _find(self, node_id: str) -> dict | None:
        return next((item for item in self._all() if item["id"] == node_id), None)

    def _require(self, node_id: str) -> dict:
        item = self._find(str(node_id or ""))
        if item is None:
            raise CategoryError("这个分类已经不在了")
        return item

    def _all(self) -> list[dict]:
        if self._items is None:
            self._items = load(self._path)
        return self._items

    def _save(self):
        os.makedirs(os.path.dirname(self._path), exist_ok=True)
        with open(self._path, "w", encoding="utf-8") as handle:
            json.dump(self._items, handle, ensure_ascii=False, indent=2)
