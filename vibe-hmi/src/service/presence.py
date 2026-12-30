"""每台设备最后一次有效通讯是什么时候、按离线判定策略算它在不在在线（2026-12-29 用户定的）。

离线判定策略（状态策略页：启用开关、阈值、单位、作用范围）原来只存下来、显示在页面上，后台从来没按它判过——
设备总览的"在线设备"是"串口连着就算全部在线"，数字就是设备总数（用户 12-29 发现只有一台设备却显示 2）。
这里记每台设备最后一次有效通讯的时刻（采样的一轮、读 / 写寄存器、读 / 写参数、国网页读写，只要设备回了有效的数据），
按策略判在不在线。只记在内存里：后台重启之后从没通讯过的算离线，通讯一次就恢复（策略页写的"收到有效响应后恢复在线"）。

规矩：
- 串口没连：全部离线
- 策略关着（"启用离线判定"是 false）：串口连着就算在线，不按时间判（和原来的算法一样；策略页写的"关掉后设备不再因为没通讯而变成离线"）
- 策略开着：作用范围里的设备按"最后一次通讯距今超过阈值"判离线，从没通讯过的也算离线；
  范围外的设备不判，串口连着就算在线。作用范围"自定义设备"还没有设备清单，先按"全部设备"算
"""

import threading
import time

UNIT_SECONDS = {"秒": 1, "分钟": 60}


def threshold_ms(policy: dict) -> int:
    """策略里的阈值换成毫秒（timeout × 单位）；单位不认识的按秒算"""
    try:
        timeout = max(0, int(policy.get("timeout") or 0))
    except (TypeError, ValueError):
        timeout = 0
    return timeout * UNIT_SECONDS.get(str(policy.get("unit")), 1) * 1000


def in_scope(policy: dict, device_id: str, sampled_id: str | None) -> bool:
    """这台设备归不归离线判定管（策略的作用范围）："全部设备"全管；"仅采样设备"只管正在采样的那一台；
    "自定义设备"还没有设备清单，先按全部设备算"""
    if policy.get("scope") == "仅采样设备":
        return bool(device_id) and device_id == sampled_id
    return True


def now_ms() -> int:
    return int(time.time() * 1000)


class Presence:
    """每台设备最后一次有效通讯的毫秒时刻。线程安全（采样线程、工作线程、串口线程都会来记）"""

    def __init__(self):
        self._lock = threading.Lock()
        self._last_seen: dict[str, int] = {}

    def seen(self, device_id: str, at: int | None = None) -> None:
        """这台设备刚回了一次有效的数据"""
        if not device_id:
            return
        with self._lock:
            self._last_seen[device_id] = now_ms() if at is None else int(at)

    def forget(self, device_id: str) -> None:
        """设备删了，它的记录一起删"""
        with self._lock:
            self._last_seen.pop(device_id, None)

    def last_seen(self, device_id: str) -> int | None:
        with self._lock:
            return self._last_seen.get(device_id)

    def state(self, device_id: str, *, connected: bool, policy: dict, sampled_id: str | None = None,
              at: int | None = None) -> dict:
        """这台设备现在在不在线：{"online", "last_seen"（毫秒，从没通讯过是 None）, "judged"（归不归策略管）}"""
        seen = self.last_seen(device_id)
        judged = bool(policy.get("enable", True)) and in_scope(policy, device_id, sampled_id)
        within = seen is not None and (now_ms() if at is None else at) - seen <= threshold_ms(policy)
        return {"online": bool(connected) and (within if judged else True), "last_seen": seen, "judged": judged}
