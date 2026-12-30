"""在线 / 离线的判定（src/service/presence.py；2026-12-29 用户定的：按每台设备最后一次有效通讯的时间判）。

规矩：串口没连全部离线；策略关着串口连着就算在线；策略开着，作用范围里的设备从没通讯过、或者最后一次通讯距今超过阈值算离线；
范围外的不判。后台怎么记、怎么推见 test_service_regmgr.py 的 TestPresence。
"""
from src.service import presence

POLICY = {"enable": True, "timeout": 10, "unit": "分钟", "scope": "全部设备"}
MINUTE = 60_000


def test_threshold_follows_the_unit():
    assert presence.threshold_ms(POLICY) == 10 * MINUTE
    assert presence.threshold_ms({**POLICY, "unit": "秒", "timeout": 3}) == 3000
    assert presence.threshold_ms({**POLICY, "unit": "不认识的"}) == 10_000  # 不认识的单位按秒算
    assert presence.threshold_ms({}) == 0
    assert presence.threshold_ms({**POLICY, "timeout": "十"}) == 0


def test_scope_decides_who_is_judged():
    assert presence.in_scope(POLICY, "dev-1", None)
    assert presence.in_scope({**POLICY, "scope": "自定义设备"}, "dev-1", None)  # 还没有设备清单：先按全部设备
    only_sampled = {**POLICY, "scope": "仅采样设备"}
    assert presence.in_scope(only_sampled, "dev-1", "dev-1")
    assert not presence.in_scope(only_sampled, "dev-2", "dev-1")
    assert not presence.in_scope(only_sampled, "dev-1", None)  # 没在采样：谁都不判


class TestState:
    def test_not_connected_is_offline_even_if_it_just_answered(self):
        log = presence.Presence()
        log.seen("dev-1", at=1_000)
        state = log.state("dev-1", connected=False, policy=POLICY, at=1_000)
        assert state == {"online": False, "last_seen": 1_000, "judged": True}

    def test_policy_off_counts_every_online_once_connected(self):
        log = presence.Presence()
        assert log.state("dev-1", connected=True, policy={**POLICY, "enable": False}, at=0) == {
            "online": True, "last_seen": None, "judged": False}

    def test_never_seen_is_offline(self):
        assert presence.Presence().state("dev-1", connected=True, policy=POLICY, at=10 ** 12) == {
            "online": False, "last_seen": None, "judged": True}

    def test_online_within_the_threshold_and_offline_after_it(self):
        log = presence.Presence()
        log.seen("dev-1", at=1_000)
        assert log.state("dev-1", connected=True, policy=POLICY, at=1_000 + 10 * MINUTE)["online"] is True
        assert log.state("dev-1", connected=True, policy=POLICY, at=1_000 + 10 * MINUTE + 1)["online"] is False

    def test_out_of_scope_devices_are_not_judged(self):
        only_sampled = {**POLICY, "scope": "仅采样设备"}
        assert presence.Presence().state("dev-2", connected=True, policy=only_sampled, sampled_id="dev-1", at=0) == {
            "online": True, "last_seen": None, "judged": False}
        assert presence.Presence().state("dev-1", connected=True, policy=only_sampled, sampled_id="dev-1", at=0)["online"] is False

    def test_forgetting_a_device_drops_its_record(self):
        log = presence.Presence()
        log.seen("dev-1", at=5)
        assert log.last_seen("dev-1") == 5 and log.last_seen("dev-2") is None
        log.forget("dev-1")
        assert log.last_seen("dev-1") is None
        log.seen("")  # 没有设备 id 的通讯（不会发生，防御一下）：什么都不记
        assert log.last_seen("") is None
