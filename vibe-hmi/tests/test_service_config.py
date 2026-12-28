"""
配置类方法测试（src/service/api.py 里的状态策略、设备、参数、报警）。

这一组用的是真的 Store，配置文件和历史库都指到临时目录：除了看返回值，还要确认真的写进了文件、
重新打开后还在。不碰真实的 config/ 和 save/。

运行：
    cd vibe-hmi
    .venv/Scripts/python.exe -m pytest tests/test_service_config.py -v
"""
import json
import os
import time
from datetime import datetime
from types import SimpleNamespace

import pytest

from fake_bus import FakeBus
from src import history_db, paths, store as store_module
from src.protocol import modbus_protocol as mp
from src.serial import serial_manager as sm_module
from src.service import api, rpc


class Sink:
    """协议输出的替身：不往任何地方写，只把发出来的消息按行记下来（等任务的结果用）"""

    def __init__(self):
        self.events = []

    def write(self, text):
        for line in text.splitlines():
            if line.strip():
                self.events.append(json.loads(line))
        return len(text)

    def flush(self):
        pass

    def wait(self, job_id: int, timeout: float = 10.0) -> dict:
        """等到某个任务的 job.done：成功返回它的结果，失败把后台给的原因当成 RpcError 抛出来"""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            for event in self.events:
                if event.get("event") == "job.done" and event["params"]["job_id"] == job_id:
                    done = event["params"]
                    if done["ok"]:
                        return done["result"]
                    raise rpc.RpcError(done["error"])
            time.sleep(0.01)
        raise AssertionError(f"任务 {job_id} 在 {timeout} 秒内没有完成")


@pytest.fixture
def config(monkeypatch, tmp_path):
    """一套指向临时目录的配置：真的 Store + 空的历史库 + 后台方法表"""
    files = tmp_path / "config"
    files.mkdir()
    # 数据目录也指到临时目录：build_methods 里按数据目录建的几样（串口日志、设备读写的排列、国网的自定义波特率……）不落到真实的 config/
    monkeypatch.setattr(paths, "_root_override", str(tmp_path))
    for name, filename in (("DEVICES_FILE", "devices.json"), ("PARAMS_FILE", "params.json"),
                           ("POLICY_FILE", "policy.json"), ("HISTORY_FILE", "send_history.json"),
                           ("MODEL_CONFIG_FILE", "model_config.json")):
        monkeypatch.setattr(store_module, name, str(files / filename))
    monkeypatch.setattr(history_db, "_DB_DIR", str(tmp_path))
    monkeypatch.setattr(history_db, "DB_PATH", str(tmp_path / "history.db"))
    monkeypatch.setattr(api, "store", store_module.Store())
    sink = Sink()
    server = rpc.RpcServer(out=sink)
    state = SimpleNamespace(
        methods=api.build_methods(server),
        shutdown=server.on_shutdown,
        # 等某个任务的结果（见 _job）
        wait_job=sink.wait,
        # 重新读一遍文件：模拟"关掉程序再打开"
        reopen=lambda: store_module.Store(),
        read=lambda filename: json.loads((files / filename).read_text(encoding="utf-8")),
    )
    yield state
    state.shutdown()


def _call(config, method, /, **params):
    return config.methods[method](params)


def _job(config, method, /, **params):
    """调用一个放到工作线程里做的方法（它只返回任务号），等它做完：返回任务的结果，失败抛 RpcError"""
    return config.wait_job(_call(config, method, **params)["job_id"])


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
                                   "location": "二楼", "param_count": 0, "model_id": "", "model_name": ""}  # 型号没选是空串（2026-12-22 加的）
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
                                   "button": "否", "devrw": "否",  # 按钮展示、关联到设备读写没给也按"否"存（2026-12-22 加的字段）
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


def _clock_of(millis: int) -> str:
    """毫秒 → YYYY-MM-DD HH:MM:SS.mmm（本地时间），断言里好读"""
    return datetime.fromtimestamp(millis / 1000).strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]


class TestHistory:
    """历史数据。查询和导出 2026-12-23 起是任务（history.query / history.export）：结果走 job.done，用 _job 等"""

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

    def test_query_gives_one_series_per_param_in_the_order_asked(self, config):
        """查询给每个参数一条曲线（时刻是毫秒、值照旧，NULL 也给），照选中的顺序；没抽样的点一个不少"""
        _seed_history()
        day = "2026-11-27 "

        result = _job(config, "history.query", device_id="dev-001", param_names=["pressure", "temperature"],
                      start_time=day + "00:00:00", end_time=day + "23:59:59")

        assert (result["count"], result["sampled"]) == (6, False)
        assert [_clock_of(ms) for ms in result["series"][0]["times"]] == [
            day + "10:00:00.000", day + "10:01:00.000", day + "10:02:00.000"]
        assert [(item["name"], item["values"]) for item in result["series"]] == [
            ("pressure", [0.5, None, 0.5]),  # 采到了但读失败：值是 None，曲线在这里断开
            ("temperature", [20.0, 21.0, 22.0]),
        ]
        # 没选的设备（配置里没有、库里有数据的）照常；时间范围照常
        only_old = _job(config, "history.query", device_id="dev-gone", param_names=["temperature"],
                        start_time=day + "00:00:00", end_time=day + "23:59:59")
        assert [(item["name"], item["values"]) for item in only_old["series"]] == [("temperature", [1.0, 2.0, 3.0])]
        narrowed = _job(config, "history.query", device_id="dev-001", param_names=["temperature"],
                        start_time=day + "10:01:30", end_time=day + "23:59:59")
        assert narrowed["series"][0]["values"] == [22.0]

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
        assert _job(config, "history.query", **dict(good, device_id="dev-gone")) == {
            "count": 0, "sampled": False, "max_points": history_db.CURVE_MAX_POINTS, "series": []}

    def test_export_is_a_job_that_writes_the_file_the_ui_picked(self, config, tmp_path):
        """导出：后台把 CSV 写到界面用"另存为"选好的路径上，返回条数；列照选中的顺序，表头用参数的显示名和单位；
        设备已经删了的，"设备"一列写"xxx（已删除）"，和设备列表里一样"""
        _seed_history()
        target = tmp_path / "导出" / "history.csv"
        target.parent.mkdir()
        window = {"start_time": "2026-11-27 00:00:00", "end_time": "2026-11-27 23:59:59"}

        result = _job(config, "history.export", device_id="dev-001", param_names=["pressure", "temperature"],
                      path=str(target), **window)
        gone = _job(config, "history.export", device_id="dev-gone", param_names=["temperature"],
                    path=str(target.with_name("gone.csv")), **window)

        assert result == {"rows": 6, "times": 3, "params": 2}
        assert gone == {"rows": 3, "times": 3, "params": 1}
        lines = target.read_bytes().decode("utf-8").split("\r\n")
        assert lines[0] == ("\ufeff时间" + "\u3000" * 12 + ",设备" + "\u3000" * 11
                            + ",压力(MPa)" + "\u3000" * 5 + ",温度(℃)" + "\u3000" * 7)
        assert lines[1] == '"=""2026-11-27 10:00:00.000""",设备1,0.5000,20.0000'
        assert lines[2] == '"=""2026-11-27 10:01:00.000""",设备1,NaN,21.0000'
        assert "dev-gone（已删除）,1.0000" in target.with_name("gone.csv").read_bytes().decode("utf-8")
        assert not target.with_name("history.csv.part").exists()

    def test_export_validation_and_failures(self, config, tmp_path):
        good = {"device_id": "dev-001", "param_names": ["temperature"], "start_time": "2026-11-27 10:00:00",
                "end_time": "2026-11-27 11:00:00", "path": str(tmp_path / "a.csv")}
        assert _error(config, "history.export").code == rpc.INVALID_PARAMS
        assert _error(config, "history.export", **dict(good, path="")).code == rpc.INVALID_PARAMS
        assert _error(config, "history.export", **dict(good, param_names=[])).code == rpc.INVALID_PARAMS
        assert "早于" in str(_error(config, "history.export", **dict(good, end_time="2026-11-27 10:00:00")))
        # 写不进去（目录不存在）：任务失败，原因原样给界面；不留半个文件
        with pytest.raises(rpc.RpcError, match="写不进去"):
            _job(config, "history.export", **dict(good, path=str(tmp_path / "没有的目录" / "a.csv")))
        assert not (tmp_path / "没有的目录").exists()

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
        left = _job(config, "history.query", device_id="dev-001", param_names=["temperature"],
                    start_time="2026-11-27 00:00:00", end_time="2026-11-27 23:59:59")
        assert [item["values"] for item in left["series"]] == [[20.0]]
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

        assert _job(config, "history.query", param_names=["temperature"], **window)["count"] == 1
        assert _call(config, "history.count", **window) == {"samples": 2, "alarms": 1, "unacked": 1}
        assert _call(config, "history.count_range",
                     start_time=window["start_time"], end_time=window["end_time"]) == {"samples": 2, "alarms": 1, "unacked": 1}
        assert _call(config, "history.delete", **window) == {"samples": 2, "alarms": 1, "unack_count": 0}
        # 已经带了毫秒的结束时间原样使用
        history_db.insert_batch("dev-001", {"temperature": 4.0}, "2026-11-27 11:00:00.500")
        narrowed = _job(config, "history.query", device_id="dev-001", param_names=["temperature"],
                        start_time="2026-11-27 11:00:00", end_time="2026-11-27 11:00:00.400")
        assert narrowed["count"] == 0

# ===== 型号、两个"画在哪"的下拉、设备读写页（2026-12-22 加的） =====

SWITCH = {"name": "pumpSwitch", "display": "循环泵控制开关", "address": "1030", "category": "配置参数",
          "type": "uint16", "access": "读写", "curve": "否", "unit": "-", "decimals": 0, "min": 0, "max": 1,
          "desc": "1 启动，0 停止", "button": "是", "devrw": "是"}


def _linked(config, **fields):
    """往 dev-001 上加一条关联到设备读写的参数，返回它的名字"""
    param = dict({"name": "p1", "display": "参数一", "address": "600", "category": "配置参数", "type": "uint16",
                  "access": "读写", "curve": "否", "unit": "-", "decimals": 0, "min": 0, "max": 100, "devrw": "是"},
                 **fields)
    return _call(config, "param.save", device_id="dev-001", param=param)["param"]["name"]


def _bus(monkeypatch, registers=None, refuse=()):
    """串口换成替身（按 Modbus 协议回包的从站），当成已经连上"""
    bus = FakeBus(registers, refuse)
    monkeypatch.setattr(sm_module.serial_manager, "_is_connected", True)
    monkeypatch.setattr(sm_module.serial_manager, "transact", bus.transact)
    return bus


def _fresh_methods():
    """重新建一套方法表：里面按数据目录建的几样（排列、清单）重新从文件里读，相当于重启之后。用完要 shutdown"""
    server = rpc.RpcServer(out=Sink())
    return server, api.build_methods(server)


class TestDeviceModel:
    def test_model_is_stored_with_the_device(self, config):
        added = _call(config, "device.add", name="甲", slave_id=3, model_id="1", model_name="变压器 A")
        assert added["device"]["model_id"] == "1" and added["device"]["model_name"] == "变压器 A"
        # 直接调 store 改设备、不给型号（旧的 PySide6 界面就是这样）：型号不动
        api.store.update_device("dev-002", "乙", 4, "", "")
        assert api.store.devices[1]["model_id"] == "1"
        # 从新界面改、型号选回"没有"：清掉
        changed = _call(config, "device.update", device_id="dev-002", name="乙", slave_id=4, model_id="", model_name="")
        assert changed["device"]["model_id"] == "" and config.reopen().devices[1]["model_id"] == ""
        picked = _call(config, "device.set_model", device_id="dev-002", model_id="3", model_name="空产品")
        assert picked["device"]["model_name"] == "空产品" and config.reopen().devices[1]["model_id"] == "3"
        assert "设备不存在" in str(_error(config, "device.set_model", device_id="nope", model_id="3"))

    def test_devices_saved_before_models_existed_get_an_empty_one(self, config):
        old = [{"id": "dev-001", "name": "老设备", "slave_id": 1, "desc": "", "location": ""}]
        with open(store_module.DEVICES_FILE, "w", encoding="utf-8") as handle:
            json.dump(old, handle)
        assert store_module.Store().devices == [dict(old[0], model_id="", model_name="")]


class TestParamFlags:
    def test_button_and_devrw_are_saved_and_old_params_read_as_no(self, config):
        saved = _call(config, "param.save", device_id="dev-001", param=SWITCH)["param"]
        assert saved["button"] == "是" and saved["devrw"] == "是"
        assert config.reopen().params["dev-001"][-1]["button"] == "是"
        # 旧版本存下来的参数没有这两个字段：列出来时按"否"
        for param in api.store.params["dev-001"][:4]:
            param.pop("button", None)
            param.pop("devrw", None)
        listed = {p["name"]: p for p in _call(config, "param.list", device_id="dev-001")["params"]}
        assert listed["temperature"]["button"] == "否" and listed["temperature"]["devrw"] == "否"

    def test_a_switch_must_be_writable_and_on_the_page(self, config):
        base = dict(PARAM, name="x1", address="500", category="配置参数", type="uint16", access="读写", min=0, max=1)
        result = _call(config, "param.save", device_id="dev-001", param=dict(base, button="是", devrw="否"))
        assert result["ok"] is False and "设备读写" in result["errors"]["devrw"] and "button" not in result["errors"]
        result = _call(config, "param.save", device_id="dev-001", param=dict(base, access="只读", button="是", devrw="是"))
        assert result["ok"] is False and "只读" in result["errors"]["button"]
        result = _call(config, "param.save", device_id="dev-001", param=dict(base, type="bytes", button="是", devrw="是"))
        assert result["ok"] is False and "字节串" in result["errors"]["button"]
        result = _call(config, "param.save", device_id="dev-001", param=dict(base, devrw="maybe", button="huh"))
        assert "按钮展示" in result["errors"]["button"] and "设备读写" in result["errors"]["devrw"]
        assert _call(config, "param.save", device_id="dev-001", param=dict(base, button="yes", devrw="是"))["errors"]["button"]
        assert _call(config, "param.save", device_id="dev-001", param=dict(base, devrw="yes"))["errors"]["devrw"]
        # 只读的参数可以只关联到设备读写（页面上只显示当前值）
        assert _call(config, "param.save", device_id="dev-001", param=dict(base, access="只读", devrw="是"))["ok"] is True

    def test_bytes_length_is_kept(self, config):
        """字节串参数的长度存得住（以前 _clean_param 里这一段写在 return 的后面走不到，长度总是丢成 6）"""
        saved = _call(config, "param.save", device_id="dev-001", param={
            "name": "meter_id", "display": "表计 ID", "address": "900", "category": "采样参数", "type": "bytes",
            "access": "读写", "len": "16"})["param"]
        assert saved["len"] == 16 and config.reopen().params["dev-001"][-1]["len"] == 16


class TestDevRw:
    def test_only_linked_params_are_listed_in_param_order(self, config):
        names = [_linked(config, name="b", address="602"), _linked(config, name="a", address="601")]
        _call(config, "param.save", device_id="dev-001", param=dict(PARAM, name="not_on_page", address="700"))
        result = _call(config, "devrw.list", device_id="dev-001")
        assert result["layout"] == names and result["custom"] is False
        assert [p["name"] for p in result["params"]] == names
        assert "设备不存在" in str(_error(config, "devrw.list", device_id="nope"))

    def test_layout_is_saved_per_device_and_comes_back_after_a_restart(self, config):
        _linked(config, name="a", address="601")
        _linked(config, name="b", address="602")
        _linked(config, name="c", address="603")
        second = _call(config, "device.add", name="二号", slave_id=2)["device"]["id"]
        assert _call(config, "devrw.layout_save", device_id="dev-001", names=["c", "a", "b"]) == {
            "layout": ["c", "a", "b"], "custom": True}
        # 另一台没排过，还是默认
        assert _call(config, "devrw.list", device_id=second)["layout"] == []
        # 重新建一套方法表（相当于重启）：排列从文件里读回来
        server, fresh = _fresh_methods()
        try:
            listed = fresh["devrw.list"]({"device_id": "dev-001"})
            assert listed["layout"] == ["c", "a", "b"] and listed["custom"] is True
            assert [p["name"] for p in listed["params"]] == ["c", "a", "b"]
        finally:
            server.on_shutdown()

    def test_layout_skips_names_not_on_the_page_and_appends_new_ones(self, config):
        _linked(config, name="a", address="601")
        _linked(config, name="b", address="602")
        _call(config, "devrw.layout_save", device_id="dev-001", names=["b", "gone", "b"])
        assert _call(config, "devrw.list", device_id="dev-001")["layout"] == ["b", "a"]
        _linked(config, name="c", address="603")  # 排过之后才关联上的接在后面
        assert _call(config, "devrw.list", device_id="dev-001")["layout"] == ["b", "a", "c"]
        assert _call(config, "devrw.layout_reset", device_id="dev-001") == {"layout": ["a", "b", "c"], "custom": False}
        assert _error(config, "devrw.layout_save", device_id="dev-001", names="abc").code == rpc.INVALID_PARAMS
        # 排列只是这一页的：参数配置里的次序不变
        assert [p["name"] for p in api.store.params["dev-001"] if p["name"] in ("a", "b", "c")] == ["a", "b", "c"]

    def test_deleting_the_device_forgets_its_layout(self, config):
        _linked(config, name="a", address="601")
        _call(config, "devrw.layout_save", device_id="dev-001", names=["a"])
        path = os.path.join(os.path.dirname(store_module.DEVICES_FILE), "devrw_layout.json")
        assert json.loads(open(path, encoding="utf-8").read()) == {"dev-001": ["a"]}
        _call(config, "device.delete", ids=["dev-001"])
        assert json.loads(open(path, encoding="utf-8").read()) == {}

    def test_read_batches_linked_params(self, config, monkeypatch):
        _linked(config, name="a", address="601")
        _linked(config, name="b", address="602")
        _call(config, "param.save", device_id="dev-001",
              param=dict(PARAM, name="far", address="900", type="uint16", access="读写", decimals=0, devrw="是"))
        bus = _bus(monkeypatch, {601: 5, 602: 7, 900: 9})
        result = _call(config, "devrw.read", device_id="dev-001")
        assert result["device_id"] == "dev-001" and result["at"] > 0
        assert {name: info["value"] for name, info in result["values"].items()} == {"a": 5.0, "b": 7.0, "far": 9.0}
        assert all(info["ok"] for info in result["values"].values())
        assert len(bus.received) == 2  # 601、602 挨着并成一帧，900 单独一帧
        bus.received.clear()
        result = _call(config, "devrw.read", device_id="dev-001", names=["b"])
        assert list(result["values"]) == ["b"] and len(bus.received) == 1

    def test_read_needs_the_port(self, config, monkeypatch):
        _linked(config, name="a", address="601")
        monkeypatch.setattr(sm_module.serial_manager, "_is_connected", False)
        assert "串口未连接" in str(_error(config, "devrw.read", device_id="dev-001"))
        _call(config, "param.delete", device_id="dev-001", names=["a"])
        assert _call(config, "devrw.read", device_id="dev-001")["values"] == {}  # 一条都没有：不用读

    def test_switch_write_sends_zero_or_one_and_reads_back(self, config, monkeypatch):
        _call(config, "param.save", device_id="dev-001", param=SWITCH)
        bus = _bus(monkeypatch, {1030: 0})
        result = _call(config, "devrw.write", device_id="dev-001", name="pumpSwitch", value=True)
        assert result == {"ok": True, "value": 1, "read_error": ""}
        assert bus.registers[1030] == 1 and bus.received[0] == mp.build_write_frame(1, "1030", 1)
        assert bus.received[1] == mp.build_read_frame(1, "1030", 1)  # 写成了顺手读回来
        assert _call(config, "devrw.write", device_id="dev-001", name="pumpSwitch", value=False)["value"] == 0
        assert _call(config, "devrw.write", device_id="dev-001", name="pumpSwitch", value="1")["value"] == 1

    def test_write_checks_the_value_against_the_param(self, config, monkeypatch):
        _linked(config, name="a", address="601")  # 量程 0 ～ 100，uint16
        bus = _bus(monkeypatch, {601: 0})
        for value in ("abc", 101, -1, 1.5, None):
            assert _error(config, "devrw.write", device_id="dev-001", name="a", value=value).code == rpc.INVALID_PARAMS, value
        assert "量程" in str(_error(config, "devrw.write", device_id="dev-001", name="a", value=101))
        assert bus.received == []
        assert _call(config, "devrw.write", device_id="dev-001", name="a", value="12.0")["value"] == 12

    def test_write_is_refused_for_params_that_cannot_be_written(self, config, monkeypatch):
        _bus(monkeypatch)
        _call(config, "param.save", device_id="dev-001", param=dict(PARAM, name="ro", address="600", devrw="是"))  # 只读
        _call(config, "param.save", device_id="dev-001", param=dict(PARAM, name="off", address="601", access="读写"))
        writable = _linked(config, name="w", address="602")
        assert "只读" in str(_error(config, "devrw.write", device_id="dev-001", name="ro", value=1))
        assert _error(config, "devrw.write", device_id="dev-001", name="off", value=1).code == rpc.INVALID_PARAMS
        monkeypatch.setattr(sm_module.serial_manager, "_is_connected", False)
        assert "串口未连接" in str(_error(config, "devrw.write", device_id="dev-001", name=writable, value=1))

    def test_device_refusal_is_reported_and_the_value_is_left_alone(self, config, monkeypatch):
        _linked(config, name="a", address="601")
        bus = _bus(monkeypatch, {601: 3}, refuse={601})
        result = _call(config, "devrw.write", device_id="dev-001", name="a", value=8)
        assert result == {"ok": False, "error": "设备拒绝了这次写入（Modbus 异常 04：设备故障）"}
        assert bus.registers[601] == 3 and len(bus.received) == 1  # 被拒绝了不再重发

    def test_wide_types_are_written_with_function_code_16(self, config, monkeypatch):
        _linked(config, name="big", address="601", type="uint32", min="", max="")
        _linked(config, name="temp", address="603", type="float32", decimals=2, min="", max="")
        bus = _bus(monkeypatch)
        assert _call(config, "devrw.write", device_id="dev-001", name="big", value=70000)["value"] == 70000
        assert bus.registers[601] == 0x0001 and bus.registers[602] == 0x1170 and bus.received[0][1] == 0x10
        assert _call(config, "devrw.write", device_id="dev-001", name="temp", value="25.5")["value"] == 25.5
        assert [bus.registers[603], bus.registers[604]] == [0x41CC, 0x0000]
        assert _error(config, "devrw.write", device_id="dev-001", name="big", value=-1).code == rpc.INVALID_PARAMS

    def test_bytes_param_takes_hex_text(self, config, monkeypatch):
        _linked(config, name="mid", address="601", type="bytes", len=4, min="", max="")
        bus = _bus(monkeypatch)
        assert "长度" in str(_error(config, "devrw.write", device_id="dev-001", name="mid", value="C1C4"))
        assert _call(config, "devrw.write", device_id="dev-001", name="mid", value="C1 C4 08 20")["value"] == "C1 C4 08 20"
        assert bus.registers[601] == 0xC1C4 and bus.registers[602] == 0x0820

    def test_write_all_groups_frames_and_reads_back(self, config, monkeypatch):
        """写入全部（2026-12-25 用户提的）：地址挨着的并成一帧，不挨着的拆开，写成了的读回来"""
        _linked(config, name="a", address="600")
        _linked(config, name="b", address="601")
        _linked(config, name="big", address="610", type="uint32", min="", max="")
        _linked(config, name="lone", address="620")
        bus = _bus(monkeypatch)
        result = _job(config, "devrw.write_all", device_id="dev-001", items=[
            {"name": "lone", "value": 4}, {"name": "big", "value": 1000}, {"name": "b", "value": 2}, {"name": "a", "value": 1}])
        assert result["ok"] is True and result["at"] > 0
        # 600、601 挨着并成一帧；610 自己一帧（32 位占两个寄存器）；620 只有一个寄存器、没挨着的，走功能码 06
        assert [(frame[1], (frame[2] << 8) | frame[3]) for frame in bus.writes] == [(0x10, 600), (0x10, 610), (0x06, 620)]
        assert bus.registers == {600: 1, 601: 2, 610: 0, 611: 1000, 620: 4}
        assert {name: info["value"] for name, info in result["values"].items()} == {
            "a": 1.0, "b": 2.0, "big": 1000.0, "lone": 4.0}
        assert all(item["ok"] and item["sent"] for item in result["results"].values())
        assert [entry["names"] for entry in result["frames"]] == [["a", "b"], ["big"], ["lone"]]

    def test_write_all_sends_nothing_when_one_value_is_wrong(self, config, monkeypatch):
        _linked(config, name="a", address="600")
        _linked(config, name="b", address="601")
        _linked(config, name="ro", address="610", access="只读")
        _call(config, "param.save", device_id="dev-001", param=dict(PARAM, name="off", address="700", access="读写"))
        bus = _bus(monkeypatch)
        result = _job(config, "devrw.write_all", device_id="dev-001", items=[{"name": "a", "value": 1}, {"name": "ro", "value": 1}])
        assert result["ok"] is False and result["errors"] == {"ro": "只读参数不能写入"} and bus.received == []
        result = _job(config, "devrw.write_all", device_id="dev-001", items=[{"name": "a", "value": 1}, {"name": "b", "value": 500}])
        assert "量程" in result["errors"]["b"] and bus.received == []
        # 不在这一页上的、什么都没给、同一条给了两遍（不猜该写哪个值）：参数错误；串口没连上：连不上就报，不进任务
        items = [{"name": "off", "value": 1}]
        assert _error(config, "devrw.write_all", device_id="dev-001", items=items).code == rpc.INVALID_PARAMS
        assert _error(config, "devrw.write_all", device_id="dev-001", items=[]).code == rpc.INVALID_PARAMS
        items = [{"name": "a", "value": 1}, {"name": "a", "value": 2}]
        assert _error(config, "devrw.write_all", device_id="dev-001", items=items).code == rpc.INVALID_PARAMS
        monkeypatch.setattr(sm_module.serial_manager, "_is_connected", False)
        assert "串口未连接" in str(_error(config, "devrw.write_all", device_id="dev-001", items=[{"name": "a", "value": 1}]))

    def test_write_all_stops_at_the_first_failed_frame(self, config, monkeypatch):
        _linked(config, name="a", address="600")
        _linked(config, name="b", address="610")
        _linked(config, name="c", address="620")
        bus = _bus(monkeypatch, refuse={610})
        result = _job(config, "devrw.write_all", device_id="dev-001",
                      items=[{"name": "a", "value": 1}, {"name": "b", "value": 2}, {"name": "c", "value": 3}])
        assert result["ok"] is False
        assert {name: (item["ok"], item["sent"]) for name, item in result["results"].items()} == {
            "a": (True, True), "b": (False, True), "c": (False, False)}
        assert "设备拒绝" in result["results"]["b"]["error"] and "没有写" in result["results"]["c"]["error"]
        assert len(bus.writes) == 2 and bus.registers.get(620) is None
        assert {name: info["value"] for name, info in result["values"].items()} == {"a": 1.0}

    def test_word_order_is_saved_only_when_chosen_and_used_both_ways(self, config, monkeypatch):
        """字序（2026-12-25 加的：有的设备把 32 位数低字在前存。用户当时报的 uint32 写 1000 显示 196608，后来查清是从机代码的错）。
        选了"低字在前"的才存这个键；读和写都按它来"""
        _linked(config, name="time", address="601", type="uint32", min="", max="", word_order="low")
        _linked(config, name="cnt", address="610", type="uint32", min="", max="")
        _linked(config, name="n", address="620", type="uint16", word_order="low")  # 16 位的不看字序，不存
        saved = {p["name"]: p for p in config.reopen().params["dev-001"]}
        assert saved["time"]["word_order"] == "low" and "word_order" not in saved["cnt"] and "word_order" not in saved["n"]
        bus = _bus(monkeypatch)
        assert _call(config, "devrw.write", device_id="dev-001", name="time", value=1000)["value"] == 1000
        assert [bus.registers[601], bus.registers[602]] == [1000, 0]  # 低字在前：1000 落在地址小的那个寄存器里
        assert _call(config, "devrw.write", device_id="dev-001", name="cnt", value=1000)["value"] == 1000
        assert [bus.registers[610], bus.registers[611]] == [0, 1000]  # 没选的按高字在前（原来的做法）
        # 设备里低字在前存着的数：选了字序的读回来是 1000，没选的还是 196608
        bus.registers[610] = 1000
        bus.registers[611] = 0
        values = {name: info["value"] for name, info in _call(config, "devrw.read", device_id="dev-001")["values"].items()}
        assert values == {"time": 1000.0, "cnt": 65536000.0, "n": 0.0}
        # 别的值在表单上就拦下
        result = _call(config, "param.save", device_id="dev-001",
                       param=dict(PARAM, name="bad", address="630", access="读写", devrw="是", word_order="middle"))
        assert result["ok"] is False and "字序" in result["errors"]["word_order"]
