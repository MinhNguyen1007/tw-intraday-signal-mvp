"""Tests for the market so far: app/market.py, GET /market and the messages called `market`.

future: nothing from after the session time is ever given away. The most important part.
candle: prices and volumes, against hand calculations from data/ticks.csv.
quote:  last price and change of a symbol.
news:   what is published by now.
join:   the messages of /ws/alerts?market=true, and how they fit to GET /market.
again:  a second replay, a restart of the server, a broken file.

As in test_api.py the replay lives by a FakeClock, so no test waits for the time to pass.
"""

import csv
import json
import shutil
from datetime import datetime, timedelta

import pytest

from app.engine import read_rows
from app.replay import PROGRESS_INTERVAL_SEC

# The last line imports fixtures. pytest finds them by their names in this file.
from test_api import DATA, HEADER, ROW, SEVEN_ALERTS, FakeClock, all_times
from test_live import Browser
from test_api import config_file, data_dir, db_file, log_file, running, server  # noqa: F401

DAY = "2026-12-23T"

# The ten rows of data/ticks.csv that are not clean, by their line, and what is wrong with them.
DIRTY_LINES = {
    2: "at 08:58:15, before the session",
    47: "no price",
    368: "volume 0",
    614: "volume -100",
    809: "bid 0",
    1054: "ask -5",
    1282: "no bid",
    2319: "at 13:31:08, after the session",
}
FLAGGED_LINES = {
    1585: "1165 is 10.95% above 1050",
    1905: "164 is 11.35% below 185",
}


def market(server):
    response = server.client.get("/market")
    assert response.status_code == 200, response.text
    return response.json()


def symbol_in(answer, name):
    [found] = [each for each in answer["symbols"] if each["symbol"] == name]
    return found


def candle_in(answer, name, time):
    [found] = [
        candle
        for candle in symbol_in(answer, name)["candles"]
        if candle["time_tst"] == f"{DAY}{time}+08:00"
    ]
    return found


class MarketBrowser(Browser):
    """A browser that asks for the market as well."""

    async def _connect(self, scope):
        await super()._connect(scope | {"query_string": b"market=true"})


# --- Nothing from the future ----------------------------------------------


def clean_rows(path=DATA / "ticks.csv"):
    """The clean rows, chosen by their line numbers and not by the code that is tested."""
    bad = DIRTY_LINES.keys() | FLAGGED_LINES.keys()
    with open(path, encoding="utf-8", newline="") as file:
        return [row for line, row in enumerate(csv.DictReader(file), start=2) if line not in bad]


def number(text):
    value = float(text)
    return int(value) if value == int(value) else value


def expected_market(rows, news, now):
    """What GET /market may say at `now`, worked out in the slow and simple way: take only
    the rows until then, sort them into periods of five minutes, look at each."""
    known = [row for row in rows if row["timestamp_tst"] <= now]

    def volumes(some):
        shares = {"buy_volume": 0, "sell_volume": 0, "unknown_volume": 0}
        for row in some:
            price, bid, ask = (float(row[name]) for name in ("price", "bid1", "ask1"))
            side = "buy" if price >= ask else "sell" if price <= bid else "unknown"
            shares[f"{side}_volume"] += number(row["volume_shares"])
        return {"volume": sum(shares.values())} | shares

    def candle(start, some):
        prices = [number(row["price"]) for row in some]
        return {
            "time_tst": start,
            "open": prices[0],
            "high": max(prices),
            "low": min(prices),
            "close": prices[-1],
        } | volumes(some)

    symbols = []
    for name in sorted({row["symbol"] for row in known}):
        own = [row for row in known if row["symbol"] == name]
        periods = {}
        for row in own:
            time = row["timestamp_tst"]  # 2026-12-23T09:17:28+08:00
            minute = int(time[14:16]) // 5 * 5
            periods.setdefault(f"{time[:14]}{minute:02}:00+08:00", []).append(row)
        last, before = number(own[-1]["price"]), number(own[-1]["prev_close"])
        symbols.append(
            {
                "symbol": name,
                "prev_close": before,
                "last_price": last,
                "change_pct": pytest.approx((last / before - 1) * 100, abs=0.00501),
                **volumes(own),
                "candles": [candle(start, some) for start, some in periods.items()],
            }
        )
    published = sorted(
        (item for item in news if item["timestamp_tst"] <= now),
        key=lambda item: item["timestamp_tst"],
    )
    return {"symbols": symbols, "news": published}


NEWS = json.loads((DATA / "news.json").read_text(encoding="utf-8"))


def moments(minutes):
    """Session times to look at: every so many minutes, and around everything that matters."""
    times = [f"{9 + m // 60:02}:{m % 60:02}:00" for m in range(0, 270, minutes)]
    # One second before, at, and after: the first ticks, the alerts of 09:15:10 and 13:25:00,
    # a trade that ends at 09:30:22, the edge of a candle, and the news of 09:18 and 11:42.
    around = ["09:00:03", "09:15:10", "09:18:00", "09:30:22", "09:35:00", "11:42:00", "13:25:00"]
    for time in around:
        at = datetime.fromisoformat(DAY + time)
        times += [f"{at + timedelta(seconds=s):%H:%M:%S}" for s in (-1, 0, 1)]
    return sorted(set(times))


def test_future1_the_api_never_knows_more_than_the_session_time(server):
    rows = clean_rows()
    server.start()
    for time in moments(minutes=2):
        server.move_to(time)
        answer = market(server)
        now = answer["session_time_tst"]
        assert now <= f"{DAY}{time}+08:00"
        assert now == server.replay()["session_time_tst"]

        expected = expected_market(rows, NEWS, now)
        assert answer["symbols"] == expected["symbols"], time
        assert answer["news"] == expected["news"], time


@pytest.mark.parametrize("speed", [60, 600])
def test_future2_no_message_knows_more_than_the_session_time(server, speed):
    rows = clean_rows()
    browser = MarketBrowser(server)
    server.start(speed)
    server.finish()

    clock, checked = "", 0
    for message in browser.read():
        if message["type"] in ("reset", "replay"):
            clock = message["data"]["session_time_tst"] or ""
        if message["type"] != "market":
            continue
        data = message["data"]
        now = data["session_time_tst"]
        # The clock on the page is never behind what the chart shows.
        assert now <= clock

        # Only what is new is sent, but each piece must be exactly what was known then.
        expected = expected_market(rows, NEWS, now)
        for symbol in data["symbols"]:
            known = symbol_in(expected, symbol["symbol"])
            assert symbol | {"candles": []} == known | {"candles": []}
            assert symbol["candles"]
            for candle in symbol["candles"]:
                assert candle in known["candles"]
        for item in data["news"]:
            assert item in expected["news"]
        checked += 1
    assert checked > 40


def test_future3_another_afternoon_changes_nothing_in_the_morning(running, data_dir, tmp_path):
    """The strongest check, because it needs no idea of what the answer should be. After
    11:42:30 everything in both files is replaced. Until then nobody may notice."""
    cut = "11:42:30"

    def watch(name):
        with running(db_file=tmp_path / name) as server:
            browser = MarketBrowser(server)
            server.start()
            answers = []
            for time in [time for time in moments(minutes=5) if time <= cut] + [cut]:
                server.move_to(time)
                answers.append(market(server) | {"seq": None})
            messages = [m["data"] for m in browser.read() if m["type"] == "market"]
            return answers, messages

    before = watch("real.db")

    lines = (data_dir / "ticks.csv").read_text(encoding="utf-8").splitlines()
    for i, line in enumerate(lines[1:], start=1):
        time, symbol, *_ = line.split(",")
        if time > f"{DAY}{cut}+08:00":
            lines[i] = f"{time},{symbol},1111,77777,1110,1111,1111"
    (data_dir / "ticks.csv").write_text("\n".join(lines), encoding="utf-8")
    news = [
        item | {"headline": "SECRET", "body": "SECRET", "symbol": "9999"}
        if item["timestamp_tst"] > f"{DAY}{cut}+08:00"
        else item
        for item in NEWS
    ]
    (data_dir / "news.json").write_text(json.dumps(news), encoding="utf-8")

    after = watch("other.db")
    assert len(before[0]) > 40 and len(before[1]) > 100
    assert after == before
    assert "SECRET" not in json.dumps(after)
    # The files really were different: the afternoon is another one.
    with running(db_file=tmp_path / "all.db") as server:
        server.start()
        server.finish()
        assert "SECRET" in json.dumps(market(server))


def test_future4_nothing_is_known_before_the_first_replay_or_the_first_tick(server):
    nothing = {
        "session_time_tst": None,
        "session_open_tst": None,
        "session_close_tst": None,
        "candle_minutes": 5,
        "symbols": [],
        "news": [],
    }
    assert market(server) == {"seq": 0} | nothing

    server.start(speed=1)
    server.wait(2)  # the first tick is at 09:00:03
    answer = market(server)
    assert answer["session_time_tst"] == f"{DAY}09:00:00+08:00"
    assert answer["symbols"] == []  # not even which stocks will be traded


# --- Candles --------------------------------------------------------------


@pytest.mark.parametrize(
    ("symbol", "time", "prices", "volumes"),
    [
        # Lines 4 to 44, 21 ticks from 09:00:06 (1050) to 09:04:49 (1050). Highest 1060 at
        # 09:02:13, lowest 1045 at 09:00:47.
        # Buy, price >= ask: 150+150+150+200+100+250+200+200+150+100 = 1,650
        # Sell, price <= bid: 300+300+100+250+100+200+250+200 = 1,700
        # Between: 150 (09:00:33) + 250 (09:01:28) + 200 (09:01:58) = 600
        # 1,650 + 1,700 + 600 = 3,950
        ("2330", "09:00:00", (1050, 1060, 1045, 1050), (3950, 1650, 1700, 600)),
        # Lines 389 to 433, with the split order: 3 * 3,000 at the ask. Open 185.5 at 09:45:00,
        # highest 186, lowest 184.5 at 09:48:09, close 186 at 09:49:50.
        # Buy: 9,000 + 1500+1500+1000+500+500+1000+1000+500+1500+500 = 18,500
        # Sell: 500+1500+500+1000+1000+1000+500 = 6,000
        # Between: 1000 (09:45:50) + 1000 (09:46:45) + 1000 (09:47:29) + 500 (09:47:57) = 3,500
        # 18,500 + 6,000 + 3,500 = 28,000
        ("2317", "09:45:00", (185.5, 186, 184.5, 186), (28000, 18500, 6000, 3500)),
        # Lines 605 to 647. Line 614 is dirty (-100 shares) and is not counted: 22 of 23 ticks.
        # Buy: 250+200+100+150+200+150+150+250+150+150 = 1,750
        # Sell: 250+300+150+100+150+150+250+250+250+250+100+150 = 2,350
        # 1,750 + 2,350 = 4,100. With the dirty tick it would be 4,000.
        ("2330", "10:10:00", (1060, 1070, 1055, 1065), (4100, 1750, 2350, 0)),
        # Lines 1550 to 1590. Line 1585 at 1165 is flagged, so the highest price is 1080.
        # Buy: 250+100+300+100+200+150+100+200+250 = 1,650
        # Sell: 300+250+100+100+100+100+250+200 = 1,400
        # Between: 100+300+100+100 = 600
        # 1,650 + 1,400 + 600 = 3,650. With the flagged tick it would be 3,850.
        ("2330", "12:00:00", (1070, 1080, 1065, 1065), (3650, 1650, 1400, 600)),
    ],
)
def test_candle1_against_hand_calculations(server, symbol, time, prices, volumes):
    server.start()
    server.finish()

    assert candle_in(market(server), symbol, time) == {
        "time_tst": f"{DAY}{time}+08:00",
        **dict(zip(("open", "high", "low", "close"), prices)),
        **dict(zip(("volume", "buy_volume", "sell_volume", "unknown_volume"), volumes)),
    }


def test_candle2_all_candles_together_are_all_clean_ticks(server):
    server.start()
    server.finish()

    shares = {"2317": 0, "2330": 0}
    for row in clean_rows():
        shares[row["symbol"]] += int(row["volume_shares"])
    assert shares == {"2317": 1155000, "2330": 239150}

    for name, total in shares.items():
        symbol = symbol_in(market(server), name)
        assert len(symbol["candles"]) == 54  # 4.5 hours = 270 minutes, 270 / 5 = 54
        assert sum(candle["volume"] for candle in symbol["candles"]) == total
        for side in ("volume", "buy_volume", "sell_volume", "unknown_volume"):
            assert symbol[side] == sum(candle[side] for candle in symbol["candles"])


def test_candle3_the_last_candle_grows_with_every_tick(server):
    server.start()
    seen = []
    for time in ("09:00:06", "09:00:20", "09:00:33", "09:00:47"):
        server.move_to(time)
        candle = candle_in(market(server), "2330", "09:00:00")
        seen.append([candle[name] for name in ("open", "high", "low", "close", "volume")])
    # 1050 (150 shares), 1055 (300), 1050 (150), 1045 (300)
    assert seen == [
        [1050, 1050, 1050, 1050, 150],
        [1050, 1055, 1050, 1055, 450],
        [1050, 1055, 1050, 1050, 600],
        [1050, 1055, 1045, 1045, 900],
    ]


def ticks(*rows):
    """A ticks.csv with (time, price, shares) of 2330, always bought at the ask."""
    lines = [f"{DAY}{t}+08:00,2330,{price},{n},{price - 5},{price},1050\n" for t, price, n in rows]
    return HEADER + "".join(lines)


def test_candle4_where_one_candle_ends_and_the_next_begins(server, data_dir):
    content = ticks(
        ("09:04:59", 1000, 1),
        ("09:05:00", 1010, 2),
        # Nobody trades from 09:10 to 13:25.
        ("13:25:00", 1020, 4),
        # The session ends with this second. There is no candle that begins at 13:30.
        ("13:30:00", 1030, 8),
    )
    (data_dir / "ticks.csv").write_text(content, encoding="utf-8")
    server.start()
    server.finish()

    [symbol] = market(server)["symbols"]
    assert [
        (candle["time_tst"][11:16], candle["open"], candle["close"], candle["volume"])
        for candle in symbol["candles"]
    ] == [("09:00", 1000, 1000, 1), ("09:05", 1010, 1010, 2), ("13:25", 1020, 1030, 12)]


def test_candle5_every_speed_gives_the_same_market(server):
    results = []
    for speed in (60, 600, 1000000):
        server.start(speed)
        server.finish()
        results.append(market(server) | {"seq": None})
    assert results[0] == results[1] == results[2]


# --- The quote of a symbol ------------------------------------------------


def test_quote1_last_price_and_change_against_hand_calculations(server):
    server.start()

    server.move_to("09:15:10")
    # 1055 / 1050 - 1 = 0.0047619, so +0.48%
    first = symbol_in(market(server), "2330")
    assert (first["last_price"], first["prev_close"], first["change_pct"]) == (1055, 1050, 0.48)

    server.move_to("09:00:00")  # the past stays the past
    server.move_to("09:17:14")
    # 1045 / 1050 - 1 = -0.0047619
    assert symbol_in(market(server), "2330")["change_pct"] == -0.48

    server.finish()
    # The last ticks are 1080 at 13:29:40 and 189 at 13:29:42. The one of 2317 at 13:31:08 has
    # the same price, but 6,000 shares that are not counted, see candle2.
    # 1080 / 1050 - 1 = 0.0285714; 189 / 185 - 1 = 0.0216216
    quotes = {each["symbol"]: each for each in market(server)["symbols"]}
    assert (quotes["2330"]["last_price"], quotes["2330"]["change_pct"]) == (1080, 2.86)
    assert (quotes["2317"]["last_price"], quotes["2317"]["change_pct"]) == (189, 2.16)


def test_quote2_the_symbols_have_a_fixed_order(server):
    # 2317 trades first, at 09:00:03, but the order must not depend on that.
    server.start()
    server.move_to("09:01:00")
    assert [each["symbol"] for each in market(server)["symbols"]] == ["2317", "2330"]


def test_quote3_without_a_price_of_yesterday_there_is_no_change(server, data_dir):
    # 0 yesterday and 0 today is no abnormal move, so the tick counts as clean. Dividing by
    # yesterday would stop the replay.
    row = ROW.replace("2330,1055.00", "2330,0").replace(",1050.00\n", ",0\n")
    (data_dir / "ticks.csv").write_text(HEADER + row, encoding="utf-8")
    server.start()
    server.finish()
    assert server.replay()["clean_ticks"] == 1
    assert market(server)["symbols"][0]["change_pct"] is None


# --- News -----------------------------------------------------------------


def ids(answer):
    return [item["id"] for item in answer["news"]]


def test_news1_appears_when_the_session_reaches_its_time(server):
    server.start()
    server.move_to("09:00:01")
    assert ids(market(server)) == ["N01", "N07"]  # 08:45 and 08:50, before the session

    # N04 is from 09:18:00. The last tick before is at 09:17:56, the next one at 09:18:08.
    server.move_to("09:17:59")
    assert ids(market(server)) == ["N01", "N07", "N02", "N03"]
    server.move_to("09:18:08")
    assert ids(market(server)) == ["N01", "N07", "N02", "N03", "N04"]

    server.finish()
    # Not N06 (13:45) and not N12 (14:10): they came out after the session.
    assert ids(market(server)) == [
        *["N01", "N07", "N02", "N03", "N04"],  # until 09:18
        *["N08", "N09", "N10", "N11", "N05"],  # 09:40, 09:50, 11:00, 11:42, 12:25
    ]


def test_news2_has_everything_a_reader_needs(server):
    server.start()
    server.move_to("09:00:01")
    first = market(server)["news"][0]
    assert first == NEWS[0]
    assert set(first) == {"id", "timestamp_tst", "symbol", "language", "headline", "body"}


def test_news3_times_in_another_timezone_are_given_in_tst(server, data_dir):
    items = [
        NEWS[0] | {"id": "UTC", "timestamp_tst": "2026-12-23T01:10:00Z"},  # 09:10 in Taipei
        # Without a timezone nobody can tell when that was, so it is left out as in the reports.
        NEWS[0] | {"id": "NAIVE", "timestamp_tst": "2026-12-23T08:00:00"},
    ]
    (data_dir / "news.json").write_text(json.dumps(items), encoding="utf-8")
    server.start()
    server.move_to("09:09:59")
    assert ids(market(server)) == []
    server.finish()
    assert ids(market(server)) == ["UTC"]
    answer = market(server)
    assert answer["news"][0]["timestamp_tst"] == "2026-12-23T09:10:00+08:00"
    assert all(time.utcoffset() == timedelta(hours=8) for time in all_times(answer))


# --- The messages ---------------------------------------------------------


def merged(loaded, messages):
    """What a browser shows: the market it has loaded, then every newer message. Whoever loads
    it between two messages gets some candles and news twice, so all is sorted in by its key."""
    shown = {name: loaded[name] for name in loaded if name != "seq"}
    for message in messages:
        if message["seq"] <= loaded["seq"]:
            continue
        if message["type"] == "reset":
            shown = dict.fromkeys(shown) | {"symbols": [], "news": [], "candle_minutes": 5}
        elif message["type"] == "market":
            new = message["data"]
            symbols = {each["symbol"]: each for each in shown["symbols"]}
            for symbol in new["symbols"]:
                old = symbols.get(symbol["symbol"], {"candles": []})["candles"]
                candles = {candle["time_tst"]: candle for candle in old + symbol["candles"]}
                symbols[symbol["symbol"]] = symbol | {
                    "candles": [candles[time] for time in sorted(candles)]
                }
            news = {item["id"]: item for item in shown["news"] + new["news"]}
            shown = new | {
                "symbols": [symbols[name] for name in sorted(symbols)],
                "news": list(news.values()),
            }
    return shown


def test_join1_a_browser_can_join_at_any_time_without_a_gap_or_a_double(server):
    browser = MarketBrowser(server)
    loaded = [market(server)]
    server.start()
    for time in moments(minutes=7):
        server.move_to(time)
        loaded.append(market(server))
    server.finish()

    messages, now = browser.read(), market(server)
    del now["seq"]
    for answer in loaded:
        assert merged(answer, messages) == now


def test_join2_the_market_is_sent_at_most_twice_a_second(server):
    browser = MarketBrowser(server)
    assert PROGRESS_INTERVAL_SEC == 0.5
    for speed in (60, 600):
        server.start(speed)
        server.finish()
        messages = browser.read()
        count = sum(m["type"] == "market" for m in messages)
        # 60x: 16,200 / 60 = 270 s, so at most 540 and one for the end. 600x: 27 s, 54 and one.
        # Both days are in the list after the second round: 541 + 55.
        limit = 541 if speed == 60 else 541 + 55
        assert limit / 2 < count <= limit


def test_join3_a_message_brings_only_what_is_new(server):
    browser = MarketBrowser(server)
    server.start(speed=60)
    server.finish()
    messages = [m for m in browser.read() if m["type"] == "market"]
    # Half a second at 60x is 30 s of the session: the current candle, sometimes the next one.
    assert max(len(s["candles"]) for m in messages for s in m["data"]["symbols"]) == 2
    assert max(len(json.dumps(message)) for message in messages) < 3000
    news = [item["id"] for message in messages for item in message["data"]["news"]]
    assert len(news) == len(set(news)) == 10  # each once


def test_join4_the_market_has_its_place_in_the_common_seq(server):
    old, new = Browser(server), MarketBrowser(server)
    server.start()
    server.finish()

    seqs = [message["seq"] for message in new.read()]
    assert seqs == sorted(set(seqs))
    # Who does not ask for the market gets exactly what there was before it existed.
    everything_else = [text for text in new.texts() if json.loads(text)["type"] != "market"]
    assert old.texts() == everything_else
    assert {message["type"] for message in old.read()} == {"reset", "replay", "alert"}


def test_join5_the_same_seq_means_the_same_answer(server):
    server.start()
    seen = {}
    for second in range(60):
        server.move_to(f"09:15:{second:02}")
        answer = market(server)
        assert seen.setdefault(answer["seq"], answer) == answer
        assert server.get()["seq"] == answer["seq"]
    assert len(seen) > 10


# --- A second replay, a restart, a broken file ----------------------------


def test_again1_a_new_replay_starts_with_an_empty_market(server):
    browser = MarketBrowser(server)
    server.start()
    server.finish()
    first = market(server)
    before = len(browser.read())

    server.start()
    answer = market(server)
    assert answer["session_time_tst"] == f"{DAY}09:00:00+08:00"
    assert (answer["symbols"], ids(answer)) == ([], ["N01", "N07"])  # published before 09:00
    # The first message is the reset. Nothing of the old day may come after it.
    server.move_to("09:00:07")
    reset, *rest = browser.read()[before:]
    assert reset["type"] == "reset"
    assert all(m["data"]["session_time_tst"] < f"{DAY}09:01" for m in rest)

    server.finish()
    assert market(server) | {"seq": 0} == first | {"seq": 0}


@pytest.mark.parametrize("session_time", ["09:20:00", "12:10:00", "13:30:00"])
def test_again2_the_market_is_still_there_after_a_restart(running, session_time):
    with running() as server:
        server.start()
        server.play_until(session_time)
        before = market(server)
    assert before["symbols"]

    with running() as server:
        # The seq has grown if the replay was interrupted, because its status has changed.
        assert market(server) | {"seq": 0} == before | {"seq": 0}


def test_again3_a_killed_server_shows_the_market_of_its_last_save(running, db_file, tmp_path):
    copy = tmp_path / "after_the_power_cut.db"
    with running() as server:
        server.start()
        server.play_until("09:20:00")
        shutil.copy(db_file, copy)  # exactly what is on the disk at this moment

    with running(db_file=copy) as server:
        # Saved when the first alert was bought at 09:15:12. The chart must not be ahead of
        # the clock.
        answer = market(server)
        now = f"{DAY}09:15:12+08:00"
        assert answer["session_time_tst"] == server.replay()["session_time_tst"] == now
        assert {k: answer[k] for k in ("symbols", "news")} == expected_market(
            clean_rows(), NEWS, now
        )


@pytest.mark.parametrize(
    ("name", "change"),
    [
        ("ticks.csv", None),
        ("news.json", None),
        # Another day than the one that was replayed: 100 rows are missing at the start.
        ("ticks.csv", lambda text: "\n".join([HEADER.strip(), *text.splitlines()[101:]])),
        # The same times, but line 4 is not clean any more: it has no volume.
        ("ticks.csv", lambda text: text.replace("1050.00,150,1045", "1050.00,0,1045", 1)),
        # The same number of rows, but an hour later than the saved session time allows.
        ("ticks.csv", lambda text: text.replace("T09:1", "T10:1")),
    ],
    ids=["no ticks", "no news", "other rows", "other counts", "other times"],
)
def test_again4_a_changed_file_gives_no_chart_rather_than_a_wrong_one(
    running, data_dir, caplog, name, change
):
    with running() as server:
        server.start()
        server.play_until("09:20:00")

    path = data_dir / name
    if change:
        path.write_text(change(path.read_text(encoding="utf-8")), encoding="utf-8")
    else:
        path.unlink()

    with running() as server:
        assert market(server)["symbols"] == []
        assert "no chart of the last replay" in caplog.text
        # Everything else is as before, and a new replay needs no other help.
        assert server.alert_ids() == SEVEN_ALERTS[:1]


def test_again5_a_failed_replay_has_no_market(server, data_dir):
    server.start()
    server.finish()
    (data_dir / "ticks.csv").unlink()
    server.start()
    server.wait(1)
    assert server.replay()["status"] == "FAILED"
    assert market(server)["symbols"] == []


def test_again6_the_chart_does_not_slow_the_replay_down(running):
    # Three browsers with a chart, and a computer that always wakes up 15 ms late.
    with running(FakeClock(lag=0.015)) as server:
        browsers = [MarketBrowser(server) for _ in range(3)]
        server.start(speed=600)
        server.wait(27.1)  # 16,200 / 600 = 27 s
        assert server.replay()["status"] == "FINISHED"
        assert all(browser.closed_with is None for browser in browsers)


def test_bad_lines_are_the_ones_the_engine_skips(config):
    """The tests above trust the two lists at the top of this file. So check them."""
    from app.engine import TickCleaner

    cleaner, skipped = TickCleaner(config), set()
    for line, row in read_rows(DATA / "ticks.csv"):
        if cleaner.process(row, line) is None:
            skipped.add(line)
    assert skipped == DIRTY_LINES.keys() | FLAGGED_LINES.keys()
