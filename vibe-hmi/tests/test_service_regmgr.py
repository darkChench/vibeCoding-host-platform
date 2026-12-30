"""从寄存器管理系统导入参数的后台测试（src/service/regmgr.py 和 api.py 里的 regmgr.*）。

重点看四件事：密码不出后台（交给界面的只有打码后的）；寄存器到参数的对应关系和"不能导入"的判断；
翻页能把两页拼起来；导入是真的写进了 params.json、加不了的跳过并说清原因，而且只存一次盘。
寄存器管理系统用替身（FakeSystem，顶替 regmgr._http），不联网；账号密码都是编的。
用的是真的 Store，配置文件都指到临时目录：不碰真实的 config/ 和 save/。

运行：
    cd vibe-hmi
    .venv/Scripts/python.exe -m pytest tests/test_service_regmgr.py -v
"""
import json
import os
import threading
import time
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest

from src import history_db, paths, store as store_module
from fake_bus import FakeBus
from src.serial import serial_manager as sm_module
from src.service import api, devregs, regcats, regmgr, rpc

SERVER = "http://192.0.2.10:8080"
USER = "zhang"
PASSWORD = "pw-123456"


class Response:
    """一次 HTTP 响应的替身。body 是 None 表示返回的不是 JSON（一段纯文本）"""

    def __init__(self, status=200, body=None, text="", cookies=None):
        self.status_code = status
        self._body = body
        self.cookies = cookies
        self.text = text if body is None else json.dumps(body, ensure_ascii=False)

    def json(self):
        if self._body is None:
            raise ValueError("返回的不是 JSON")
        return self._body


def _page(items, query):
    """照那边的分页：page 从 1 起、每页 pageSize 条，total 是总数"""
    size, page = int(query["pageSize"]), int(query["page"])
    return {"items": items[(page - 1) * size: page * size], "total": len(items), "page": page, "pageSize": size}


def _register(id, varName, address, type, access="ro", **fields):
    return dict({"id": id, "varName": varName, "name": "", "address": address, "type": type, "len": 1,
                 "access": access, "unitSymbol": "/", "note": "", "active": True, "cat1": "", "cat2": ""}, **fields)


PRODUCT_REGISTERS = [
    _register(11, "oil_temp", 100, "float", name="油温", len=2, unitSymbol="℃", note="  精度 0.1 "),
    _register(12, "load_rate", 102, "uint16_t"),                                              # 没有中文名、单位是 "/"
    _register(13, "set_point", 104, "int16_t", access="rw", name="设定值", unitSymbol=" kV ",
              cat1="参数设置", cat2="保护定值"),
    _register(14, "big_count", 106, "int32_t", name="大计数", len=2, unitSymbol=""),
    _register(15, "serial_no", 108, "uint32_t", name="序列号", len=2),
    _register(16, "device_name", 110, "char", name="设备名", len=16, cat1="表计信息", cat2="标识"),
    _register(17, "raw_bytes", 120, "uint8", access="rw", name="原始字节", len=8),
    _register(18, "GWRmtAlmMask（reserved1）", 130, "uint16_t", name="告警掩码"),
    _register(19, "temperature", 200, "float", name="温度"),                                 # 这台设备上已经有 temperature
    _register(20, "backup_pressure", 2, "float", name="备用压力"),                           # 地址 2 = pressure 的 0x0002
    _register(21, "same_name", 140, "uint16_t", name="同名一"),
    _register(22, "same_name", 142, "uint16_t", name="同名二"),
    _register(23, "old_one", 150, "uint16_t", name="停用的", active=False),                     # 停用的不该出现
]


class FakeSystem:
    """寄存器管理系统的替身（顶替 regmgr._http）。照那边真实的行为：登录成功发 cookie sid，之后的请求要带上它；
    列表按 page、pageSize 分页，寄存器只给启用的、按地址排好。calls 记下收到的每一个请求"""

    USERS = {USER: PASSWORD, "li": "pw-654321"}
    DISABLED = {"li"}

    def __init__(self):
        self.products = [
            {"id": 2, "name": "开关柜 B", "model": "KG-20", "active": False},
            {"id": 1, "name": "变压器 A", "model": "TX-100", "active": True},
            {"id": 3, "name": "空产品", "model": "E-1", "active": True},
        ]
        self.registers = {1: [dict(row) for row in PRODUCT_REGISTERS], 3: []}
        # 那边的分类树（GET /api/categories 回的是一个数组）：全局的、两级
        self.categories = [
            {"id": 1, "name": "表计信息", "parentId": None, "usedCount": 3, "children": [
                {"id": 11, "name": "通信参数", "parentId": 1, "usedCount": 2, "children": []}]},
            {"id": 2, "name": "运行数据", "parentId": None, "usedCount": 9, "children": [
                {"id": 21, "name": "温度", "parentId": 2, "usedCount": 1, "children": []}]},
        ]
        self.calls = []
        self.sessions = {}
        self.offline = False       # 连不上
        self.no_cookie = False     # 登录成功却不给 cookie
        self.plain = {}            # 路径 → (状态码, 一段文字)：回的不是 JSON

    def __call__(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs))
        if self.offline:
            raise ConnectionError(f"[WinError 10061] 由于目标计算机积极拒绝，无法连接：{url}")
        parts = urlsplit(url)
        if parts.path in self.plain:
            status, text = self.plain[parts.path]
            return Response(status, text=text)
        # 查询参数：真的 requests 会把 params 拼进网址，替身直接从交上来的 params 里读
        query = {str(key): str(value) for key, value in (kwargs.get("params") or {}).items()}
        query.update({key: values[0] for key, values in parse_qs(parts.query).items()})
        status, body, cookies = self._handle(method, parts.path, query, kwargs)
        return Response(status, body=body, cookies=cookies)

    def _handle(self, method, path, query, kwargs):
        if method == "post" and path == "/api/auth/login":
            form = kwargs["json"]
            user = form["username"]
            if self.USERS.get(user) != form["password"]:
                return 401, {"message": "密码不对"}, None
            if user in self.DISABLED:
                return 403, {"message": f"账号“{user}”已被停用，请联系管理员"}, None
            sid = f"sid-{len(self.sessions) + 1}"
            self.sessions[sid] = {"id": 1, "username": user, "realName": "张工", "role": "admin"}
            return 200, {"user": self.sessions[sid]}, None if self.no_cookie else {"sid": sid}
        if path == "/api/auth/setup":
            return 200, {"hasUsers": True, "built": "2026-12-15T06:49:05.086Z"}, None
        sid = (kwargs.get("cookies") or {}).get("sid")
        if path == "/api/auth/me":  # 那边没登录时不报错，回 user: null
            return 200, {"user": self.sessions.get(sid), "built": "x"}, None
        if sid not in self.sessions:
            return 401, {"message": "请先登录"}, None
        if method == "get" and path == "/api/products":
            rows = [dict(p, summary={"total": sum(1 for r in self.registers.get(p["id"], []) if r["active"])})
                    for p in sorted(self.products, key=lambda p: p["id"])]
            return 200, _page(rows, query), None
        if method == "get" and path == "/api/categories":
            return 200, self.categories, None
        if method == "get" and path == "/api/registers":
            product = int(query.get("productId", "0"))
            if not any(p["id"] == product for p in self.products):
                return 404, {"message": "找不到这个产品"}, None
            rows = sorted((r for r in self.registers.get(product, []) if r["active"]),
                          key=lambda r: (r["address"], r["varName"], r["id"]))
            return 200, _page(rows, query), None
        return 404, {"message": "接口不存在"}, None


class Sink:
    """协议输出的替身：把写出去的每一行记下来（事件也在里面）"""

    def __init__(self):
        self.lines = []
        self._lock = threading.Lock()

    def write(self, text):
        with self._lock:
            self.lines.append(text)
        return len(text)

    def flush(self):
        pass

    def events(self, name):
        with self._lock:
            messages = [json.loads(line) for line in list(self.lines)]
        return [message["params"] for message in messages if message.get("event") == name]


@pytest.fixture
def env(monkeypatch, tmp_path):
    """真的 Store + 都指到临时目录的配置文件（含寄存器系统的连接设置）+ 后台方法表 + 那边的替身"""
    files = tmp_path / "config"
    files.mkdir()
    for name, filename in (("DEVICES_FILE", "devices.json"), ("PARAMS_FILE", "params.json"),
                           ("POLICY_FILE", "policy.json"), ("HISTORY_FILE", "send_history.json"),
                           ("MODEL_CONFIG_FILE", "model_config.json")):
        monkeypatch.setattr(store_module, name, str(files / filename))
    monkeypatch.setattr(history_db, "_DB_DIR", str(tmp_path))
    monkeypatch.setattr(history_db, "DB_PATH", str(tmp_path / "history.db"))
    monkeypatch.setattr(paths, "_root_override", str(tmp_path))
    monkeypatch.setattr(api, "store", store_module.Store())
    system = FakeSystem()
    monkeypatch.setattr(regmgr, "_http", system)
    sink = Sink()
    server = rpc.RpcServer(out=sink)
    state = SimpleNamespace(
        files=files, sink=sink, system=system, methods=api.build_methods(server), shutdown=server.on_shutdown,
        reopen=lambda: store_module.Store(),
        read=lambda filename: json.loads((files / filename).read_text(encoding="utf-8")),
        file=lambda: (files / regmgr.FILE_NAME).read_text(encoding="utf-8"),
    )
    # 规矩：碰配置之前核对文件确实指向临时目录（真实的那个目录里有用户的 API Key 和寄存器系统的密码）
    assert os.path.normcase(str(tmp_path)) in os.path.normcase(regmgr.config_path())
    assert os.path.normcase(str(tmp_path)) in os.path.normcase(store_module.PARAMS_FILE)
    yield state
    state.shutdown()


def _call(env, method, /, **params):
    return env.methods[method](params)


def _error(env, method, /, **params):
    with pytest.raises(rpc.RpcError) as caught:
        _call(env, method, **params)
    return caught.value


def _wait_job(env, job_id, timeout=5.0):
    """等一个任务结束，返回它的 job.done 事件"""
    deadline = time.time() + timeout
    while time.time() < deadline:
        found = [event for event in env.sink.events("job.done") if event["job_id"] == job_id]
        if found:
            return found[0]
        time.sleep(0.01)
    raise AssertionError("任务没有结束")


def _job(env, method, /, **params):
    """登记一个任务并等它结束；任务失败直接让测试失败，并把原因写出来"""
    event = _wait_job(env, _call(env, method, **params)["job_id"])
    assert event["ok"], event.get("error")
    assert event["tag"] == method
    return event["result"]


def _save_settings(env, **overrides):
    fields = {"server_url": SERVER, "username": USER, "password": PASSWORD}
    return _call(env, "regmgr.config_save", **dict(fields, **overrides))


def _client(env):
    return regmgr.Client(SERVER + "/", USER, PASSWORD)


def _problem(env, var_name):
    return next(item["problem"] for item in _job(env, "regmgr.registers", device_id="dev-001", product_id="1")["items"]
                if item["register"]["varName"] == var_name)


# ===== 寄存器 → 参数 =====

class TestMapping:
    @pytest.mark.parametrize("kind, expected, decimals", [
        ("float", "float32", 4), ("int16_t", "int16", 0), ("uint16_t", "uint16", 0),
        ("int32_t", "int32", 0), ("uint32_t", "uint32", 0),
    ])
    def test_five_types_map_and_decimals_follow(self, kind, expected, decimals):
        param = regmgr.to_param(_register(1, "x", 4096, kind))
        assert param["type"] == expected and param["decimals"] == decimals and param["address"] == "4096"

    @pytest.mark.parametrize("kind", ["double", "", None])
    def test_other_types_have_no_param(self, kind):
        assert regmgr.to_param(_register(1, "x", 1, kind)) is None

    def test_string_and_byte_array_import_as_bytes(self):
        """char / uint8（字符串、字节数组）2026-12-21 起导成 bytes 参数：长度带过来（没标默认 6）、
        权限没标的默认读写、标了 ro 的仍只读，归成采样参数（轮询才读得到、也进历史）"""
        param = regmgr.to_param(_register(16, "device_name", 110, "char", name="设备名", len=16))   # 标了 ro：只读
        assert param["type"] == "bytes" and param["len"] == 16 and param["access"] == "只读"
        assert param["category"] == "采样参数"
        param = regmgr.to_param(_register(1, "a", 5, "uint8", access=None, len=None))   # 没标权限：默认读写；长度没标：默认 6
        assert param["type"] == "bytes" and param["len"] == 6 and param["access"] == "读写"
        assert regmgr.problem(_register(1, "a", 5, "char"), regmgr.to_param(_register(1, "a", 5, "char")), []) is None

    def test_the_whole_param_looks_like_a_stored_one(self):
        param = regmgr.to_param(_register(1, "oil_temp", 100, "float", name="油温", unitSymbol="℃", note="  精度 0.1 "))
        assert param == {
            "name": "oil_temp", "display": "油温", "address": "100", "category": "采样参数", "type": "float32",
            "access": "只读", "curve": "否", "status": "否", "unit": "℃", "decimals": 4, "min": "", "max": "",
            "desc": "  精度 0.1 ",
        }
        # 字段不多不少，就是 api.py 的 _clean_param 存下来的那几个（TestJobs 里再和表单存出来的一条对一次）
        assert sorted(param) == sorted(_stored_keys())

    @pytest.mark.parametrize("symbol, expected", [("/", "无"), ("", "无"), (None, "无"), ("   ", "无"),
                                                  (" kV ", "kV"), ("℃", "℃")])
    def test_unit(self, symbol, expected):
        assert regmgr.to_param(_register(1, "x", 1, "uint16_t", unitSymbol=symbol))["unit"] == expected

    @pytest.mark.parametrize("name, expected", [("", "oil_temp"), (None, "oil_temp"), ("  ", "oil_temp"),
                                                (" 油温 ", "油温")])
    def test_blank_chinese_name_falls_back_to_the_var_name(self, name, expected):
        assert regmgr.to_param(_register(1, "oil_temp", 1, "float", name=name))["display"] == expected

    def test_access_decides_permission_and_category(self):
        assert regmgr.to_param(_register(1, "a", 1, "uint16_t", access="ro"))["access"] == "只读"
        assert regmgr.to_param(_register(1, "a", 1, "uint16_t", access="ro"))["category"] == "采样参数"
        assert regmgr.to_param(_register(1, "a", 1, "uint16_t", access="rw"))["access"] == "读写"
        assert regmgr.to_param(_register(1, "a", 1, "uint16_t", access="rw"))["category"] == "配置参数"
        # 不认识的读写方式按只读算：宁可不写设备，也不瞎写
        unknown = regmgr.to_param(_register(1, "a", 1, "uint16_t", access="wo"))
        assert unknown["access"] == "只读" and unknown["category"] == "采样参数"

    def test_curve_and_status_are_off_and_range_is_empty(self):
        param = regmgr.to_param(_register(1, "a", 1, "float", access="rw"))
        assert param["curve"] == "否" and param["status"] == "否" and param["min"] == "" and param["max"] == ""


def _stored_keys():
    """_clean_param 存下来的字段名：照 api.py 里那一份的字段"""
    return ["name", "display", "address", "category", "type", "access", "curve", "status",
            "unit", "decimals", "min", "max", "desc"]


# ===== 能不能导入 =====

class TestProblems:
    EXISTING = [{"name": "temperature", "address": "0x0000"}, {"name": "pressure", "address": "0x0002"}]

    def test_var_name_that_cannot_be_a_param_name(self):
        register = _register(1, "GWRmtAlmMask（reserved1）", 130, "uint16_t")
        assert regmgr.problem(register, regmgr.to_param(register), []) == "变量名不能当参数名"
        for bad in ("1abc", "a-b", "a b", "温度", ""):
            assert regmgr.problem(_register(1, bad, 1, "uint16_t"), regmgr.to_param(_register(1, bad, 1, "uint16_t")), []) \
                == "变量名不能当参数名"

    def test_address_taken_by_decimal_or_hex(self):
        for address in (2, "0x0002"):
            register = _register(1, "backup_pressure", 2, "float")
            existing = [{"name": "pressure", "address": address}]
            assert regmgr.problem(register, regmgr.to_param(register), existing) == "地址已被参数「pressure」占用"
        # 只差一个地址就不算占用；解析不了的地址也不算
        assert regmgr.problem(_register(1, "x", 3, "float"), regmgr.to_param(_register(1, "x", 3, "float")),
                              self.EXISTING) is None
        assert regmgr.problem(_register(1, "x", 2, "float"), regmgr.to_param(_register(1, "x", 2, "float")),
                              [{"name": "odd", "address": "abc"}]) is None

    def test_name_already_exists(self):
        register = _register(1, "temperature", 200, "float")
        assert regmgr.problem(register, regmgr.to_param(register), self.EXISTING) == "参数名已存在"

    def test_name_is_reported_before_address(self):
        # 名字和地址都撞上的是同一条（这条寄存器已经导入过）：先说名字
        register = _register(1, "pressure", 2, "float")
        assert regmgr.problem(register, regmgr.to_param(register), self.EXISTING) == "参数名已存在"

    def test_importable_rows_have_no_problem(self):
        register = _register(1, "oil_temp", 100, "float")
        assert regmgr.problem(register, regmgr.to_param(register), self.EXISTING) is None


# ===== 联网：登录、cookie、翻页、报错 =====

class TestClient:
    def test_login_sends_the_form_and_keeps_the_cookie(self, env):
        client = _client(env)
        assert client.login() == {"id": 1, "username": USER, "realName": "张工", "role": "admin"}
        method, url, kwargs = env.system.calls[0]
        assert (method, url) == ("post", SERVER + "/api/auth/login")  # 末尾的 / 去掉了再拼路径
        assert kwargs["json"] == {"username": USER, "password": PASSWORD}
        assert kwargs["timeout"] == (3, 15)

    def test_later_requests_carry_the_cookie(self, env):
        client = _client(env)
        client.login()
        assert client.get("/api/auth/me")["user"]["username"] == USER
        assert env.system.calls[-1][2]["cookies"] == {"sid": "sid-1"}

    def test_without_a_session_the_system_asks_for_it(self, env):
        client = _client(env)
        client.login()
        env.system.sessions.clear()  # 那边的会话作废了（比如改过密码）：带着旧 cookie 去要，是 401
        with pytest.raises(regmgr.RegmgrError, match="用户名或密码不对"):
            client.get("/api/products")

    def test_the_first_request_logs_in_by_itself(self, env):
        assert regmgr.fetch_registers(_client(env), 3) == []
        assert [call[0] for call in env.system.calls] == ["post", "get"]  # 先登录，再取数据
        assert env.system.calls[1][2]["cookies"] == {"sid": "sid-1"}

    @pytest.mark.parametrize("username, password, text", [
        (USER, "wrong", "用户名或密码不对，请检查连接设置。"),
        ("nobody", PASSWORD, "用户名或密码不对，请检查连接设置。"),
        ("li", "pw-654321", "这个账号在寄存器系统里被停用了。"),
    ])
    def test_login_errors(self, env, username, password, text):
        with pytest.raises(regmgr.RegmgrError) as caught:
            regmgr.Client(SERVER, username, password).login()
        assert str(caught.value) == text
        assert PASSWORD not in str(caught.value)

    def test_cannot_connect(self, env):
        env.system.offline = True
        with pytest.raises(regmgr.RegmgrError) as caught:
            _client(env).login()
        assert str(caught.value) == f"连不上寄存器管理系统（{SERVER}）。请确认那台电脑上的服务开着，地址没写错。"

    def test_other_errors_carry_the_status_and_message(self, env):
        client = _client(env)
        client.login()
        with pytest.raises(regmgr.RegmgrError, match=r"^寄存器管理系统报错（HTTP 404）：找不到这个产品$"):
            client.get("/api/registers", {"productId": 99})

    def test_plain_text_instead_of_json(self, env):
        env.system.plain["/api/products"] = (200, "<!doctype html><title>别的网站</title>")
        env.system.plain["/api/registers"] = (503, "Service Unavailable")
        client = _client(env)
        client.login()
        with pytest.raises(regmgr.RegmgrError, match="返回的不是寄存器管理系统的数据"):
            client.get("/api/products")
        with pytest.raises(regmgr.RegmgrError, match=r"HTTP 503）：返回的内容不是 JSON$"):
            client.get("/api/registers", {"productId": 1})

    def test_login_without_a_cookie(self, env):
        env.system.no_cookie = True
        with pytest.raises(regmgr.RegmgrError, match="返回的不是寄存器管理系统的数据"):
            _client(env).login()

    def test_products_are_paged_in_and_inactive_go_last(self, env):
        env.system.products = [{"id": n, "name": f"产品{n}", "model": f"M-{n}", "active": n != 1}
                               for n in range(1, 208)]
        products = regmgr.fetch_products(_client(env))
        assert len(products) == 207
        assert [p["name"] for p in products] == [f"产品{n}" for n in range(2, 208)] + ["产品1"]
        assert products[0] == {"id": 2, "name": "产品2", "model": "M-2", "active": True, "total": 0}
        pages = [call[2]["params"] for call in env.system.calls if call[0] == "get"]
        assert pages == [{"page": 1, "pageSize": 200}, {"page": 2, "pageSize": 200}]

    def test_registers_are_paged_in(self, env):
        env.system.registers[1] = [_register(n, f"r{n}", n, "uint16_t") for n in range(1, 462)]
        rows = regmgr.fetch_registers(_client(env), 1)
        assert len(rows) == 461 and [r["id"] for r in rows] == list(range(1, 462))
        queries = [call[2]["params"] for call in env.system.calls if call[0] == "get"]
        assert queries == [{"productId": 1, "page": 1, "pageSize": 200},
                           {"productId": 1, "page": 2, "pageSize": 200},
                           {"productId": 1, "page": 3, "pageSize": 200}]

    def test_an_empty_product_needs_a_login_and_one_request(self, env):
        assert regmgr.fetch_registers(_client(env), 3) == []
        assert [call[0] for call in env.system.calls] == ["post", "get"]

    def test_only_enabled_registers_in_address_order(self, env):
        rows = regmgr.fetch_registers(_client(env), 1)
        assert [r["id"] for r in rows] == [20, 11, 12, 13, 14, 15, 16, 17, 18, 21, 22, 19]

    def test_a_page_that_never_ends_is_cut_off(self, env, monkeypatch):
        class Endless(FakeSystem):
            def _handle(self, method, path, query, kwargs):
                if path == "/api/registers":  # 那边页码坏了：每页都回同样的 10 条，总数却说有 10 万
                    return 200, {"items": [_register(1, "x", 1, "uint16_t")] * 10, "total": 100000, "page": 1}, None
                return super()._handle(method, path, query, kwargs)

        system = Endless()
        monkeypatch.setattr(regmgr, "_http", system)
        rows = regmgr.fetch_registers(regmgr.Client(SERVER, USER, PASSWORD), 1)
        assert len(rows) == 10000 and len([c for c in system.calls if "registers" in c[1]]) == 1000

    def test_list_items(self, env):
        items = regmgr.list_items(PRODUCT_REGISTERS, api.store._cur_params("dev-001"))
        by_name = {item["register"]["varName"]: item for item in items}
        assert set(by_name["oil_temp"]["register"]) == set(regmgr.REGISTER_FIELDS)
        assert by_name["device_name"]["param"]["type"] == "bytes" and by_name["device_name"]["param"]["len"] == 16
        assert by_name["oil_temp"]["problem"] is None
        assert by_name["device_name"]["problem"] is None
        assert by_name["GWRmtAlmMask（reserved1）"]["problem"] == "变量名不能当参数名"
        assert by_name["backup_pressure"]["problem"] == "地址已被参数「pressure」占用"
        assert by_name["temperature"]["problem"] == "参数名已存在"

    def test_picked_keeps_address_order_and_reports_the_missing(self, env):
        chosen, missing = regmgr.picked(PRODUCT_REGISTERS, [19, 11, 999, "12"])
        assert [r["id"] for r in chosen] == [11, 12, 19] and missing == [999]


# ===== 连接设置 =====

class TestSettings:
    def test_nothing_saved_yet(self, env):
        assert _call(env, "regmgr.config_get") == {
            "server_url": "", "username": "", "password_masked": "", "has_password": False, "configured": False,
        }
        assert not env.files.joinpath(regmgr.FILE_NAME).exists()

    def test_save_masks_the_password_and_writes_the_file(self, env):
        result = _save_settings(env, server_url="  " + SERVER + "/  ", password=" " + PASSWORD + " ")
        assert result == {
            "server_url": SERVER + "/", "username": USER, "password_masked": "••••3456", "has_password": True,
            "configured": True,
        }
        assert "password" not in result
        saved = json.loads(env.file())
        assert saved == {"server_url": SERVER + "/", "username": USER, "password": PASSWORD}
        assert _call(env, "regmgr.config_get") == result

    def test_blank_password_keeps_the_saved_one(self, env):
        _save_settings(env)
        result = _save_settings(env, username="li", password="")
        assert result["username"] == "li" and result["password_masked"] == "••••3456" and result["configured"]
        assert json.loads(env.file())["password"] == PASSWORD

    def test_a_typed_password_replaces_the_old_one(self, env):
        _save_settings(env)
        assert _save_settings(env, password="pw-999999")["password_masked"] == "••••9999"
        assert json.loads(env.file())["password"] == "pw-999999"

    def test_short_password_is_only_masked(self, env):
        assert _save_settings(env, password="ab")["password_masked"] == "••••"

    @pytest.mark.parametrize("overrides, message", [
        ({"server_url": "192.168.0.188:8080"}, "服务器地址必须以 http:// 或 https:// 开头"),
        ({"server_url": "ftp://192.168.0.188"}, "服务器地址必须以 http:// 或 https:// 开头"),
        ({"server_url": ""}, "服务器地址必须以 http:// 或 https:// 开头"),
        ({"username": "  "}, "请填写用户名"),
        ({"password": ""}, "请填写密码"),  # 之前也没存过密码
    ])
    def test_bad_settings_are_rejected_and_nothing_is_written(self, env, overrides, message):
        error = _error(env, "regmgr.config_save", **dict({"server_url": SERVER, "username": USER,
                                                          "password": PASSWORD}, **overrides))
        assert str(error) == message and error.code == rpc.INTERNAL_ERROR
        assert not env.files.joinpath(regmgr.FILE_NAME).exists()

    def test_uppercase_scheme_is_accepted(self, env):
        assert _save_settings(env, server_url=SERVER.replace("http", "HTTP"))["configured"]

    def test_a_broken_file_counts_as_not_configured(self, env):
        env.files.joinpath(regmgr.FILE_NAME).write_text("{not json", encoding="utf-8")
        assert _call(env, "regmgr.config_get")["configured"] is False

    def test_jobs_refuse_before_the_settings_are_saved(self, env):
        for method, params in (("regmgr.products", {}), ("regmgr.registers", {"device_id": "dev-001", "product_id": "1"}),
                               ("regmgr.import", {"device_id": "dev-001", "product_id": "1", "register_ids": [11]})):
            error = _error(env, method, **params)
            assert str(error) == "还没有填写寄存器管理系统的连接设置"
        assert env.system.calls == [] and env.sink.events("job.done") == []

    def test_an_incomplete_test_form_starts_no_job(self, env):
        error = _error(env, "regmgr.test", server_url=SERVER, username=USER, password="")
        assert str(error) == "请先填写服务器地址、用户名和密码，再测试连接"
        assert env.system.calls == [] and env.sink.events("job.done") == []


# ===== 方法：任务 =====

class TestJobs:
    def test_test_connection_with_unsaved_settings(self, env):
        event = _wait_job(env, _call(env, "regmgr.test", server_url=SERVER, username=USER, password=PASSWORD)["job_id"])
        assert event == {"job_id": 1, "ok": True, "tag": "regmgr.test",
                         "result": {"ok": True, "user": {"id": 1, "username": USER, "realName": "张工", "role": "admin"}}}
        assert not env.files.joinpath(regmgr.FILE_NAME).exists()  # 测试连接不保存

    def test_test_connection_with_the_saved_settings(self, env):
        _save_settings(env)
        assert _job(env, "regmgr.test") == {"ok": True, "user": {"id": 1, "username": USER, "realName": "张工",
                                                                   "role": "admin"}}
        assert _job(env, "regmgr.test", server_url=SERVER, username=USER, password="")["ok"]

    def test_test_connection_reports_what_is_wrong(self, env):
        wrong = _job(env, "regmgr.test", server_url=SERVER, username=USER, password="wrong")
        assert wrong == {"ok": False, "error": "用户名或密码不对，请检查连接设置。"}
        disabled = _job(env, "regmgr.test", server_url=SERVER, username="li", password="pw-654321")
        assert disabled == {"ok": False, "error": "这个账号在寄存器系统里被停用了。"}
        env.system.offline = True
        offline = _job(env, "regmgr.test", server_url=SERVER, username=USER, password=PASSWORD)
        assert offline == {"ok": False, "error": f"连不上寄存器管理系统（{SERVER}）。请确认那台电脑上的服务开着，地址没写错。"}

    def test_test_connection_when_the_system_does_not_know_the_session(self, env):
        env.system.no_cookie = True
        result = _job(env, "regmgr.test", server_url=SERVER, username=USER, password=PASSWORD)
        assert result["ok"] is False and "不是寄存器管理系统的数据" in result["error"]

    def test_the_call_returns_before_the_network_does(self, env, monkeypatch):
        gate = threading.Event()

        def slow(method, url, **kwargs):
            gate.wait(3)
            return FakeSystem.__call__(env.system, method, url, **kwargs)

        monkeypatch.setattr(regmgr, "_http", slow)
        started = time.time()
        job_id = _call(env, "regmgr.test", server_url=SERVER, username=USER, password=PASSWORD)["job_id"]
        returned = time.time() - started
        assert job_id == 1 and returned < 1 and env.sink.events("job.done") == []
        gate.set()
        assert _wait_job(env, job_id)["result"]["ok"] is True

    def test_products(self, env):
        _save_settings(env)
        assert _job(env, "regmgr.products") == {"products": [
            {"id": 1, "name": "变压器 A", "model": "TX-100", "active": True, "total": 12},
            {"id": 3, "name": "空产品", "model": "E-1", "active": True, "total": 0},
            {"id": 2, "name": "开关柜 B", "model": "KG-20", "active": False, "total": 0},
        ]}

    def test_registers(self, env):
        _save_settings(env)
        items = _job(env, "regmgr.registers", device_id="dev-001", product_id="1")["items"]
        assert [item["register"]["id"] for item in items] == [20, 11, 12, 13, 14, 15, 16, 17, 18, 21, 22, 19]
        first = items[1]
        assert first["register"] == {"id": 11, "varName": "oil_temp", "name": "油温", "address": 100, "type": "float",
                                     "len": 2, "access": "ro", "unitSymbol": "℃", "note": "  精度 0.1 ", "active": True,
                                     "cat1": "", "cat2": ""}  # 一级、二级分类的名字（2026-12-22 起清单里带着）
        assert first["param"]["type"] == "float32" and first["param"]["decimals"] == 4 and first["problem"] is None
        assert _problem(env, "load_rate") is None
        assert _problem(env, "device_name") is None
        assert _problem(env, "GWRmtAlmMask（reserved1）") == "变量名不能当参数名"
        assert _problem(env, "backup_pressure") == "地址已被参数「pressure」占用"
        assert _problem(env, "temperature") == "参数名已存在"

    def test_registers_check_against_the_requested_device(self, env):
        _save_settings(env)
        _call(env, "device.add", name="二号", slave_id=2)
        items = _job(env, "regmgr.registers", device_id="dev-002", product_id="1")["items"]
        # 二号设备一条参数都没有：只有变量名不合法的那一条导不了
        assert [item["problem"] for item in items] == [None] * 8 + ["变量名不能当参数名"] + [None] * 3

    def test_registers_bad_params(self, env):
        _save_settings(env)
        assert _error(env, "regmgr.registers", device_id="dev-001", product_id="").code == rpc.INVALID_PARAMS
        assert "设备不存在" in str(_error(env, "regmgr.registers", device_id="dev-009", product_id="1"))
        # 那边找不到这个产品：任务失败，文字里带着状态码和那边的 message
        event = _wait_job(env, _call(env, "regmgr.registers", device_id="dev-001", product_id="99")["job_id"])
        assert event["ok"] is False and event["error"] == "寄存器管理系统报错（HTTP 404）：找不到这个产品"

    def test_import_writes_the_params_file(self, env):
        _save_settings(env)
        ids = [11, 12, 13, 14, 15]
        result = _job(env, "regmgr.import", device_id="dev-001", product_id="1", register_ids=ids)
        assert result == {"added": ["oil_temp", "load_rate", "set_point", "big_count", "serial_no"], "skipped": []}
        saved = env.read("params.json")["dev-001"]
        assert [p["name"] for p in saved] == ["temperature", "pressure", "sample_period", "device_addr",
                                              "oil_temp", "load_rate", "set_point", "big_count", "serial_no"]
        assert saved[0] == store_module.DEFAULT_PARAMS[0]  # 原来的一条没动
        assert saved[4] == {
            "name": "oil_temp", "display": "油温", "address": "100", "category": "采样参数", "type": "float32",
            "access": "只读", "curve": "否", "status": "否", "button": "否", "devrw": "否",  # 后两项 2026-12-22 加的
            "unit": "℃", "decimals": 4, "min": "", "max": "", "desc": "精度 0.1",
        }
        assert saved[5]["display"] == "load_rate" and saved[5]["unit"] == "无" and saved[5]["decimals"] == 0
        assert saved[6]["category"] == "配置参数" and saved[6]["access"] == "读写" and saved[6]["unit"] == "kV"
        assert saved[7]["type"] == "int32" and saved[8]["type"] == "uint32"
        # 重新打开也在；别的设备不受影响
        assert [p["name"] for p in env.reopen().params["dev-001"][4:]] == result["added"]
        # 字段和在表单里存出来的一条一模一样（都经过 api.py 的 _clean_param）
        via_form = _call(env, "param.save", device_id="dev-001", param={
            "name": "by_form", "display": "表单存的", "address": "6000", "category": "采样参数", "type": "uint16",
            "access": "只读", "unit": "-", "decimals": 0})["param"]
        assert sorted(via_form) == sorted(saved[4])

    def test_import_saves_once(self, env, monkeypatch):
        _save_settings(env)
        original = api.store.save_params
        count = []

        def counted():
            count.append(1)
            original()

        monkeypatch.setattr(api.store, "save_params", counted)
        _job(env, "regmgr.import", device_id="dev-001", product_id="1", register_ids=[11, 12, 13])
        assert count == [1]

    def test_import_skips_what_cannot_be_imported(self, env):
        _save_settings(env)
        ids = [11, 16, 18, 19, 20, 999, "12"]
        result = _job(env, "regmgr.import", device_id="dev-001", product_id="1", register_ids=ids)
        assert result["added"] == ["oil_temp", "load_rate", "device_name"]
        assert result["skipped"] == [
            {"name": "backup_pressure", "reason": "地址已被参数「pressure」占用"},
            {"name": "GWRmtAlmMask（reserved1）", "reason": "变量名不能当参数名"},
            {"name": "temperature", "reason": "参数名已存在"},
            {"name": "999", "reason": "这条寄存器在系统里已经不存在，或者被停用了"},
        ]
        assert [p["name"] for p in env.read("params.json")["dev-001"][4:]] == ["oil_temp", "load_rate", "device_name"]

    def test_import_skips_an_address_taken_after_the_list_was_shown(self, env):
        _save_settings(env)
        assert _problem(env, "set_point") is None  # 列清单的时候地址 104 是空的
        _call(env, "param.save", device_id="dev-001", param={
            "name": "threshold", "display": "阈值", "address": "0x0068", "category": "配置参数", "type": "int16",
            "access": "读写", "unit": "-", "decimals": 0})
        result = _job(env, "regmgr.import", device_id="dev-001", product_id="1", register_ids=[13, 11])
        assert result == {"added": ["oil_temp"],
                          "skipped": [{"name": "set_point", "reason": "地址已被参数「threshold」占用"}]}

    def test_import_skips_a_name_taken_after_the_list_was_shown(self, env):
        _save_settings(env)
        _call(env, "param.save", device_id="dev-001", param={
            "name": "oil_temp", "display": "别的油温", "address": "5000", "category": "采样参数", "type": "float32",
            "access": "只读", "unit": "℃", "decimals": 1})
        result = _job(env, "regmgr.import", device_id="dev-001", product_id="1", register_ids=[11, 12])
        assert result == {"added": ["load_rate"], "skipped": [{"name": "oil_temp", "reason": "参数名已存在"}]}

    def test_import_sees_registers_changed_in_the_system(self, env):
        _save_settings(env)
        env.system.registers[1] = [dict(row) for row in PRODUCT_REGISTERS]
        env.system.registers[1][0]["address"] = 0x0002  # 列清单之后那边把 oil_temp 挪到了 pressure 的地址上
        result = _job(env, "regmgr.import", device_id="dev-001", product_id="1", register_ids=[11])
        assert result == {"added": [], "skipped": [{"name": "oil_temp", "reason": "地址已被参数「pressure」占用"}]}
        env.system.registers[1][0]["address"] = 700
        assert _job(env, "regmgr.import", device_id="dev-001", product_id="1", register_ids=[11])["added"] == ["oil_temp"]
        assert env.read("params.json")["dev-001"][-1]["address"] == "700"

    def test_import_of_two_with_the_same_name_adds_one(self, env):
        _save_settings(env)
        result = _job(env, "regmgr.import", device_id="dev-001", product_id="1", register_ids=[21, 22])
        assert result == {"added": ["same_name"],
                          "skipped": [{"name": "same_name", "reason": "参数名已存在"}]}

    def test_import_out_of_range_address_is_skipped(self, env):
        _save_settings(env)
        env.system.registers[1].append(_register(30, "too_far", 70000, "uint16_t"))
        result = _job(env, "regmgr.import", device_id="dev-001", product_id="1", register_ids=[30, 11])
        assert result == {"added": ["oil_temp"], "skipped": [{"name": "too_far", "reason": "地址范围 0~65535"}]}

    def test_import_to_a_device_with_no_params(self, env):
        _save_settings(env)
        _call(env, "device.add", name="二号", slave_id=2)
        result = _job(env, "regmgr.import", device_id="dev-002", product_id="1", register_ids=[19, 20, 11])
        assert result["added"] == ["backup_pressure", "oil_temp", "temperature"]
        assert [p["name"] for p in env.read("params.json")["dev-002"]] == result["added"]
        assert len(env.read("params.json")["dev-001"]) == 4

    def test_import_nothing_picked_writes_nothing(self, env, monkeypatch):
        _save_settings(env)
        monkeypatch.setattr(api.store, "save_params", lambda: pytest.fail("没有要加的不该存盘"))
        assert _job(env, "regmgr.import", device_id="dev-001", product_id="1", register_ids=[999]) == {
            "added": [], "skipped": [{"name": "999", "reason": "这条寄存器在系统里已经不存在，或者被停用了"}]}

    @pytest.mark.parametrize("overrides, code", [
        ({"register_ids": []}, rpc.INVALID_PARAMS),
        ({"register_ids": "11"}, rpc.INVALID_PARAMS),
        ({"register_ids": [True]}, rpc.INVALID_PARAMS),
        ({"register_ids": [11.5]}, rpc.INVALID_PARAMS),
        ({"product_id": ""}, rpc.INVALID_PARAMS),
        ({"device_id": "dev-009"}, rpc.INTERNAL_ERROR),
    ])
    def test_import_bad_params_start_no_job(self, env, overrides, code):
        _save_settings(env)
        params = dict({"device_id": "dev-001", "product_id": "1", "register_ids": [11]}, **overrides)
        error = _error(env, "regmgr.import", **params)
        assert error.code == code
        assert env.system.calls == [] and env.sink.events("job.done") == []

    def test_the_password_never_leaves_the_backend(self, env, capsys):
        _save_settings(env)
        _job(env, "regmgr.test")
        _job(env, "regmgr.products")
        _job(env, "regmgr.registers", device_id="dev-001", product_id="1")
        _job(env, "regmgr.import", device_id="dev-001", product_id="1", register_ids=[11, 16])
        env.system.offline = True
        for method in ("regmgr.test", "regmgr.products"):  # 连不上的那两次也走一遍：看记到标准错误里的东西
            _wait_job(env, _call(env, method)["job_id"])
        _error(env, "regmgr.config_save", server_url="192.0.2.10:8080", username=USER, password=PASSWORD)  # 报错的那次
        written = "".join(env.sink.lines) + json.dumps(_call(env, "regmgr.config_get"), ensure_ascii=False)
        assert PASSWORD not in written
        captured = capsys.readouterr()
        assert PASSWORD not in captured.out + captured.err  # 连不上时记到标准错误的也不带它


# ===== 设备寄存器页（2026-12-22 实现的） =====

def _with_model(env, model_id="1", model_name="变压器 A"):
    _save_settings(env)
    _call(env, "device.set_model", device_id="dev-001", model_id=model_id, model_name=model_name)


def _load_after_restart(method, **params):
    """重新建一套方法表（相当于重启之后）调一个方法：里面按数据目录建的几样从文件里重新读"""
    server = rpc.RpcServer(out=Sink())
    try:
        return api.build_methods(server)[method](params)
    finally:
        server.on_shutdown()


class TestDevRegs:
    def test_load_needs_a_model_and_reads_the_local_copy(self, env):
        assert _call(env, "devregs.load", device_id="dev-001") == {
            "device_id": "dev-001", "model": {"id": "", "name": ""}, "fetched_at": None, "registers": [], "categories": []}
        _save_settings(env)
        assert "还没有选型号" in str(_error(env, "devregs.refresh", device_id="dev-001"))
        _call(env, "device.set_model", device_id="dev-001", model_id="1", model_name="变压器 A")
        assert _call(env, "devregs.load", device_id="dev-001")["model"] == {"id": "1", "name": "变压器 A"}
        assert "设备不存在" in str(_error(env, "devregs.load", device_id="nope"))

        view = _job(env, "devregs.refresh", device_id="dev-001")
        assert view["model"] == {"id": "1", "name": "变压器 A"} and view["fetched_at"] > 0
        assert [r["id"] for r in view["registers"]] == [20, 11, 12, 13, 14, 15, 16, 17, 18, 21, 22, 19]  # 那边按地址排的
        assert set(view["registers"][1]) == set(regmgr.REGISTER_FIELDS)  # 每条只留用得上的字段
        # 一级分类按第一次出现的次序，没标分类的（未分类）放最后
        assert view["categories"] == [{"name": "参数设置", "count": 1}, {"name": "表计信息", "count": 1},
                                      {"name": "", "count": 10}]
        # 二级分类分组：组里的寄存器照清单的次序
        assert [(g["name"], [r["varName"] for r in g["items"]]) for g in devregs.groups(view["registers"], "参数设置")] == [
            ("保护定值", ["set_point"])]
        assert devregs.groups(view["registers"], "没有的") == []

        # 不连那边也看得见；重启之后清单从文件里回来
        env.system.offline = True
        loaded = _call(env, "devregs.load", device_id="dev-001")
        assert loaded["registers"] == view["registers"] and loaded["fetched_at"] == view["fetched_at"]
        assert _call(env, "devregs.products")["products"] == [
            {"id": "1", "name": "变压器 A", "model": "TX-100", "fetched_at": view["fetched_at"], "total": 12}]
        assert _load_after_restart("devregs.load", device_id="dev-001")["registers"] == view["registers"]

    def test_refresh_fails_when_the_model_is_gone_over_there(self, env):
        _with_model(env, model_id="99", model_name="没了的")
        event = _wait_job(env, _call(env, "devregs.refresh", device_id="dev-001")["job_id"])
        assert event["ok"] is False and "没有这个型号" in event["error"]
        assert _call(env, "devregs.load", device_id="dev-001")["registers"] == []

    def test_read_needs_the_port_and_a_local_copy(self, env, monkeypatch):
        _with_model(env)
        assert "还没有寄存器清单" in str(_error(env, "devregs.read", device_id="dev-001"))
        _job(env, "devregs.refresh", device_id="dev-001")
        monkeypatch.setattr(sm_module.serial_manager, "_is_connected", False)
        assert "串口未连接" in str(_error(env, "devregs.read", device_id="dev-001"))

    def test_read_and_write_through_the_serial_port(self, env, monkeypatch):
        _with_model(env)
        _job(env, "devregs.refresh", device_id="dev-001")
        bus = FakeBus({100: 0x4120, 101: 0x0000, 102: 55, 104: 0xFFFB, 110: 0x4142})
        monkeypatch.setattr(sm_module.serial_manager, "_is_connected", True)
        monkeypatch.setattr(sm_module.serial_manager, "transact", bus.transact)
        values = _job(env, "devregs.read", device_id="dev-001")["values"]
        assert set(values) == {str(register["id"]) for register in PRODUCT_REGISTERS if register["active"]}
        assert values["11"] == {"ok": True, "value": 10.0, "error": ""}  # oil_temp：float32、地址 100
        assert values["12"]["value"] == 55 and values["13"]["value"] == -5
        assert values["16"]["value"] == "AB"  # 字节串：像文字的只给文字（2026-12-29 下午改的），补的 0 不显示
        assert all(info["ok"] for info in values.values())
        # 只读某几条（界面上是一个二级分组里的）
        assert set(_job(env, "devregs.read", device_id="dev-001", ids=[13])["values"]) == {"13"}

        # 写：只读的不能写；set_point 是 int16、读写
        assert bus.writes == []
        assert "只读" in str(_error(env, "devregs.write", device_id="dev-001", id=11, value=1))
        assert _error(env, "devregs.write", device_id="dev-001", id=13, value="1.5").code == rpc.INVALID_PARAMS
        assert _error(env, "devregs.write", device_id="dev-001", id=13, value="-40000").code == rpc.INVALID_PARAMS
        assert _error(env, "devregs.write", device_id="dev-001", id=999, value=1).code == rpc.INVALID_PARAMS
        assert bus.writes == []
        assert _call(env, "devregs.write", device_id="dev-001", id=13, value="-8") == {"ok": True, "value": -8.0, "read_error": ""}
        assert bus.registers[104] == 0xFFF8
        # raw_bytes：字节串、读写、8 个字节——长度不够不让写
        assert "长度" in str(_error(env, "devregs.write", device_id="dev-001", id=17, value="C1C4"))
        assert _call(env, "devregs.write", device_id="dev-001", id=17, value="C1 C4 08 20 00 00 00 00")["ok"] is True
        assert bus.registers[120] == 0xC1C4

    def test_char_is_written_as_text(self, env, monkeypatch):
        """char 寄存器按文字写（2026-12-29 用户定的："用户在上位机中的写入值是ASCII，你转换成HEX再写入"）：
        后台把 ASCII 转成字节、短的末尾补 0，再按字节串写。原来要用户自己写 HEX（"RDM" 得写成 52444D0000…）"""
        _with_model(env)
        monkeypatch.setitem(next(row for row in env.system.registers[1] if row["id"] == 16), "access", "rw")  # device_name：本来只读
        _job(env, "devregs.refresh", device_id="dev-001")
        bus = FakeBus()
        monkeypatch.setattr(sm_module.serial_manager, "_is_connected", True)
        monkeypatch.setattr(sm_module.serial_manager, "transact", bus.transact)

        def write(value):
            return _call(env, "devregs.write", device_id="dev-001", id=16, value=value)

        def problem(value):
            return str(_error(env, "devregs.write", device_id="dev-001", id=16, value=value))

        assert "要写文字" in problem("")
        assert "只能写英文字母" in problem("变压器")
        assert "最多 16 个字符（现在是 17 个）" in problem("X" * 17)
        assert bus.writes == []
        assert write("RDM")["ok"] is True
        assert [bus.registers.get(110 + offset, 0) for offset in range(16)] == [0x5244, 0x4D00] + [0] * 14  # R D M，后面补 0
        # 写完读回：像文字的字节串只给文字（2026-12-29 下午改的 format_bytes_value）
        assert write("RDM")["value"] == "RDM"
        # 正好 16 个字符：一个 0 都不补
        assert write("6RY.019.108 V1.0")["ok"] is True
        assert [bus.registers.get(110 + offset, 0) for offset in range(8)] == [0x3652, 0x592E, 0x3031, 0x392E, 0x3130, 0x3820, 0x5631, 0x2E30]
        # uint8 字节数组照旧按 HEX 写
        assert "十六进制" in str(_error(env, "devregs.write", device_id="dev-001", id=17, value="RDM"))
        assert _call(env, "devregs.write", device_id="dev-001", id=17, value="C1C4082000000000")["ok"] is True
        assert bus.registers[120] == 0xC1C4


def _connected_bus(monkeypatch, registers=None):
    """串口换成替身（连着的），返回这排寄存器"""
    bus = FakeBus(registers or {})
    monkeypatch.setattr(sm_module.serial_manager, "_is_connected", True)
    monkeypatch.setattr(sm_module.serial_manager, "transact", bus.transact)
    return bus


def _online(methods) -> dict:
    """设备 id → (在不在在线, 最后一次通讯)"""
    return {device["id"]: (device["online"], device["last_seen"]) for device in methods["device.list"]({})["devices"]}


class TestPresence:
    """在线 / 离线（2026-12-29 用户定的：按每台设备最后一次有效通讯的时间判；规矩见 presence.py）。
    原来"在线设备"是"串口连着就算全部在线"，离线判定策略只存不用"""

    def test_communication_puts_a_device_online_and_the_policy_decides_the_rest(self, env, monkeypatch):
        _with_model(env)
        _job(env, "devregs.refresh", device_id="dev-001")
        _connected_bus(monkeypatch, {104: 5})
        # 串口连着、还没通讯过：策略开着（默认 10 分钟），谁都是离线
        assert all(not online for online, _ in _online(env.methods).values())
        _job(env, "devregs.read", device_id="dev-001")
        states = _online(env.methods)
        assert states["dev-001"][0] is True and states["dev-001"][1] is not None
        assert all(not states[device_id][0] for device_id in states if device_id != "dev-001")  # 别的设备还是没通讯过
        # 上线那一刻就推 device.presence（不用等定时查）；last_seen 一起给
        pushed = [event for event in env.sink.events("device.presence") if event["device_id"] == "dev-001" and event["online"]]
        assert len(pushed) == 1 and pushed[0]["judged"] is True and pushed[0]["last_seen"] == states["dev-001"][1]
        # 被拒绝的写入不算通讯：最后一次通讯的时刻没变
        before = _online(env.methods)["dev-001"][1]
        monkeypatch.setattr(sm_module.serial_manager, "transact", FakeBus({104: 5}, refuse=[104]).transact)
        assert _call(env, "devregs.write", device_id="dev-001", id=13, value="7")["ok"] is False  # 异常 04
        assert _online(env.methods)["dev-001"][1] == before
        # 策略关掉：串口连着就算在线（谁都不归策略管）
        _call(env, "policy.update", enable=False, timeout=10, unit="分钟", scope="全部设备")
        assert all(device["online"] and not device["judged"] for device in env.methods["device.list"]({})["devices"])
        # 串口断开：全部离线
        monkeypatch.setattr(sm_module.serial_manager, "_is_connected", False)
        assert all(not online for online, _ in _online(env.methods).values())
        # 删掉设备，它的记录一起删（不留幽灵状态）
        _call(env, "device.delete", ids=["dev-001"])
        assert "dev-001" not in _online(env.methods)

    def test_time_takes_a_device_offline_and_the_watcher_tells_the_ui(self, env, monkeypatch):
        """离线是"时间到了"才变的：正式运行的后台每秒查一遍（watch_presence），变了推 device.presence"""
        _with_model(env)
        _job(env, "devregs.refresh", device_id="dev-001")
        _connected_bus(monkeypatch, {104: 5})
        _call(env, "policy.update", enable=True, timeout=1, unit="秒", scope="全部设备")
        server = rpc.RpcServer(out=env.sink)
        methods = api.build_methods(server, watch_presence=0.05)  # 测试里查得勤一点

        def read_all():
            # 第二套方法表的任务编号从头数，和前面 env 那套的重复：按 tag 一起认
            job_id = methods["devregs.read"]({"device_id": "dev-001"})["job_id"]
            deadline = time.time() + 5
            while time.time() < deadline:
                found = [event for event in env.sink.events("job.done") if event["job_id"] == job_id and event["tag"] == "devregs.read"]
                if found:
                    assert found[0]["ok"], found[0].get("error")
                    return
                time.sleep(0.01)
            raise AssertionError("任务没有结束")

        try:
            read_all()
            assert _online(methods)["dev-001"][0] is True
            # 定时查一开始会把每台的现状推一遍：只看上线之后的
            before = len(env.sink.events("device.presence"))
            deadline = time.time() + 3
            while time.time() < deadline:
                offline = [event for event in env.sink.events("device.presence")[before:]
                           if event["device_id"] == "dev-001" and not event["online"]]
                if offline:
                    break
                time.sleep(0.02)
            assert offline and offline[-1]["judged"] is True, "1 秒没通讯之后没有推离线"
            assert _online(methods)["dev-001"][0] is False
            # 再通讯一次就恢复在线
            read_all()
            assert _online(methods)["dev-001"][0] is True
        finally:
            server.on_shutdown()


# ===== 分类管理页（2026-12-22 实现的） =====

def _tree(env):
    return [(node["name"], [child["name"] for child in node["children"]], node["used"])
            for node in _call(env, "regcats.list")["tree"]]


class TestRegCats:
    def test_create_rename_delete(self, env):
        assert _call(env, "regcats.list") == {"tree": []}
        first = _call(env, "regcats.create", name=" 表计信息 ")["item"]
        second = _call(env, "regcats.create", name="通信参数", parent_id=first["id"])["item"]
        assert first["parent"] == "" and second["parent"] == first["id"] and second["id"] != first["id"]
        assert _tree(env) == [("表计信息", ["通信参数"], 0)]
        # 同一个一级分类下名字不能重复；空名字、太长、三级、上一级不在了都不行
        assert "已经有叫" in str(_error(env, "regcats.create", name="表计信息"))
        assert "已经有叫" in str(_error(env, "regcats.create", name="通信参数", parent_id=first["id"]))
        assert "不能为空" in str(_error(env, "regcats.create", name="  "))
        assert "最多 32" in str(_error(env, "regcats.create", name="长" * 33))
        assert "只有两级" in str(_error(env, "regcats.create", name="三级", parent_id=second["id"]))
        assert "不在了" in str(_error(env, "regcats.create", name="x", parent_id="rc-9999"))
        assert _tree(env) == [("表计信息", ["通信参数"], 0)]  # 没有一次建得成
        # 改名
        renamed = _call(env, "regcats.rename", id=second["id"], name=" 通信标识 ")
        assert renamed["item"]["name"] == "通信标识" and renamed["tree"][0]["children"][0]["name"] == "通信标识"
        third = _call(env, "regcats.create", name="温度", parent_id=first["id"])["item"]
        assert "已经有叫" in str(_error(env, "regcats.rename", id=third["id"], name="通信标识"))
        assert "不在了" in str(_error(env, "regcats.rename", id="rc-9999", name="x"))
        # 删除：下面还有二级分类的不能删
        assert "先删掉" in str(_error(env, "regcats.delete", id=first["id"]))
        for item in (second, third):
            assert _call(env, "regcats.delete", id=item["id"])["tree"][0]["name"] == "表计信息"
        assert _call(env, "regcats.delete", id=first["id"])["tree"] == []
        assert "不在了" in str(_error(env, "regcats.delete", id=first["id"]))

    def test_tree_is_kept_in_a_file(self, env):
        first = _call(env, "regcats.create", name="表计信息")["item"]
        _call(env, "regcats.create", name="通信参数", parent_id=first["id"])
        path = os.path.join(os.path.dirname(store_module.DEVICES_FILE), "reg_categories.json")
        saved = json.loads(open(path, encoding="utf-8").read())
        assert saved == [{"id": "rc-0001", "name": "表计信息", "parent": ""}, {"id": "rc-0002", "name": "通信参数", "parent": "rc-0001"}]
        assert _load_after_restart("regcats.list") == {"tree": [
            dict(saved[0], used=0, children=[dict(saved[1], used=0)])]}
        # 上一级已经不在了的二级分类：读进来时提升成一级的
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(saved[1:], handle)
        assert _load_after_restart("regcats.list")["tree"][0]["parent"] == ""

    def test_categories_in_use_cannot_be_deleted(self, env):
        _with_model(env)
        _job(env, "devregs.refresh", device_id="dev-001")
        first = _call(env, "regcats.create", name="表计信息")["item"]
        assert _tree(env) == [("表计信息", [], 1)]  # device_name 在用
        child = _call(env, "regcats.create", name="标识", parent_id=first["id"])["item"]
        other = _call(env, "regcats.create", name="别的")["item"]
        same_name = _call(env, "regcats.create", name="标识", parent_id=other["id"])["item"]
        assert _tree(env) == [("表计信息", ["标识"], 1), ("别的", ["标识"], 0)]  # 同名的二级挂在别的一级下面不算
        assert "有 1 条寄存器在用" in str(_error(env, "regcats.delete", id=child["id"]))
        assert _call(env, "regcats.delete", id=same_name["id"])["removed"]["id"] == same_name["id"]

    def test_import_from_the_register_system(self, env):
        assert "还没有填写" in str(_error(env, "regcats.preview"))
        _save_settings(env)
        _call(env, "regcats.create", name="表计信息")  # 本机已有同名的一级分类
        preview = _job(env, "regcats.preview")
        assert preview == {"server": SERVER, "items": [
            {"cat1": "表计信息", "cat2": "", "exists": True},
            {"cat1": "表计信息", "cat2": "通信参数", "exists": False},
            {"cat1": "运行数据", "cat2": "", "exists": False},
            {"cat1": "运行数据", "cat2": "温度", "exists": False}]}
        # 勾了新的三个
        result = _call(env, "regcats.import", items=preview["items"][1:])
        assert result["added"] == 3
        assert _tree(env) == [("表计信息", ["通信参数"], 0), ("运行数据", ["温度"], 0)]
        # 再导一遍一个都不新建；勾了一个二级、它的一级本机没有：一级一起建
        assert _call(env, "regcats.import", items=[{"cat1": "表计信息", "cat2": "通信参数"}])["added"] == 0
        assert _call(env, "regcats.import", items=[{"cat1": "报警", "cat2": "告警掩码"}])["added"] == 2
        assert _tree(env)[-1] == ("报警", ["告警掩码"], 0)
        assert _error(env, "regcats.import", items="x").code == rpc.INVALID_PARAMS
        assert _error(env, "regcats.import", items=[{"cat2": "x"}]).code == rpc.INVALID_PARAMS
        assert _error(env, "regcats.import", items=[{"cat1": "  ", "cat2": ""}]).code == rpc.INVALID_PARAMS
