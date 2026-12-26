"""Tests for the replay service: app/api.py, app/replay.py and app/store.py.

The report queue and the WebSocket have their own file, test_live.py.

Everything is tested from the outside, with HTTP requests, the way the dashboard will
use it. Three things keep the tests fast and safe:
- FakeClock: time stands still until a test moves it, so nobody waits 4.5 minutes.
- Every test has its own folder with its own database. var/app.db is never opened.
- No network, no LLM and no .env: every report here is the template, written by Python.

Default day: a copy of data/ticks.csv, which raises 7 alerts (see group F in
test_data.py for the calculations behind them).
"""

import asyncio
import contextlib
import json
import shutil
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path

import httpx2
import pytest
from fastapi.testclient import TestClient

from app.api import Settings, app, get_settings
from app.bot import MockBot
from app.engine import read_rows
from app.replay import Clock
from app.store import Store

DATA = Path(__file__).resolve().parent.parent / "data"

# The same thresholds as the config fixture in conftest.py, as a file.
CONFIG = {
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
    "price_limit_pct": 0.10,
}

SEVEN_ALERTS = [
    "2330-20261223T091510-LARGE-BUY-133",
    "2317-20261223T094507-SPLIT-BUY-391",
    "2330-20261223T102000-LARGE-SELL-690",
    "2317-20261223T110518-SPLIT-SELL-1081",
    "2317-20261223T114000-LARGE-BUY-1378",
    "2330-20261223T123009-SPLIT-BUY-1808",
    "2330-20261223T132500-LARGE-BUY-2277",
]
FIRST_ALERT = SEVEN_ALERTS[0]


class FakeClock(Clock):
    """Time that moves only when a test says so.

    `lag` makes every sleep that much too long, like the timer of a real computer.
    """

    def __init__(self, lag=0.0):
        self.time = 5000.0  # any number: only differences matter
        self.lag = lag
        self._alarm = None  # (time to wake up, event) while the replay sleeps

    def now(self):
        return self.time

    async def sleep(self, seconds):
        if seconds <= 0:
            await asyncio.sleep(0)
            return
        self._alarm = (self.time + seconds + self.lag, asyncio.Event())
        await self._alarm[1].wait()

    async def advance_to(self, end):
        """Let everything happen that is due until `end`, in order."""
        while await self._replay_sleeps() and self._alarm[0] <= end:
            self.time, event = self._alarm
            self._alarm = None
            event.set()
        self.time = max(self.time, end)

    async def _replay_sleeps(self):
        # Give the replay some turns to reach its next sleep. It never does if it ended.
        for _ in range(50):
            if self._alarm:
                return True
            await asyncio.sleep(0)
        return False


def until(condition, seconds=10):
    """Wait, in real time, for something that happens in the background of the server."""
    deadline = time.monotonic() + seconds
    while not condition():
        assert time.monotonic() < deadline, "this should have happened by now"
        time.sleep(0.002)


class Server:
    """A running server, and the clock it lives by."""

    def __init__(self, client, clock):
        self.client = client
        self.clock = clock

    def start(self, speed=60):
        response = self.client.post("/replay/start", json={"speed": speed})
        assert response.status_code == 202, response.text
        self.started_at, self.speed = self.clock.time, speed

    def play_until(self, session_time):
        """Let the replay reach this session time, and finish the reports due by then."""
        self.move_to(session_time)
        self.settle()

    def move_to(self, session_time):
        """Move the clock to the moment the replay must have reached this session time."""
        hours, minutes, seconds = map(int, session_time.split(":"))
        since_open = timedelta(hours=hours - 9, minutes=minutes, seconds=seconds)
        self.wait(since_open.total_seconds() / self.speed)

    def wait(self, seconds):
        """Move the clock to this many seconds after the start."""
        # A millionth more, because adding up decimals is not perfectly exact.
        end = self.started_at + seconds + 1e-6
        self.client.portal.call(self.clock.advance_to, end)

    def finish(self):
        # 09:00 to 13:30 is 4.5 hours = 16,200 seconds.
        self.wait(16200 / self.speed)
        assert self.replay()["status"] == "FINISHED"
        self.settle()

    def settle(self):
        """Reports do not follow the fake clock, so wait until none is left to write."""
        until(lambda: not {"WAITING_REPORT", "GENERATING"} & set(self.report_statuses()))

    def get(self):
        response = self.client.get("/alerts")
        assert response.status_code == 200, response.text
        return response.json()

    def replay(self):
        return self.get()["replay"]

    def alerts(self):
        return self.get()["alerts"]

    def report_statuses(self):
        return [alert["report_status"] for alert in self.alerts()]

    def alert_ids(self):
        return [alert["alert_id"] for alert in self.alerts()]


@pytest.fixture
def data_dir(tmp_path):
    return Path(shutil.copytree(DATA, tmp_path / "data"))


@pytest.fixture
def db_file(tmp_path):
    return tmp_path / "var" / "app.db"


@pytest.fixture
def log_file(tmp_path):
    return tmp_path / "logs" / "bot_alerts.jsonl"


@pytest.fixture
def config_file(tmp_path):
    path = tmp_path / "config.json"
    path.write_text(json.dumps(CONFIG), encoding="utf-8")
    return path


@pytest.fixture
def running(data_dir, db_file, config_file, log_file):
    """Start a server: `with running() as server`. Leaving the block shuts it down."""

    @contextlib.contextmanager
    def _running(clock=None, db_file=db_file, llm=None, bot=None):
        clock = clock or FakeClock()
        bot = bot or MockBot(log_file)
        settings = Settings(db_file, data_dir, config_file, clock, llm, bot=bot)
        app.dependency_overrides[get_settings] = lambda: settings
        try:
            with TestClient(app) as client:
                yield Server(client, clock)
        finally:
            del app.dependency_overrides[get_settings]

    return _running


@pytest.fixture
def server(running):
    with running() as server:
        yield server


# --- Before the first replay ----------------------------------------------


def test_idle1_nothing_has_been_replayed_yet(server):
    assert server.get() == {
        "seq": 0,
        "replay": {
            "status": "IDLE",
            "speed": None,
            "session_time_tst": None,
            "clean_ticks": 0,
            "dirty_ticks": 0,
            "flagged_ticks": 0,
            "suppressed_alerts": 0,
            "error": None,
        },
        "alerts": [],
    }


def test_idle2_the_database_and_its_folder_are_created(db_file, running):
    assert not db_file.parent.exists()

    with running():
        assert db_file.is_file()


def test_idle3_a_config_without_a_threshold_stops_the_server(config_file, running):
    config = {name: value for name, value in CONFIG.items() if name != "hold_minutes"}
    config_file.write_text(json.dumps(config), encoding="utf-8")

    with pytest.raises(ValueError, match="hold_minutes"), running():
        pass


def test_idle4_a_senseless_value_in_the_config_stops_the_server_too(config_file, running):
    config_file.write_text(json.dumps(CONFIG | {"hold_minutes": "15"}), encoding="utf-8")

    # Not only when somebody presses Start, which is when the value is needed first.
    with pytest.raises(ValueError, match="hold_minutes must be a number"), running():
        pass


# --- Starting a replay ----------------------------------------------------


def test_start1_answers_at_once_and_replays_in_the_background(server):
    response = server.client.post("/replay/start", json={"speed": 600})

    # The clock has not moved at all, so the answer did not wait for the replay.
    assert response.status_code == 202
    assert response.json()["replay"]["status"] == "RUNNING"
    assert response.json()["replay"]["speed"] == 600
    assert server.replay()["status"] == "RUNNING"


@pytest.mark.parametrize("request_body", [{}, {"json": {}}], ids=["no body", "empty body"])
def test_start2_the_default_speed_is_60(server, request_body):
    response = server.client.post("/replay/start", **request_body)

    assert response.status_code == 202
    assert response.json()["replay"]["speed"] == 60


@pytest.mark.parametrize(
    "speed",
    [
        "0",
        "-0.0",
        "-60",
        '"60"',
        '"fast"',
        "true",
        "null",
        "[60]",
        "NaN",
        "Infinity",
        "-Infinity",
        "1e400",  # too large for a float, so Python reads it as infinity
        pytest.param("1" + "0" * 400, id="1 with 400 zeros"),
    ],
)
def test_start3_a_speed_that_makes_no_sense_is_rejected(server, speed):
    # Written by hand: a JSON library would refuse to send NaN.
    response = server.client.post(
        "/replay/start",
        content=f'{{"speed": {speed}}}',
        headers={"Content-Type": "application/json"},
    )

    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"] == ["body", "speed"]
    assert server.replay()["status"] == "IDLE"


def test_start4_a_misspelled_option_is_rejected(server):
    # Otherwise {"sped": 600} would quietly run at 60x.
    response = server.client.post("/replay/start", json={"sped": 600})

    assert response.status_code == 422
    assert server.replay()["status"] == "IDLE"


def test_start5_a_second_start_is_refused_while_running(server):
    server.start(speed=60)
    server.play_until("09:20:00")
    before = server.get()

    response = server.client.post("/replay/start", json={"speed": 600})

    assert response.status_code == 409
    assert server.get() == before  # same speed, same progress, same alerts
    server.finish()
    assert server.alert_ids() == SEVEN_ALERTS


def test_start6_only_one_of_many_simultaneous_starts_wins(server):
    def start(_):
        return server.client.post("/replay/start", json={"speed": 60}).status_code

    with ThreadPoolExecutor(8) as pool:
        codes = list(pool.map(start, range(8)))

    assert sorted(codes) == [202] + [409] * 7


def test_start7_starting_again_replaces_the_old_result(server):
    server.start(speed=60)
    server.finish()
    first = server.get()

    server.start(speed=600)
    restarted = server.get()
    assert restarted["alerts"] == []
    assert restarted["replay"]["clean_ticks"] == 0
    assert restarted["replay"]["suppressed_alerts"] == 0

    server.finish()
    second = server.get()
    assert second["alerts"] == first["alerts"]
    assert [alert["alert_id"] for alert in second["alerts"]] == SEVEN_ALERTS
    # Only the speed differs: nothing was counted twice.
    assert second["replay"] == first["replay"] | {"speed": 600}


# --- Pace -----------------------------------------------------------------


def test_pace1_the_whole_session_takes_four_and_a_half_minutes_at_60x(server):
    server.start(speed=60)

    # 75 s * 60 = 4,500 s = 1 h 15 min after 09:00, so it is 10:15 in the session.
    server.wait(75)
    assert "10:14:30" < server.replay()["session_time_tst"][11:19] <= "10:15:00"

    # 4.5 h = 16,200 s; 16,200 / 60 = 270 s = 4.5 minutes.
    server.wait(269.9)
    assert server.replay()["status"] == "RUNNING"
    server.wait(270)
    assert server.replay()["status"] == "FINISHED"
    assert server.replay()["session_time_tst"] == "2026-12-23T13:30:00+08:00"


def test_pace2_small_delays_do_not_add_up(running):
    # Windows often wakes a program about 15 ms late. The day has over 2,000 pauses:
    # 2,000 * 0.015 = 30 s too long, if each pause simply followed the one before.
    with running(FakeClock(lag=0.015)) as server:
        server.start(speed=60)

        server.wait(270.1)
        assert server.replay()["status"] == "FINISHED"


def test_pace3_slower_than_real_time(server):
    server.start(speed=0.5)

    # 20 s * 0.5 = 10 s of the session. The first ticks are at 09:00:03 and later.
    server.wait(20)
    assert "09:00:03" <= server.replay()["session_time_tst"][11:19] <= "09:00:10"


def test_pace4_other_requests_are_served_while_the_replay_is_in_a_hurry(running):
    class LateClock(FakeClock):
        """The replay is always behind, so it never has a reason to sleep."""

        def now(self):
            self.time += 1000
            return self.time

    with running(LateClock()) as server:

        async def app_with_state(scope, receive, send):
            # A real server passes on what was created at startup. ASGITransport does not.
            await app({**scope, "state": dict(server.client.app_state)}, receive, send)

        async def start_and_look():
            # Inside the server's own event loop, so nothing here depends on real time.
            transport = httpx2.ASGITransport(app_with_state)
            async with httpx2.AsyncClient(transport=transport, base_url="http://test") as client:
                assert (await client.post("/replay/start")).status_code == 202
                for _ in range(20):  # let the replay have 20 turns
                    await asyncio.sleep(0)
                return (await client.get("/alerts")).json()

        replay = server.client.portal.call(start_and_look)["replay"]

        assert replay["status"] == "RUNNING"
        assert 0 < replay["clean_ticks"] <= 20  # one tick per turn


# --- The result -----------------------------------------------------------


def test_run1_the_sample_day_ends_with_seven_alerts(server):
    server.start()
    server.finish()

    found = {
        alert["alert_id"]: (
            alert["simulation"]["status"],
            alert["simulation"]["gross_return_pct"],
            alert["simulation"]["net_return_pct"],
        )
        for alert in server.alerts()
    }
    # paid = ask * 1.0005 * 1.000855, got = bid * 0.9995 * 0.996145
    assert list(found.items()) == [
        # 1050 / 1060 - 1; 1045.429274 / 1061.436753 - 1
        ("2330-20261223T091510-LARGE-BUY-133", ("CLOSED", -0.9434, -1.5081)),
        # 185 / 186.5 - 1; 184.194682 / 186.752787 - 1
        ("2317-20261223T094507-SPLIT-BUY-391", ("CLOSED", -0.8043, -1.3698)),
        ("2330-20261223T102000-LARGE-SELL-690", ("NOT_SIMULATED", None, None)),
        ("2317-20261223T110518-SPLIT-SELL-1081", ("NOT_SIMULATED", None, None)),
        # 188.5 / 189.5 - 1; 187.679446 / 189.756854 - 1
        ("2317-20261223T114000-LARGE-BUY-1378", ("CLOSED", -0.5277, -1.0948)),
        # 1075 / 1080 - 1; 1070.320447 / 1081.463862 - 1
        ("2330-20261223T123009-SPLIT-BUY-1808", ("CLOSED", -0.4630, -1.0304)),
        # 1080 / 1085 - 1; 1075.298682 / 1086.470639 - 1
        ("2330-20261223T132500-LARGE-BUY-2277", ("CLOSED", -0.4608, -1.0283)),
    ]
    # 2,318 rows - 8 dirty - 2 flagged = 2,308 clean. One alert was held back at 09:15:25.
    assert server.replay() == {
        "status": "FINISHED",
        "speed": 60,
        "session_time_tst": "2026-12-23T13:30:00+08:00",
        "clean_ticks": 2308,
        "dirty_ticks": 8,
        "flagged_ticks": 2,
        "suppressed_alerts": 1,
        "error": None,
    }


@pytest.mark.parametrize("speed", [60, 600, 1000000])
def test_run2_every_speed_gives_the_result_of_the_engine_alone(server, run_engine, speed):
    server.start(speed)
    server.finish()

    written = {"report_status": "DONE", "verification_status": "FALLBACK"}
    written |= {"delivery_status": "MOCK", "delivery_error": None}
    engine_alone = run_engine(read_rows(DATA / "ticks.csv"))
    assert server.alerts() == [alert | written for alert in engine_alone]


def test_run2_a_whole_number_written_with_decimals_changes_nothing(running, config_file):
    def whole_day():
        with running() as server:
            server.start(speed=600)
            server.finish()
            return server.replay(), server.alerts()

    first = whole_day()
    durations = {"split_window_sec": 10.0, "alert_cooldown_sec": 30.0, "hold_minutes": 15.0}
    config_file.write_text(json.dumps(CONFIG | durations), encoding="utf-8")
    assert '"hold_minutes": 15.0' in config_file.read_text(encoding="utf-8")

    second = whole_day()

    assert second == first
    assert [alert["alert_id"] for alert in second[1]] == SEVEN_ALERTS
    # Written as 15 again. The reports copy this number.
    assert json.dumps(second[1][0]["params"]["hold_minutes"]) == "15"


def test_run3_trades_still_open_are_sold_at_the_end_of_the_session(server):
    server.start()

    # The last tick of the file is at 13:29:42, but nobody can know yet that it is the last.
    server.play_until("13:29:59")
    assert server.alerts()[-1]["simulation"]["status"] == "OPEN"

    server.finish()
    last = server.alerts()[-1]["simulation"]
    assert last["status"] == "CLOSED"
    assert last["exit_reason"] == "SESSION_END"
    assert last["exit_time_tst"] == "2026-12-23T13:29:40+08:00"


def test_run4_the_skipped_ticks_are_logged_once_at_the_end(server, caplog):
    server.start()
    server.play_until("13:29:59")
    assert "dirty" not in caplog.text

    server.finish()
    assert caplog.text.count("skipped 8 dirty ticks") == 1
    assert caplog.text.count("flagged 2 abnormal prices") == 1


# --- The list in the middle of the day ------------------------------------


def test_list1_only_what_has_happened_so_far(server):
    server.start()

    server.play_until("09:15:09")
    assert server.alerts() == []

    server.play_until("09:15:11")
    [alert] = server.alerts()
    assert alert["alert_id"] == FIRST_ALERT
    assert alert["simulation"]["status"] == "PENDING_ENTRY"

    server.play_until("09:20:00")
    [alert] = server.alerts()
    assert alert["simulation"] == {
        "status": "OPEN",
        "entry_time_tst": "2026-12-23T09:15:12+08:00",
        "entry_price": 1060,
        "exit_time_tst": None,
        "exit_price": None,
        "exit_reason": None,
        "gross_return_pct": None,
        "net_return_pct": None,
    }

    server.play_until("09:30:22")
    [alert] = server.alerts()
    assert alert["simulation"]["status"] == "CLOSED"
    assert alert["simulation"]["gross_return_pct"] == -0.9434  # 1050 / 1060 - 1


def test_list2_the_counts_belong_to_the_same_moment(server):
    server.start()

    # Rows up to 09:20:00 are lines 2-175 of the file: 174 rows. Lines 2 and 47 are
    # dirty: 174 - 2 = 172 clean. The alert of 09:15:25 was held back.
    server.play_until("09:20:00")
    replay = server.replay()
    assert (replay["clean_ticks"], replay["dirty_ticks"], replay["flagged_ticks"]) == (172, 2, 0)
    assert replay["suppressed_alerts"] == 1
    assert replay["session_time_tst"] == "2026-12-23T09:20:00+08:00"

    # Up to 12:10:00: lines 2-1635 = 1,634 rows, 7 dirty (all but line 2319), 1 flagged
    # (line 1585): 1,634 - 7 - 1 = 1,626 clean.
    server.play_until("12:10:00")
    replay = server.replay()
    assert (replay["clean_ticks"], replay["dirty_ticks"], replay["flagged_ticks"]) == (1626, 7, 1)


def test_list3_nothing_reveals_the_rest_of_the_day(running, data_dir, tmp_path):
    """The answer at 12:10 is the same, whether or not there is an afternoon."""

    def look_at_1210(name):
        with running(db_file=tmp_path / name) as server:
            server.start()
            server.play_until("12:10:00")
            return server.get()

    full_day = look_at_1210("full.db")
    path = data_dir / "ticks.csv"
    lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
    path.write_text("".join(lines[:1635]), encoding="utf-8")

    assert look_at_1210("morning.db") == full_day


def test_list4_the_session_starts_at_nine_even_before_the_first_tick(server, data_dir):
    (data_dir / "ticks.csv").write_text(HEADER + ROW, encoding="utf-8")  # one row, 09:15:10

    server.start()
    server.play_until("09:01:00")

    assert server.replay()["session_time_tst"] == "2026-12-23T09:00:00+08:00"


def test_list5_seq_only_grows(server):
    """The dashboard will use it to tell old updates from new ones."""
    seen = [server.get()["seq"]]
    server.start()
    seen.append(server.get()["seq"])
    for session_time in ("09:15:10", "09:15:12", "12:00:00"):
        server.play_until(session_time)
        seen.append(server.get()["seq"])
    server.finish()
    seen.append(server.get()["seq"])
    server.start()  # also when a new replay clears the list
    seen.append(server.get()["seq"])

    assert seen == sorted(set(seen))


# --- Broken data files ----------------------------------------------------

HEADER = "timestamp_tst,symbol,price,volume_shares,bid1,ask1,prev_close\n"
ROW = "2026-12-23T09:15:10+08:00,2330,1055.00,1500,1050.00,1055.00,1050.00\n"
NEWS_ITEM = {
    "id": "N01",
    "timestamp_tst": "2026-12-23T08:45:00+08:00",
    "symbol": "2330",
    "language": "en",
    "headline": "Mock headline",
    "body": "Mock body",
}


def news(*items):
    return json.dumps(items).encode()


@pytest.mark.parametrize(
    ("name", "content", "reason"),
    [
        pytest.param("ticks.csv", None, "not found", id="no tick file"),
        pytest.param("ticks.csv", b"", "no rows", id="empty tick file"),
        pytest.param("ticks.csv", HEADER.encode(), "no rows", id="only a header"),
        pytest.param(
            "ticks.csv",
            (HEADER + ROW).replace("bid1,", "").encode(),
            "missing the column bid1",
            id="a missing column",
        ),
        pytest.param("ticks.csv", b"\xff\xfe\x00\x01", "cannot be read", id="not a text file"),
        pytest.param(
            "ticks.csv",
            (HEADER + ROW).replace("T09:15", "T07:15").encode(),
            "no row inside the session",
            id="no row between 09:00 and 13:30",
        ),
        pytest.param("news.json", None, "not found", id="no news file"),
        pytest.param("news.json", b"[{", "cannot be read", id="news that is cut off"),
        pytest.param("news.json", b'{"id": "N01"}', "not a list of news", id="news in no list"),
        pytest.param(
            "news.json",
            news(NEWS_ITEM, {**NEWS_ITEM, "headline": None}),
            "item 2 has no valid headline",
            id="news without a headline",
        ),
        pytest.param(
            "news.json",
            news({**NEWS_ITEM, "timestamp_tst": "yesterday"}),
            "item 1 has no valid timestamp_tst",
            id="news without a readable time",
        ),
    ],
)
def test_bad1_a_broken_file_is_reported_and_the_server_lives_on(
    server, data_dir, name, content, reason
):
    good = (data_dir / name).read_bytes()
    (data_dir / name).unlink()
    if content is not None:
        (data_dir / name).write_bytes(content)

    server.start()
    server.wait(1)

    replay = server.replay()
    assert replay["status"] == "FAILED"
    assert name in replay["error"]
    assert reason in replay["error"]
    assert str(data_dir) not in replay["error"]  # folders of this computer are private
    assert server.alerts() == []

    # Repair the file: the same server can replay it, and the error is gone.
    (data_dir / name).write_bytes(good)
    server.start()
    server.finish()
    assert server.alert_ids() == SEVEN_ALERTS
    assert server.replay()["error"] is None


def test_bad2_a_failed_replay_does_not_show_the_alerts_of_the_one_before(server, data_dir):
    server.start()
    server.finish()
    (data_dir / "ticks.csv").unlink()

    server.start()
    server.wait(1)

    assert server.replay()["status"] == "FAILED"
    assert server.alerts() == []


def test_bad3_rows_with_a_strange_time_do_not_stop_or_delay_the_replay(server, data_dir):
    rows = [
        ROW.replace("09:15:10", "08:58:00"),  # before the session
        ROW.replace("09:15:10", "09:00:05").replace(",1500,", ",100,"),
        ROW.replace("09:15:10", "08:59:00"),  # late, and also before the session
        ROW.replace("2026-12-23T09:15:10+08:00", "garbage"),
        ROW.replace("2026-12-23T09:15:10+08:00", ""),
        ROW,  # 1055 * 1500 = 1,582,500 TWD: a large print
        ROW.replace("09:15:10", "20:00:00"),  # long after the session
    ]
    (data_dir / "ticks.csv").write_text(HEADER + "".join(rows), encoding="utf-8")
    server.start(speed=60)

    # 09:00:05 is 5 s into the session, so due after 5 / 60 = 0.09 s. The late row and
    # the two without a time follow at once, and the session time does not go back.
    server.wait(0.09)
    replay = server.replay()
    assert (replay["clean_ticks"], replay["dirty_ticks"]) == (1, 4)
    assert replay["session_time_tst"] == "2026-12-23T09:00:05+08:00"

    server.play_until("09:15:10")
    assert len(server.alerts()) == 1

    server.finish()  # after 270 s, not after the 660 s of a row at 20:00
    replay = server.replay()
    assert (replay["clean_ticks"], replay["dirty_ticks"]) == (2, 5)
    assert replay["session_time_tst"] == "2026-12-23T13:30:00+08:00"
    # No tick came after the alert, so nothing could be bought.
    assert server.alerts()[0]["simulation"]["status"] == "NO_ENTRY"


def test_bad4_a_full_disk_stops_the_replay_but_not_the_server(server, monkeypatch, caplog):
    save = Store.save

    def disk_full(self, seq, state, alerts=(), clear=False):
        if alerts:
            raise sqlite3.OperationalError("database or disk is full")
        save(self, seq, state, alerts, clear)

    server.start()
    monkeypatch.setattr(Store, "save", disk_full)
    server.play_until("09:20:00")

    assert server.replay()["status"] == "FAILED"
    assert "OperationalError" in server.replay()["error"]
    assert "disk is full" in caplog.text  # the details are for the log

    monkeypatch.undo()
    server.start()
    server.finish()
    assert server.alert_ids() == SEVEN_ALERTS


def test_bad5_a_disk_that_stays_full_does_not_leave_the_replay_running(server, monkeypatch):
    def disk_full(*args):
        raise sqlite3.OperationalError("database or disk is full")

    server.start()
    monkeypatch.setattr(Store, "save", disk_full)  # even the failure cannot be saved
    server.play_until("09:20:00")
    assert server.replay()["status"] == "FAILED"

    monkeypatch.undo()
    server.start()  # 202, not 409
    server.finish()
    assert server.alert_ids() == SEVEN_ALERTS


def test_bad6_a_start_that_cannot_be_saved_does_not_block_the_next_one(server, monkeypatch):
    def locked(*args):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(Store, "save", locked)
    with pytest.raises(sqlite3.OperationalError):  # TestClient passes on what gives a 500
        server.client.post("/replay/start")
    monkeypatch.undo()

    server.start()  # 202, not 409
    server.finish()
    assert server.alert_ids() == SEVEN_ALERTS


# --- Stopping and restarting the server -----------------------------------


def test_stop1_the_result_is_still_there_after_a_restart(running):
    with running() as server:
        server.start(speed=600)
        server.finish()
        before = server.get()

    with running() as server:
        assert server.get() == before


def test_stop2_a_server_stopped_in_the_middle_does_not_stay_running(running):
    with running() as server:
        server.start(speed=60)
        server.play_until("09:20:00")
        before = server.get()

    with running() as server:
        after = server.get()
        # The replay is over, but everything it had found is kept.
        assert after["replay"] == before["replay"] | {"status": "INTERRUPTED"}
        # Its trade was still open, so nobody can write about the result any more.
        [alert] = before["alerts"]
        assert after["alerts"] == [alert | {"report_status": "NO_REPORT"}]

        server.start(speed=60)
        server.finish()
        assert server.alert_ids() == SEVEN_ALERTS


def test_stop3_a_killed_server_does_not_stay_running_either(running, db_file, tmp_path):
    """A power cut: the server has no chance to write anything at the end."""
    copy = tmp_path / "after_the_power_cut.db"
    with running() as server:
        server.start(speed=60)
        server.play_until("09:20:00")
        before = server.get()
        shutil.copy(db_file, copy)  # exactly what is on the disk at this moment

    with running(db_file=copy) as server:
        after = server.get()
        assert after["replay"]["status"] == "INTERRUPTED"
        [alert] = before["alerts"]
        assert after["alerts"] == [alert | {"report_status": "NO_REPORT"}]
        # The last save was at the last change of an alert: bought at 09:15:12.
        assert after["replay"]["session_time_tst"] == "2026-12-23T09:15:12+08:00"

        server.start(speed=60)
        server.finish()
        assert server.alert_ids() == SEVEN_ALERTS


def test_stop4_seq_keeps_growing_after_a_restart(running):
    with running() as server:
        server.start()
        server.finish()
        before = server.get()["seq"]

    with running() as server:
        server.start()
        assert server.get()["seq"] > before


# --- The report of one alert ----------------------------------------------


def report(server, alert_id):
    return server.client.get(f"/alerts/{alert_id}/report")


def test_rep1_waiting_for_the_trade_then_written(server):
    server.start()

    for session_time in ("09:15:11", "09:20:00"):  # waiting to buy, then to sell
        server.play_until(session_time)
        response = report(server, FIRST_ALERT)
        assert response.status_code == 200
        assert response.json() == {
            "alert_id": FIRST_ALERT,
            "status": "WAITING_TRADE",
            "report": None,
            "news": [],
        }

    server.play_until("09:30:22")  # sold
    answer = report(server, FIRST_ALERT).json()
    assert (answer["alert_id"], answer["status"]) == (FIRST_ALERT, "DONE")
    assert answer["report"]["alert_id"] == FIRST_ALERT


def test_rep2_a_sell_alert_has_no_trade_to_wait_for(server):
    server.start()
    server.play_until("10:20:00")

    response = report(server, "2330-20261223T102000-LARGE-SELL-690")
    assert response.json()["status"] == "DONE"


@pytest.mark.parametrize(
    "alert_id",
    [
        "no-such-alert",
        FIRST_ALERT.lower(),
        "' OR 1=1 --",
        SEVEN_ALERTS[1],  # real, but raised at 09:45:07: its existence must stay unknown
    ],
)
def test_rep3_an_unknown_alert_is_not_found(server, alert_id):
    server.start()
    server.play_until("09:20:00")

    response = report(server, alert_id)

    assert response.status_code == 404
    assert response.json() == {"detail": "There is no such alert."}


def test_rep4_an_alert_of_the_previous_replay_is_gone(server):
    server.start()
    server.finish()
    assert report(server, FIRST_ALERT).status_code == 200

    server.start()
    assert report(server, FIRST_ALERT).status_code == 404


# --- Timezones ------------------------------------------------------------


def all_times(value):
    """Every text that can be read as a date with a time, at any depth."""
    if isinstance(value, dict):
        value = list(value.values())
    if isinstance(value, (list, tuple)):
        return [time for item in value for time in all_times(item)]
    try:
        return [datetime.fromisoformat(value)] if "T" in value else []
    except (TypeError, ValueError):
        return []


def test_tz1_every_time_has_a_timezone(server, db_file):
    server.start()
    server.play_until("13:26:00")

    answer = server.get()
    # 1 session time, 7 alert times, 5 purchases, 4 sales (the fifth trade is still open).
    assert len(all_times(answer)) == 17

    with contextlib.closing(sqlite3.connect(db_file)) as db:
        stored = [
            json.loads(text)
            for table, column in (("alerts", "payload"), ("replay", "state"))
            for (text,) in db.execute(f"SELECT {column} FROM {table}")
        ]
    assert len(all_times(stored)) == 17

    for time in all_times(answer) + all_times(stored):
        assert time.utcoffset() == timedelta(hours=8), time


def test_tz2_times_in_another_timezone_are_shown_in_tst(server, data_dir):
    # 08:15:10 in Ho Chi Minh City (UTC+7) is 09:15:10 in Taipei (UTC+8).
    row = ROW.replace("2026-12-23T09:15:10+08:00", "2026-12-23T08:15:10+07:00")
    (data_dir / "ticks.csv").write_text(HEADER + row, encoding="utf-8")

    server.start()
    server.play_until("09:15:10")

    assert server.replay()["session_time_tst"] == "2026-12-23T09:15:10+08:00"
    assert server.alerts()[0]["timestamp_tst"] == "2026-12-23T09:15:10+08:00"
