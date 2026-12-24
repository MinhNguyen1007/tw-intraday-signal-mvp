"""Groups A-D and E2: cleaning, flagging and classifying a single tick.

Default row (see conftest): 2330, price 1055, 1500 shares, bid 1050, ask 1055,
prev_close 1050, at 09:15:10 TST. Each test changes only what it is about.
"""

import logging
from dataclasses import replace
from decimal import Decimal

import pytest

from app.engine import TickCleaner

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
