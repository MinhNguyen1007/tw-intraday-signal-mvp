"""Tests for the candles of one minute: GET /market?minute_candles=true and its messages.

future: no minute from after the session time is ever given away. The most important part.
minute: against hand calculations from data/ticks.csv, and against the candles of five minutes.
old:    who does not ask for the minutes gets exactly what there was before they existed.
join:   the messages of /ws/alerts?market=true&minute_candles=true.
again:  a restart of the server.

The market itself has its tests in test_market.py, which know nothing of the minutes.
"""

import json

import pytest

from test_api import HEADER
from test_live import Browser
from test_market import (
    DAY,
    NEWS,
    MarketBrowser,
    clean_rows,
    expected_market,
    market,
    moments,
    number,
    symbol_in,
    ticks,
)

# pytest finds these fixtures by their names in this file.
from test_api import config_file, data_dir, db_file, log_file, running, server  # noqa: F401

VOLUMES = ("volume", "buy_volume", "sell_volume", "unknown_volume")


def with_minutes(server):
    response = server.client.get("/market?minute_candles=true")
    assert response.status_code == 200, response.text
    return response.json()


class MinuteBrowser(Browser):
    """A browser that asks for the market with the candles of one minute."""

    async def _connect(self, scope):
        await super()._connect(scope | {"query_string": b"market=true&minute_candles=true"})


def expected_minutes(rows, now):
    """The candles of one minute that may be known at `now`, by symbol. Worked out in the slow and
    simple way: only the rows until then, one list for each minute, and a look at each list."""
    minutes = {}
    for row in rows:
        time = row["timestamp_tst"]  # 2026-12-23T09:17:28+08:00
        if time <= now:
            own = minutes.setdefault(row["symbol"], {})
            own.setdefault(f"{time[:16]}:00+08:00", []).append(row)

    def candle(start, some):
        prices = [number(row["price"]) for row in some]
        shares = {"buy_volume": 0, "sell_volume": 0, "unknown_volume": 0}
        for row in some:
            price, bid, ask = (float(row[name]) for name in ("price", "bid1", "ask1"))
            side = "buy" if price >= ask else "sell" if price <= bid else "unknown"
            shares[f"{side}_volume"] += number(row["volume_shares"])
        return {
            "time_tst": start,
            "open": prices[0],
            "high": max(prices),
            "low": min(prices),
            "close": prices[-1],
            "volume": sum(shares.values()),
        } | shares

    return {
        name: [candle(start, some) for start, some in own.items()] for name, own in minutes.items()
    }


def minute_candles(answer):
    return {symbol["symbol"]: symbol["minute_candles"] for symbol in answer["symbols"]}


def without_minutes(answer):
    symbols = [
        {name: symbol[name] for name in symbol if name != "minute_candles"}
        for symbol in answer["symbols"]
    ]
    return answer | {"symbols": symbols}


# --- Nothing from the future ----------------------------------------------


def test_future1_the_api_never_knows_a_minute_after_the_session_time(server):
    rows = clean_rows()
    server.start()
    for time in moments(minutes=2):
        server.move_to(time)
        answer = with_minutes(server)
        now = answer["session_time_tst"]
        assert now <= f"{DAY}{time}+08:00"
        assert minute_candles(answer) == expected_minutes(rows, now), time


@pytest.mark.parametrize("speed", [60, 600])
def test_future2_no_message_knows_a_minute_after_the_session_time(server, speed):
    rows = clean_rows()
    browser = MinuteBrowser(server)
    server.start(speed)
    server.finish()

    clock, checked = "", 0
    for message in browser.read():
        data = message["data"]
        if message["type"] in ("reset", "replay"):
            clock = data["session_time_tst"] or ""
        if message["type"] != "market":
            continue
        now = data["session_time_tst"]
        assert now <= clock

        expected = expected_minutes(rows, now)
        for name, candles in minute_candles(data).items():
            assert candles  # a symbol is only sent if it has traded
            for candle in candles:
                assert candle in expected[name]
        checked += 1
    assert checked > 40


def test_future3_another_afternoon_changes_no_minute_of_the_morning(running, data_dir, tmp_path):
    """After 11:42:30 every tick is replaced. Until then nobody may notice."""
    cut = "11:42:30"

    def watch(name):
        with running(db_file=tmp_path / name) as server:
            browser = MinuteBrowser(server)
            server.start()
            answers = []
            for time in [time for time in moments(minutes=5) if time <= cut] + [cut]:
                server.move_to(time)
                answers.append(with_minutes(server) | {"seq": None})
            return answers, [m["data"] for m in browser.read() if m["type"] == "market"]

    before = watch("real.db")
    lines = (data_dir / "ticks.csv").read_text(encoding="utf-8").splitlines()
    for i, line in enumerate(lines[1:], start=1):
        time, symbol, *_ = line.split(",")
        if time > f"{DAY}{cut}+08:00":
            lines[i] = f"{time},{symbol},1111,77777,1110,1111,1111"
    (data_dir / "ticks.csv").write_text("\n".join(lines), encoding="utf-8")

    after = watch("other.db")
    assert len(before[0]) > 40 and len(before[1]) > 100
    assert after == before
    # The file really was different: the afternoon is another one.
    with running(db_file=tmp_path / "all.db") as server:
        server.start()
        server.finish()
        assert minute_candles(with_minutes(server))["2330"][-1]["close"] == 1111


def test_future4_before_the_first_tick_there_is_no_symbol(server):
    assert with_minutes(server) == market(server)
    server.start(speed=1)
    server.wait(2)  # the first tick is at 09:00:03
    assert with_minutes(server)["symbols"] == []


# --- The candles ----------------------------------------------------------


@pytest.mark.parametrize(
    ("symbol", "minute", "prices", "volumes"),
    [
        # Lines 133 to 140, with the large print of 09:15:10. In time order:
        #   1055 at the ask 1055: buy 1,500     1055 at the bid 1055: sell 100
        #   1060 at the ask 1060: buy 1,200     1055 at the bid 1055: sell 100
        #   1055 at the ask 1055: buy 100
        # Buy 1,500 + 1,200 + 100 = 2,800. Sell 100 + 100 = 200. 2,800 + 200 = 3,000
        ("2330", "09:15", (1055, 1060, 1055, 1055), (3000, 2800, 200, 0)),
        # Lines 389 to 398, with the split order: 185.5, 185.5 and 186 at the ask, 3,000 each.
        # Then 186 at the bid: sell 500; 185.5 at the bid: sell 1,500; 185.5 at the ask: buy
        # 1,500; and 185 between 184.5 and 185.5: unknown 1,000.
        # Buy 3 * 3,000 + 1,500 = 10,500. Sell 500 + 1,500 = 2,000.
        # 10,500 + 2,000 + 1,000 = 13,500
        ("2317", "09:45", (185.5, 186, 185, 185), (13500, 10500, 2000, 1000)),
        # Lines 614 to 622. Line 614 is dirty (-100 shares), so the minute has 4 of 5 ticks.
        # 1060 at the ask: buy 100; 1065 at the bid: sell 100; 1070 at the ask: buy 150; 1065 at
        # the bid: sell 150. Buy 100 + 150 = 250, sell 100 + 150 = 250, together 500.
        ("2330", "10:11", (1060, 1070, 1060, 1065), (500, 250, 250, 0)),
        # Lines 1584 to 1590. Line 1585 at 1165 is flagged, so the highest price is 1080.
        # 1080, 1070, 1075 at the ask: buy 100 + 200 + 250 = 550. 1065 at the bid: sell 200.
        # 550 + 200 = 750. With the flagged tick it would be 950.
        ("2330", "12:04", (1080, 1080, 1065, 1065), (750, 550, 200, 0)),
    ],
)
def test_minute1_against_hand_calculations(server, symbol, minute, prices, volumes):
    server.start()
    server.finish()

    time = f"{DAY}{minute}:00+08:00"
    [candle] = [c for c in minute_candles(with_minutes(server))[symbol] if c["time_tst"] == time]
    assert candle == {
        "time_tst": time,
        **dict(zip(("open", "high", "low", "close"), prices)),
        **dict(zip(VOLUMES, volumes)),
    }


def test_minute2_minutes_five_minutes_and_clean_ticks_have_the_same_volume(server):
    server.start()
    server.finish()

    shares = {"2317": 0, "2330": 0}
    for row in clean_rows():
        shares[row["symbol"]] += int(row["volume_shares"])
    assert shares == {"2317": 1155000, "2330": 239150}

    for name, total in shares.items():
        symbol = symbol_in(with_minutes(server), name)
        assert len(symbol["minute_candles"]) == 270  # both trade in every minute of 4.5 hours
        assert sum(candle["volume"] for candle in symbol["minute_candles"]) == total
        for side in VOLUMES:
            of_minutes = sum(candle[side] for candle in symbol["minute_candles"])
            assert of_minutes == sum(candle[side] for candle in symbol["candles"]) == symbol[side]


@pytest.mark.parametrize("until", ["09:03:20", "11:17:45", "13:30:00"])
def test_minute3_five_minutes_put_together_are_the_candle_of_five_minutes(server, until):
    server.start()
    server.move_to(until)

    for symbol in with_minutes(server)["symbols"]:
        together = {}
        for candle in symbol["minute_candles"]:
            time = candle["time_tst"]
            start = f"{time[:14]}{int(time[14:16]) // 5 * 5:02}:00+08:00"
            together.setdefault(start, []).append(candle)
        assert [
            {
                "time_tst": start,
                "open": some[0]["open"],
                "high": max(candle["high"] for candle in some),
                "low": min(candle["low"] for candle in some),
                "close": some[-1]["close"],
            }
            | {side: sum(candle[side] for candle in some) for side in VOLUMES}
            for start, some in together.items()
        ] == symbol["candles"]


def test_minute4_where_a_minute_ends_and_what_a_minute_without_a_tick_is(server, data_dir):
    content = ticks(
        ("09:00:59", 1000, 1),
        ("09:01:00", 1010, 2),
        # Nobody trades from 09:02 to 09:04, and then not before the last minute.
        ("09:04:30", 1015, 4),
        ("13:29:00", 1020, 8),
        # The session ends with this second. There is no candle that begins at 13:30.
        ("13:30:00", 1030, 16),
    )
    (data_dir / "ticks.csv").write_text(content, encoding="utf-8")
    server.start()
    server.finish()

    assert [
        (candle["time_tst"][11:16], candle["open"], candle["close"], candle["volume"])
        for candle in minute_candles(with_minutes(server))["2330"]
    ] == [
        ("09:00", 1000, 1000, 1),
        ("09:01", 1010, 1010, 2),
        ("09:04", 1015, 1015, 4),
        ("13:29", 1020, 1030, 24),
    ]


def test_minute5_every_speed_gives_the_same_minutes(server):
    results = []
    for speed in (60, 600, 1000000):
        server.start(speed)
        server.finish()
        results.append(minute_candles(with_minutes(server)))
    assert results[0] == results[1] == results[2]


# --- Who does not ask for them --------------------------------------------


def test_old1_the_market_without_minutes_is_what_it_was(server):
    server.start()
    for time in moments(minutes=30):
        server.move_to(time)
        old, new = market(server), with_minutes(server)
        assert "minute_candles" not in json.dumps(old)
        # A report that is finished between the two requests changes nothing but the seq.
        assert old | {"seq": None} == without_minutes(new) | {"seq": None}
        now = old["session_time_tst"]
        assert {name: old[name] for name in ("symbols", "news")} == expected_market(
            clean_rows(), NEWS, now
        )


def test_old2_the_messages_without_minutes_are_what_they_were(server):
    old, new = MarketBrowser(server), MinuteBrowser(server)
    server.start()
    server.finish()

    before, now = old.read(), new.read()
    assert len(before) == len(now) > 400
    for message, with_all in zip(before, now, strict=True):
        if message["type"] == "market":
            assert "minute_candles" not in json.dumps(message)
            with_all["data"] = without_minutes(with_all["data"])
        assert message == with_all


def test_old3_minutes_alone_ask_for_nothing(server):
    """They belong to the market. Without it there is no message that could bring them."""

    class Confused(Browser):
        async def _connect(self, scope):
            await super()._connect(scope | {"query_string": b"minute_candles=true"})

    plain, confused = Browser(server), Confused(server)
    server.start()
    server.finish()
    assert confused.texts() == plain.texts()


# --- The messages, and a restart ------------------------------------------


def test_join1_a_browser_can_join_at_any_time_without_a_gap_or_a_double(server):
    browser = MinuteBrowser(server)
    loaded = [with_minutes(server)]
    server.start()
    for time in moments(minutes=9):
        server.move_to(time)
        loaded.append(with_minutes(server))
    server.finish()

    messages, end = browser.read(), minute_candles(with_minutes(server))
    for answer in loaded:
        shown = {
            name: {candle["time_tst"]: candle for candle in candles}
            for name, candles in minute_candles(answer).items()
        }
        for message in messages:
            if message["seq"] <= answer["seq"]:
                continue
            if message["type"] == "reset":
                shown = {}
            elif message["type"] == "market":
                for name, candles in minute_candles(message["data"]).items():
                    own = shown.setdefault(name, {})
                    own |= {candle["time_tst"]: candle for candle in candles}
        assert {name: list(own.values()) for name, own in shown.items()} == end


def test_join2_a_message_brings_only_the_minutes_that_are_new(server):
    browser = MinuteBrowser(server)
    server.start(speed=60)
    server.finish()
    messages = [m for m in browser.read() if m["type"] == "market"]
    # Half a second at 60x is 30 s of the session: the current minute, sometimes the next one.
    most = max(len(each) for m in messages for each in minute_candles(m["data"]).values())
    assert most == 2


def test_again1_the_minutes_are_still_there_after_a_restart(running):
    with running() as server:
        server.start()
        server.play_until("10:07:30")
        before = with_minutes(server)
    assert before["symbols"][0]["minute_candles"]
    with running() as server:
        assert with_minutes(server) | {"seq": 0} == before | {"seq": 0}


def test_again2_a_new_replay_starts_without_a_minute(server, data_dir):
    server.start()
    server.finish()
    (data_dir / "ticks.csv").write_text(HEADER, encoding="utf-8")
    server.start()
    server.wait(1)
    assert with_minutes(server)["symbols"] == []
