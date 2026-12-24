"""寄存器管理系统的客户端：参数配置页"从寄存器管理系统导入参数"要的几样。

寄存器管理系统是用户自己的另一个项目（局域网里的网页服务），每个产品名下录好了寄存器。上位机新建设备之后，
选一个产品、勾几条寄存器，就变成这台设备的参数定义（对应关系见 to_param）。这边只读，不往那边写；
所有请求都从后台发出，界面不直接访问寄存器系统。

密码不出后台：连接设置存在 config/register_system.json，交给界面的永远是打码后的（照 model_config 的做法）。
"""
import json
import os
import re
import sys

from .. import paths
from ..store import _parse_addr
from .model_config import mask_key

FILE_NAME = "register_system.json"
# 那边一页最多给 200 条
PAGE_SIZE = 200
# 连接 3 秒、读取 15 秒
TIMEOUT = (3, 15)
# 直连，不走代理：那边在局域网里
NO_PROXY = {"http": None, "https": None}

# 寄存器的类型 → 上位机的数据类型。char、uint8 是字符串、字节数组，上位机没有对应的类型
# char、uint8（字符串 / 字节数组）2026-12-21 起导成 bytes 参数：读显示 HEX 附 ASCII、能写、进历史不画曲线
TYPES = {"float": "float32", "int16_t": "int16", "uint16_t": "uint16", "int32_t": "int32", "uint32_t": "uint32",
         "char": "bytes", "uint8": "bytes"}
UNSUPPORTED = ()
ACCESS = {"ro": "只读", "rw": "读写"}

TEXT_UNSUPPORTED = "字符串或字节数组，上位机不支持"
TEXT_BAD_NAME = "变量名不能当参数名"
TEXT_BAD_TYPE = "这种类型上位机不支持"
TEXT_NAME_EXISTS = "参数名已存在"
TEXT_UNREACHABLE = "连不上寄存器管理系统（{server}）。请确认那台电脑上的服务开着，地址没写错。"
TEXT_UNAUTHORIZED = "用户名或密码不对，请检查连接设置。"
TEXT_FORBIDDEN = "这个账号在寄存器系统里被停用了。"
TEXT_NOT_SYSTEM = "{server} 返回的不是寄存器管理系统的数据，请确认地址没写错。"

# 参数名的规则，和参数配置表单里的一样：字母数字下划线、不以数字开头
_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
# 清单里带上寄存器的这几个字段（界面要显示的）。cat1 / cat2 是一级、二级分类的名字（2026-12-22 加的：设备寄存器页按它们分组）
REGISTER_FIELDS = ("id", "varName", "name", "address", "type", "len", "access", "unitSymbol", "note", "active",
                   "cat1", "cat2")


class RegmgrError(Exception):
    """能直接给用户看的错误（连不上、密码不对……）。消息里不带密码"""


# ===== 连接设置 =====

def config_path() -> str:
    """连接设置的文件：数据目录下 config/register_system.json。用到时才算（数据目录是 Electron 告诉后台的）"""
    return os.path.join(paths.app_root(), "config", FILE_NAME)


def load_config() -> dict:
    """读连接设置；没有这个文件、或者内容读不出来，都算还没有配置"""
    try:
        with open(config_path(), encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict):
        return {}
    return {key: str(data.get(key) or "") for key in ("server_url", "username", "password")}


def save_config(server_url: str, username: str, password: str) -> None:
    path = config_path()
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as handle:
            json.dump({"server_url": server_url, "username": username, "password": password},
                      handle, ensure_ascii=False, indent=2)
    except OSError as e:
        raise RegmgrError(f"连接设置没有保存上（{e}）") from None


def check(server_url: str, username: str, has_password: bool) -> None:
    """保存前的校验。不合法抛 ValueError，消息可以直接给用户看"""
    if not server_url.lower().startswith(("http://", "https://")):
        raise ValueError("服务器地址必须以 http:// 或 https:// 开头")
    if not username:
        raise ValueError("请填写用户名")
    if not has_password:
        raise ValueError("请填写密码")


def public(config: dict) -> dict:
    """去掉密码，只留打码后的那一位"""
    password = config.get("password") or ""
    server_url = config.get("server_url") or ""
    username = config.get("username") or ""
    return {
        "server_url": server_url,
        "username": username,
        "password_masked": mask_key(password) if password else "",
        "has_password": bool(password),
        "configured": bool(server_url and username and password),
    }


# ===== 联网 =====

def _http(method: str, url: str, **kwargs):
    """唯一发请求的地方（测试里换成替身）"""
    import requests  # 用到时才导入：不拖慢后台启动（照 model_config 的做法）
    return requests.request(method, url, **kwargs)


def _unreachable(server: str, error: Exception) -> RegmgrError:
    """连不上、超时、地址根本发不出请求：给用户的都是同一句话；具体原因记到标准错误（没有密码）"""
    print(f"[regmgr] {type(error).__name__}: {error}", file=sys.stderr)
    return RegmgrError(TEXT_UNREACHABLE.format(server=server))


def _object(response) -> dict | None:
    """把返回的内容当成一个 JSON 对象；不是 JSON、或者不是对象（地址写错时可能是别的网页、一段纯文本）算 None"""
    try:
        data = response.json()
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def _array(response) -> list | None:
    """把返回的内容当成一个 JSON 数组；不是 JSON、或者不是数组算 None"""
    try:
        data = response.json()
    except ValueError:
        return None
    return data if isinstance(data, list) else None


def _failure(response, server: str) -> RegmgrError:
    """状态码不是 2xx、或者返回的不是那边的 JSON：换成给用户看的文字"""
    status = response.status_code
    if status == 401:
        return RegmgrError(TEXT_UNAUTHORIZED)
    if status == 403:
        return RegmgrError(TEXT_FORBIDDEN)
    if status < 400:
        return RegmgrError(TEXT_NOT_SYSTEM.format(server=server))
    body = _object(response)
    reason = str(body.get("message") or "没有说明原因") if body is not None else "返回的内容不是 JSON"
    return RegmgrError(f"寄存器管理系统报错（HTTP {status}）：{reason}")


class Client:
    """登录一次，带着那边给的会话 cookie（sid）发后面的请求。一个任务建一个，任务之间不复用（不用管 cookie 过期）"""

    def __init__(self, server_url: str, username: str, password: str):
        self.server = server_url.strip().rstrip("/")
        self._username = username
        self._password = password
        self._sid = ""

    def login(self) -> dict:
        """登录，记下会话 cookie。返回那边的用户信息"""
        response = self._send("post", "/api/auth/login", json={"username": self._username, "password": self._password})
        sid = response.cookies.get("sid") if response.cookies is not None else None
        if not sid:
            raise RegmgrError(TEXT_NOT_SYSTEM.format(server=self.server))
        self._sid = sid
        return response.json().get("user") or {}

    def get(self, path: str, query: dict | None = None) -> dict:
        """发一个要登录的 GET，返回那边的 JSON 对象。还没有会话就先登录（登录过的带着 cookie）"""
        if not self._sid:
            self.login()
        response = self._send("get", path, params=query)
        body = response.json()
        return body if isinstance(body, dict) else {}

    def get_list(self, path: str) -> list:
        """发一个要登录的 GET，返回那边的 JSON 数组（分类树是这样的，外面没有包一层）。还没有会话就先登录"""
        if not self._sid:
            self.login()
        response = self._send("get", path, as_list=True)
        body = response.json()
        return body if isinstance(body, list) else []

    def _send(self, method: str, path: str, as_list: bool = False, **kwargs):
        """地址 = 服务器地址去掉末尾的 / 再拼路径。出错（连不上、4xx / 5xx、返回的不是 JSON）都换成给用户看的文字。
        as_list：那边的接口回的是数组而不是对象（分类树）"""
        if self._sid:
            kwargs["cookies"] = {"sid": self._sid}
        try:
            # 那边在局域网里，直连：系统里设了代理（环境变量或 Windows 的代理设置）时不绕出去
            response = _http(method, self.server + path, timeout=TIMEOUT, proxies=NO_PROXY, **kwargs)
        except Exception as e:  # 联网的种种异常：都是一句话
            raise _unreachable(self.server, e) from None
        if response.status_code >= 400 or (_object(response) is None and not (as_list and _array(response) is not None)):
            raise _failure(response, self.server)
        return response


def fetch_all(client: Client, path: str, query: dict | None = None) -> list[dict]:
    """一页 200 条地翻，直到取完：那边的 total 比已经取到的多，就接着翻下一页"""
    items: list[dict] = []
    page = 1
    while page <= 1000:  # 那边要是页码不对、一直报还有下一页，最多翻 1000 页
        data = client.get(path, dict(query or {}, page=page, pageSize=PAGE_SIZE))
        batch = data.get("items")
        batch = [item for item in batch if isinstance(item, dict)] if isinstance(batch, list) else []
        items.extend(batch)
        total = data.get("total")
        if not batch or not isinstance(total, int) or len(items) >= total:
            return items
        page += 1
    return items


def fetch_products(client: Client) -> list[dict]:
    """所有产品，只留界面要的几项。已停用的排在后面（两边各自保持那边的次序）"""
    products = []
    for item in fetch_all(client, "/api/products"):
        summary = item.get("summary")
        products.append({
            "id": item.get("id"),
            "name": str(item.get("name") or ""),
            "model": str(item.get("model") or ""),
            "active": bool(item.get("active")),
            "total": int(summary.get("total") or 0) if isinstance(summary, dict) else 0,  # 启用的寄存器条数
        })
    return [p for p in products if p["active"]] + [p for p in products if not p["active"]]


def fetch_registers(client: Client, product_id) -> list[dict]:
    """某个产品名下启用的寄存器（不传 active 就只给启用的），那边已经按地址排好"""
    return fetch_all(client, "/api/registers", {"productId": product_id})


def fetch_categories(client: Client) -> list[dict]:
    """那边的分类树（GET /api/categories）：[{id, name, parentId, usedCount, children: […]}]，两级、所有产品共用。
    分类管理页"从寄存器管理系统导入"用（2026-12-22 加的）"""
    return [node for node in client.get_list("/api/categories") if isinstance(node, dict)]


def test_connection(server_url: str, username: str, password: str) -> dict:
    """登录一次、再问一次"我是谁"，看设置对不对。返回 {"ok": True, "user"} 或 {"ok": False, "error"}，不抛异常"""
    try:
        client = Client(server_url, username, password)
        client.login()
        user = client.get("/api/auth/me").get("user")
    except Exception as e:  # 联网的种种异常、接口返回的种种形状：都变成给用户看的文字
        return {"ok": False, "error": str(e) if isinstance(e, RegmgrError) else f"测试连接失败（{type(e).__name__}）"}
    if not user:
        return {"ok": False, "error": "登录后那边没有认出这次会话，请再试一次"}
    return {"ok": True, "user": user}


# ===== 寄存器 → 参数 =====

def to_param(register: dict) -> dict | None:
    """一条寄存器对应的一条参数定义，字段和 api.py 的 _clean_param 存进 params.json 的一样。
    char、uint8（字符串、字节数组）和别的上位机没有的类型返回 None"""
    kind = str(register.get("type") or "")
    if kind not in TYPES:
        return None
    is_bytes = TYPES[kind] == "bytes"
    var_name = str(register.get("varName") or "")
    marked = str(register.get("access") or "")
    # 字节串参数权限没标的默认"读写"（2026-12-21 用户定的，meterID 就是要能写）；别的没标仍按只读算
    access = ACCESS.get(marked, "读写" if is_bytes else "只读")
    unit = str(register.get("unitSymbol") or "").strip()
    address = register.get("address")
    if isinstance(address, (int, float)) and not isinstance(address, bool):
        address = str(int(address))  # 那边给的是十进制的数字，存成十进制的字符串
    else:
        address = str(address or "")
    result = {
        "name": var_name,
        "display": str(register.get("name") or "").strip() or var_name,  # 中文名是空的就用变量名
        "address": address,
        # 字节串是采样参数：轮询才读得到、也进历史（2026-12-21 用户定的）
        "category": "采样参数" if (access == "只读" or is_bytes) else "配置参数",
        "type": TYPES[kind],
        "access": access,
        "curve": "否",
        "status": "否",
        "unit": unit if unit and unit != "/" else "无",
        "decimals": 4 if kind == "float" else 0,
        "min": "",
        "max": "",
        "desc": str(register.get("note") or ""),
    }
    if is_bytes:
        # 长度（字节）寄存器系统没标（meterID 那行是"—"）就默认 6，参数配置里随时可改
        try:
            item_len = max(1, min(246, int(register.get("len") or 6)))
        except (TypeError, ValueError):
            item_len = 6
        result["len"] = item_len
    return result


def _address_value(address) -> int | None:
    """参数地址换算成整数：十进制 900 和 16 进制 0x0384 是同一个地址。解析不了算 None"""
    try:
        return _parse_addr(str(address))
    except ValueError:
        return None


def problem(register: dict, param: dict | None, existing: list[dict]) -> str | None:
    """这条寄存器不能导入的原因；能导入返回 None。
    existing 是这台设备上已有的参数（导入时还要加上这一批里前面已经要加的）"""
    if param is None:
        return TEXT_UNSUPPORTED if register.get("type") in UNSUPPORTED else TEXT_BAD_TYPE
    if not _NAME.fullmatch(param["name"]):
        return TEXT_BAD_NAME
    if any(item.get("name") == param["name"] for item in existing):
        return TEXT_NAME_EXISTS
    value = _address_value(param["address"])
    for item in existing:
        if value is not None and value == _address_value(item.get("address")):
            return f"地址已被参数「{item.get('name')}」占用"
    return None


def list_items(registers: list[dict], existing: list[dict]) -> list[dict]:
    """清单里的一行行：寄存器原来的字段、对应出来的参数（不能导入的类型是 None）、不能导入的原因（能导入是 None）"""
    items = []
    for register in registers:
        param = to_param(register)
        items.append({
            "register": {key: register.get(key) for key in REGISTER_FIELDS},
            "param": param,
            "problem": problem(register, param, existing),
        })
    return items


def picked(registers: list[dict], register_ids: list) -> tuple[list[dict], list]:
    """按勾选的 id 从寄存器里挑出来（保持按地址的次序）。返回（挑中的，勾了但那边已经没有的 id）"""
    wanted = {str(one) for one in register_ids}
    chosen = [register for register in registers if str(register.get("id")) in wanted]
    found = {str(register.get("id")) for register in chosen}
    return chosen, [one for one in register_ids if str(one) not in found]
