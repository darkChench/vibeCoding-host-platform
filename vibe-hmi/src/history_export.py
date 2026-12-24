"""
历史数据导出成 CSV（历史数据页的"导出"，方法 history.export）。

写出来的是宽表：一个时刻一行，一个参数一列。表头里用全角空格把列撑宽（Excel 打开就是合适的列宽），时间写成 ="…"，
都沿用旧界面的做法；数字保留 4 位小数，和界面以前在浏览器里 toFixed(4) 的结果一个字不差
（2026-12-23 之前 CSV 是界面拼的）。

边读库边写：长期运行的机器上"近7天"有两千多万条，整个放进内存再拼成一个字符串是撑不住的。
"""
import os

from . import history_db

# 宽表的一格里"这个时刻没有这一列的采样"。库里存 NULL 是另一回事：采到了、值无效，写 NaN
_MISSING = object()


def _pad(text: str, width: int) -> str:
    """表头的一格：后面补全角空格，至少补 4 个"""
    return text + "　" * max(4, width - len(text))


def _cell(value) -> str:
    """一格的写法：值里有逗号、引号、换行的加引号，引号写成两个"""
    text = "" if value is None or value is _MISSING else str(value)
    if any(ch in text for ch in ',"\r\n'):
        return '"' + text.replace('"', '""') + '"'
    return text


def _fixed4(value: float) -> str:
    """保留 4 位小数，照这个数在内存里的精确值舍入；正好一半时远离零——JavaScript 的 toFixed 是这么做的，
    Python 的格式化是凑偶（0.03125 会写成 0.0312）。-0 写成 0.0000；大到 1e21 以上的 JavaScript 写成指数，
    这里跟着写（读数到不了这么大，只是两边一个写法）"""
    if value == 0:
        return "0.0000"
    if abs(value) >= 1e21:
        return str(value)
    scaled = value * 100000
    if scaled.is_integer() and abs(int(scaled)) % 10 == 5:  # 第五位正好是 5、后面没有了
        digits = abs(int(scaled)) // 10 + 1
        text = str(digits).rjust(5, "0")
        return ("-" if value < 0 else "") + text[:-4] + "." + text[-4:]
    return f"{value:.4f}"


def _normalize(timestamp: str) -> str:
    """库里的时刻统一成 YYYY-MM-DD HH:MM:SS.mmm（旧库里有不带毫秒的）"""
    head, _, fraction = timestamp.strip().replace("T", " ", 1).partition(".")
    return f"{head}.{fraction[:3].ljust(3, '0')}"


def _value(value):
    """宽表一格里数值：没采到的留空；NULL 写 NaN；字节串参数的读数是文字，照写；数字 4 位小数。
    文字里要不要加引号由写那一行的时候统一处理"""
    if value is _MISSING:
        return ""
    if value is None:
        return "NaN"
    if isinstance(value, str):
        return value
    return _fixed4(value)


def write_csv(path: str, device_id: str, device_name: str, columns: list[tuple[str, str]],
              start_time=None, end_time=None) -> dict:
    """把一台设备（可限一段时间）的采样写成 CSV 文件。

    columns 是 [(参数名, 表头上的文字)]：导出哪些参数、列的顺序。这段时间里一条数据都没有的参数不出列。
    返回 {"rows": 写了多少条采样, "times": 多少行（时间点）, "params": 多少列}
    """
    labels = dict(columns)
    names = history_db.names_with_data(device_id, list(labels), start_time, end_time)
    rows = 0
    times = 0
    # 先写到旁边的临时文件，写完再换名：中途出错不留半个文件
    temporary = path + ".part"
    try:
        with open(temporary, "w", encoding="utf-8", newline="") as handle:
            header = ["时间" + "　" * 12, _pad("设备", 10 + len(device_name))]
            handle.write("\ufeff" + ",".join(_cell(cell) for cell in header + [_pad(labels[name], 12) for name in names]))
            order = {name: index for index, name in enumerate(names)}
            current = None  # 还没写出去的那一行：[规范化后的时刻, 这一时刻各列的值]
            clock = {}  # 规范化过的时刻：同一时刻的采样有几十条，算一次就够
            for chunk in history_db.iter_time_chunks(device_id, names, start_time, end_time):
                for name, timestamp, value, _ in chunk:
                    rows += 1
                    time = clock.get(timestamp)
                    if time is None:
                        time = clock[timestamp] = _normalize(timestamp)
                    # 一个时刻的采样是挨着来的；相邻两个时刻规范化之后相同（一个带毫秒一个不带）也并成一行
                    if current is None or time != current[0]:
                        if current is not None:
                            _write_row(handle, current, device_name)
                        current = [time, [_MISSING] * len(names)]
                        times += 1
                    current[1][order[name]] = value
            if current is not None:
                _write_row(handle, current, device_name)
        os.replace(temporary, path)
    except BaseException:
        try:
            os.remove(temporary)
        except OSError:
            pass
        raise
    return {"rows": rows, "times": times, "params": len(names)}


def _write_row(handle, row: list, device_name: str):
    cells = [f'="{row[0]}"', device_name, *(_value(value) for value in row[1])]
    handle.write("\r\n" + ",".join(_cell(cell) for cell in cells))
