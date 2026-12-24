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
