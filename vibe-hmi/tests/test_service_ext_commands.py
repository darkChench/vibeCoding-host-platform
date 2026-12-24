"""
串口页"扩展指令"的测试（src/service/ext_commands.py 和 api.py 里的两个方法）。

2026-12-18 用户说"在扩展指令中加错了"，要能双击修改、拖动排序、加备注；他选了把存储从界面的本机存储挪到数据目录的文件里。
列表怎么改（添加、修改、删除、勾选、排序）都在界面上做，后台只管整个列表的读和写。

前一半只测模块：文件在临时目录里，不碰 config/。
后一半走方法表：配置用内存里的假 store，历史库和数据目录（config/ history/）都指到临时目录。

运行：
    cd vibe-hmi
    .venv/Scripts/python.exe -m pytest tests/test_service_ext_commands.py -v
"""
import json
import os
import stat
from types import SimpleNamespace

import pytest

from src import history_db, paths
from src.serial import serial_manager as sm_module
from src.service import api, ext_commands, rpc
from src.service.ext_commands import MAX_ITEMS, MAX_NOTE, MAX_TEXT, ExtCommands, clean_item, load


def read_json(path):
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


# ===== ext_commands.py =====

@pytest.fixture
def path(tmp_path):
    return str(tmp_path / "config" / "ext_commands.json")


def item(text, hex_=True, note=""):
    return {"text": text, "hex": hex_, "note": note}


THREE = [item("01 03 00 00 00 08 44 0C"), item("AT+VER?", False, "查固件版本"), item("01 03 03 E8 00 02 44 7B", True, "读设备地址")]


class TestExtCommands:
    def test_empty_at_first_and_no_file_is_made(self, path):
        assert ExtCommands(path).items() == []
        assert not os.path.exists(path)

    def test_replace_writes_the_file_in_the_same_format_and_it_reads_back(self, path):
        assert ExtCommands(path).replace(THREE) == THREE
        assert read_json(path) == THREE
        assert load(path) == THREE
        assert ExtCommands(path).items() == THREE
        # 换过去之后目录里只有这一个文件，没有留下临时文件
        assert os.listdir(os.path.dirname(path)) == ["ext_commands.json"]

    def test_the_order_is_the_order_given(self, path):
        store = ExtCommands(path)
        store.replace(THREE)
        moved = [THREE[2], THREE[0], THREE[1]]
        assert store.replace(moved) == moved
        assert load(path) == moved

    def test_the_list_given_out_is_a_copy(self, path):
        store = ExtCommands(path)
        store.replace(THREE)
        given = store.items()
        given[0]["text"] = "改了"
        given.append(item("多出来的"))
        assert store.items() == THREE

    def test_a_list_given_in_is_copied_too(self, path):
        store = ExtCommands(path)
        source = [dict(row) for row in THREE]
        store.replace(source)
        source[0]["text"] = "改了"
        assert store.items() == THREE

    def test_an_empty_list_can_be_saved_and_clears_the_file(self, path):
        store = ExtCommands(path)
        store.replace(THREE)
        assert store.replace([]) == []
        assert read_json(path) == []

    def test_a_file_from_the_old_ui_is_understood(self, path):
        """界面的本机存储里原来是 {"id", "text", "hex"}：没有备注、多一个 id"""
        os.makedirs(os.path.dirname(path))
        with open(path, "w", encoding="utf-8") as handle:
            json.dump([{"id": "a1", "text": "AT+VER?", "hex": False}, {"id": "a2", "text": "01 03", "hex": True}], handle)
        assert ExtCommands(path).items() == [item("AT+VER?", False), item("01 03")]

    def test_a_broken_file_counts_as_empty(self, tmp_path):
        for content in ("不是 JSON", '{"text": "01"}', "[1, 2, null, {\"hex\": true}, {\"text\": \"   \"}]"):
            bad = tmp_path / "bad.json"
            bad.write_text(content, encoding="utf-8")
            assert load(str(bad)) == [], content

    def test_too_long_text_and_note_are_cut_and_at_most_100(self, tmp_path):
        many = str(tmp_path / "many.json")
        rows = [item(f"指令 {number}", number % 2 == 0, "注" * (MAX_NOTE + 5)) for number in range(MAX_ITEMS + 5)]
        rows[0]["text"] = "长" * (MAX_TEXT + 10)
        with open(many, "w", encoding="utf-8") as handle:
            json.dump(rows, handle)
        loaded = load(many)
        assert len(loaded) == MAX_ITEMS
        assert len(loaded[0]["text"]) == MAX_TEXT
        assert all(len(row["note"]) == MAX_NOTE for row in loaded)

    def test_clean_item(self):
        assert clean_item(None) is None
        assert clean_item("01 03") is None
        assert clean_item({"hex": True}) is None
        assert clean_item({"text": "   "}) is None
        assert clean_item({"text": " 01 03 ", "hex": 1, "note": "  备注  "}) == item("01 03", True, "备注")
        assert clean_item({"text": "AT", "hex": False, "note": 5}) == item("AT", False)

    def test_when_the_file_can_not_be_replaced_nothing_changes(self, path):
        """文件是只读的：抛错，手里的列表和文件都还是原来那一份，临时文件收走"""
        store = ExtCommands(path)
        store.replace(THREE)
        os.chmod(path, stat.S_IREAD)
        try:
            with pytest.raises(OSError):
                store.replace([item("新的")])
        finally:
            os.chmod(path, stat.S_IWRITE)
        assert store.items() == THREE
        assert read_json(path) == THREE
        assert os.listdir(os.path.dirname(path)) == ["ext_commands.json"]

    def test_when_the_directory_can_not_be_made_it_raises(self, tmp_path):
        blocked = tmp_path / "config"
        blocked.write_text("这是一个文件，不是目录", encoding="utf-8")
        with pytest.raises(OSError):
            ExtCommands(str(blocked / "ext_commands.json")).replace(THREE)


# ===== api.py 里的两个方法 =====

class FakeSerial:
    """不真开串口：这两个方法用不到它，建对象时别去碰硬件就行"""

    def __init__(self, **_kwargs):
        pass


class FakeStore:
    """一台设备、一个采样参数的内存配置（接口和 store.Store 保持一致；同 test_service_api.py 里那一个）"""

    def __init__(self):
        self.devices = [{"id": "dev-1", "name": "测试设备", "slave_id": 1, "desc": "", "location": ""}]
        self.current_device_id = "dev-1"
        self.params = {"dev-1": [
            {"name": "temperature", "address": "1000", "type": "float32", "decimals": 4, "unit": "℃", "category": "采样参数"},
        ]}
        self.connection_state = "disconnected"
        self.current_port = ""
        self.policy = {"enable": True, "timeout": 10, "unit": "分钟", "scope": "全部设备"}
        self.alarms = []

    def get_device(self, device_id=None):
        did = device_id or self.current_device_id
        return next((d for d in self.devices if d["id"] == did), None)

    def get_slave_id(self, device_id=None):
        return self.get_device(device_id)["slave_id"]

    def _cur_params(self, device_id=None):
        return self.params[device_id or self.current_device_id]

    def sample_params(self, device_id=None):
        return [p for p in self._cur_params(device_id) if p.get("category") == "采样参数"]

    def poll_params(self, device_id=None):
        return [p for p in self._cur_params(device_id) if p.get("category") == "采样参数" or p.get("status") == "是"]


class Capture:
    """协议输出的替身：只收不发"""

    def write(self, text):
        return len(text)

    def flush(self):
        pass


@pytest.fixture
def backend(monkeypatch, tmp_path):
    """一套隔离的后台：替身串口 + 假配置 + 临时历史库 + 临时的数据目录（config/ history/ 都在里面）"""
    root = tmp_path / "root"
    (root / "config").mkdir(parents=True)
    monkeypatch.setattr(sm_module.serial, "Serial", FakeSerial)
    monkeypatch.setattr(api, "store", FakeStore())
    monkeypatch.setattr(history_db, "_DB_DIR", str(root / "save"))
    monkeypatch.setattr(history_db, "DB_PATH", str(root / "save" / "history.db"))
    monkeypatch.setattr(paths, "app_root", lambda: str(root))
    server = rpc.RpcServer(out=Capture())
    methods = api.build_methods(server)
    # 规矩：碰库之前核对库文件确实在临时目录里
    assert os.path.normcase(str(tmp_path)) in os.path.normcase(history_db.DB_PATH)
    yield SimpleNamespace(root=root, file=root / "config" / "ext_commands.json", get=methods["serial.ext_commands"],
                          set=methods["serial.ext_commands_set"], shutdown=server.on_shutdown)
    server.on_shutdown()


def error_of(method, params):
    with pytest.raises(rpc.RpcError) as caught:
        method(params)
    return caught.value


class TestExtCommandsMethods:
    def test_empty_at_first_and_no_file_is_made(self, backend):
        assert backend.get({}) == {"items": []}
        assert not backend.file.exists()

    def test_the_whole_list_is_set_written_and_read_back(self, backend):
        assert backend.set({"items": THREE}) == {"items": THREE}
        assert backend.get({}) == {"items": THREE}
        assert read_json(backend.file) == THREE
        assert os.listdir(backend.root / "config") == ["ext_commands.json"]

    def test_a_reordered_list_stays_that_way(self, backend):
        backend.set({"items": THREE})
        moved = [THREE[2], THREE[0], THREE[1]]
        assert backend.set({"items": moved}) == {"items": moved}
        assert backend.get({}) == {"items": moved}
        # 改一条、删一条也是整个列表换掉
        edited = [{**moved[0], "text": "01 03 03 E8 00 02 44 7C", "note": "改过校验位"}, moved[2]]
        assert backend.set({"items": edited}) == {"items": edited}
        assert backend.get({}) == {"items": edited}

    def test_spaces_around_text_and_note_are_removed_and_the_note_is_optional(self, backend):
        assert backend.set({"items": [{"text": "  AT+VER? ", "hex": False, "note": "  查固件版本  "}, {"text": "01 03", "hex": True}]}) == {
            "items": [item("AT+VER?", False, "查固件版本"), item("01 03")]}

    def test_a_bad_list_is_rejected_as_a_whole_and_nothing_changes(self, backend):
        backend.set({"items": THREE})
        good = item("AT", False)
        too_many = [item(f"指令 {number}") for number in range(MAX_ITEMS + 1)]
        for bad in (
            {}, {"items": "AT"}, {"items": None}, {"items": too_many}, {"items": [good, "AT"]}, {"items": [good, {"hex": True}]},
            {"items": [good, {"text": "   ", "hex": True}]}, {"items": [good, {"text": "AT"}]}, {"items": [good, {"text": "AT", "hex": 1}]},
            {"items": [good, {"text": "AT", "hex": True, "note": 5}]}, {"items": [good, {"text": "AT", "hex": True, "note": "注" * (MAX_NOTE + 1)}]},
            {"items": [good, {"text": "长" * (MAX_TEXT + 1), "hex": True}]},
        ):
            assert error_of(backend.set, bad).code == rpc.INVALID_PARAMS, bad
        assert backend.get({}) == {"items": THREE}
        assert read_json(backend.file) == THREE

    def test_the_limit_is_inclusive(self, backend):
        rows = [item(f"指令 {number}") for number in range(MAX_ITEMS)]
        assert backend.set({"items": rows}) == {"items": rows}

    def test_a_file_left_by_hand_is_cleaned_up_when_read_and_written_in_the_new_format(self, backend):
        with open(backend.file, "w", encoding="utf-8") as handle:
            json.dump([{"id": "a1", "text": "AT+VER?", "hex": False}], handle)
        assert backend.get({}) == {"items": [item("AT+VER?", False)]}
        rows = backend.get({})["items"]
        rows[0]["hex"] = True
        backend.set({"items": rows})
        assert read_json(backend.file) == [item("AT+VER?")]

    def test_when_the_file_can_not_be_written_the_method_fails_and_the_old_list_stays(self, backend):
        backend.set({"items": THREE})
        os.chmod(backend.file, stat.S_IREAD)
        try:
            error = error_of(backend.set, {"items": [item("新的")]})
        finally:
            os.chmod(backend.file, stat.S_IWRITE)
        assert error.code == rpc.INTERNAL_ERROR
        assert "没保存上" in str(error)
        assert backend.get({}) == {"items": THREE}
