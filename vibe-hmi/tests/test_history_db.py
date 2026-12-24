"""
历史数据库测试

验证核心前提：samples 按 device_id 隔离——多设备写入后，
按设备查询互不串扰（历史页"按设备查询"功能依赖此语义）。

运行：
    cd vibe-hmi
    .venv/Scripts/python.exe -m pytest tests/test_history_db.py -v
"""
import pytest

from datetime import datetime

from src import history_db


@pytest.fixture
def tmp_db(monkeypatch, tmp_path):
    """把历史库指到临时目录，不碰真实 save/history.db"""
    monkeypatch.setattr(history_db, "_DB_DIR", str(tmp_path))
    monkeypatch.setattr(history_db, "DB_PATH", str(tmp_path / "history.db"))


class TestDeviceIsolation:
    def test_string_values_stored_as_text(self, tmp_db):
        """字节串参数的读数是文字（HEX）：照原样存、查回来还是文字（2026-12-21 用户定的）"""
        history_db.insert_batch("dev-001", {"meter_id": "43 31 43 34（ASCII：C1C4）", "temperature": 25.5})
        rows = history_db.query("dev-001")
        by_name = {row["param_name"]: row["value"] for row in rows}
        assert by_name["meter_id"] == "43 31 43 34（ASCII：C1C4）"
        assert by_name["temperature"] == 25.5

    def test_query_isolated_by_device(self, tmp_db):
        """两台设备写同名参数，按设备查询只返回各自的记录。"""
        history_db.insert_batch("dev-001", {"temperature": 25.5, "density": 5.2},
                                "2026-10-22 10:00:00.000")
        history_db.insert_batch("dev-002", {"temperature": 31.0},
                                "2026-10-22 10:00:01.000")

        rows_1 = history_db.query(device_id="dev-001")
        rows_2 = history_db.query(device_id="dev-002")

        assert {(r["param_name"], r["value"]) for r in rows_1} == {
            ("temperature", 25.5), ("density", 5.2)}
        assert {(r["param_name"], r["value"]) for r in rows_2} == {
            ("temperature", 31.0)}

    def test_same_param_different_devices_not_mixed(self, tmp_db):
        """时间范围 + 参数过滤叠加设备过滤：不混入另一台设备的同名参数。"""
        for i in range(3):
            history_db.insert_batch("dev-001", {"pressure": round(0.40 + i * 0.01, 2)},
                                    f"2026-10-22 10:00:0{i}.000")
            history_db.insert_batch("dev-002", {"pressure": 0.99},
                                    f"2026-10-22 10:00:0{i}.500")

        rows = history_db.query(
            device_id="dev-001", param_names=["pressure"],
            start_time="2026-10-22 00:00:00.000", end_time="2026-10-22 23:59:59.000")
        # 只有 dev-001 的 3 条，dev-002 的 3 条不得混入
        assert [r["value"] for r in rows] == [0.40, 0.41, 0.42]

    def test_get_devices_lists_devices_with_data(self, tmp_db):
        """get_devices 返回有数据的设备 ID（无数据的不出现）。"""
        history_db.insert_batch("dev-001", {"temperature": 1.0})
        history_db.insert_batch("dev-004", {"temperature": 2.0})
        assert history_db.get_devices() == ["dev-001", "dev-004"]


class TestDeleteDeviceData:
    """按设备删除（全部 / 时间范围），采样与报警同事务删除。"""

    def test_count_device_data_with_unacked(self, tmp_db):
        """预览计数：采样/报警/未确认报警分开统计。"""
        history_db.insert_batch("dev-001", {"temperature": 25.0}, "2026-10-22 10:00:00.000")
        a1 = history_db.insert_alarm("dev-001", "温度高", "warning", "2026-10-22 10:00:01.000")
        history_db.insert_alarm("dev-001", "温度低", "critical", "2026-10-22 10:00:02.000")
        history_db.acknowledge_alarms([a1])

        cnt = history_db.count_device_data("dev-001")
        assert cnt == {"samples": 1, "alarms": 2, "unacked": 1}

    def test_delete_all_only_target_device(self, tmp_db):
        """全部删除：只删目标设备的采样+报警，其他设备不受影响。"""
        history_db.insert_batch("dev-001", {"temperature": 1.0}, "2026-10-22 10:00:00.000")
        history_db.insert_alarm("dev-001", "报警A", "warning", "2026-10-22 10:00:01.000")
        history_db.insert_batch("dev-002", {"temperature": 2.0}, "2026-10-22 10:00:02.000")
        history_db.insert_alarm("dev-002", "报警B", "critical", "2026-10-22 10:00:03.000")

        result = history_db.delete_device_data("dev-001")
        assert result == {"samples": 1, "alarms": 1}
        assert history_db.count_device_data("dev-001") == {"samples": 0, "alarms": 0, "unacked": 0}
        assert history_db.count_device_data("dev-002") == {"samples": 1, "alarms": 1, "unacked": 1}

    def test_delete_by_time_range_keeps_outside(self, tmp_db):
        """按时间范围删除：范围外（早于/晚于）的采样和报警保留。"""
        for ts in ("2026-10-22 09:00:00.000", "2026-10-22 10:00:00.000", "2026-10-22 11:00:00.000"):
            history_db.insert_batch("dev-001", {"temperature": 1.0}, ts)
        history_db.insert_alarm("dev-001", "范围内报警", "warning", "2026-10-22 10:00:00.000")
        history_db.insert_alarm("dev-001", "范围外报警", "warning", "2026-10-22 11:00:00.000")

        result = history_db.delete_device_data(
            "dev-001",
            start_time="2026-10-22 09:30:00",
            end_time="2026-10-22 10:30:00",
        )
        assert result == {"samples": 1, "alarms": 1}
        # 剩 09:00 和 11:00 两条采样、11:00 一条报警
        assert history_db.count_device_data("dev-001") == {"samples": 2, "alarms": 1, "unacked": 1}


class TestRangeData:
    """按时间段清理（所有设备）：系统设置页用。采样与报警同事务删除。"""

    def test_count_and_delete_across_devices(self, tmp_db):
        """时间段内所有设备的采样和报警都算进去、都删掉；范围外（早于/晚于）的保留。"""
        for device_id in ("dev-001", "dev-002"):
            for ts in ("2026-10-22 09:00:00.000", "2026-10-22 10:00:00.000", "2026-10-22 11:00:00.000"):
                history_db.insert_batch(device_id, {"temperature": 1.0}, ts)
        inside = history_db.insert_alarm("dev-001", "范围内报警", "warning", "2026-10-22 10:00:00.000")
        history_db.insert_alarm("dev-002", "范围外报警", "critical", "2026-10-22 11:00:00.000")
        history_db.acknowledge_alarms([inside])
        window = ("2026-10-22 09:30:00", "2026-10-22 10:30:00")

        assert history_db.count_range_data(*window) == {"samples": 2, "alarms": 1, "unacked": 0}
        assert history_db.delete_range_data(*window) == {"samples": 2, "alarms": 1}
        # 两台设备各剩 09:00、11:00 两条采样；报警只剩 11:00 那条（未确认）
        left = [row["timestamp"] for row in history_db.query()]
        assert left == ["2026-10-22 09:00:00.000"] * 2 + ["2026-10-22 11:00:00.000"] * 2
        assert history_db.count_range_data("2026-10-22 00:00:00", "2026-10-22 23:59:59.999") == {
            "samples": 4, "alarms": 1, "unacked": 1}

    def test_needs_both_ends(self, tmp_db):
        """起止时间不全就拒绝：这等于清空整库，不留这样的入口。"""
        history_db.insert_batch("dev-001", {"temperature": 1.0}, "2026-10-22 10:00:00.000")
        for start, end in ((None, None), ("2026-10-22 09:30:00", None), (None, "2026-10-22 10:30:00")):
            with pytest.raises(ValueError):
                history_db.count_range_data(start, end)
            with pytest.raises(ValueError):
                history_db.delete_range_data(start, end)
        assert history_db.get_record_count() == 1


def _clock(times: list[int]) -> list[str]:
    """毫秒 → 时:分:秒.毫秒（本地时间），断言里好读"""
    return [datetime.fromtimestamp(ms / 1000).strftime("%H:%M:%S.%f")[:-3] for ms in times]


class TestCurveSeries:
    """给历史页画曲线的查询（query_series，2026-12-23 加的）：按参数分列、限点数抽样。原来的 history.query
    一条采样一个对象、有多少给多少，长期运行的机器上"近7天"是 2 GB，把上位机撑死过"""

    def test_every_point_when_it_fits_in_the_limit(self, tmp_db):
        """点数没超上限：一个点不少，照选中的顺序；没有数据的参数不出现；别的设备不混进来"""
        for minute in range(3):
            history_db.insert_batch("dev-001", {"temperature": 20 + minute, "pressure": None if minute == 1 else 0.5},
                                    f"2026-11-27 10:0{minute}:00.123")
        history_db.insert_batch("dev-002", {"temperature": 99.0}, "2026-11-27 10:00:00.123")

        result = history_db.query_series("dev-001", ["pressure", "missing", "temperature"])

        clocks = ["10:00:00.123", "10:01:00.123", "10:02:00.123"]
        assert result == {
            "count": 6, "sampled": False, "max_points": history_db.CURVE_MAX_POINTS,
            "series": [
                {"name": "pressure", "times": result["series"][0]["times"], "values": [0.5, None, 0.5]},
                {"name": "temperature", "times": result["series"][1]["times"], "values": [20.0, 21.0, 22.0]},
            ],
        }
        assert [_clock(item["times"]) for item in result["series"]] == [clocks, clocks]

    def test_time_window_and_names_with_data(self, tmp_db):
        """起止时间照常起作用；names_with_data 只给这段时间里有数据的参数，照原来的顺序"""
        for name, stamp in (("temperature", "2026-11-27 09:59:59.000"), ("temperature", "2026-11-27 10:00:00.500"),
                            ("pressure", "2026-11-27 10:30:00.000"), ("humidity", "2026-11-27 10:30:01.000")):
            history_db.insert_sample("dev-001", name, 1.0, stamp)
        window = {"start_time": "2026-11-27 10:00:00", "end_time": "2026-11-27 10:30:00.999"}
        assert history_db.query_series("dev-001", ["humidity", "temperature", "pressure"], **window)["count"] == 2
        assert history_db.names_with_data("dev-001", ["humidity", "temperature", "pressure"], **window) == [
            "temperature", "pressure"]

    def test_strings_stay_out_of_the_curve_but_count(self, tmp_db):
        """字节串参数的读数是文字：不进曲线（一个点都不给，图例里还列着它，和以前一样），但算进条数"""
        history_db.insert_batch("dev-001", {"meter_id": "43 31 43 34", "temperature": 25.5})
        result = history_db.query_series("dev-001", ["meter_id", "temperature"])
        assert result["count"] == 2
        assert [(item["name"], item["times"], item["values"]) for item in result["series"]] == [
            ("meter_id", [], []), ("temperature", result["series"][1]["times"], [25.5])]

    def test_sampling_keeps_ends_peaks_and_breaks(self, tmp_db):
        """点数超过上限时按先后分桶，每桶留首、尾、最小、最大和头尾两个断点：尖峰丢不了、断点留着、次序不乱"""
        values = [10, 10, 10, 90, 10, 10, 10, 10, None, 10, 10, 10, -5]  # 前半有一个尖峰，后半有一个断点和一个低峰
        for index, value in enumerate(values):
            history_db.insert_sample("dev-001", "temperature", value, f"2026-11-27 10:00:{index:02d}.000")

        result = history_db.query_series("dev-001", ["temperature"], max_points=12)

        assert (result["count"], result["sampled"]) == (13, True)
        series = result["series"][0]
        # 13 条分成两桶（7 + 6）：前半留 首、90、尾，后半留 首、断点、尾（-5）
        assert _clock(series["times"]) == ["10:00:00.000", "10:00:03.000", "10:00:06.000",
                                           "10:00:07.000", "10:00:08.000", "10:00:12.000"]
        assert series["values"] == [10, 90, 10, 10, None, -5]

    def test_a_run_of_invalid_values_stays_small(self, tmp_db):
        """一整段都无效（传感器没启动、一直是 NaN）：每一桶只多留两个断点，点数不会超"""
        for index in range(30):
            history_db.insert_sample("dev-001", "microwater", None, f"2026-11-27 10:00:{index:02d}.000")
        result = history_db.query_series("dev-001", ["microwater"], max_points=8)
        assert result["series"][0]["values"] == [None, None]

    def test_millis_are_local_time(self, tmp_db):
        """时刻换成毫秒（本地时间）；旧库里不带毫秒的也算对；认不出的不给点"""
        assert history_db._to_millis("2026-11-27 10:00:00.123") == round(
            datetime(2026, 11, 27, 10, 0, 0).timestamp() * 1000) + 123
        assert history_db._to_millis("2026-11-27 10:00:00") == round(datetime(2026, 11, 27, 10, 0, 0).timestamp() * 1000)
        assert history_db._to_millis("昨天") is None


class TestIterTimeChunks:
    """读库时一块一块地给（导出 CSV、画曲线都用它）：按时刻先后，同一时刻的挨在一起"""

    def test_rows_come_in_time_order(self, tmp_db):
        history_db.insert_batch("dev-001", {"temperature": 20.0, "pressure": 0.5}, "2026-11-27 10:01:00.000")
        history_db.insert_batch("dev-001", {"temperature": 21.0}, "2026-11-27 10:00:00.000")
        history_db.insert_batch("dev-002", {"temperature": 99.0}, "2026-11-27 10:00:30.000")
        history_db.insert_batch("dev-001", {"pressure": 0.6}, "2026-11-27 10:00:30.000")

        def read(names, **options):
            return [row[:3] for chunk in history_db.iter_time_chunks("dev-001", names, **options) for row in chunk]

        assert read(["temperature", "pressure"]) == [
            ("temperature", "2026-11-27 10:00:00.000", 21.0), ("pressure", "2026-11-27 10:00:30.000", 0.6),
            ("temperature", "2026-11-27 10:01:00.000", 20.0), ("pressure", "2026-11-27 10:01:00.000", 0.5)]
        assert read(["pressure"], start_time="2026-11-27 10:00:30") == [
            ("pressure", "2026-11-27 10:00:30.000", 0.6), ("pressure", "2026-11-27 10:01:00.000", 0.5)]

    def test_chunks_pick_up_where_the_last_one_stopped(self, tmp_db, monkeypatch):
        """下一块从上一块最后一条的后面接着取：不重不漏，同一时刻的两条也一样"""
        monkeypatch.setattr(history_db, "READ_CHUNK_ROWS", 3)
        for second in range(5):
            history_db.insert_batch("dev-001", {"temperature": float(second), "pressure": second * 10.0},
                                    f"2026-11-27 10:00:{second:02d}.000")

        chunks = list(history_db.iter_time_chunks("dev-001", ["temperature", "pressure"]))

        assert [len(chunk) for chunk in chunks] == [3, 3, 3, 1]
        assert [(row[0], row[2]) for chunk in chunks for row in chunk] == [
            ("temperature", 0.0), ("pressure", 0.0), ("temperature", 1.0), ("pressure", 10.0), ("temperature", 2.0),
            ("pressure", 20.0), ("temperature", 3.0), ("pressure", 30.0), ("temperature", 4.0), ("pressure", 40.0)]

    def test_the_read_lock_is_let_go_between_chunks(self, tmp_db, monkeypatch):
        """一块读完了读锁就放开：库不是 WAL 模式，一条查询从头读到尾的整段时间里采样都提交不了（database is locked）"""
        monkeypatch.setattr(history_db, "READ_CHUNK_ROWS", 2)
        for second in range(4):
            history_db.insert_batch("dev-001", {"temperature": float(second)}, f"2026-11-27 10:00:{second:02d}.000")
        seen = []
        for at, chunk in enumerate(history_db.iter_time_chunks("dev-001", ["temperature"])):
            seen += [row[2] for row in chunk]
            if at == 0:
                # 读到一半，另一个连接往库里写：提交得了，后面的块里读得到
                history_db.insert_batch("dev-001", {"temperature": 102.0}, "2026-11-27 10:01:00.000")
        assert seen == [0.0, 1.0, 2.0, 3.0, 102.0]
