"""
配置类方法测试（src/service/api.py 里的状态策略、设备、参数、报警）。

这一组用的是真的 Store，配置文件和历史库都指到临时目录：除了看返回值，还要确认真的写进了文件、
重新打开后还在。不碰真实的 config/ 和 save/。

运行：
    cd vibe-hmi
    .venv/Scripts/python.exe -m pytest tests/test_service_config.py -v
"""
import json
from types import SimpleNamespace

import pytest

from src import history_db, store as store_module
from src.service import api, rpc


class Sink:
    """协议输出的替身：什么都不做"""

    def write(self, text):
        return len(text)

    def flush(self):
        pass


@pytest.fixture
def config(monkeypatch, tmp_path):
    """一套指向临时目录的配置：真的 Store + 空的历史库 + 后台方法表"""
    files = tmp_path / "config"
    files.mkdir()
    for name, filename in (("DEVICES_FILE", "devices.json"), ("PARAMS_FILE", "params.json"),
                           ("POLICY_FILE", "policy.json"), ("HISTORY_FILE", "send_history.json"),
                           ("MODEL_CONFIG_FILE", "model_config.json")):
        monkeypatch.setattr(store_module, name, str(files / filename))
    monkeypatch.setattr(history_db, "_DB_DIR", str(tmp_path))
    monkeypatch.setattr(history_db, "DB_PATH", str(tmp_path / "history.db"))
    monkeypatch.setattr(api, "store", store_module.Store())
    server = rpc.RpcServer(out=Sink())
    state = SimpleNamespace(
        methods=api.build_methods(server),
        shutdown=server.on_shutdown,
        # 重新读一遍文件：模拟"关掉程序再打开"
        reopen=lambda: store_module.Store(),
        read=lambda filename: json.loads((files / filename).read_text(encoding="utf-8")),
    )
    yield state
    state.shutdown()


def _call(config, method, /, **params):
    return config.methods[method](params)


def _error(config, method, /, **params):
    """调用并返回抛出的 RpcError（方法名之后的参数原样作为方法的参数，所以方法名只能按位置传）"""
    with pytest.raises(rpc.RpcError) as caught:
        _call(config, method, **params)
    return caught.value


PARAM = {"name": "humidity", "display": "湿度", "address": "0x0020", "category": "采样参数",
         "type": "float32", "access": "只读", "curve": "是", "unit": "%RH",
         "decimals": "1", "min": "0", "max": "100", "desc": " 相对湿度 "}


class TestPolicy:
    def test_get_includes_defaults(self, config):
        result = _call(config, "policy.get")
        assert result["policy"]["timeout"] == 10 and result["policy"]["enable"] is True
        assert result["defaults"] == store_module.DEFAULT_POLICY

    def test_update_is_saved_and_keeps_other_items(self, config):
        api.store.policy["history_retention_days"] = 30

        result = _call(config, "policy.update", enable=False, timeout=30, unit="秒", scope="仅采样设备")

        assert result["policy"]["timeout"] == 30 and result["policy"]["unit"] == "秒"
        assert result["policy"]["enable"] is False
        # 保存状态策略不能把历史数据保留天数冲掉（旧界面这里有这个问题）
        assert result["policy"]["history_retention_days"] == 30
        assert config.reopen().policy == {"enable": False, "timeout": 30, "unit": "秒", "scope": "仅采样设备",
                                          "history_retention_days": 30}

    @pytest.mark.parametrize("params, code", [
        ({"enable": "yes", "timeout": 5, "unit": "秒", "scope": "全部设备"}, rpc.INVALID_PARAMS),
        ({"enable": True, "timeout": 0, "unit": "秒", "scope": "全部设备"}, rpc.INTERNAL_ERROR),
        ({"enable": True, "timeout": 1.5, "unit": "秒", "scope": "全部设备"}, rpc.INVALID_PARAMS),
        ({"enable": True, "timeout": 5, "unit": "小时", "scope": "全部设备"}, rpc.INVALID_PARAMS),
        ({"enable": True, "timeout": 5, "unit": "秒", "scope": "某些设备"}, rpc.INVALID_PARAMS),
    ])
    def test_bad_values_are_rejected_and_nothing_is_written(self, config, params, code):
        assert _error(config, "policy.update", **params).code == code
        assert api.store.policy["timeout"] == 10


class TestDevices:
    def test_add_then_update_then_delete(self, config):
        first = api.store.devices[0]["id"]
        added = _call(config, "device.add", name="  2 号变压器 ", slave_id=2, desc="副变", location="二楼")
        assert added["device"] == {"id": "dev-002", "name": "2 号变压器", "slave_id": 2, "desc": "副变",
                                   "location": "二楼", "param_count": 0}
        assert [d["id"] for d in config.read("devices.json")] == [first, "dev-002"]

        changed = _call(config, "device.update", device_id="dev-002", name="2 号主变", slave_id=3, desc="", location="")
        assert changed["device"]["name"] == "2 号主变" and changed["device"]["slave_id"] == 3
        assert config.reopen().devices[1]["name"] == "2 号主变"

        result = _call(config, "device.delete", ids=["dev-002"])
        assert result == {"deleted": 1, "device_id": first}
        assert [d["id"] for d in api.store.devices] == [first]
        assert [d["id"] for d in config.reopen().devices] == [first]

    def test_delete_removes_params_and_switches_current(self, config):
        api.store.current_device_id = "dev-001"
        assert len(api.store.params["dev-001"]) > 0
        _call(config, "device.add", name="新设备", slave_id=5)

        result = _call(config, "device.delete", ids=["dev-001"])

        assert result == {"deleted": 1, "device_id": "dev-002"}
        assert "dev-001" not in api.store.params
        assert "dev-001" not in config.read("params.json")

    def test_move_up_and_down(self, config):
        for number, name in enumerate(("甲", "乙", "丙"), start=2):
            _call(config, "device.add", name=name, slave_id=number)
        ids = lambda: [d["id"] for d in _call(config, "device.list")["devices"]]
        # 默认的一台在前，新加的三台排在后面
        assert ids() == ["dev-001", "dev-002", "dev-003", "dev-004"]

        assert _call(config, "device.move", device_id="dev-003", direction="up") == {"moved": True}
        assert ids() == ["dev-001", "dev-003", "dev-002", "dev-004"]
        # 已经在最上面 / 最下面：不算移动，次序不变
        assert _call(config, "device.move", device_id="dev-001", direction="up") == {"moved": False}
        assert _call(config, "device.move", device_id="dev-004", direction="down") == {"moved": False}
        assert ids() == ["dev-001", "dev-003", "dev-002", "dev-004"]
        assert _call(config, "device.move", device_id="dev-003", direction="down") == {"moved": True}
        assert ids() == ["dev-001", "dev-002", "dev-003", "dev-004"]
        # 次序存盘了；当前设备不跟着变
        api.store.current_device_id = "dev-002"
        assert _call(config, "device.move", device_id="dev-002", direction="up") == {"moved": True}
        assert api.store.current_device_id == "dev-002"
        assert [d["id"] for d in config.reopen().devices] == ["dev-002", "dev-001", "dev-003", "dev-004"]

    def test_move_errors(self, config):
        assert _error(config, "device.move", device_id="nope", direction="up").code == rpc.INTERNAL_ERROR
        assert "设备不存在" in str(_error(config, "device.move", device_id="nope", direction="up"))
        assert "设备不存在" in str(_error(config, "device.move", direction="up"))
        assert _error(config, "device.move", device_id="dev-001", direction="left").code == rpc.INVALID_PARAMS
        assert [d["id"] for d in config.reopen().devices] == ["dev-001"]

    def test_validation(self, config):
        assert "设备名称不能为空" in str(_error(config, "device.add", name="  ", slave_id=1))
        assert "从站地址" in str(_error(config, "device.add", name="a", slave_id=0))
        assert "从站地址" in str(_error(config, "device.add", name="a", slave_id=248))
        assert _error(config, "device.add", name="a", slave_id="1").code == rpc.INVALID_PARAMS
        assert "设备不存在" in str(_error(config, "device.update", device_id="nope", name="a", slave_id=1))
        assert "设备不存在" in str(_error(config, "device.delete", ids=["nope"]))
        assert _error(config, "device.delete", ids=[]).code == rpc.INVALID_PARAMS
        assert len(api.store.devices) == 1


class TestParams:
    def test_save_new_param_fills_defaults_and_saves_numbers(self, config):
        result = _call(config, "param.save", device_id="dev-001",
                       param=dict(PARAM, curve=None, min="", desc="  相对湿度  "))

        assert result["ok"] is True
        assert result["param"] == {"name": "humidity", "display": "湿度", "address": "0x0020",
                                   "category": "采样参数", "type": "float32", "access": "只读", "curve": "否", "status": "否",  # 状态展示没给按"否"存（2026-12-15 加的字段）
                                   "unit": "%RH", "decimals": 1, "min": "", "max": 100, "desc": "相对湿度"}
        assert config.reopen().params["dev-001"][-1]["name"] == "humidity"

    def test_validation_errors_come_back_per_field(self, config):
        existing = api.store.params["dev-001"][0]
        result = _call(config, "param.save", device_id="dev-001",
                       param=dict(PARAM, name=existing["name"], address=existing["address"]))

        assert result["ok"] is False
        assert "已存在" in result["errors"]["name"]
        assert "已被" in result["errors"]["address"]
        assert len(api.store.params["dev-001"]) == len(config.reopen().params["dev-001"])

    def test_update_replaces_and_can_rename(self, config):
        _call(config, "param.save", device_id="dev-001", param=PARAM)
        edited = dict(PARAM, name="rh", min=5, max=95.5)

        result = _call(config, "param.save", device_id="dev-001", original_name="humidity", param=edited)

        assert result["param"]["name"] == "rh" and result["param"]["max"] == 95.5
        names = [p["name"] for p in config.reopen().params["dev-001"]]
        assert names.count("rh") == 1 and "humidity" not in names

    def test_update_missing_param_is_an_error(self, config):
        assert "不存在" in str(_error(config, "param.save", device_id="dev-001", original_name="nope", param=PARAM))

    def test_bad_category_and_unknown_device(self, config):
        assert _error(config, "param.save", device_id="dev-001", param=dict(PARAM, category="别的")).code == rpc.INVALID_PARAMS
        assert "设备不存在" in str(_error(config, "param.save", device_id="nope", param=PARAM))
        assert _error(config, "param.save", device_id="dev-001", param="x").code == rpc.INVALID_PARAMS

    def test_delete(self, config):
        _call(config, "param.save", device_id="dev-001", param=PARAM)
        names = [p["name"] for p in api.store.params["dev-001"]]
        assert len(names) == 5

        result = _call(config, "param.delete", device_id="dev-001", names=["humidity", names[0], "nope"])

        assert result == {"removed": 2}
        assert [p["name"] for p in config.reopen().params["dev-001"]] == names[1:4]

    def test_move_up_and_down_in_the_whole_list(self, config):
        for name in ("a", "b", "c"):
            _call(config, "param.save", device_id="dev-001",
                  param=dict(PARAM, name=name, address=f"0x{100 + ord(name):04x}"))
        names = lambda: [p["name"] for p in _call(config, "param.list", device_id="dev-001")["params"]]
        # 默认参数表是 temperature、pressure、sample_period、device_addr，新加的 a、b、c 排在后面
        assert names()[3:] == ["device_addr", "a", "b", "c"]

        assert _call(config, "param.move", device_id="dev-001", name="b", direction="up") == {"moved": True}
        assert names()[4:] == ["b", "a", "c"]
        # 再往上一位就越过了默认参数表的最后一项
        assert _call(config, "param.move", device_id="dev-001", name="b", direction="up") == {"moved": True}
        assert names()[3:] == ["b", "device_addr", "a", "c"]
        # 已经在末尾，再往下移不算移动
        assert _call(config, "param.move", device_id="dev-001", name="c", direction="down") == {"moved": False}
        assert _call(config, "param.move", device_id="dev-001", name="b", direction="down") == {"moved": True}
        assert names()[3:] == ["device_addr", "b", "a", "c"]
        assert [p["name"] for p in config.reopen().params["dev-001"]][3:] == ["device_addr", "b", "a", "c"]

    def test_move_within_filtered_list_skips_other_category(self, config):
        # 默认参数表：temperature(采样) pressure(采样) sample_period(配置) device_addr(配置)
        names = lambda: [p["name"] for p in _call(config, "param.list", device_id="dev-001")["params"]]

        result = _call(config, "param.move", device_id="dev-001", name="device_addr", direction="up",
                       category="配置参数")

        assert result == {"moved": True}
        assert names() == ["temperature", "pressure", "device_addr", "sample_period"]

    def test_move_errors(self, config):
        assert _error(config, "param.move", device_id="dev-001", name="nope", direction="up").code == rpc.INTERNAL_ERROR
        assert _error(config, "param.move", device_id="dev-001", name="temperature", direction="left").code == rpc.INVALID_PARAMS


class TestParamLinks:
    """参数关联：从别的设备把已有的参数关联过来。关联后是同一条定义——改一处，关联着的设备一起变
    （2026-12-14 用户定的，做法照寄存器管理系统里"寄存器关联多个产品"）"""

    # 夹具要显式传进来：辅助方法自己拿不到
    def _add(self, config, name):
        return _call(config, "device.add", name=name, slave_id=2)["device"]["id"]

    def _names(self, config, device_id):
        return [p["name"] for p in _call(config, "param.list", device_id=device_id)["params"]]

    def _find(self, config, device_id, name):
        return next(p for p in _call(config, "param.list", device_id=device_id)["params"] if p["name"] == name)

    def test_candidates_are_the_definitions_on_other_devices(self, config):
        second = self._add(config, "2 号")

        result = _call(config, "param.candidates", device_id=second)

        # 别的设备上的每一条，按设备表的顺序；空设备上没有名字或地址被占，都能加
        assert [c["param"]["name"] for c in result["candidates"]] == ["temperature", "pressure", "sample_period", "device_addr"]
        assert all(c["devices"] == [{"id": "dev-001", "name": "设备1"}] for c in result["candidates"])
        assert all(c["conflict"] is None for c in result["candidates"])
        # 自己设备上的不列
        assert _call(config, "param.candidates", device_id="dev-001")["candidates"] == []

    def test_link_copies_the_definition_and_marks_both_sides(self, config):
        second = self._add(config, "2 号")

        result = _call(config, "param.link", device_id=second, items=[{"device_id": "dev-001", "name": "temperature"}])

        assert result["ok"] is True and len(result["added"]) == 1 and result["skipped"] == []
        source, copy = self._find(config, "dev-001", "temperature"), self._find(config, second, "temperature")
        assert source["link"] == copy["link"] == "lk-0001"
        definition = lambda p: {k: v for k, v in p.items() if k not in ("link", "link_devices")}
        assert definition(copy) == definition(source)
        assert copy["link_devices"] == ["设备1"] and source["link_devices"] == ["2 号"]
        saved = config.read("params.json")
        assert saved["dev-001"][0]["link"] == saved[second][0]["link"] == "lk-0001"
        # 没关联的参数不带 link 字段（旧数据、旧界面都兼容），link_devices 是空列表
        assert "link" not in saved["dev-001"][1] and self._find(config, "dev-001", "pressure")["link_devices"] == []

    def test_editing_one_copy_updates_every_linked_device(self, config):
        second, third = self._add(config, "2 号"), self._add(config, "3 号")
        item = {"device_id": "dev-001", "name": "temperature"}
        _call(config, "param.link", device_id=second, items=[item])
        _call(config, "param.link", device_id=third, items=[item])
        assert self._find(config, second, "temperature")["link_devices"] == ["设备1", "3 号"]

        result = _call(config, "param.save", device_id=second, original_name="temperature",
                       param=dict(PARAM, name="temp", display="温度2", address="100", decimals=3, min="", max=""))

        assert result["ok"] is True and result["linked_devices"] == ["设备1", "3 号"]
        for device_id in ("dev-001", second, third):
            assert self._names(config, device_id)[0] == "temp"
            edited = self._find(config, device_id, "temp")
            assert (edited["address"], edited["decimals"], edited["display"]) == ("100", 3, "温度2")
        saved = config.read("params.json")
        assert saved["dev-001"][0]["address"] == saved[third][0]["address"] == "100"

    def test_edit_is_rejected_if_it_would_clash_on_a_linked_device(self, config):
        second = self._add(config, "2 号")
        _call(config, "param.link", device_id=second, items=[{"device_id": "dev-001", "name": "temperature"}])

        # 改 2 号上那一份的地址，撞上设备1 的 pressure（0x0002）：在 2 号上查不出来，到设备1 上才冲突
        result = _call(config, "param.save", device_id=second, original_name="temperature", param=dict(PARAM, address="2"))

        assert result["ok"] is False and result["conflict_devices"] == ["设备1"]
        assert "设备1" in result["errors"]["address"] and "pressure" in result["errors"]["address"]
        assert self._find(config, "dev-001", "temperature")["address"] == self._find(config, second, "temperature")["address"] == "0x0000"
        assert config.read("params.json")[second][0]["address"] == "0x0000"

    def test_link_is_all_or_nothing(self, config):
        second = self._add(config, "2 号")
        # 2 号上自己先加一条，地址和 temperature 是同一个（0x0000 的十进制写法）
        _call(config, "param.save", device_id=second, param=dict(PARAM, name="rh", address="0"))

        result = _call(config, "param.link", device_id=second,
                       items=[{"device_id": "dev-001", "name": "temperature"}, {"device_id": "dev-001", "name": "pressure"}])

        # pressure 本身能加，但选中的里有一条加不了就全都不加
        assert result["ok"] is False and len(result["problems"]) == 1
        assert "temperature" in result["problems"][0] and "rh" in result["problems"][0]
        assert self._names(config, second) == ["rh"] and "link" not in self._find(config, "dev-001", "temperature")

    def test_two_selected_definitions_may_not_clash_with_each_other(self, config):
        second, third = self._add(config, "2 号"), self._add(config, "3 号")
        _call(config, "param.save", device_id=third, param=dict(PARAM, name="temperature", address="500"))  # 另一条同名的

        result = _call(config, "param.link", device_id=second,
                       items=[{"device_id": "dev-001", "name": "temperature"}, {"device_id": third, "name": "temperature"}])

        assert result["ok"] is False and "名字" in result["problems"][0]
        assert self._names(config, second) == []

    def test_same_definition_twice_and_already_linked_are_skipped(self, config):
        second, third = self._add(config, "2 号"), self._add(config, "3 号")
        _call(config, "param.link", device_id=second, items=[{"device_id": "dev-001", "name": "temperature"}])

        # 同一条定义从两台设备上各选一次算一次
        result = _call(config, "param.link", device_id=third,
                       items=[{"device_id": "dev-001", "name": "temperature"}, {"device_id": second, "name": "temperature"},
                              {"device_id": "dev-001", "name": "pressure"}])
        assert [p["name"] for p in result["added"]] == ["temperature", "pressure"] and result["skipped"] == []
        # 已经在这台设备上的定义再选一次：跳过
        result = _call(config, "param.link", device_id=third, items=[{"device_id": "dev-001", "name": "temperature"}])
        assert result["added"] == [] and result["skipped"] == ["temperature"]
        assert self._find(config, second, "temperature")["link_devices"] == ["设备1", "3 号"]

    def test_candidates_show_conflicts_and_hide_definitions_already_on_the_device(self, config):
        second = self._add(config, "2 号")
        _call(config, "param.link", device_id=second, items=[{"device_id": "dev-001", "name": "temperature"}])
        _call(config, "param.save", device_id=second, param=dict(PARAM, name="flow", address="2"))  # 地址占了 pressure 的
        _call(config, "param.save", device_id=second, param=dict(PARAM, name="sample_period", address="900"))  # 名字占了一条的

        result = _call(config, "param.candidates", device_id=second)

        by_name = {c["param"]["name"]: c for c in result["candidates"]}
        assert list(by_name) == ["pressure", "sample_period", "device_addr"]  # temperature 已经在这台设备上了
        assert by_name["pressure"]["conflict"] == {"field": "address", "text": "和 flow（2）地址重叠"}
        assert by_name["sample_period"]["conflict"]["field"] == "name"
        assert by_name["device_addr"]["conflict"] is None

    def test_unlink_makes_this_copy_independent(self, config):
        second = self._add(config, "2 号")
        _call(config, "param.link", device_id=second, items=[{"device_id": "dev-001", "name": "temperature"}])

        result = _call(config, "param.unlink", device_id=second, name="temperature")

        assert result["ok"] is True and "link" not in result["param"]
        # 组里只剩设备1 一台：它那一份的关联也去掉，变回普通的参数
        assert self._find(config, "dev-001", "temperature")["link_devices"] == []
        _call(config, "param.save", device_id=second, original_name="temperature", param=dict(PARAM, name="temperature", decimals=4))
        assert self._find(config, "dev-001", "temperature")["decimals"] == 1
        saved = config.read("params.json")
        assert all("link" not in p for params in saved.values() for p in params)

    def test_unlinking_the_middle_device_keeps_the_others_linked(self, config):
        second, third = self._add(config, "2 号"), self._add(config, "3 号")
        item = {"device_id": "dev-001", "name": "temperature"}
        _call(config, "param.link", device_id=second, items=[item])
        _call(config, "param.link", device_id=third, items=[item])

        _call(config, "param.unlink", device_id=second, name="temperature")

        assert "link" not in self._find(config, second, "temperature")
        assert self._find(config, "dev-001", "temperature")["link_devices"] == ["3 号"]
        assert self._find(config, third, "temperature")["link_devices"] == ["设备1"]

    def test_deleting_only_touches_that_device(self, config):
        second, third = self._add(config, "2 号"), self._add(config, "3 号")
        _call(config, "param.link", device_id=second, items=[{"device_id": "dev-001", "name": "temperature"}])

        # 删这台设备上的那一份：设备1 上的留着，关联自动去掉（组里只剩它一台）
        assert _call(config, "param.delete", device_id=second, names=["temperature"]) == {"removed": 1}
        assert self._find(config, "dev-001", "temperature")["link_devices"] == []
        # 删设备也一样
        _call(config, "param.link", device_id=third, items=[{"device_id": "dev-001", "name": "pressure"}])
        assert _call(config, "device.delete", ids=[third])["deleted"] == 1
        assert self._find(config, "dev-001", "pressure")["link_devices"] == []

    def test_errors(self, config):
        second = self._add(config, "2 号")
        item = {"device_id": "dev-001", "name": "temperature"}

        assert "设备不存在" in str(_error(config, "param.candidates", device_id="nope"))
        assert _error(config, "param.link", device_id=second, items=[]).code == rpc.INVALID_PARAMS
        assert _error(config, "param.link", device_id=second, items=["x"]).code == rpc.INVALID_PARAMS
        assert "设备不存在" in str(_error(config, "param.link", device_id="nope", items=[item]))
        assert "不存在" in str(_error(config, "param.link", device_id=second, items=[{"device_id": "dev-001", "name": "nope"}]))
        assert "不存在" in str(_error(config, "param.unlink", device_id=second, name="nope"))
        # 没关联的参数也能调解除关联：什么都不变
        assert _call(config, "param.unlink", device_id="dev-001", name="pressure")["ok"] is True
        assert self._names(config, "dev-001") == ["temperature", "pressure", "sample_period", "device_addr"]


def _seed_alarms():
    old = history_db.insert_alarm("dev-001", "压力接近上限", "预警", "2026-07-17 10:23:45.000")
    new = history_db.insert_alarm("dev-001", "备用终端离线", "提示", "2026-07-17 11:00:00.000")
    other = history_db.insert_alarm("dev-999", "CRC 异常帧已丢弃", "一般", "2026-07-17 09:15:12.000")
    return old, new, other


class TestAlarms:
    def test_list_newest_first_with_device_names(self, config):
        old, new, other = _seed_alarms()
        api.store.reload_alarms()

        result = _call(config, "alarms.list")

        assert [a["id"] for a in result["alarms"]] == [new, old, other]
        assert [a["device_name"] for a in result["alarms"]] == ["设备1", "设备1", "dev-999"]
        assert result["unack_count"] == 3
        assert all(a["acknowledged"] is False for a in result["alarms"])

    def test_filters(self, config):
        old, new, other = _seed_alarms()
        api.store.reload_alarms()

        levels = [a["id"] for a in _call(config, "alarms.list", level="预警")["alarms"]]
        devices = [a["id"] for a in _call(config, "alarms.list", device_id="dev-999")["alarms"]]
        timed = [a["id"] for a in _call(config, "alarms.list", start_time="2026-07-17 10:00:00")["alarms"]]
        assert levels == [old] and devices == [other] and timed == [new, old]

        assert _error(config, "alarms.list", unacknowledged="yes").code == rpc.INVALID_PARAMS

    def test_acknowledge_is_idempotent_and_reports_count(self, config):
        old, new, other = _seed_alarms()
        api.store.reload_alarms()

        result = _call(config, "alarms.acknowledge", ids=[old, old, 999999], user="张工")

        assert result == {"updated": 1, "unack_count": 2}
        row = next(a for a in _call(config, "alarms.list", unacknowledged=False)["alarms"] if a["id"] == old)
        assert row["acknowledged"] is True and row["ack_user"] == "张工" and row["ack_time"]
        assert _call(config, "alarms.acknowledge", ids=[old]) == {"updated": 0, "unack_count": 2}

    def test_delete(self, config):
        old, new, other = _seed_alarms()
        api.store.reload_alarms()

        result = _call(config, "alarms.delete", ids=[new, 999999])

        assert result == {"deleted": 1, "unack_count": 2}
        assert [a["id"] for a in _call(config, "alarms.list")["alarms"]] == [old, other]

    def test_unack_count_only_counts_existing_devices(self, config):
        """设备总览和侧栏的数字只算现在还有的设备的报警；报警记录页照旧列出、照旧计数（2026-12-03 用户决定）"""
        old, new, other = _seed_alarms()
        api.store.reload_alarms()

        assert _call(config, "alarms.unack_count") == {"count": 2}  # dev-999 不是现有的设备，不算
        assert _call(config, "alarms.list")["unack_count"] == 3

        api.store.delete_device("dev-001")
        assert _call(config, "alarms.unack_count") == {"count": 0}
        assert [a["id"] for a in _call(config, "alarms.list")["alarms"]] == [new, old, other]

    def test_bad_ids(self, config):
        for params in ({"ids": []}, {"ids": "1"}, {"ids": [1.5]}, {"ids": [True]}):
            assert _error(config, "alarms.delete", **params).code == rpc.INVALID_PARAMS


def _seed_history():
    """dev-001（现存设备）和 dev-gone（库里还有数据、配置里已经没有的设备）各放几条采样"""
    for device_id, base in (("dev-001", 20.0), ("dev-gone", 1.0)):
        for minute in range(3):
            history_db.insert_batch(device_id, {"temperature": base + minute, "pressure": None if minute == 1 else 0.5},
                                    f"2026-11-27 10:0{minute}:00.000")
    history_db.insert_alarm("dev-001", "压力接近上限", "预警", "2026-11-27 10:01:00.000")
    history_db.insert_alarm("dev-gone", "旧设备的报警", "一般", "2026-11-27 09:00:00.000")
    api.store.reload_alarms()


class TestHistory:
    def test_devices_lists_orphans_after_existing_ones(self, config):
        _seed_history()
        result = _call(config, "history.devices")
        assert result["devices"] == [
            {"id": "dev-001", "name": "设备1", "deleted": False},
            {"id": "dev-gone", "name": "dev-gone（已删除）", "deleted": True},
        ]

    def test_params_come_from_config_or_from_the_database(self, config):
        _seed_history()
        assert _call(config, "history.params", device_id="dev-001")["params"] == [
            {"name": "temperature", "display": "温度", "unit": "℃"},
            {"name": "pressure", "display": "压力", "unit": "MPa"},
        ]
        assert _call(config, "history.params", device_id="dev-gone")["params"] == [
            {"name": "pressure", "display": "pressure", "unit": ""},
            {"name": "temperature", "display": "temperature", "unit": ""},
        ]
        assert _error(config, "history.params").code == rpc.INVALID_PARAMS

    def test_query_is_ordered_and_keeps_null_values(self, config):
        _seed_history()

        result = _call(config, "history.query", device_id="dev-001", param_names=["temperature", "pressure"],
                       start_time="2026-11-27 00:00:00", end_time="2026-11-27 23:59:59")

        assert result["count"] == 6
        # 只按时间排序：同一时刻的两条谁先谁后没有规定，按时刻归组再比
        by_time = {}
        for row in result["rows"]:
            by_time.setdefault(row["timestamp"][11:19], {})[row["param_name"]] = row["value"]
        assert by_time == {
            "10:00:00": {"temperature": 20.0, "pressure": 0.5},
            "10:01:00": {"temperature": 21.0, "pressure": None},  # 采到了但读失败：值是 None
            "10:02:00": {"temperature": 22.0, "pressure": 0.5},
        }
        assert [r["timestamp"] for r in result["rows"]] == sorted(r["timestamp"] for r in result["rows"])
        only_old = _call(config, "history.query", device_id="dev-gone", param_names=["temperature"],
                         start_time="2026-11-27 00:00:00", end_time="2026-11-27 23:59:59")
        assert [r["value"] for r in only_old["rows"]] == [1.0, 2.0, 3.0]
        narrowed = _call(config, "history.query", device_id="dev-001", param_names=["temperature"],
                         start_time="2026-11-27 10:01:30", end_time="2026-11-27 23:59:59")
        assert [r["value"] for r in narrowed["rows"]] == [22.0]

    def test_query_validation(self, config):
        good = {"device_id": "dev-001", "param_names": ["temperature"],
                "start_time": "2026-11-27 10:00:00", "end_time": "2026-11-27 11:00:00"}
        assert _error(config, "history.query").code == rpc.INVALID_PARAMS
        assert _error(config, "history.query", **dict(good, device_id="")).code == rpc.INVALID_PARAMS
        assert _error(config, "history.query", **dict(good, param_names=[])).code == rpc.INVALID_PARAMS
        assert _error(config, "history.query", **dict(good, param_names="temperature")).code == rpc.INVALID_PARAMS
        assert _error(config, "history.query", **dict(good, end_time="2026-11-27")).code == rpc.INVALID_PARAMS
        assert _error(config, "history.query", **dict(good, end_time="")).code == rpc.INVALID_PARAMS
        assert "早于" in str(_error(config, "history.query", **dict(good, end_time="2026-11-27 10:00:00")))
        # 没选的设备也可以查（配置里没有、库里有数据的设备）；没有数据就是空
        assert _call(config, "history.query", **dict(good, device_id="dev-gone")) == {"rows": [], "count": 0}

    def test_count_and_delete_with_time_range(self, config):
        _seed_history()
        assert api.store.unack_count() == 2

        preview = _call(config, "history.count", device_id="dev-001",
                        start_time="2026-11-27 10:00:30", end_time="2026-11-27 23:59:59")
        assert preview == {"samples": 4, "alarms": 1, "unacked": 1}
        everything = _call(config, "history.count", device_id="dev-001")
        assert everything == {"samples": 6, "alarms": 1, "unacked": 1}

        result = _call(config, "history.delete", device_id="dev-001",
                       start_time="2026-11-27 10:00:30", end_time="2026-11-27 23:59:59")

        assert result == {"samples": 4, "alarms": 1, "unack_count": 1}
        # 报警被删了之后，内存里的未确认数要跟着变（设备总览的数字用的是它）
        assert api.store.unack_count() == 1
        left = _call(config, "history.query", device_id="dev-001", param_names=["temperature"],
                     start_time="2026-11-27 00:00:00", end_time="2026-11-27 23:59:59")
        assert [r["value"] for r in left["rows"]] == [20.0]
        # 另一台设备的数据不受影响
        assert _call(config, "history.count", device_id="dev-gone") == {"samples": 6, "alarms": 1, "unacked": 1}

    def test_delete_everything_of_a_device(self, config):
        _seed_history()
        assert _call(config, "history.delete", device_id="dev-gone") == {"samples": 6, "alarms": 1, "unack_count": 1}
        assert api.store.unack_count() == 1
        assert [d["id"] for d in _call(config, "history.devices")["devices"]] == ["dev-001"]

    def test_count_and_delete_validation(self, config):
        assert _error(config, "history.count").code == rpc.INVALID_PARAMS
        assert _error(config, "history.delete").code == rpc.INVALID_PARAMS
        assert _error(config, "history.count", device_id="dev-001", start_time="昨天").code == rpc.INVALID_PARAMS
        assert _call(config, "history.count", device_id="dev-001", start_time="2026-11-27 10:00:00") == {
            "samples": 0, "alarms": 0, "unacked": 0}

    def test_count_and_delete_range_all_devices(self, config):
        """系统设置页的"按时间段清理"：所有设备的采样和报警一起删，范围外的不动"""
        _seed_history()
        assert api.store.unack_count() == 2
        window = {"start_time": "2026-11-27 10:00:00", "end_time": "2026-11-27 10:59:59"}

        assert _call(config, "history.count_range", **window) == {"samples": 12, "alarms": 1, "unacked": 1}
        assert _call(config, "history.delete_range", **window) == {"samples": 12, "alarms": 1, "unack_count": 1}
        # 只剩 09:00 那条旧设备的报警；内存里的未确认数跟着变
        summary = _call(config, "history.summary")
        assert (summary["samples"], summary["alarms"]) == (0, 1)
        assert api.store.unack_count() == 1

    def test_range_validation(self, config):
        """按时间段清理必须给全起止时间，开始要早于结束；不合法的调用什么都不删"""
        _seed_history()
        for method in ("history.count_range", "history.delete_range"):
            assert _error(config, method).code == rpc.INVALID_PARAMS
            assert _error(config, method, start_time="2026-11-27 10:00:00").code == rpc.INVALID_PARAMS
            assert "早于" in str(_error(config, method, start_time="2026-11-27 10:00:00", end_time="2026-11-27 10:00:00"))
        assert _call(config, "history.summary")["samples"] == 12

    def test_end_time_without_milliseconds_covers_that_second(self, config):
        """结束时间只写到秒时算到那一秒的最后一毫秒：带毫秒的记录不会漏在范围外（查询、预览、删除都一样）"""
        history_db.insert_batch("dev-001", {"temperature": 1.0, "pressure": 2.0}, "2026-11-27 10:30:00.500")
        history_db.insert_alarm("dev-001", "这一秒里的报警", "预警", "2026-11-27 10:30:00.999")
        history_db.insert_batch("dev-001", {"temperature": 3.0}, "2026-11-27 10:30:01.000")
        window = {"device_id": "dev-001", "start_time": "2026-11-27 10:00:00", "end_time": "2026-11-27 10:30:00"}

        assert _call(config, "history.query", param_names=["temperature"], **window)["count"] == 1
        assert _call(config, "history.count", **window) == {"samples": 2, "alarms": 1, "unacked": 1}
        assert _call(config, "history.count_range",
                     start_time=window["start_time"], end_time=window["end_time"]) == {"samples": 2, "alarms": 1, "unacked": 1}
        assert _call(config, "history.delete", **window) == {"samples": 2, "alarms": 1, "unack_count": 0}
        # 已经带了毫秒的结束时间原样使用
        history_db.insert_batch("dev-001", {"temperature": 4.0}, "2026-11-27 11:00:00.500")
        narrowed = _call(config, "history.query", device_id="dev-001", param_names=["temperature"],
                         start_time="2026-11-27 11:00:00", end_time="2026-11-27 11:00:00.400")
        assert narrowed["count"] == 0
