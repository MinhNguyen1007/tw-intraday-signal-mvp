"""Tests for the summary of the day: app/summary.py, and GET /alerts?summary=true.

avg:    the averages, against hand calculations. They are taken before anything is rounded.
count:  what is counted, and which trades made money, lost money or did neither.
future: only trades that are sold by the session time count. Nothing later is given away.
old:    who does not ask for the summary gets exactly what there was before it existed.
live:   the messages of /ws/alerts?summary=true, and a page that is loaded in the middle.
again:  a restart of the server.
"""

import json

import pytest

from app.summary import summarize
from test_api import SEVEN_ALERTS
from test_live import Browser, FakeLLM, wrong_answer

# pytest finds these fixtures by their names in this file.
from test_api import config_file, data_dir, db_file, log_file, running, server  # noqa: F401

NO_COSTS = {
    "commission_rate": 0.001425,
    "commission_discount": 0,
    "sell_tax_rate": 0,
    "slippage_bps": 0,
}
COSTS = {
    "commission_rate": 0.001425,
    "commission_discount": 0.6,
    "sell_tax_rate": 0.003,
    "slippage_bps": 5,
}
OTHER_PARAMS = {
    "notional_threshold_twd": 1000000,
    "split_window_sec": 10,
    "split_min_prints": 3,
    "split_total_twd": 1500000,
    "alert_cooldown_sec": 30,
    "hold_minutes": 15,
    "price_limit_pct": 0.1,
}


def alert(status, ask=None, bid=None, side="BUY_AGGRESSIVE", shares=1000, params=COSTS):
    """What the summary may look at. The two returns are wrong on purpose: they are rounded, so
    an average must not be made of them."""
    return {
        "side": side,
        "signal": {"volume_shares": shares},
        "simulation": {
            "status": status,
            "entry_price": ask,
            "exit_price": bid,
            "gross_return_pct": 99 if status == "CLOSED" else None,
            "net_return_pct": 99 if status == "CLOSED" else None,
        },
        "params": OTHER_PARAMS | params,
    }


def sold(ask, bid, **changes):
    return alert("CLOSED", ask, bid, **changes)


def averages(summary):
    names = ("average_gross_pct", "average_net_pct", "average_cost_pct")
    return tuple(summary[name] for name in names)


def results(summary):
    return tuple(summary[name] for name in ("trades", "gains", "losses", "even"))


def get(server):
    response = server.client.get("/alerts?summary=true")
    assert response.status_code == 200, response.text
    return response.json()


# --- The averages ---------------------------------------------------------


def test_avg1_the_sample_day(server):
    server.start()
    server.finish()
    # paid = ask * 1.0005 * 1.000855, got = bid * 0.9995 * 0.996145 (see group M)
    #                gross = bid / ask - 1    net = got / paid - 1
    #   1060  -> 1050        -0.943396              -1.508095
    #   186.5 -> 185         -0.804290              -1.369782
    #   189.5 -> 188.5       -0.527704              -1.094773
    #   1080  -> 1075        -0.462963              -1.030401
    #   1085  -> 1080        -0.460829              -1.028280
    #   sum                  -3.199183              -6.031331
    #   divided by 5         -0.639837              -1.206266
    # costs: -1.206266 - -0.639837 = -0.566430. With the rounded averages it would be
    # -1.2063 - -0.6398 = -0.5665, which is wrong in the last digit.
    assert get(server)["summary"] == {
        "alerts": 7,
        "buy_alerts": 5,
        "sell_alerts": 2,
        "unknown_alerts": 0,
        "trades": 5,
        "gains": 0,
        "losses": 5,
        "even": 0,
        "average_gross_pct": -0.6398,
        "average_net_pct": -1.2063,
        "average_cost_pct": -0.5664,
        "reports": 7,
        "verified_reports": 0,
        "reports_without_llm": 7,  # no LLM is set up, so every report is the template
    }


def test_avg2_nothing_is_rounded_before_the_end():
    # Without costs: 601 / 600 - 1 = 0.166667% twice, and 901 / 900 - 1 = 0.111111%.
    # (0.166667 + 0.166667 + 0.111111) / 3 = 0.148148 -> 0.1481
    # Rounded first: (0.1667 + 0.1667 + 0.1111) / 3 = 0.148167 -> 0.1482
    trades = [sold(600, 601, params=NO_COSTS)] * 2 + [sold(900, 901, params=NO_COSTS)]
    assert averages(summarize(trades, [])) == (0.1481, 0.1481, 0)


def test_avg3_every_trade_counts_the_same_whatever_its_size():
    # +2% with 1,000 shares and -1% with 100,000: (2 - 1) / 2 = 0.5.
    # By size it would be (2 * 1,000 - 1 * 100,000) / 101,000 = -0.97.
    trades = [
        sold(1000, 1020, shares=1000, params=NO_COSTS),
        sold(1000, 990, shares=100000, params=NO_COSTS),
    ]
    assert averages(summarize(trades, [])) == (0.5, 0.5, 0)


def test_avg4_without_a_sold_trade_there_is_no_average():
    """Zero would be a claim: that the trades broke even."""
    for alerts in ([], [alert("OPEN", 1060), alert("PENDING_ENTRY"), alert("NO_ENTRY")]):
        assert averages(summarize(alerts, [])) == (None, None, None)
        assert results(summarize(alerts, [])) == (0, 0, 0, 0)


# --- What is counted ------------------------------------------------------


def test_count1_gains_losses_and_neither():
    trades = [
        sold(1000, 1020, params=NO_COSTS),  # +2%
        sold(1000, 1010, params=NO_COSTS),  # +1%
        sold(1000, 990, params=NO_COSTS),  # -1%
        sold(1000, 1000, params=NO_COSTS),  # 0%
    ]
    assert results(summarize(trades, [])) == (4, 2, 1, 1)


def test_count2_a_higher_price_is_no_gain_if_the_costs_are_higher():
    # gross: 1005 / 1000 - 1 = +0.5%
    # paid 1000 * 1.0005 * 1.000855 = 1001.355428, got 1005 * 0.9995 * 0.996145 = 1000.625161
    # net: 1000.625161 / 1001.355428 - 1 = -0.0729%
    summary = summarize([sold(1000, 1005)], [])
    assert results(summary) == (1, 0, 1, 0)
    assert summary["average_gross_pct"] == 0.5
    assert summary["average_net_pct"] == -0.0729
    assert summary["average_cost_pct"] == -0.5729


def test_count3_a_result_that_is_shown_as_zero_is_neither():
    # 1,000,000 -> 1,000,000.3 is +0.00003%. The page shows 0.0000%, so "made money" next to it
    # would look like a mistake.
    assert results(summarize([sold(1000000, 1000000.3, params=NO_COSTS)], [])) == (1, 0, 0, 1)


def test_count4_every_alert_has_its_side_even_if_nobody_knows_it():
    alerts = [
        alert("OPEN", 1060),
        alert("NOT_SIMULATED", side="SELL_AGGRESSIVE"),
        alert("NOT_SIMULATED", side="UNKNOWN"),
        alert("NOT_SIMULATED", side="UNKNOWN"),
    ]
    summary = summarize(alerts, [])
    names = ("alerts", "buy_alerts", "sell_alerts", "unknown_alerts")
    assert [summary[name] for name in names] == [4, 1, 1, 2]


def test_count5_reports_that_passed_the_check(running):
    reports = [{"verification_status": status} for status in ("VERIFIED", "FALLBACK", "VERIFIED")]
    summary = summarize([], reports)
    assert (summary["verified_reports"], summary["reports"]) == (2, 3)

    with running(llm=FakeLLM().llm) as server:
        server.start()
        server.finish()
        summary = get(server)["summary"]
        assert (summary["verified_reports"], summary["reports"]) == (7, 7)


def test_count6_templates_because_no_llm_is_set_up():
    """Any other reason is a real failure, and must not look like a missing setting."""
    reasons = ("NO_PROVIDER", "NO_API_KEY", "VERIFICATION_FAILED", "LLM_TIMEOUT", "LLM_ERROR")
    reports = [{"verification_status": "FALLBACK", "fallback_reason": why} for why in reasons]
    reports.append({"verification_status": "VERIFIED", "fallback_reason": None})
    summary = summarize([], reports)
    assert (summary["reports"], summary["verified_reports"]) == (6, 1)
    assert summary["reports_without_llm"] == 1


def test_count7_an_llm_whose_reports_all_fail_the_check_is_set_up(running):
    with running(llm=FakeLLM(answer=wrong_answer).llm) as server:
        server.start()
        server.finish()
        summary = get(server)["summary"]
    assert (summary["reports"], summary["verified_reports"]) == (7, 0)
    assert summary["reports_without_llm"] == 0


# --- Nothing of the future ------------------------------------------------


def test_future1_only_trades_that_are_sold_by_now(server):
    server.start()
    server.play_until("09:15:10")
    summary = get(server)["summary"]
    assert (summary["alerts"], summary["trades"], summary["reports"]) == (1, 0, 0)
    assert averages(summary) == (None, None, None)

    # The first trade is sold at 09:30:22, and not a second earlier.
    server.play_until("09:30:21")
    assert get(server)["summary"]["trades"] == 0
    server.play_until("09:30:22")
    assert averages(get(server)["summary"]) == (-0.9434, -1.5081, -0.5647)

    # At 11:50 the third one is still held, it is sold at 11:55:08. See avg1 for the numbers.
    # gross: (-0.943396 - 0.804290) / 2 = -0.873843, net: (-1.508095 - 1.369782) / 2 = -1.438939
    # costs: -1.438939 + 0.873843 = -0.565096
    server.play_until("11:50:00")
    assert get(server)["summary"] == {
        "alerts": 5,
        "buy_alerts": 3,
        "sell_alerts": 2,
        "unknown_alerts": 0,
        "trades": 2,
        "gains": 0,
        "losses": 2,
        "even": 0,
        "average_gross_pct": -0.8738,
        "average_net_pct": -1.4389,
        "average_cost_pct": -0.5651,
        "reports": 4,  # of the two sold trades and the two sell alerts
        "verified_reports": 0,
        "reports_without_llm": 4,
    }


def test_future2_the_summary_is_the_same_whether_or_not_there_is_an_afternoon(
    running, data_dir, tmp_path
):
    def look_at_1210(name):
        with running(db_file=tmp_path / name) as server:
            server.start()
            server.play_until("12:10:00")
            return get(server)

    full_day = look_at_1210("full.db")
    path = data_dir / "ticks.csv"
    lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
    path.write_text("".join(lines[:1635]), encoding="utf-8")  # the last row is of 12:10:00

    assert full_day["summary"]["trades"] == 3
    assert look_at_1210("morning.db") == full_day


# --- Who does not ask for it ----------------------------------------------


class SummaryBrowser(Browser):
    """A browser that asks for the summary."""

    async def _connect(self, scope):
        await super()._connect(scope | {"query_string": b"summary=true"})


def test_old1_the_list_without_the_summary_is_what_it_was(server):
    server.start()
    server.play_until("11:50:00")
    old, new = server.get(), get(server)
    assert list(old) == ["seq", "replay", "alerts"]
    assert list(new) == ["seq", "replay", "alerts", "summary"]
    del new["summary"]
    assert new == old


def test_old2_the_messages_without_the_summary_are_what_they_were(server):
    old, new = Browser(server), SummaryBrowser(server)
    server.start()
    server.finish()

    before, now = old.read(), new.read()
    assert len(before) == len(now)
    for message, more in zip(before, now, strict=True):
        assert list(message) == ["seq", "type", "data"]
        # It comes with everything that can change it, and with nothing else.
        assert ("summary" in more) == (message["type"] in ("reset", "alert"))
        more.pop("summary", None)
        assert more == message


# --- The messages ---------------------------------------------------------


def test_live1_every_message_has_the_summary_of_its_moment(running):
    with running(llm=FakeLLM().llm) as server:
        browser = SummaryBrowser(server)
        server.start()
        server.finish()
        messages, end = browser.read(), get(server)

    shown = {}
    for message in messages:
        if message["type"] == "reset":
            shown = {}
        elif message["type"] == "alert":
            shown[message["data"]["alert_id"]] = message["data"]
        else:
            continue
        summary = message["summary"]
        assert summary["alerts"] == len(shown)
        closed = [a for a in shown.values() if a["simulation"]["status"] == "CLOSED"]
        assert summary["trades"] == len(closed)
        assert summary["verified_reports"] == sum(
            a["verification_status"] == "VERIFIED" for a in shown.values()
        )
        if closed:
            net = sum(a["simulation"]["net_return_pct"] for a in closed) / len(closed)
            assert summary["average_net_pct"] == pytest.approx(net, abs=0.0001)
    assert list(shown) == SEVEN_ALERTS
    assert summary == end["summary"]


def test_live2_a_page_that_is_loaded_in_the_middle_ends_the_same(server):
    browser = SummaryBrowser(server)
    loaded = [get(server)]
    server.start()
    for time in ("09:15:11", "09:30:22", "11:05:18", "11:50:00", "13:29:59"):
        server.play_until(time)
        loaded.append(get(server))
    server.finish()

    messages, end = browser.read(), get(server)["summary"]
    for answer in loaded:
        newer = [m["summary"] for m in messages if m["seq"] > answer["seq"] and "summary" in m]
        assert newer[-1] == end


def test_live3_a_new_replay_starts_with_an_empty_summary(server):
    server.start()
    server.finish()
    browser = SummaryBrowser(server)
    server.start()

    [reset] = [message for message in browser.read() if message["type"] == "reset"]
    assert set(reset["summary"].values()) == {0, None}
    assert get(server)["summary"] == reset["summary"]


# --- A restart ------------------------------------------------------------


def test_again1_the_summary_is_still_there_after_a_restart(running, config_file):
    with running() as server:
        server.start()
        server.play_until("11:50:00")
        before = get(server)["summary"]
        assert before["trades"] == 2

    # The trades were calculated with the costs of that time, which stand in every alert.
    config = json.loads(config_file.read_text(encoding="utf-8"))
    config_file.write_text(json.dumps(config | {"sell_tax_rate": 0.5}), encoding="utf-8")
    with running() as server:
        assert get(server)["summary"] == before
