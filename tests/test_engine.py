"""Tests for app/engine.py.

Groups A-D and E2: cleaning, flagging and classifying a single tick.
Default row (see conftest): 2330, price 1055, 1500 shares, bid 1050, ask 1055,
prev_close 1050, at 09:15:10 TST. Each test changes only what it is about.

Groups G-J: large prints, split orders and cooldown over several ticks.
Default trade (see the trade fixture): 2330, aggressive buy, 500 * 1000 = 500,000 TWD.

Groups K-O: simulated entry, exit, returns, no look-ahead and the JSON payload.
Default signal: 2330 buy at 09:15:10, 1055 * 1500 = 1,582,500 TWD, a large print.
"""

import json
import logging
import os
import subprocess
import sys
from dataclasses import replace
from decimal import Decimal
from pathlib import Path

import pytest

from app.engine import SignalDetector, TickCleaner

ROOT = Path(__file__).resolve().parent.parent

COLUMNS = [
    "timestamp_tst",
    "symbol",
    "price",
    "volume_shares",
    "bid1",
    "ask1",
    "prev_close",
]
NUMERIC_COLUMNS = ["price", "volume_shares", "bid1", "ask1", "prev_close"]


def outcome(config, row):
    """Run one row and return which of the three groups it landed in."""
    cleaner = TickCleaner(config)
    tick = cleaner.process(row, line=2)
    counts = (cleaner.clean_count, cleaner.dirty_count, cleaner.flagged_count)

    assert sum(counts) == 1, "a row must be counted exactly once"
    assert (tick is not None) == (counts == (1, 0, 0)), "only clean ticks are returned"
    return {(1, 0, 0): "clean", (0, 1, 0): "dirty", (0, 0, 1): "flagged"}[counts]


def clean_tick(config, row):
    tick = TickCleaner(config).process(row, line=2)
    assert tick is not None
    return tick


# --- A. Dirty ticks -------------------------------------------------------


def test_default_row_is_clean(config, make_row):
    assert outcome(config, make_row()) == "clean"


@pytest.mark.parametrize("blank", ["", "   ", None])
@pytest.mark.parametrize("column", COLUMNS)
def test_a1_missing_value_is_dirty(config, make_row, column, blank):
    assert outcome(config, make_row(**{column: blank})) == "dirty"


@pytest.mark.parametrize("value", ["abc", "NaN", "Infinity"])
@pytest.mark.parametrize("column", NUMERIC_COLUMNS)
def test_a2_not_a_real_number_is_dirty(config, make_row, column, value):
    assert outcome(config, make_row(**{column: value})) == "dirty"


@pytest.mark.parametrize("bid1", ["0", "-5"])
def test_a3_bid_not_positive_is_dirty(config, make_row, bid1):
    assert outcome(config, make_row(bid1=bid1)) == "dirty"


@pytest.mark.parametrize("ask1", ["0", "-5"])
def test_a4_ask_not_positive_is_dirty(config, make_row, ask1):
    assert outcome(config, make_row(ask1=ask1)) == "dirty"


@pytest.mark.parametrize("volume", ["0", "-100"])
def test_a5_volume_not_positive_is_dirty(config, make_row, volume):
    assert outcome(config, make_row(volume_shares=volume)) == "dirty"


@pytest.mark.parametrize("timestamp", ["2026-12-23T09:15:10", "not-a-time"])
def test_a6_timestamp_without_timezone_is_dirty(config, make_row, timestamp):
    assert outcome(config, make_row(timestamp_tst=timestamp)) == "dirty"


def test_a7_row_with_two_errors_is_counted_once(config, make_row):
    cleaner = TickCleaner(config)

    cleaner.process(make_row(volume_shares="0", bid1="0"), line=2)

    assert cleaner.dirty_count == 1


def test_a8_log_reports_total_skipped_and_each_reason(config, make_row, caplog):
    cleaner = TickCleaner(config)
    cleaner.process(make_row(), line=2)
    cleaner.process(make_row(volume_shares="0"), line=3)
    cleaner.process(make_row(volume_shares="-100"), line=4)
    cleaner.process(make_row(bid1="0"), line=5)

    with caplog.at_level(logging.INFO):
        cleaner.log_summary()

    # 2 bad volumes + 1 bad bid = 3 skipped rows
    assert "skipped 3 dirty ticks" in caplog.text
    assert "volume_not_positive=2" in caplog.text
    assert "bid_not_positive=1" in caplog.text


# --- B. Session hours and timezone ----------------------------------------


@pytest.mark.parametrize("clock", ["08:59:59", "13:30:01"])
def test_b1_one_second_outside_session_is_dirty(config, make_row, clock):
    row = make_row(timestamp_tst=f"2026-12-23T{clock}+08:00")

    assert outcome(config, row) == "dirty"


@pytest.mark.parametrize("clock", ["09:00:00", "13:30:00"])
def test_b2_exact_session_edges_are_clean(config, make_row, clock):
    row = make_row(timestamp_tst=f"2026-12-23T{clock}+08:00")

    assert outcome(config, row) == "clean"


@pytest.mark.parametrize(
    "ict, tst",
    [
        # Vietnam is UTC+7, Taiwan is UTC+8: add one hour.
        ("2026-12-23T08:00:00+07:00", "2026-12-23T09:00:00+08:00"),
        ("2026-12-23T12:30:00+07:00", "2026-12-23T13:30:00+08:00"),
    ],
)
def test_b3_ict_time_is_converted_to_tst(config, make_row, ict, tst):
    tick = clean_tick(config, make_row(timestamp_tst=ict))

    assert tick.timestamp.isoformat() == tst


def test_b4_same_digits_in_another_timezone_are_dirty(config, make_row):
    # 09:00 UTC + 8 hours = 17:00 TST, long after the close.
    row = make_row(timestamp_tst="2026-12-23T09:00:00+00:00")

    assert outcome(config, row) == "dirty"


def test_b5_timestamp_is_iso_8601_with_tst_offset(config, make_row):
    tick = clean_tick(config, make_row())

    assert tick.timestamp.isoformat() == "2026-12-23T09:15:10+08:00"


# --- C. Daily price limit of +-10% ----------------------------------------


@pytest.mark.parametrize(
    "price, prev_close",
    [
        ("1155", "1050"),  # C1: 1050 * 1.10 = 1155, exactly +10%
        ("945", "1050"),  # C2: 1050 * 0.90 = 945, exactly -10%
        ("11.7", "13"),  # C4: 13 * 0.90 = 11.7; float gives 11.700000000000001
    ],
)
def test_c1_c2_c4_exactly_ten_percent_is_clean(config, make_row, price, prev_close):
    assert outcome(config, make_row(price=price, prev_close=prev_close)) == "clean"


@pytest.mark.parametrize(
    "price",
    [
        "1160",  # 1160 - 1050 = 110, more than 105
        "940",  # 1050 - 940 = 110, more than 105
    ],
)
def test_c3_beyond_ten_percent_is_flagged(config, make_row, price):
    assert outcome(config, make_row(price=price)) == "flagged"


@pytest.mark.parametrize("price", ["0", "-5"])
def test_c3_price_not_positive_is_flagged(config, make_row, price):
    # Price 0 is a -100% move, so it is outside the band.
    assert outcome(config, make_row(price=price)) == "flagged"


def test_c5_dirty_wins_over_flagged(config, make_row):
    assert outcome(config, make_row(price="1160", volume_shares="0")) == "dirty"


# --- D. Aggressive side and notional --------------------------------------


@pytest.mark.parametrize(
    "price, side",
    [
        ("1055", "BUY_AGGRESSIVE"),  # D1: equal to ask
        ("1060", "BUY_AGGRESSIVE"),  # D1: above ask
        ("1050", "SELL_AGGRESSIVE"),  # D2: equal to bid
        ("1045", "SELL_AGGRESSIVE"),  # D2: below bid
        ("1052", "UNKNOWN"),  # D3: between bid 1050 and ask 1055
    ],
)
def test_d1_d2_d3_side(config, make_row, price, side):
    assert clean_tick(config, make_row(price=price)).side == side


@pytest.mark.parametrize(
    "volume, notional",
    [
        ("1500", 1582500),  # D4: 1055 * 1500 = 1055000 + 527500 = 1582500
        ("1000", 1055000),  # D5: 1 lot = 1000 shares, 1055 * 1000 = 1055000
    ],
)
def test_d4_d5_notional_is_price_times_shares(config, make_row, volume, notional):
    tick = clean_tick(config, make_row(price="1055", volume_shares=volume))

    assert tick.notional_twd == notional


# --- E2. The threshold really comes from the config -----------------------


def test_e2_lower_price_limit_changes_the_result(config, make_row):
    # (1105 - 1050) / 1050 = 55 / 1050 = 5.24%: inside 10%, outside 5%
    row = make_row(price="1105")

    assert outcome(config, row) == "clean"
    assert outcome(replace(config, price_limit_pct=Decimal("0.05")), row) == "flagged"


# --- Helpers for groups G-J -----------------------------------------------


@pytest.fixture
def trade(make_row):
    """Build one raw row from a clock time, a price, a volume and a side.

    The default is worth 500 * 1000 = 500,000 TWD: too small to be a large print,
    and three of them make exactly the 1,500,000 TWD split total.
    """

    def _trade(clock, price=500, volume=1000, side="BUY", **overrides):
        bid1, ask1 = {
            "BUY": (price - 1, price),
            "SELL": (price, price + 1),
            "UNKNOWN": (price - 1, price + 1),
        }[side]
        row = {
            "timestamp_tst": f"2026-12-23T{clock}+08:00",
            "price": str(price),
            "volume_shares": str(volume),
            "bid1": str(bid1),
            "ask1": str(ask1),
            "prev_close": str(price),
        }
        return make_row(**(row | overrides))

    return _trade


def detect(config, rows):
    """Clean the rows, feed them to the detector, return (alerts, suppressed count)."""
    cleaner = TickCleaner(config)
    detector = SignalDetector(config)
    alerts = []
    for line, row in enumerate(rows, start=2):
        tick = cleaner.process(row, line)
        if tick is not None:
            alerts += detector.process(tick)
    return alerts, detector.suppressed_count


def summary(alerts):
    return [(f"{alert.timestamp:%H:%M:%S}", alert.rule_type) for alert in alerts]


# --- G. Large prints ------------------------------------------------------


@pytest.mark.parametrize(
    "price, volume, is_large",
    [
        (333, 3003, False),  # 333 * 3003 = 999,999, one TWD short
        (500, 2000, True),  # 500 * 2000 = 1,000,000, exactly the threshold
        (101, 9901, True),  # 101 * 9901 = 1,000,001, one TWD above
    ],
)
def test_g1_large_print_threshold(config, trade, price, volume, is_large):
    alerts, _ = detect(config, [trade("10:00:00", price, volume)])

    assert summary(alerts) == ([("10:00:00", "LARGE_PRINT")] if is_large else [])


# UNKNOWN is included: the task puts no side condition on large prints.
@pytest.mark.parametrize(
    "side, expected",
    [("BUY", "BUY_AGGRESSIVE"), ("SELL", "SELL_AGGRESSIVE"), ("UNKNOWN", "UNKNOWN")],
)
def test_g2_large_print_alert_describes_the_trade(config, trade, side, expected):
    alerts, _ = detect(config, [trade("10:00:00", 500, 2000, side, symbol="2317")])

    assert len(alerts) == 1
    assert alerts[0].symbol == "2317"
    assert alerts[0].side == expected
    assert alerts[0].timestamp.isoformat() == "2026-12-23T10:00:00+08:00"
    assert alerts[0].notional_twd == 1000000  # 500 * 2000
    assert len(alerts[0].prints) == 1


@pytest.mark.parametrize(
    "bad",
    [
        {"bid1": "0"},  # dirty
        {"prev_close": "400"},  # flagged: (500 - 400) / 400 = +25%
    ],
)
def test_g3_dirty_or_flagged_large_print_is_ignored(config, trade, bad):
    alerts, _ = detect(config, [trade("10:00:00", 500, 2000, **bad)])

    assert alerts == []


# --- H. Split orders ------------------------------------------------------


def test_h1_three_prints_and_exact_total_raise_one_alert(config, trade):
    rows = [trade("10:00:00"), trade("10:00:03"), trade("10:00:07")]

    alerts, _ = detect(config, rows)

    # The third print completes the cluster, so the alert carries its time.
    assert summary(alerts) == [("10:00:07", "SPLIT_ORDER")]
    assert alerts[0].symbol == "2330"
    assert alerts[0].side == "BUY_AGGRESSIVE"
    assert alerts[0].notional_twd == 1500000  # 3 * 500,000
    assert len(alerts[0].prints) == 3


def test_h2_enough_money_but_too_few_prints(config, trade):
    # 500 * 1500 = 750,000 each; 2 * 750,000 = 1,500,000 but only 2 prints
    rows = [trade("10:00:00", 500, 1500), trade("10:00:03", 500, 1500)]

    assert detect(config, rows) == ([], 0)


def test_h3_enough_prints_but_one_twd_short(config, trade):
    # 31 * 16129 = 499,999; 500,000 + 500,000 + 499,999 = 1,499,999
    rows = [trade("10:00:00"), trade("10:00:03"), trade("10:00:07", 31, 16129)]

    assert detect(config, rows) == ([], 0)


@pytest.mark.parametrize(
    "last, is_split",
    [
        ("10:00:10", True),  # first to last = 10 s, exactly the window
        ("10:00:11", False),  # 11 s: the first print has left the window
    ],
)
def test_h4_window_edge(config, trade, last, is_split):
    rows = [trade("10:00:00"), trade("10:00:05"), trade(last)]

    alerts, _ = detect(config, rows)

    assert summary(alerts) == ([(last, "SPLIT_ORDER")] if is_split else [])


def test_h5_window_slides_over_fixed_ten_second_blocks(config, trade):
    # 07 is in block 00-09, 12 and 16 are in block 10-19, but 16 - 07 = 9 s.
    rows = [trade("10:00:07"), trade("10:00:12"), trade("10:00:16")]

    alerts, _ = detect(config, rows)

    assert summary(alerts) == [("10:00:16", "SPLIT_ORDER")]


def test_h6_window_drops_only_the_prints_that_are_too_old(config, trade):
    # At 12 the print at 00 is 12 s old and leaves; 07, 12, 16 remain (9 s).
    # Restarting the window at 12 instead of sliding it would miss this.
    rows = [trade(f"10:00:{second}") for second in ("00", "07", "12", "16")]

    alerts, _ = detect(config, rows)

    assert summary(alerts) == [("10:00:16", "SPLIT_ORDER")]
    assert [f"{tick.timestamp:%S}" for tick in alerts[0].prints] == ["07", "12", "16"]


@pytest.mark.parametrize("other", [{"symbol": "2317"}, {"side": "SELL"}])
def test_h7_different_symbol_or_side_is_not_added_together(config, trade, other):
    rows = [trade("10:00:00"), trade("10:00:03"), trade("10:00:07", **other)]

    assert detect(config, rows) == ([], 0)


@pytest.mark.parametrize(
    "unusable",
    [
        {"side": "UNKNOWN"},
        {"bid1": "0"},  # dirty
        {"prev_close": "400"},  # flagged: (500 - 400) / 400 = +25%
    ],
)
def test_h8_unknown_dirty_and_flagged_ticks_do_not_count(config, trade, unusable):
    rows = [trade("10:00:00"), trade("10:00:03"), trade("10:00:07", **unusable)]

    assert detect(config, rows) == ([], 0)


def test_h8_unknown_prints_do_not_form_their_own_cluster(config, trade):
    # 3 * 500,000 = 1,500,000 within 7 s, but nobody knows who was the aggressor.
    rows = [trade(clock, side="UNKNOWN") for clock in ("10:00:00", "10:00:03", "10:00:07")]

    assert detect(config, rows) == ([], 0)


def test_h9_other_ticks_in_between_do_not_break_a_cluster(config, trade):
    rows = [
        trade("10:00:00", side="SELL"),
        trade("10:00:01", symbol="2317", side="SELL"),
        trade("10:00:02", side="UNKNOWN"),
        trade("10:00:03", side="SELL"),
        trade("10:00:04", bid1="0"),
        trade("10:00:05"),
        trade("10:00:06", side="SELL"),
    ]

    alerts, _ = detect(config, rows)

    # Only the three 2330 sells (00, 03, 06) belong together.
    assert summary(alerts) == [("10:00:06", "SPLIT_ORDER")]
    assert alerts[0].side == "SELL_AGGRESSIVE"
    assert alerts[0].notional_twd == 1500000  # 3 * 500,000


# --- I. Cooldown ----------------------------------------------------------


@pytest.mark.parametrize(
    "second_print, expected_alerts, expected_suppressed",
    [
        ("10:00:29", 1, 1),  # 29 s: still waiting
        ("10:00:30", 2, 0),  # exactly 30 s: the wait is over
    ],
)
def test_i1_cooldown_edge(config, trade, second_print, expected_alerts, expected_suppressed):
    rows = [trade("10:00:00", 500, 2000), trade(second_print, 500, 2000)]

    alerts, suppressed = detect(config, rows)

    assert len(alerts) == expected_alerts
    assert suppressed == expected_suppressed


@pytest.mark.parametrize("other", [{"symbol": "2317"}, {"side": "SELL"}])
def test_i2_different_symbol_or_side_has_its_own_cooldown(config, trade, other):
    rows = [trade("10:00:00", 500, 2000), trade("10:00:01", 500, 2000, **other)]

    alerts, suppressed = detect(config, rows)

    assert len(alerts) == 2
    assert suppressed == 0


def test_i3_different_rule_has_its_own_cooldown(config, trade):
    # A large print at 00, then three small ones from 15 on. At 21 the large
    # print is 21 s old, so it is not part of the cluster.
    rows = [
        trade("10:00:00", 500, 2000),
        trade("10:00:15"),
        trade("10:00:18"),
        trade("10:00:21"),
    ]

    alerts, suppressed = detect(config, rows)

    assert summary(alerts) == [("10:00:00", "LARGE_PRINT"), ("10:00:21", "SPLIT_ORDER")]
    assert suppressed == 0


def test_i4_suppressed_alert_does_not_restart_the_wait(config, trade):
    # 20 is blocked. 30 is 30 s after the alert sent at 00, so it is reported,
    # although it is only 10 s after the blocked one.
    rows = [trade(f"10:00:{second}", 500, 2000) for second in ("00", "20", "30")]

    alerts, suppressed = detect(config, rows)

    assert summary(alerts) == [("10:00:00", "LARGE_PRINT"), ("10:00:30", "LARGE_PRINT")]
    assert suppressed == 1


def test_i5_cooldown_also_limits_a_long_split_order(config, trade):
    # One 500,000 print every 5 s, so each window holds 3 prints = 1,500,000.
    # First alert at 10. Blocked: 15, 20, 25, 30, 35 (5 times). 40 - 10 = 30 s: again.
    rows = [trade(f"10:00:{second:02}") for second in range(0, 45, 5)]

    alerts, suppressed = detect(config, rows)

    assert summary(alerts) == [("10:00:10", "SPLIT_ORDER"), ("10:00:40", "SPLIT_ORDER")]
    assert suppressed == 5


# --- J. Both rules together, and thresholds from the config ---------------


def test_j1_one_print_can_raise_both_alerts(config, trade):
    # 500 * 500 = 250,000 twice, then 500 * 2000 = 1,000,000
    # 250,000 + 250,000 + 1,000,000 = 1,500,000
    rows = [
        trade("10:00:00", 500, 500),
        trade("10:00:03", 500, 500),
        trade("10:00:07", 500, 2000),
    ]

    alerts, suppressed = detect(config, rows)

    assert summary(alerts) == [("10:00:07", "LARGE_PRINT"), ("10:00:07", "SPLIT_ORDER")]
    assert [alert.notional_twd for alert in alerts] == [1000000, 1500000]
    assert suppressed == 0


# Three prints of 500,000 at 00, 05 and 10 raise one split alert by default.
@pytest.mark.parametrize(
    "change, expected",
    [
        ({}, [("10:00:10", "SPLIT_ORDER")]),
        # 10 s from first to last no longer fits in 9 s
        ({"split_window_sec": 9}, []),
        # 3 prints are no longer enough
        ({"split_min_prints": 4}, []),
        # 1,500,000 is one TWD short
        ({"split_total_twd": 1500001}, []),
        # each 500,000 print is now large: 00 is sent, 05 and 10 are in cooldown
        (
            {"notional_threshold_twd": 500000},
            [("10:00:00", "LARGE_PRINT"), ("10:00:10", "SPLIT_ORDER")],
        ),
        # same, but a 5 s cooldown lets every large print through
        (
            {"notional_threshold_twd": 500000, "alert_cooldown_sec": 5},
            [
                ("10:00:00", "LARGE_PRINT"),
                ("10:00:05", "LARGE_PRINT"),
                ("10:00:10", "LARGE_PRINT"),
                ("10:00:10", "SPLIT_ORDER"),
            ],
        ),
    ],
)
def test_j2_every_threshold_comes_from_the_config(config, trade, change, expected):
    rows = [trade("10:00:00"), trade("10:00:05"), trade("10:00:10")]

    alerts, _ = detect(replace(config, **change), rows)

    assert summary(alerts) == expected


def test_j3_the_window_and_the_cooldown_may_have_decimals(config, trade):
    # A window of 2.5 s. 00.0, 01.0 and 02.5: the first print is exactly 2.5 s old and counts.
    # 00.0, 01.0 and 02.6: it is 2.6 s old, so only two prints are left.
    short = replace(config, split_window_sec=Decimal("2.5"))
    in_time = [trade("10:00:00"), trade("10:00:01"), trade("10:00:02.500")]
    too_late = [trade("10:00:00"), trade("10:00:01"), trade("10:00:02.600")]
    assert summary(detect(short, in_time)[0]) == [("10:00:02", "SPLIT_ORDER")]
    assert detect(short, too_late)[0] == []

    # A cooldown of 1.5 s, three large prints of 500 * 2000 = 1,000,000. The second comes 1 s
    # after the first and is blocked. The third comes 2 s after the first and is sent.
    quick = replace(config, alert_cooldown_sec=Decimal("1.5"))
    large = [trade(f"10:00:0{second}", 500, 2000) for second in range(3)]
    alerts, suppressed = detect(quick, large)
    assert [(clock, rule) for clock, rule in summary(alerts) if rule == "LARGE_PRINT"] == [
        ("10:00:00", "LARGE_PRINT"),
        ("10:00:02", "LARGE_PRINT"),
    ]
    assert suppressed == 1


# --- Helpers for groups K-O -----------------------------------------------


@pytest.fixture
def quote(make_row):
    """Build one raw row that only matters for its bid and ask.

    It trades one share between bid and ask, so it never raises an alert, and a
    simulation that used the trade price instead of the bid or ask would fail.
    """

    def _quote(clock, bid, ask, **overrides):
        row = {
            "timestamp_tst": f"2026-12-23T{clock}+08:00",
            "price": str((bid + ask) / 2),
            "volume_shares": "1",
            "bid1": str(bid),
            "ask1": str(ask),
            "prev_close": str(bid),
        }
        return make_row(**(row | overrides))

    return _quote


@pytest.fixture
def simulate(run_engine):
    """Run raw rows and return the payload of every alert, oldest first."""

    def _simulate(rows, **kwargs):
        return run_engine(enumerate(rows, start=2), **kwargs)

    return _simulate


def entry(payload):
    """(clock, price) of the simulated buy, or None."""
    return _fill(payload["simulation"], "entry")


def exit_(payload):
    """(clock, price) of the simulated sell, or None."""
    return _fill(payload["simulation"], "exit")


def _fill(simulation, leg):
    time, price = simulation[f"{leg}_time_tst"], simulation[f"{leg}_price"]
    assert (time is None) == (price is None), "time and price are filled together"
    return None if time is None else (time[11:19], price)


def returns(payload):
    simulation = payload["simulation"]
    return simulation["gross_return_pct"], simulation["net_return_pct"]


def status(payload):
    return payload["simulation"]["status"]


def assert_only_status(payload, expected):
    """The simulation has this status and every other field is empty."""
    filled = {name: value for name, value in payload["simulation"].items() if value is not None}
    assert filled == {"status": expected}


# --- K. Entry -------------------------------------------------------------


def test_k1_buys_at_the_ask_of_the_next_tick(trade, quote, simulate):
    rows = [
        trade("09:15:10", 1055, 1500),
        quote("09:15:12", 1055, 1060),
        quote("09:15:14", 1060, 1065),
    ]

    (payload,) = simulate(rows)

    # Not 1055 (the alert tick), not 1057.5 (the trade price), not 1065 (one tick later).
    assert entry(payload) == ("09:15:12", 1060)


def test_k2_tick_in_the_same_second_as_the_alert_is_too_early(trade, quote, simulate):
    rows = [
        trade("09:15:10", 1055, 1500),
        quote("09:15:10", 1040, 1045),
        quote("09:15:11", 1055, 1060),
    ]

    (payload,) = simulate(rows)

    assert entry(payload) == ("09:15:11", 1060)


@pytest.mark.parametrize(
    "unusable",
    [
        {"symbol": "2317"},
        {"bid1": "0"},  # dirty
        {"prev_close": "900"},  # flagged: (1042.5 - 900) / 900 = +15.8%
    ],
)
def test_k3_other_symbol_dirty_and_flagged_ticks_are_not_used(trade, quote, simulate, unusable):
    rows = [
        trade("09:15:10", 1055, 1500),
        quote("09:15:11", 1040, 1045, **unusable),
        quote("09:15:12", 1055, 1060),
    ]

    (payload,) = simulate(rows)

    assert entry(payload) == ("09:15:12", 1060)


@pytest.mark.parametrize(
    "later",
    [
        [],
        [("09:15:10", {})],  # same second as the alert
        [("09:15:12", {"symbol": "2317"})],
        [("09:15:12", {"bid1": "0"})],
        [("09:15:12", {"prev_close": "900"})],
    ],
)
def test_k4_no_usable_tick_left_means_no_entry(trade, quote, simulate, later):
    rows = [trade("09:15:10", 1055, 1500)]
    rows += [quote(clock, 1055, 1060, **overrides) for clock, overrides in later]

    (payload,) = simulate(rows)

    assert_only_status(payload, "NO_ENTRY")


@pytest.mark.parametrize("alert_clock", ["13:29:50", "13:30:00"])
def test_k5_the_closing_tick_is_too_late_to_buy(trade, quote, simulate, alert_clock):
    # A trade opened at 13:30:00 could never be sold: the last exit is before 13:30:00.
    rows = [trade(alert_clock, 1055, 1500), quote("13:30:00", 1055, 1060)]

    (payload,) = simulate(rows)

    assert_only_status(payload, "NO_ENTRY")


@pytest.mark.parametrize("side", ["SELL", "UNKNOWN"])
def test_k6_only_buy_alerts_are_simulated(trade, quote, simulate, side):
    signal = trade("09:15:10", 1055, 1500, side)
    later = [quote("09:15:12", 1055, 1060), quote("09:31:00", 1050, 1055)]

    (at_once,) = simulate([signal], close=False)
    (at_the_end,) = simulate([signal, *later])

    assert_only_status(at_once, "NOT_SIMULATED")
    assert at_the_end == at_once


# --- L. Exit --------------------------------------------------------------


@pytest.mark.parametrize(
    "clocks, sold_at",
    [
        # Bought at 09:15:12, so 15 minutes are over at 09:30:12.
        (["09:30:12", "09:30:20"], "09:30:12"),  # exactly 15 minutes is enough
        (["09:30:11", "09:30:20"], "09:30:20"),  # one second short is not
        # 09:30:10 is 15 minutes after the alert, but not after the entry.
        (["09:30:10", "09:30:20"], "09:30:20"),
        # Nothing trades for a while: the first tick after the gap is used.
        (["09:30:11", "09:41:00", "09:42:00"], "09:41:00"),
    ],
)
def test_l1_holds_fifteen_minutes_from_the_entry(trade, quote, simulate, clocks, sold_at):
    rows = [trade("09:15:10", 1055, 1500), quote("09:15:12", 1055, 1060)]
    # Each later tick has its own bid: 1050, 1045, 1040.
    bids = {clock: 1050 - 5 * i for i, clock in enumerate(clocks)}
    rows += [quote(clock, bid, bid + 5) for clock, bid in bids.items()]

    (payload,) = simulate(rows)

    assert exit_(payload) == (sold_at, bids[sold_at])
    assert payload["simulation"]["exit_reason"] == "HOLD_ELAPSED"


@pytest.mark.parametrize(
    "unusable",
    [
        {"symbol": "2317"},
        {"ask1": "0"},  # dirty
        {"prev_close": "900"},  # flagged: (1032.5 - 900) / 900 = +14.7%
    ],
)
def test_l2_other_symbol_dirty_and_flagged_ticks_are_not_used(trade, quote, simulate, unusable):
    rows = [
        trade("09:15:10", 1055, 1500),
        quote("09:15:12", 1055, 1060),
        quote("09:30:15", 1030, 1035, **unusable),
        quote("09:30:22", 1050, 1055),
    ]

    (payload,) = simulate(rows)

    assert exit_(payload) == ("09:30:22", 1050)


@pytest.mark.parametrize(
    "after",
    [
        [],
        [("13:30:00", {})],
        [("13:29:50", {"symbol": "2317"})],
        [("13:29:50", {"ask1": "0"})],
        [("13:29:50", {"prev_close": "900"})],
    ],
)
def test_l3_sells_at_the_last_clean_tick_before_the_close(trade, quote, simulate, after):
    # Bought at 13:25:02, so 15 minutes would be 13:40:02, after the close.
    rows = [
        trade("13:25:00", 1055, 1500),
        quote("13:25:02", 1055, 1060),
        quote("13:29:26", 1045, 1050),
        quote("13:29:40", 1050, 1055),
    ]
    rows += [quote(clock, 1030, 1035, **overrides) for clock, overrides in after]

    (payload,) = simulate(rows)

    assert exit_(payload) == ("13:29:40", 1050)
    assert payload["simulation"]["exit_reason"] == "SESSION_END"


@pytest.mark.parametrize("closing_tick", [False, True])
def test_l4_entry_on_the_last_tick_is_sold_on_that_same_tick(
    trade, quote, simulate, closing_tick
):
    rows = [trade("13:29:30", 1055, 1500), quote("13:29:40", 1055, 1060)]
    if closing_tick:
        rows.append(quote("13:30:00", 1070, 1075))

    (payload,) = simulate(rows)

    assert entry(payload) == ("13:29:40", 1060)
    assert exit_(payload) == ("13:29:40", 1055)
    assert payload["simulation"]["exit_reason"] == "SESSION_END"
    # gross: 1055 / 1060 - 1 = -0.4717%
    # paid:  1060 * 1.0005 = 1060.53,    * 1.000855 = 1061.436753
    # got:   1055 * 0.9995 = 1054.4725,  * 0.996145 = 1050.407509
    # net:   1050.407509 / 1061.436753 - 1 = -1.0391%
    assert returns(payload) == (-0.4717, -1.0391)


def test_l5_hold_ending_exactly_at_the_close_sells_before_it(trade, quote, simulate):
    # Bought at 13:15:00, so 15 minutes end at 13:30:00 sharp. The task takes the
    # last tick before 13:30:00 "if earlier", and 13:29:40 is earlier.
    rows = [
        trade("13:14:58", 1055, 1500),
        quote("13:15:00", 1055, 1060),
        quote("13:29:40", 1050, 1055),
        quote("13:30:00", 1070, 1075),
    ]

    (payload,) = simulate(rows)

    assert exit_(payload) == ("13:29:40", 1050)
    assert payload["simulation"]["exit_reason"] == "SESSION_END"


# --- M. Gross and net returns ---------------------------------------------

# With the default config:
#   commission per leg = 0.001425 * 0.6 = 0.000855
#   paid = ask * 1.0005 (slippage) * 1.000855 (commission)
#   got  = bid * 0.9995 (slippage) * (1 - 0.000855 - 0.003 tax) = bid * 0.9995 * 0.996145
#   gross = bid / ask - 1, net = got / paid - 1


@pytest.mark.parametrize(
    "ask, bid, gross, net",
    [
        # Loss. gross: 1050 / 1060 - 1 = -0.9434%
        # paid: 1060 * 1.0005 = 1060.53,   * 1.000855 = 1061.436753
        # got:  1050 * 0.9995 = 1049.475,  * 0.996145 = 1045.429274
        # net:  1045.429274 / 1061.436753 - 1 = -1.5081%
        (1060, 1050, -0.9434, -1.5081),
        # Gain. gross: 1020 / 1000 - 1 = 2%
        # paid: 1000 * 1.0005 = 1000.5,    * 1.000855 = 1001.355428
        # got:  1020 * 0.9995 = 1019.49,   * 0.996145 = 1015.559866
        # net:  1015.559866 / 1001.355428 - 1 = 1.4185%
        (1000, 1020, 2, 1.4185),
        # The price rises, but by less than the costs. gross: 1005 / 1000 - 1 = 0.5%
        # got:  1005 * 0.9995 = 1004.4975, * 0.996145 = 1000.625162
        # net:  1000.625162 / 1001.355428 - 1 = -0.0729%
        (1000, 1005, 0.5, -0.0729),
    ],
)
def test_m1_returns_match_the_hand_calculation(trade, quote, simulate, ask, bid, gross, net):
    rows = [
        trade("09:15:10", 1055, 1500),
        quote("09:15:12", ask - 5, ask),
        quote("09:30:12", bid, bid + 5),
    ]

    (payload,) = simulate(rows)

    assert returns(payload) == (gross, net)


# Always bought at 1060 and sold at 1050, so gross stays -0.9434%.
# Default: paid 1061.436753, got 1045.429274, net -1.5081%.
@pytest.mark.parametrize(
    "change, net",
    [
        # commission = 0.003 * 0.6 = 0.0018
        # paid: 1060.53 * 1.0018 = 1062.438954; got: 1049.475 * 0.9952 = 1044.437520
        # 1044.437520 / 1062.438954 - 1 = -1.6943% (-1.694350 before rounding)
        ({"commission_rate": Decimal("0.003")}, -1.6943),
        # commission = 0.001425 * 1 = 0.001425
        # paid: 1060.53 * 1.001425 = 1062.041255; got: 1049.475 * 0.995575 = 1044.831073
        # 1044.831073 / 1062.041255 - 1 = -1.6205%
        ({"commission_discount": Decimal("1")}, -1.6205),
        # got: 1049.475 * (1 - 0.000855) = 1049.475 * 0.999145 = 1048.577699
        # 1048.577699 / 1061.436753 - 1 = -1.2115%
        ({"sell_tax_rate": Decimal("0")}, -1.2115),
        # paid: 1060 * 1.000855 = 1060.9063; got: 1050 * 0.996145 = 1045.95225
        # 1045.95225 / 1060.9063 - 1 = -1.4096%
        ({"slippage_bps": 0}, -1.4096),
    ],
)
def test_m2_every_cost_comes_from_the_config(config, trade, quote, simulate, change, net):
    rows = [
        trade("09:15:10", 1055, 1500),
        quote("09:15:12", 1055, 1060),
        quote("09:30:12", 1050, 1055),
    ]

    (payload,) = simulate(rows, config=replace(config, **change))

    assert returns(payload) == (-0.9434, net)


def test_m3_hold_minutes_comes_from_the_config(config, trade, quote, simulate):
    rows = [
        trade("09:15:10", 1055, 1500),
        quote("09:15:12", 1055, 1060),
        quote("09:20:12", 1065, 1070),
        quote("09:30:12", 1050, 1055),
    ]

    (fifteen,) = simulate(rows)
    (five,) = simulate(rows, config=replace(config, hold_minutes=5))

    assert exit_(fifteen) == ("09:30:12", 1050)
    assert returns(fifteen) == (-0.9434, -1.5081)
    # 09:15:12 + 5 minutes = 09:20:12. gross: 1065 / 1060 - 1 = 0.4717%
    # got: 1065 * 0.9995 = 1064.4675, * 0.996145 = 1060.363978
    # net: 1060.363978 / 1061.436753 - 1 = -0.1011%
    assert exit_(five) == ("09:20:12", 1065)
    assert returns(five) == (0.4717, -0.1011)


def test_m4_the_holding_time_may_have_decimals(config, trade, quote, simulate):
    rows = [
        trade("09:15:10", 1055, 1500),
        quote("09:15:12", 1055, 1060),
        quote("09:16:41", 1045, 1050),
        quote("09:16:42", 1065, 1070),
    ]

    (payload,) = simulate(rows, config=replace(config, hold_minutes=Decimal("1.5")))

    # 1.5 minutes = 90 s. 09:15:12 + 90 s = 09:16:42, so 09:16:41 is one second too early.
    # Buying at 1060 and selling at 1065 is the calculation of test_m3: 0.4717% and -0.1011%.
    assert exit_(payload) == ("09:16:42", 1065)
    assert returns(payload) == (0.4717, -0.1011)
    assert payload["params"]["hold_minutes"] == 1.5


# --- N. No look-ahead -----------------------------------------------------


def test_n1_nothing_is_shown_before_it_happens(trade, quote, simulate):
    rows = [
        trade("09:15:10", 1055, 1500),
        quote("09:15:12", 1055, 1060),
        quote("09:30:11", 1045, 1050),
        quote("09:30:12", 1050, 1055),
    ]

    # The state after 1, 2, 3 and 4 ticks, with the day still running.
    waiting, bought, holding, sold = (
        simulate(rows[:count], close=False)[0] for count in (1, 2, 3, 4)
    )

    assert_only_status(waiting, "PENDING_ENTRY")
    for payload in (bought, holding):
        assert status(payload) == "OPEN"
        assert entry(payload) == ("09:15:12", 1060)
        assert exit_(payload) is None
        assert payload["simulation"]["exit_reason"] is None
        assert returns(payload) == (None, None)
    assert status(sold) == "CLOSED"
    assert returns(sold) == (-0.9434, -1.5081)


def test_n2_the_last_tick_is_only_known_once_the_session_ends(trade, quote, simulate):
    rows = [
        trade("13:25:00", 1055, 1500),
        quote("13:25:02", 1055, 1060),
        quote("13:29:40", 1050, 1055),
    ]

    # At 13:29:40 nobody knows yet that no other tick will follow.
    (running,) = simulate(rows, close=False)
    (ended,) = simulate(rows, close=True)

    assert status(running) == "OPEN"
    assert returns(running) == (None, None)
    assert status(ended) == "CLOSED"
    assert exit_(ended) == ("13:29:40", 1050)


def test_n3_trades_open_at_the_same_time_do_not_mix(trade, quote, simulate):
    rows = [
        trade("09:15:10", 1055, 1500),  # A: 2330
        trade("09:15:11", 200, 6000, symbol="2317"),  # B: 2317, 200 * 6000 = 1,200,000
        quote("09:15:12", 1055, 1060),  # A buys at 1060
        quote("09:15:13", 200, 201, symbol="2317"),  # B buys at 201
        trade("09:15:50", 1065, 1500),  # C: 2330 again, 40 s after A
        quote("09:15:55", 1065, 1070),  # C buys at 1070, A is still open
        quote("09:30:12", 1050, 1055),  # A sells, exactly 15 minutes
        quote("09:30:13", 202, 203, symbol="2317"),  # B sells
        quote("09:30:55", 1080, 1085),  # C sells
    ]

    a, b, c = simulate(rows)

    assert (entry(a), exit_(a)) == (("09:15:12", 1060), ("09:30:12", 1050))
    assert (entry(b), exit_(b)) == (("09:15:13", 201), ("09:30:13", 202))
    assert (entry(c), exit_(c)) == (("09:15:55", 1070), ("09:30:55", 1080))
    # 1050 / 1060 - 1; 202 / 201 - 1; 1080 / 1070 - 1
    assert [returns(p)[0] for p in (a, b, c)] == [-0.9434, 0.4975, 0.9346]


# --- O. JSON payload ------------------------------------------------------


def test_o1_the_whole_payload(trade, quote, simulate):
    rows = [
        trade("09:15:10", 1055, 1500),
        quote("09:15:12", 1055, 1060),
        quote("09:30:12", 1050, 1055),
    ]

    (payload,) = simulate(rows)

    assert payload == {
        "alert_id": "2330-20261223T091510-LARGE-BUY-2",  # the first data row is line 2
        "symbol": "2330",
        "side": "BUY_AGGRESSIVE",
        "rule_type": "LARGE_PRINT",
        "timestamp_tst": "2026-12-23T09:15:10+08:00",
        "signal": {
            "last_price": 1055,
            "volume_shares": 1500,
            "notional_twd": 1582500,  # 1055 * 1500
            "print_count": 1,
        },
        "simulation": {
            "status": "CLOSED",
            "entry_time_tst": "2026-12-23T09:15:12+08:00",
            "entry_price": 1060,
            "exit_time_tst": "2026-12-23T09:30:12+08:00",
            "exit_price": 1050,
            "exit_reason": "HOLD_ELAPSED",
            "gross_return_pct": -0.9434,
            "net_return_pct": -1.5081,
        },
        "params": {
            "notional_threshold_twd": 1000000,
            "split_window_sec": 10,
            "split_min_prints": 3,
            "split_total_twd": 1500000,
            "alert_cooldown_sec": 30,
            "hold_minutes": 15,
            "commission_rate": 0.001425,
            "commission_discount": 0.6,
            "sell_tax_rate": 0.003,
            "slippage_bps": 5,
            "price_limit_pct": 0.1,
        },
    }
    # Plain JSON types only: nothing changes when it is written and read back.
    assert json.loads(json.dumps(payload)) == payload


def test_o2_split_order_payload_describes_the_whole_cluster(trade, simulate):
    rows = [trade("10:00:00", 500), trade("10:00:03", 501), trade("10:00:07", 502)]

    (payload,) = simulate(rows)

    assert payload["alert_id"] == "2330-20261223T100007-SPLIT-BUY-4"
    assert payload["signal"] == {
        "last_price": 502,  # the print that completed the cluster
        "volume_shares": 3000,  # 3 * 1000
        "notional_twd": 1503000,  # 500,000 + 501,000 + 502,000
        "print_count": 3,
    }


def test_o3_two_alerts_from_one_tick_have_their_own_id_and_trade(trade, quote, simulate):
    # 250,000 + 250,000 + 1,000,000 = 1,500,000: the last print triggers both rules.
    rows = [
        trade("10:00:00", 500, 500),
        trade("10:00:03", 500, 500),
        trade("10:00:07", 500, 2000),
        quote("10:00:09", 500, 501),
        quote("10:15:09", 505, 506),
    ]

    large, split = simulate(rows)

    assert large["alert_id"] == "2330-20261223T100007-LARGE-BUY-4"
    assert split["alert_id"] == "2330-20261223T100007-SPLIT-BUY-4"
    assert large["simulation"] == split["simulation"]
    assert exit_(large) == ("10:15:09", 505)


def test_o4_same_alert_twice_in_one_second_still_has_two_ids(config, trade, simulate):
    # Without a cooldown, only the line number tells these two alerts apart.
    rows = [trade("10:00:00", 500, 2000), trade("10:00:00", 500, 2000)]

    payloads = simulate(rows, config=replace(config, alert_cooldown_sec=0))

    assert [payload["alert_id"] for payload in payloads] == [
        "2330-20261223T100000-LARGE-BUY-2",
        "2330-20261223T100000-LARGE-BUY-3",
    ]


def test_o5_every_time_is_written_in_tst(trade, quote, simulate):
    # The same moments written in Vietnam time (UTC+7).
    rows = [
        trade("09:15:10", 1055, 1500, timestamp_tst="2026-12-23T08:15:10+07:00"),
        quote("09:15:12", 1055, 1060, timestamp_tst="2026-12-23T08:15:12+07:00"),
        quote("09:30:12", 1050, 1055, timestamp_tst="2026-12-23T08:30:12+07:00"),
    ]

    (payload,) = simulate(rows)

    assert payload["timestamp_tst"] == "2026-12-23T09:15:10+08:00"
    assert payload["simulation"]["entry_time_tst"] == "2026-12-23T09:15:12+08:00"
    assert payload["simulation"]["exit_time_tst"] == "2026-12-23T09:30:12+08:00"


# Runs the sample day in a fresh Python process. Prints every payload, then the
# modules that were loaded on the way and are not part of Python itself.
SAMPLE_DAY = """
import json, sys
before = set(sys.modules)
from pathlib import Path
from app.engine import Engine, read_rows
from app.models import load_config

engine = Engine(load_config(Path("config.json")))
for line, row in read_rows(Path("data/ticks.csv")):
    for payload in engine.process(row, line):
        print(json.dumps(payload))
for payload in engine.close_session():
    print(json.dumps(payload))

loaded = {name.split(".")[0] for name in set(sys.modules) - before}
print(sorted(loaded - sys.stdlib_module_names))
"""


def run_sample_day(hash_seed):
    result = subprocess.run(
        [sys.executable, "-c", SAMPLE_DAY],
        cwd=ROOT,
        env={**os.environ, "PYTHONHASHSEED": hash_seed},
        capture_output=True,
        check=True,
    )
    return result.stdout


def test_o6_two_runs_are_identical_byte_for_byte():
    # Python shuffles the order of sets with this seed, so a result that depends
    # on that order would differ between the two runs.
    first, second = run_sample_day("1"), run_sample_day("2")

    assert first.count(b"alert_id") > 0
    assert first == second


def test_o7_the_engine_loads_nothing_but_python_itself():
    # Stricter than a list of LLM libraries: any third-party package would fail.
    last_line = run_sample_day("0").splitlines()[-1]

    assert last_line == b"['app']"
