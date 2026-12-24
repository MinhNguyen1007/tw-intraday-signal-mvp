"""Group F: the sample files in data/ meet the task requirements.

Line numbers are the ones a text editor shows: the CSV header is line 1.
"""

import json
from datetime import datetime, time, timedelta
from pathlib import Path

import pytest

from app.engine import TickCleaner, read_rows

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
