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
from src.service import api, regmgr, rpc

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
                 "access": access, "unitSymbol": "/", "note": "", "active": True}, **fields)


PRODUCT_REGISTERS = [
    _register(11, "oil_temp", 100, "float", name="油温", len=2, unitSymbol="℃", note="  精度 0.1 "),
    _register(12, "load_rate", 102, "uint16_t"),                                              # 没有中文名、单位是 "/"
    _register(13, "set_point", 104, "int16_t", access="rw", name="设定值", unitSymbol=" kV "),
    _register(14, "big_count", 106, "int32_t", name="大计数", len=2, unitSymbol=""),
    _register(15, "serial_no", 108, "uint32_t", name="序列号", len=2),
    _register(16, "device_name", 110, "char", name="设备名", len=16),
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

    @pytest.mark.parametrize("kind", ["char", "uint8", "double", "", None])
    def test_other_types_have_no_param(self, kind):
        assert regmgr.to_param(_register(1, "x", 1, kind)) is None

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

    def test_string_and_byte_array(self):
        for kind in ("char", "uint8"):
            reason = regmgr.problem(_register(1, "a", 5, kind), None, [])
            assert reason == "字符串或字节数组，上位机不支持"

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
        assert by_name["device_name"]["param"] is None
        assert by_name["oil_temp"]["problem"] is None
        assert by_name["device_name"]["problem"] == "字符串或字节数组，上位机不支持"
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
                                     "len": 2, "access": "ro", "unitSymbol": "℃", "note": "  精度 0.1 ", "active": True}
        assert first["param"]["type"] == "float32" and first["param"]["decimals"] == 4 and first["problem"] is None
        assert _problem(env, "load_rate") is None
        assert _problem(env, "device_name") == "字符串或字节数组，上位机不支持"
        assert _problem(env, "GWRmtAlmMask（reserved1）") == "变量名不能当参数名"
        assert _problem(env, "backup_pressure") == "地址已被参数「pressure」占用"
        assert _problem(env, "temperature") == "参数名已存在"

    def test_registers_check_against_the_requested_device(self, env):
        _save_settings(env)
        _call(env, "device.add", name="二号", slave_id=2)
        items = _job(env, "regmgr.registers", device_id="dev-002", product_id="1")["items"]
        # 二号设备一条参数都没有：在 dev-001 上撞了名字和地址的两条，在这里都能导入
        assert [item["problem"] for item in items] == [None] * 6 + ["字符串或字节数组，上位机不支持"] * 2 + \
            ["变量名不能当参数名"] + [None] * 3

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
            "access": "只读", "curve": "否", "status": "否", "unit": "℃", "decimals": 4, "min": "", "max": "",
            "desc": "精度 0.1",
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
        assert result["added"] == ["oil_temp", "load_rate"]
        assert result["skipped"] == [
            {"name": "backup_pressure", "reason": "地址已被参数「pressure」占用"},
            {"name": "device_name", "reason": "字符串或字节数组，上位机不支持"},
            {"name": "GWRmtAlmMask（reserved1）", "reason": "变量名不能当参数名"},
            {"name": "temperature", "reason": "参数名已存在"},
            {"name": "999", "reason": "这条寄存器在系统里已经不存在，或者被停用了"},
        ]
        assert [p["name"] for p in env.read("params.json")["dev-001"][4:]] == ["oil_temp", "load_rate"]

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
