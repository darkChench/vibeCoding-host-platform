"""
历史数据导出 CSV（src/history_export.py）的测试。

写出来的文件要和界面以前在浏览器里拼的一模一样：fixtures/history_csv_expected.json 里是三段期望的全文——
2026-12-23 把 CSV 挪到后台来写之前，把界面上那两个函数（toCsv、buildCsv）原样抄出来、在下面同一组样例上跑出来的。
样例里带着：值是文字的字节串参数、NULL（NaN）、没带毫秒的旧时刻、引号和逗号、正好一半的数（0.03125）。
另外看列的顺序、没采到的留空、写不进去时不留半个文件。

运行：
    cd vibe-hmi
    .venv/Scripts/python.exe -m pytest tests/test_history_export.py -v
"""
import json
from pathlib import Path

import pytest

from src import history_db, history_export

# (参数名, 时刻, 值)，照写进库里的先后
ROWS = [
    ("temperature", "2026-11-27 10:00:00.000", 20), ("pressure", "2026-11-27 10:00:00.000", 0.5),
    ("meter_id", "2026-11-27 10:00:00.000", '43 31 43 34（ASCII：C1C4）, "一"'),
    ("temperature", "2026-11-27 10:01:00.000", 21.5), ("pressure", "2026-11-27 10:01:00.000", None),
    ("temperature", "2026-11-27 10:02:00", 0.03125), ("pressure", "2026-11-27 10:02:00.000", -0.03125),
    ("temperature", "2026-11-27 10:03:00.000", -0.00001), ("pressure", "2026-11-27 10:03:00.000", 123456.789),
    ("humidity", "2026-11-27 10:03:00.000", 99), ("temperature", "2026-11-27 10:03:00.000", -0),
    ("pressure", "2026-11-27 10:04:00.500", 0.1875),
]
# (参数名, 表头上的文字)
COLUMNS = [("temperature", "温度(℃)"), ("pressure", "压力(MPa)"), ("meter_id", "表计ID"), ("humidity", "湿度(%RH, 相对)")]
# 依次是：全部样例、只有头两条、一条都没有
FULL, TWO_ROWS, EMPTY = json.loads((Path(__file__).parent / "fixtures" / "history_csv_expected.json").read_text("utf-8"))


@pytest.fixture
def tmp_db(monkeypatch, tmp_path):
    """把历史库指到临时目录，不碰真实的 save/history.db"""
    monkeypatch.setattr(history_db, "_DB_DIR", str(tmp_path))
    monkeypatch.setattr(history_db, "DB_PATH", str(tmp_path / "history.db"))


def _seed(rows=ROWS):
    for name, timestamp, value in rows:
        history_db.insert_sample("dev-001", name, value, timestamp)


def _read(path):
    return path.read_bytes().decode("utf-8")


def test_same_text_as_the_browser_built(tmp_db, tmp_path):
    _seed()
    target = tmp_path / "history.csv"

    result = history_export.write_csv(str(target), "dev-001", "设备,一", COLUMNS)

    assert result == {"rows": 12, "times": 5, "params": 4}
    assert _read(target) == FULL
    # 开头带 BOM（Excel 才会按 UTF-8 读中文）、行尾是 CRLF、没有单独的换行、最后没有空行
    assert FULL.startswith("\ufeff") and "\n" not in FULL.replace("\r\n", "") and not FULL.endswith("\r\n")
    # 临时文件换成了正式的
    assert not target.with_name("history.csv.part").exists()


def test_few_rows_and_no_rows(tmp_db, tmp_path):
    target = tmp_path / "history.csv"
    _seed(ROWS[:2])
    assert history_export.write_csv(str(target), "dev-001", "变送器1", COLUMNS) == {"rows": 2, "times": 1, "params": 2}
    assert _read(target) == TWO_ROWS
    # 一条数据都没有：只有表头（"设备"后面照 10 + 名字长度补全角空格）
    history_db.delete_range_data("2000-01-01 00:00:00", "2999-12-31 23:59:59.999")
    assert history_export.write_csv(str(target), "dev-001", "变送器1", COLUMNS) == {"rows": 0, "times": 0, "params": 0}
    assert _read(target) == EMPTY


def test_columns_follow_the_given_order_and_skip_ones_without_data(tmp_db, tmp_path):
    _seed()
    target = tmp_path / "history.csv"
    columns = list(reversed(COLUMNS)) + [("nothing", "没有数据的")]

    result = history_export.write_csv(str(target), "dev-001", "变送器1", columns, "2026-11-27 10:03:00", "2026-11-27 10:59:59")

    # 这段时间里：10:03 有温度两条（样例里同一时刻写了两次）、压力、湿度，10:04 有压力；表计 ID 和"没有数据的"不出列
    assert result == {"rows": 5, "times": 2, "params": 3}
    lines = _read(target).split("\r\n")

    def column(text):  # 表头的一格：后面补全角空格到 12 个字（规矩上面"和浏览器拼的一样"那个测试已经钉死了）
        return text + "\u3000" * max(4, 12 - len(text))

    # 列照给过来的顺序（湿度、压力、温度）
    assert lines[0] == ("\ufeff时间" + "\u3000" * 12 + ",设备" + "\u3000" * 12
                        + ',"' + column("湿度(%RH, 相对)") + '"' + "," + column("压力(MPa)") + "," + column("温度(℃)"))
    assert lines[1] == '"=""2026-11-27 10:03:00.000""",变送器1,99.0000,123456.7890,0.0000'
    assert lines[2] == '"=""2026-11-27 10:04:00.500""",变送器1,,0.1875,'


def test_fixed4_matches_javascript_to_fixed():
    """正好一半时远离零（JavaScript 的规矩；Python 的格式化是凑偶）；-0 写成 0.0000；很大的写成指数"""
    values = (0.03125, -0.03125, 1.5, 0.1875, -0.00001, -0, 2.5e-5, 1e21)
    assert [history_export._fixed4(value) for value in values] == [
        "0.0313", "-0.0313", "1.5000", "0.1875", "-0.0000", "0.0000", "0.0000", "1e+21"]


def test_nothing_is_left_behind_when_the_file_cannot_be_written(tmp_db, tmp_path):
    _seed()
    missing = tmp_path / "没有的目录" / "history.csv"
    with pytest.raises(OSError):
        history_export.write_csv(str(missing), "dev-001", "变送器1", COLUMNS)
    assert not missing.parent.exists()
