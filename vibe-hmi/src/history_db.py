"""
历史数据库

用 SQLite 存储采样数据，支持时间范围查询和点位筛选。
数据库文件：./save/history.db（无需安装，Python 内置 sqlite3）。

表结构：
  samples(id, device_id, param_name, timestamp, value)
  - timestamp: ISO8601 格式 "YYYY-MM-DD HH:MM:SS.mmm"
  - value: float 工程值
"""
import sqlite3
import os
from datetime import datetime, timedelta
from operator import itemgetter
from typing import Optional

from . import paths

# 数据库文件路径(开发模式=项目根/save,打包模式=exe 同级/save)
_DB_DIR = os.path.join(paths.app_root(), "save")
DB_PATH = os.path.join(_DB_DIR, "history.db")


def _get_conn() -> sqlite3.Connection:
    """获取数据库连接（自动建库建表）

    value 列允许 NULL：表示该参数本轮采到了但值为无效（NaN/Inf/解析失败）。
    这样"微水"等恒为 NaN 的参数也能留痕，导出时按空值显示，不会丢失参数列。
    """
    os.makedirs(_DB_DIR, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    # 建表（IF NOT EXISTS）—— value 允许 NULL
    conn.execute("""
        CREATE TABLE IF NOT EXISTS samples (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id TEXT NOT NULL,
            param_name TEXT NOT NULL,
            timestamp TEXT NOT NULL,
            value REAL
        )
    """)
    # 迁移：旧库的 value 列可能是 NOT NULL，需重建表去掉约束
    _migrate_drop_value_notnull(conn)
    # 时间索引（加速时间范围查询）
    conn.execute("""
        CREATE INDEX IF NOT EXISTS idx_samples_timestamp ON samples(timestamp)
    """)
    # 复合索引（加速点位+时间查询）
    conn.execute("""
        CREATE INDEX IF NOT EXISTS idx_samples_param_time
        ON samples(device_id, param_name, timestamp)
    """)

    # ===== 报警记录表（与 samples 同库，统一管理/备份）=====
    # 全新表，旧库打开时 IF NOT EXISTS 自动建出，无需迁移
    conn.execute("""
        CREATE TABLE IF NOT EXISTS alarms (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp TEXT NOT NULL,
            device_id TEXT NOT NULL,
            content TEXT NOT NULL,
            level TEXT NOT NULL,
            acknowledged INTEGER NOT NULL DEFAULT 0,
            ack_user TEXT,
            ack_time TEXT
        )
    """)
    # 时间索引（加速时间范围查询 + 排序）
    conn.execute("""
        CREATE INDEX IF NOT EXISTS idx_alarms_timestamp ON alarms(timestamp)
    """)
    # 确认状态复合索引（加速"未确认"筛选，侧边栏未确认数常查）
    conn.execute("""
        CREATE INDEX IF NOT EXISTS idx_alarms_ack ON alarms(acknowledged, timestamp)
    """)
    conn.commit()
    return conn


def _migrate_drop_value_notnull(conn: sqlite3.Connection):
    """迁移：若旧库 value 列是 NOT NULL，则重建表去掉约束（允许存 NULL）。

    SQLite 不支持 ALTER COLUMN，需走 建新表→复制→重命名 的标准迁移流程。
    通过 PRAGMA 检测列约束，仅在必要时执行，幂等。
    """
    # 检测 value 列是否 NOT NULL
    cols = conn.execute("PRAGMA table_info(samples)").fetchall()
    if not cols:
        return  # 表不存在（CREATE 在外层会建）
    value_col = next((c for c in cols if c["name"] == "value"), None)
    if not value_col or value_col["notnull"] == 0:
        return  # value 已允许 NULL，无需迁移
    # value 是 NOT NULL，需迁移
    conn.executescript("""
        CREATE TABLE samples_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id TEXT NOT NULL,
            param_name TEXT NOT NULL,
            timestamp TEXT NOT NULL,
            value REAL
        );
        INSERT INTO samples_new (id, device_id, param_name, timestamp, value)
        SELECT id, device_id, param_name, timestamp, value FROM samples;
        DROP TABLE samples;
        ALTER TABLE samples_new RENAME TO samples;
    """)


def insert_sample(device_id: str, param_name: str, value: float, ts: Optional[str] = None):
    """写入一条采样数据。

    NaN / Inf / None 值存为 NULL（表示该参数本轮采到了但值无效，留痕用于导出）。
    """
    import math
    if ts is None:
        ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]
    # 无效值转 NULL
    store_value = None
    if isinstance(value, str):
        store_value = value or None     # 字节串参数的读数是文字（HEX），照存（2026-12-21 用户定的）
    elif value is not None:
        try:
            fval = float(value)
            if not (math.isnan(fval) or math.isinf(fval)):
                store_value = fval
        except (ValueError, TypeError):
            pass  # 保持 None
    conn = _get_conn()
    try:
        conn.execute(
            "INSERT INTO samples (device_id, param_name, timestamp, value) VALUES (?, ?, ?, ?)",
            (device_id, param_name, ts, store_value),
        )
        conn.commit()
    finally:
        conn.close()


def insert_batch(device_id: str, data: dict[str, float], ts: Optional[str] = None):
    """批量写入一轮采样数据。

    data: {param_name: value}
    NaN / Inf / None 值存为 NULL（保留参数留痕，导出时不丢失该参数列）。
    """
    import math
    if ts is None:
        ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]
    items = []
    for name, val in data.items():
        store_value = None
        if isinstance(val, str):
            store_value = val or None     # 字节串参数的读数是文字（HEX），照存（2026-12-21 用户定的）
        elif val is not None:
            try:
                fval = float(val)
                if not (math.isnan(fval) or math.isinf(fval)):
                    store_value = fval
            except (ValueError, TypeError):
                pass  # 保持 None
        items.append((device_id, name, ts, store_value))
    if not items:
        return
    conn = _get_conn()
    try:
        conn.executemany(
            "INSERT INTO samples (device_id, param_name, timestamp, value) VALUES (?, ?, ?, ?)",
            items,
        )
        conn.commit()
    finally:
        conn.close()


def query(
    device_id: Optional[str] = None,
    param_names: Optional[list[str]] = None,
    start_time: Optional[str] = None,
    end_time: Optional[str] = None,
) -> list[dict]:
    """查询历史数据。

    返回 [{param_name, timestamp, value}, ...]，按时间排序。
    """
    conn = _get_conn()
    try:
        sql = "SELECT param_name, timestamp, value FROM samples WHERE 1=1"
        params = []
        if device_id:
            sql += " AND device_id = ?"
            params.append(device_id)
        if param_names:
            placeholders = ",".join("?" * len(param_names))
            sql += f" AND param_name IN ({placeholders})"
            params.extend(param_names)
        if start_time:
            sql += " AND timestamp >= ?"
            params.append(start_time)
        if end_time:
            sql += " AND timestamp <= ?"
            params.append(end_time)
        sql += " ORDER BY timestamp ASC"
        rows = conn.execute(sql, params).fetchall()
        return [{"param_name": r["param_name"], "timestamp": r["timestamp"], "value": r["value"]} for r in rows]
    finally:
        conn.close()


# 画历史曲线时每个参数最多给这么多点：曲线卡约 950 像素宽，一个像素 4 个点足够看出形状
CURVE_MAX_POINTS = 4000

# 读历史库时一条查询最多取这么多行。取完一块读锁就放开了：库不是 WAL 模式，一条查询读着的时候别人提交不了，
# 不分块的话查"近7天"（两千多万条）的整段时间里采样都写不进库
READ_CHUNK_ROWS = 50_000


def _samples_where(device_id, param_names, start_time=None, end_time=None) -> tuple[str, list]:
    """查 samples 的条件（不带 WHERE）：这台设备、这几个参数、这段时间"""
    where = "device_id = ?"
    args = [device_id]
    if param_names:
        where += f" AND param_name IN ({','.join('?' * len(param_names))})"
        args += list(param_names)
    if start_time:
        where += " AND timestamp >= ?"
        args.append(start_time)
    if end_time:
        where += " AND timestamp <= ?"
        args.append(end_time)
    return where, args


def _to_millis(timestamp: str) -> Optional[int]:
    """库里的时刻（"YYYY-MM-DD HH:MM:SS.mmm"，本地时间）→ 毫秒；认不出的返回 None。
    手拆而不用 strptime：一次查询要转十几万个（40 多条曲线各 4000 个点）"""
    try:
        date, clock = timestamp.strip().replace("T", " ", 1).split(" ", 1)
        year, month, day = (int(part) for part in date.split("-"))
        parts = clock.split(":")
        base = datetime(year, month, day, int(parts[0]), int(parts[1])).timestamp()
    except (ValueError, IndexError, AttributeError):
        return None
    second = float(parts[2]) if len(parts) > 2 else 0.0
    return int(round((base + second) * 1000))


def _append(times: list, values: list, timestamp: str, value):
    millis = _to_millis(timestamp)
    if millis is not None:
        times.append(millis)
        values.append(value)


_BY_VALUE = itemgetter(1)
_BY_TIME = itemgetter(0)


def _keep(times: list, values: list, bucket: list):
    """一个桶（按先后排好的一小段 (时刻, 值)）里留首、尾、最小、最大和头尾两个断点（值无效的点），按先后放进去。
    值是文字的（字节串参数）不留"""
    valid = [row for row in bucket if row[1] is not None]
    if valid and isinstance(valid[0][1], str):
        return
    chosen = [row for row in (bucket[0], bucket[-1]) if not isinstance(row[1], str)]
    if valid:
        # 整桶取出来再用 C 实现的 min / max 挑，比一行一行地比快
        chosen += [min(valid, key=_BY_VALUE), max(valid, key=_BY_VALUE)]
        if len(valid) != len(bucket):
            gaps = [row for row in bucket if row[1] is None]
            chosen += [gaps[0], gaps[-1]]
    for row in sorted(set(chosen), key=_BY_TIME):
        _append(times, values, row[0], row[1])


def iter_time_chunks(device_id, param_names=None, start_time=None, end_time=None):
    """把一台设备（可限参数、限一段时间）的采样按时刻先后一块一块地给：每块是一张表，行是 (参数名, 时刻, 值, 库里的序号)。

    只过一遍库：走时刻的索引，读出来就是按时刻排好的，不用再排、也不用把各参数归并。每个参数各查一次不行——
    一个参数的采样在文件里隔几十行才有一条，同一批页要读几十遍（2026-12-23 实测 756 万条：41 秒 → 22 秒）。
    分块是为了放开读锁（见 READ_CHUNK_ROWS）；下一块从上一块最后一条的后面接着取，不重不漏。
    """
    names = list(dict.fromkeys(param_names or []))
    where, args = "device_id = ?", [device_id]
    if end_time:
        where += " AND timestamp <= ?"
        args.append(end_time)
    if names:
        where += f" AND param_name IN ({','.join('?' * len(names))})"
        args += names
    conn = _get_conn()
    try:
        cursor = conn.cursor()
        cursor.row_factory = None  # 普通的元组，比 sqlite3.Row 快
        after = ()
        lower = start_time  # 这一块从哪个时刻起取
        while True:
            sql = f"SELECT param_name, timestamp, value, id FROM samples INDEXED BY idx_samples_timestamp WHERE {where}"
            params = list(args)
            if lower:
                sql += " AND timestamp >= ?"
                params.append(lower)
            if after:
                # 时间下限跟着上一块走、再比 (时刻, 序号)：只写这一条的话 SQLite 从整段的开始往后扫、不直接跳过来，
                # 块数越多越慢（2026-12-23 实测 37 块慢一半、152 块慢两倍）；只把时间下限挪过来又会漏掉同一时刻的后几条
                sql += " AND (timestamp, id) > (?, ?)"
                params += after
            cursor.execute(sql + " ORDER BY timestamp, id LIMIT ?", [*params, READ_CHUNK_ROWS])
            chunk = cursor.fetchall()
            if not chunk:
                return
            yield chunk
            after = (chunk[-1][1], chunk[-1][3])
            lower = after[0]
    finally:
        # 用的人中途不要了（出错、任务被丢掉）也会走到这里：连接不能一直开着
        conn.close()


def query_series(device_id, param_names, start_time=None, end_time=None,
                 max_points=CURVE_MAX_POINTS) -> dict:
    """给历史页画曲线用（方法 history.query）：每个参数两条并列的数组 times（毫秒）和 values，点数不超过 max_points。

    返回 {"count": 这段时间里符合条件的采样条数（抽样之前的）, "sampled": 有没有抽样, "max_points": max_points,
    "series": [{"name", "times", "values"}]}。series 照 param_names 的顺序，一条数据都没有的参数不出现；
    值是文字的（字节串参数）不进曲线，只算进 count；NULL（采到了但值无效）照给，曲线在这一下断开。

    点数超过上限时按先后分桶，每桶留首、尾、最小、最大和头尾两个断点（值无效的点，曲线在那里断开）：
    尖峰丢不了，断点不会错位，一整段都无效的也只多留两个点。
    2026-12-23 之前是一条采样一个对象、有多少给多少：长期运行的机器上查"近7天"是两千多万条、2 GB，把上位机撑死过。
    """
    names = list(dict.fromkeys(param_names))  # 选重的参数只算一次
    conn = _get_conn()
    try:
        cursor = conn.cursor()
        counts = {}
        for name in names:
            where, args = _samples_where(device_id, [name], start_time, end_time)
            counts[name] = cursor.execute(f"SELECT COUNT(*) FROM samples WHERE {where}", args).fetchone()[0]
    finally:
        conn.close()
    curves = {}
    for name in names:
        if counts[name]:
            # 每一桶几条；0 = 点数没超、不用抽样。桶数最多 max_points // 6，每桶最多留 6 个点
            size = 0 if counts[name] <= max_points else -(-counts[name] // max(1, max_points // 6))
            curves[name] = {"size": size, "pending": [], "times": [], "values": []}
    for chunk in iter_time_chunks(device_id, names, start_time, end_time):
        for name, timestamp, value, _ in chunk:
            state = curves.get(name)
            if state is None or isinstance(value, str):
                continue
            if state["size"]:
                pending = state["pending"]
                pending.append((timestamp, value))
                if len(pending) == state["size"]:
                    _keep(state["times"], state["values"], pending)
                    pending.clear()
            else:
                _append(state["times"], state["values"], timestamp, value)
    for state in curves.values():
        if state["pending"]:
            _keep(state["times"], state["values"], state["pending"])
    return {"count": sum(counts.values()), "sampled": any(state["size"] for state in curves.values()),
            "max_points": max_points,
            "series": [{"name": name, "times": state["times"], "values": state["values"]}
                       for name, state in curves.items()]}


def names_with_data(device_id, param_names, start_time=None, end_time=None) -> list[str]:
    """这些参数里在这段时间有采样的，照原来的顺序（导出 CSV 时决定哪几列出列）"""
    where, args = _samples_where(device_id, param_names, start_time, end_time)
    conn = _get_conn()
    try:
        found = {row[0] for row in conn.execute(
            f"SELECT DISTINCT param_name FROM samples WHERE {where}", args)}
    finally:
        conn.close()
    return [name for name in param_names if name in found]


def get_param_names(device_id: Optional[str] = None) -> list[str]:
    """获取有数据记录的参数名列表"""
    conn = _get_conn()
    try:
        if device_id:
            rows = conn.execute(
                "SELECT DISTINCT param_name FROM samples WHERE device_id = ? ORDER BY param_name",
                (device_id,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT DISTINCT param_name FROM samples ORDER BY param_name"
            ).fetchall()
        return [r["param_name"] for r in rows]
    finally:
        conn.close()


def stats(
    device_id: Optional[str] = None,
    param_name: Optional[str] = None,
) -> dict:
    """查询历史数据的统计信息：总条数、最早/最晚时间戳。

    用于 AI 助手回答"有多少条数据、时间跨度"等问题。
    value 为 NULL 的记录（采到但无效）也计入条数。

    返回 {count, earliest, latest}，无数据时 count=0、时间为 None。
    """
    conn = _get_conn()
    try:
        sql = "SELECT COUNT(*) AS cnt, MIN(timestamp) AS t_min, MAX(timestamp) AS t_max FROM samples WHERE 1=1"
        params: list = []
        if device_id:
            sql += " AND device_id = ?"
            params.append(device_id)
        if param_name:
            sql += " AND param_name = ?"
            params.append(param_name)
        row = conn.execute(sql, params).fetchone()
        if not row:
            return {"count": 0, "earliest": None, "latest": None}
        return {
            "count": row["cnt"] or 0,
            "earliest": row["t_min"],
            "latest": row["t_max"],
        }
    finally:
        conn.close()


def get_devices() -> list[str]:
    """获取有数据记录的设备 ID 列表"""
    conn = _get_conn()
    try:
        rows = conn.execute(
            "SELECT DISTINCT device_id FROM samples ORDER BY device_id"
        ).fetchall()
        return [r["device_id"] for r in rows]
    finally:
        conn.close()


def get_record_count() -> int:
    """获取总记录数"""
    conn = _get_conn()
    try:
        return conn.execute("SELECT COUNT(*) FROM samples").fetchone()[0]
    finally:
        conn.close()


def summary() -> dict:
    """库的概况：采样、报警各多少条（其中未确认的报警几条），最早和最晚的记录是什么时候。库里没有记录时是 None"""
    conn = _get_conn()
    try:
        samples, oldest, newest = conn.execute(
            "SELECT COUNT(*), MIN(timestamp), MAX(timestamp) FROM samples").fetchone()
        alarms, unacked, alarm_oldest, alarm_newest = conn.execute(
            "SELECT COUNT(*), SUM(acknowledged = 0), MIN(timestamp), MAX(timestamp) FROM alarms").fetchone()
    finally:
        conn.close()
    return {
        "samples": samples,
        "alarms": alarms,
        "unacked": unacked or 0,
        "oldest": min(filter(None, (oldest, alarm_oldest)), default=None),
        "newest": max(filter(None, (newest, alarm_newest)), default=None),
    }


def _cutoff(retention_days: int) -> Optional[str]:
    """保留天数的截止线：早于它的是过期数据。保留天数不大于 0 表示永久保留，返回 None"""
    if retention_days <= 0:
        return None
    return (datetime.now() - timedelta(days=retention_days)).strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]


def expired_counts(retention_days: int) -> dict:
    """按保留天数算，已经过期的采样、报警各有多少条（清理之前先看一眼）"""
    cutoff = _cutoff(retention_days)
    if cutoff is None:
        return {"samples": 0, "alarms": 0}
    conn = _get_conn()
    try:
        samples = conn.execute("SELECT COUNT(*) FROM samples WHERE timestamp < ?", (cutoff,)).fetchone()[0]
        alarms = conn.execute("SELECT COUNT(*) FROM alarms WHERE timestamp < ?", (cutoff,)).fetchone()[0]
    finally:
        conn.close()
    return {"samples": samples, "alarms": alarms}


def clear_all():
    """清空所有历史数据"""
    conn = _get_conn()
    try:
        conn.execute("DELETE FROM samples")
        conn.execute("VACUUM")  # 压缩数据库文件
        conn.commit()
    finally:
        conn.close()


def purge_expired(retention_days: int) -> int:
    """删除超过保留天数的过期数据，返回删除条数。

    按当前时间往前推 retention_days 天作为截止线，早于此时间的记录删除。
    retention_days <= 0 表示永久保留，直接返回 0 不做任何操作。
    删除后执行 VACUUM 压缩数据库文件，释放磁盘空间。

    用于应用启动时和定期清理，控制数据库无限增长。
    """
    cutoff = _cutoff(retention_days)
    if cutoff is None:
        return 0
    conn = _get_conn()
    try:
        cur = conn.execute("DELETE FROM samples WHERE timestamp < ?", (cutoff,))
        deleted = cur.rowcount
        conn.commit()
        # 有删除才 VACUUM（VACUUM 会重写整个数据库文件，较耗时，避免无意义执行）
        if deleted > 0:
            conn.execute("VACUUM")
        conn.commit()
        return deleted
    finally:
        conn.close()


# ============================================================
# 报警记录 CRUD（alarms 表）
# 模式与 samples 一致：_get_conn() + try/commit/finally close + ? 参数化
# ============================================================

def _device_time_where(device_id: str, start_time: Optional[str], end_time: Optional[str]) -> tuple[str, list]:
    """构造按设备 + 时间范围（闭区间）的 WHERE 片段，供删除/计数共用。"""
    where = " WHERE device_id = ?"
    params: list = [device_id]
    if start_time:
        where += " AND timestamp >= ?"
        params.append(start_time)
    if end_time:
        where += " AND timestamp <= ?"
        params.append(end_time)
    return where, params


def count_device_data(
    device_id: str,
    start_time: Optional[str] = None,
    end_time: Optional[str] = None,
) -> dict:
    """预览：统计某设备将被删除的采样/报警条数（含未确认报警数）。

    时间条件与 delete_device_data 完全一致，供删除前预览确认。
    返回 {"samples": n, "alarms": m, "unacked": k}。
    """
    where, params = _device_time_where(device_id, start_time, end_time)
    return _count_where(where, params)


def delete_device_data(
    device_id: str,
    start_time: Optional[str] = None,
    end_time: Optional[str] = None,
) -> dict:
    """删除某设备的历史数据（采样 + 报警，同一事务），返回各自删除条数。

    不传时间范围 = 删除该设备全部历史。与 clear_all 的区别：只影响指定设备。
    """
    where, params = _device_time_where(device_id, start_time, end_time)
    return _delete_where(where, params)


def _count_where(where: str, params: list) -> dict:
    """按 WHERE 片段数采样、报警各多少条，其中未确认的报警几条"""
    conn = _get_conn()
    try:
        samples = conn.execute("SELECT COUNT(*) FROM samples" + where, params).fetchone()[0]
        alarms = conn.execute("SELECT COUNT(*) FROM alarms" + where, params).fetchone()[0]
        unacked = conn.execute(
            "SELECT COUNT(*) FROM alarms" + where + " AND acknowledged = 0", params,
        ).fetchone()[0]
        return {"samples": samples, "alarms": alarms, "unacked": unacked}
    finally:
        conn.close()


def _delete_where(where: str, params: list) -> dict:
    """按 WHERE 片段删采样和报警（同一个事务），返回各自删除条数"""
    conn = _get_conn()
    try:
        cur_samples = conn.execute("DELETE FROM samples" + where, params)
        cur_alarms = conn.execute("DELETE FROM alarms" + where, params)
        conn.commit()
        return {"samples": cur_samples.rowcount, "alarms": cur_alarms.rowcount}
    finally:
        conn.close()


def _time_where(start_time: str, end_time: str) -> tuple[str, list]:
    """构造按时间范围（闭区间、所有设备）的 WHERE 片段。起止时间都必须给：
    "不选设备又不选时间段"等于清空整库，不留这样的入口"""
    if not (start_time and end_time):
        raise ValueError("按时间段清理必须给出起止时间")
    return " WHERE timestamp >= ? AND timestamp <= ?", [start_time, end_time]


def count_range_data(start_time: str, end_time: str) -> dict:
    """预览：统计一段时间内所有设备将被删除的采样/报警条数（含未确认报警数）。系统设置页"按时间段清理"用"""
    return _count_where(*_time_where(start_time, end_time))


def delete_range_data(start_time: str, end_time: str) -> dict:
    """删除一段时间内所有设备的历史数据（采样 + 报警，同一事务），返回各自删除条数。不可恢复"""
    return _delete_where(*_time_where(start_time, end_time))


def insert_alarm(device_id: str, content: str, level: str, ts: Optional[str] = None) -> int:
    """插入一条报警，返回新 id（cursor.lastrowid）。

    ts 缺省用当前时间（毫秒精度，对齐 samples 时间格式）。
    acknowledged 默认 0（未确认）。
    """
    if ts is None:
        ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]
    conn = _get_conn()
    try:
        cur = conn.execute(
            "INSERT INTO alarms (timestamp, device_id, content, level, acknowledged) VALUES (?, ?, ?, ?, 0)",
            (ts, device_id, content, level),
        )
        conn.commit()
        return cur.lastrowid
    finally:
        conn.close()


def query_alarms(
    device_id: Optional[str] = None,
    level: Optional[str] = None,
    unacknowledged: Optional[bool] = None,
    start_time: Optional[str] = None,
    end_time: Optional[str] = None,
    limit: Optional[int] = None,
) -> list[dict]:
    """查询报警记录，按时间倒序（最新在前）。

    所有参数可选，组合过滤。返回 [{id, timestamp, device_id, content, level,
    acknowledged(bool), ack_user, ack_time}, ...]。
    """
    conn = _get_conn()
    try:
        sql = "SELECT id, timestamp, device_id, content, level, acknowledged, ack_user, ack_time FROM alarms WHERE 1=1"
        params: list = []
        if device_id:
            sql += " AND device_id = ?"
            params.append(device_id)
        if level:
            sql += " AND level = ?"
            params.append(level)
        if unacknowledged is True:
            sql += " AND acknowledged = 0"
        if start_time:
            sql += " AND timestamp >= ?"
            params.append(start_time)
        if end_time:
            sql += " AND timestamp <= ?"
            params.append(end_time)
        sql += " ORDER BY timestamp DESC"  # 最新在前（报警页默认看最新的）
        if limit:
            sql += " LIMIT ?"
            params.append(limit)
        rows = conn.execute(sql, params).fetchall()
        return [{
            "id": r["id"],
            "time": r["timestamp"],        # 对齐 store.alarms 的字段名（UI 用 time）
            "device_id": r["device_id"],
            "content": r["content"],
            "level": r["level"],
            "acknowledged": bool(r["acknowledged"]),
            "ack_user": r["ack_user"] or "",
            "ack_time": r["ack_time"] or "",
            # 兼容字段：UI 的 COLS 用 "terminal"，历史报警曾用此名
            "terminal": r["device_id"],
        } for r in rows]
    finally:
        conn.close()


def acknowledge_alarms(alarm_ids: list[int], user: str = "工程师") -> int:
    """确认多条报警（UPDATE，本文件首个更新语句）。

    只更新未确认的（acknowledged=0），保证幂等。
    ack_time 用毫秒精度完整时间（对齐 samples，含日期，比旧版"H:M:S"更完整）。
    返回实际更新条数。
    """
    if not alarm_ids:
        return 0
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]
    placeholders = ",".join("?" * len(alarm_ids))
    conn = _get_conn()
    try:
        cur = conn.execute(
            f"""UPDATE alarms
                SET acknowledged = 1, ack_user = ?, ack_time = ?
                WHERE id IN ({placeholders}) AND acknowledged = 0""",
            [user, now, *alarm_ids],
        )
        conn.commit()
        return cur.rowcount
    finally:
        conn.close()


def get_unack_count(device_id: Optional[str] = None) -> int:
    """未确认报警数（侧边栏/状态栏常查）。"""
    conn = _get_conn()
    try:
        if device_id:
            row = conn.execute(
                "SELECT COUNT(*) FROM alarms WHERE acknowledged = 0 AND device_id = ?",
                (device_id,),
            ).fetchone()
        else:
            row = conn.execute(
                "SELECT COUNT(*) FROM alarms WHERE acknowledged = 0"
            ).fetchone()
        return row[0] if row else 0
    finally:
        conn.close()


def delete_alarm(alarm_id: int) -> bool:
    """删除单条报警，返回是否删除成功。"""
    conn = _get_conn()
    try:
        cur = conn.execute("DELETE FROM alarms WHERE id = ?", (alarm_id,))
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()


def clear_all_alarms() -> int:
    """清空所有报警，返回删除条数。"""
    conn = _get_conn()
    try:
        cur = conn.execute("DELETE FROM alarms")
        deleted = cur.rowcount
        conn.commit()
        if deleted > 0:
            conn.execute("VACUUM")
        conn.commit()
        return deleted
    finally:
        conn.close()


def purge_expired_alarms(retention_days: int) -> int:
    """删除超过保留天数的过期报警，返回删除条数（与 samples 保留策略一致）。"""
    cutoff = _cutoff(retention_days)
    if cutoff is None:
        return 0
    conn = _get_conn()
    try:
        cur = conn.execute("DELETE FROM alarms WHERE timestamp < ?", (cutoff,))
        deleted = cur.rowcount
        conn.commit()
        if deleted > 0:
            conn.execute("VACUUM")
        conn.commit()
        return deleted
    finally:
        conn.close()
