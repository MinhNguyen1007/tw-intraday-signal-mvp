"""Tests for app/engine.py.

Groups A-D and E2: cleaning, flagging and classifying a single tick.
Default row (see conftest): 2330, price 1055, 1500 shares, bid 1050, ask 1055,
prev_close 1050, at 09:15:10 TST. Each test changes only what it is about.

Groups G-J: large prints, split orders and cooldown over several ticks.
Default trade (see the trade fixture): 2330, aggressive buy, 500 * 1000 = 500,000 TWD.
"""

import logging
from dataclasses import replace
from decimal import Decimal

import pytest

from app.engine import SignalDetector, TickCleaner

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
