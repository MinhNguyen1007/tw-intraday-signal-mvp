"""Group F: the sample files in data/ meet the task requirements.

Line numbers are the ones a text editor shows: the CSV header is line 1.
"""

import json
from datetime import datetime, time, timedelta
from pathlib import Path

import pytest

from app.engine import SignalDetector, TickCleaner, read_rows

DATA = Path(__file__).resolve().parent.parent / "data"

DIRTY_LINES = {2, 47, 368, 614, 809, 1054, 1282, 2319}
FLAGGED_LINES = {1585, 1905}


@pytest.fixture
def cleaner(config):
    return TickCleaner(config)


@pytest.fixture
def ticks(cleaner):
    """Clean ticks of the sample file, keyed by CSV line number."""
    cleaned = (cleaner.process(row, line) for line, row in read_rows(DATA / "ticks.csv"))
    return {tick.line: tick for tick in cleaned if tick is not None}


def test_f1_two_symbols_over_the_full_session(ticks):
    assert len(ticks) >= 2000
    assert {tick.symbol for tick in ticks.values()} == {"2330", "2317"}

    for symbol in ("2330", "2317"):
        clocks = [t.timestamp.time() for t in ticks.values() if t.symbol == symbol]
        assert min(clocks) < time(9, 1)
        assert max(clocks) > time(13, 29)


def test_f2_counts_and_removed_lines(cleaner, ticks):
    # 2318 data rows - 8 dirty - 2 flagged = 2308 clean
    assert cleaner.dirty_count == 8
    assert cleaner.flagged_count == 2
    assert cleaner.clean_count == 2308

    all_lines = set(range(2, 2320))
    assert all_lines - set(ticks) == DIRTY_LINES | FLAGGED_LINES


def test_f3_contains_a_large_print(config, ticks):
    tick = ticks[133]

    # 1055 * 1500 = 1582500
    assert tick.side == "BUY_AGGRESSIVE"
    assert tick.notional_twd == 1582500
    assert tick.notional_twd >= config.notional_threshold_twd


def test_f4_contains_a_split_order_cluster(config, ticks):
    cluster = [ticks[line] for line in (389, 390, 391)]

    # 185.5 * 3000 = 556500, twice; 186 * 3000 = 558000
    # 556500 + 556500 + 558000 = 1671000
    assert [tick.notional_twd for tick in cluster] == [556500, 556500, 558000]
    assert sum(tick.notional_twd for tick in cluster) == 1671000
    assert 1671000 >= config.split_total_twd

    # 09:45:00 -> 09:45:07 = 7 seconds
    assert cluster[-1].timestamp - cluster[0].timestamp == timedelta(seconds=7)
    assert {(tick.symbol, tick.side) for tick in cluster} == {("2317", "BUY_AGGRESSIVE")}


def test_f5_news_file(ticks):
    news = json.loads((DATA / "news.json").read_text(encoding="utf-8"))

    assert len(news) >= 10
    assert len({item["id"] for item in news}) == len(news)
    assert {item["language"] for item in news} == {"en", "zh-TW"}
    for item in news:
        assert set(item) == {
            "id",
            "timestamp_tst",
            "symbol",
            "language",
            "headline",
            "body",
        }
        assert datetime.fromisoformat(item["timestamp_tst"]).tzinfo is not None

    # Line 133 is the 2330 large print at 09:15:10, so it will raise an alert.
    alert = ticks[133]
    later = [
        item["id"]
        for item in news
        if item["symbol"] == alert.symbol
        and datetime.fromisoformat(item["timestamp_tst"]) > alert.timestamp
    ]
    assert len(later) >= 2


def test_f6_ticks_are_in_time_order(ticks):
    """The sliding window and the cooldown rely on this."""
    times = [tick.timestamp for tick in ticks.values()]

    assert times == sorted(times)


def test_f7_alerts_of_the_sample_day(config, ticks):
    detector = SignalDetector(config)
    alerts = [alert for tick in ticks.values() for alert in detector.process(tick)]

    found = [
        (f"{a.timestamp:%H:%M:%S}", a.symbol, a.side, a.rule_type, a.notional_twd) for a in alerts
    ]
    assert found == [
        # line 133: 1055 * 1500 = 1,582,500
        ("09:15:10", "2330", "BUY_AGGRESSIVE", "LARGE_PRINT", 1582500),
        # lines 389-391: 556,500 + 556,500 + 558,000 = 1,671,000
        ("09:45:07", "2317", "BUY_AGGRESSIVE", "SPLIT_ORDER", 1671000),
        # line 690: 1060 * 2000 = 2,120,000
        ("10:20:00", "2330", "SELL_AGGRESSIVE", "LARGE_PRINT", 2120000),
        # lines 1078-1081: 188 * 2500 = 470,000; 188 * 2000 = 376,000;
        # 187.5 * 2500 = 468,750. Three prints make only 1,314,750, so the
        # fourth is needed: + 187.5 * 2000 = 375,000 -> 1,689,750
        ("11:05:18", "2317", "SELL_AGGRESSIVE", "SPLIT_ORDER", 1689750),
        # line 1378: 189 * 6000 = 1,134,000
        ("11:40:00", "2317", "BUY_AGGRESSIVE", "LARGE_PRINT", 1134000),
        # lines 1805, 1807, 1808: 1070 * 500 = 535,000 twice; 1075 * 500 = 537,500
        # 535,000 + 535,000 + 537,500 = 1,607,500
        ("12:30:09", "2330", "BUY_AGGRESSIVE", "SPLIT_ORDER", 1607500),
        # line 2277: 1080 * 1000 = 1,080,000
        ("13:25:00", "2330", "BUY_AGGRESSIVE", "LARGE_PRINT", 1080000),
    ]

    # Line 136: 1060 * 1200 = 1,272,000 at 09:15:25, only 15 s after line 133.
    assert detector.suppressed_count == 1


@pytest.fixture
def rows():
    return list(read_rows(DATA / "ticks.csv"))


def test_f8_simulated_trades_of_the_sample_day(rows, run_engine):
    found = []
    for payload in run_engine(rows):
        simulation = payload["simulation"]
        alert_time, entry_time, exit_time = (
            text and text[11:19]  # keep only the clock
            for text in (
                payload["timestamp_tst"],
                simulation["entry_time_tst"],
                simulation["exit_time_tst"],
            )
        )
        found.append(
            (
                alert_time,
                payload["symbol"],
                (entry_time, simulation["entry_price"]),
                (exit_time, simulation["exit_price"], simulation["exit_reason"]),
                (simulation["gross_return_pct"], simulation["net_return_pct"]),
            )
        )

    not_simulated = ((None, None), (None, None, None), (None, None))
    # paid = ask * 1.0005 * 1.000855, got = bid * 0.9995 * 0.996145 (see group M)
    assert found == [
        # 1050 / 1060 - 1; 1045.429274 / 1061.436753 - 1
        (
            "09:15:10",
            "2330",
            ("09:15:12", 1060),
            ("09:30:22", 1050, "HOLD_ELAPSED"),
            (-0.9434, -1.5081),
        ),
        # 185 / 186.5 - 1; 184.194682 / 186.752787 - 1
        (
            "09:45:07",
            "2317",
            ("09:45:09", 186.5),
            ("10:00:10", 185, "HOLD_ELAPSED"),
            (-0.8043, -1.3698),
        ),
        ("10:20:00", "2330", *not_simulated),
        ("11:05:18", "2317", *not_simulated),
        # 188.5 / 189.5 - 1; 187.679446 / 189.756854 - 1
        (
            "11:40:00",
            "2317",
            ("11:40:02", 189.5),
            ("11:55:08", 188.5, "HOLD_ELAPSED"),
            (-0.5277, -1.0948),
        ),
        # 1075 / 1080 - 1; 1070.320447 / 1081.463862 - 1
        (
            "12:30:09",
            "2330",
            ("12:30:11", 1080),
            ("12:45:19", 1075, "HOLD_ELAPSED"),
            (-0.4630, -1.0304),
        ),
        # 13:25:02 + 15 minutes is after the close, so the last tick is used.
        # 1080 / 1085 - 1; 1075.298682 / 1086.470639 - 1
        (
            "13:25:00",
            "2330",
            ("13:25:02", 1085),
            ("13:29:40", 1080, "SESSION_END"),
            (-0.4608, -1.0283),
        ),
    ]


def as_known_at(payload, now):
    """Take a payload of the finished day and hide everything that came after `now`."""
    simulation = dict(payload["simulation"])
    if simulation["status"] == "NOT_SIMULATED":
        return payload

    entered = simulation["entry_time_tst"] and simulation["entry_time_tst"] <= now
    # The last tick of the day is only known to be the last once the day is over.
    sold = simulation["exit_reason"] == "HOLD_ELAPSED" and simulation["exit_time_tst"] <= now
    if not sold:
        for name in ("exit_time_tst", "exit_price", "exit_reason"):
            simulation[name] = None
        simulation["gross_return_pct"] = simulation["net_return_pct"] = None
        simulation["status"] = "OPEN"
    if not entered:
        simulation["entry_time_tst"] = simulation["entry_price"] = None
        simulation["status"] = "PENDING_ENTRY"
    return payload | {"simulation": simulation}


def test_f9_cutting_the_day_anywhere_does_not_change_the_past(rows, run_engine):
    """All times share one format and offset, so they can be compared as text."""
    full_day = run_engine(rows)

    # Every 100th tick, plus one second before, at and after every event of the day.
    cuts = {row["timestamp_tst"] for _, row in rows[1::100]}
    for payload in full_day:
        simulation = payload["simulation"]
        for text in (
            payload["timestamp_tst"],
            simulation["entry_time_tst"],
            simulation["exit_time_tst"],
        ):
            if text:
                moment = datetime.fromisoformat(text)
                cuts |= {(moment + timedelta(seconds=s)).isoformat() for s in (-1, 0, 1)}

    seen = set()
    for now in sorted(cuts):
        so_far = run_engine([row for row in rows if row[1]["timestamp_tst"] <= now], close=False)

        assert so_far == [as_known_at(p, now) for p in full_day if p["timestamp_tst"] <= now], now
        seen |= {payload["simulation"]["status"] for payload in so_far}

    # The cuts really did land in every stage of a trade.
    assert seen == {"PENDING_ENTRY", "OPEN", "CLOSED", "NOT_SIMULATED"}
