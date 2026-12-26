"""Tests for Module 4 (R34, R35): app/bot.py, and how app/replay.py uses it.

mode:   what .env decides: the real Telegram, or mock mode.
card:   the message itself.
mock:   mock mode, which writes logs/bot_alerts.jsonl.
send:   one message to Telegram, and every way in which that can fail.
status: how far a message is, in GET /alerts, on the WebSocket and in the database.
back:   Telegram is slow or broken, and nothing else notices.
again:  a new replay while old messages are still waiting.
stop:   the server stops and starts again.
secret: the token stays secret.
safe:   no test can ever reach the real Telegram.

No test needs the internet or the .env of the project. A small HTTP server on this machine
pretends to be Telegram, so a test can count the requests that really left the program.
"""

import asyncio
import contextlib
import html
import json
import logging
import os
import re
import shutil
import socket
import sqlite3
import ssl
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.api import app as fastapi_app, get_settings
from app.bot import TIMEOUT_SEC, Delivery, MockBot, TelegramBot, build_message, connect_bot
from app.clock import Clock
from app.engine import Engine, read_rows
from app.store import Store

# The second line imports fixtures. pytest finds them by their names in this file.
from test_api import DATA, FIRST_ALERT, HEADER, ROW, SEVEN_ALERTS, until
from test_api import config_file, data_dir, db_file, log_file, running, server  # noqa: F401
from test_live import Browser, FakeLLM
from test_live import project  # noqa: F401

ROOT = Path(__file__).resolve().parent.parent
TOKEN = "123456789:test-token_SECRET"
CHAT_ID = "-1009876543210"
SECOND_ALERT = SEVEN_ALERTS[1]


# --- The pretended Telegram -----------------------------------------------

HANG = "accept the message and never answer"
SLOW = "accept the message and answer after release()"
DROP = "close the connection without an answer"


def refusal(code, description, **parameters):
    """An error in the words of Telegram. This one repeats the token, as a careless proxy might."""
    answer = {"ok": False, "error_code": code, "description": f"{description} {TOKEN}"}
    if parameters:
        answer["parameters"] = parameters
    return code, answer


def wait(seconds):
    return refusal(429, f"Too Many Requests: retry after {seconds}", retry_after=seconds)


class FakeTelegram:
    """Accepts every message, except that the first ones get the prepared replies."""

    def __init__(self):
        self.replies = []
        self.requests = []
        self.released = threading.Event()
        self.closed = threading.Event()
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                fake.requests.append({"path": self.path, "body": body})
                number = len(fake.requests)
                fake.answer(self, fake.replies[number - 1] if number <= len(fake.replies) else 200)

            def log_message(self, *args):
                pass

        self.http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.http.server_port}"
        threading.Thread(target=self.http.serve_forever, args=(0.01,), daemon=True).start()

    def close(self):
        self.released.set()
        self.closed.set()
        self.http.shutdown()
        self.http.server_close()

    def answer(self, handler, reply):
        if reply is DROP:
            handler.connection.shutdown(socket.SHUT_RDWR)
            return
        if reply is HANG:
            self.closed.wait(30)
            return
        if reply is SLOW:
            self.released.wait(30)
            reply = 200
        code, answer = (200, {"ok": True, "result": {"message_id": 1}}) if reply == 200 else reply
        data = answer if isinstance(answer, bytes) else json.dumps(answer).encode()
        with contextlib.suppress(OSError):  # the bot may have hung up in the meantime
            handler.send_response(code)
            handler.send_header("Content-Type", "application/json")
            handler.send_header("Location", self.url + "/elsewhere")  # only a redirect uses it
            handler.send_header("Content-Length", str(len(data)))
            handler.end_headers()
            handler.wfile.write(data)

    def texts(self):
        return [request["body"]["text"] for request in self.requests]

    def alert_ids(self):
        """Which alert every message was about, in the order in which they came."""
        return [re.search(r"<code>(.+)</code>", text)[1] for text in self.texts()]


class BotClock(Clock):
    """Time that jumps: every pause is over at once, and is written down."""

    def __init__(self):
        self.time = 100.0
        self.pauses = []

    def now(self):
        return self.time

    async def sleep(self, seconds):
        if seconds > 0:
            self.pauses.append(seconds)
            self.time += seconds
        await asyncio.sleep(0)


@pytest.fixture(autouse=True)
def quick_tls(monkeypatch):
    # Loading all TLS certificates takes longer than the rest of a test. The pretended
    # Telegram speaks plain HTTP and never uses them.
    monkeypatch.setattr(ssl.SSLContext, "load_verify_locations", lambda *args, **kwargs: None)


@pytest.fixture
def telegram():
    fake = FakeTelegram()
    yield fake
    fake.close()


@pytest.fixture
def bot(telegram):
    """The real bot, but it talks to the pretended Telegram."""
    return TelegramBot(TOKEN, CHAT_ID, BotClock(), telegram.url)


@pytest.fixture
def raised(config):
    """The alerts of the sample day as the engine gave them at the moment they were raised."""
    engine = Engine(config)
    first = {}
    for line, row in read_rows(DATA / "ticks.csv"):
        for payload in engine.process(row, line):
            first.setdefault(payload["alert_id"], payload)
    return first


def deliveries(server):
    """alert_id -> (status, error), as GET /alerts gives them."""
    return {
        alert["alert_id"]: (alert["delivery_status"], alert["delivery_error"])
        for alert in server.alerts()
    }


def all_sent(server):
    return set(deliveries(server).values()) == {("SENT", None)}


def log_lines(path):
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


def send(bot, message={"text": "hello", "parse_mode": "HTML"}):
    result = asyncio.run(bot.send(message))
    return result.status, result.error


# --- mode: what .env decides ----------------------------------------------


def test_mode1_with_both_settings_the_real_telegram_is_used(log_file, caplog):
    env = {"TELEGRAM_BOT_TOKEN": f" {TOKEN} ", "TELEGRAM_CHAT_ID": CHAT_ID}

    bot = connect_bot(env, log_file, Clock())

    assert isinstance(bot, TelegramBot)
    assert "Telegram: real mode" in caplog.text
    assert "mock" not in caplog.text and "missing" not in caplog.text


@pytest.mark.parametrize("blank", ["", "   ", None])
def test_mode2_without_settings_it_is_mock_mode(log_file, caplog, blank):
    bot = connect_bot({"TELEGRAM_BOT_TOKEN": blank, "TELEGRAM_CHAT_ID": blank}, log_file, Clock())

    assert isinstance(bot, MockBot)
    assert "Telegram: mock mode" in caplog.text
    assert "logs/bot_alerts.jsonl" in caplog.text  # where to look
    assert "missing" not in caplog.text  # leaving both empty is no mistake


@pytest.mark.parametrize("blank", ["", "   ", None])
@pytest.mark.parametrize(
    ("given", "missing"),
    [("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"), ("TELEGRAM_CHAT_ID", "TELEGRAM_BOT_TOKEN")],
)
def test_mode3_with_only_one_setting_the_missing_one_is_named(
    log_file, caplog, given, missing, blank
):
    value = {"TELEGRAM_BOT_TOKEN": TOKEN, "TELEGRAM_CHAT_ID": CHAT_ID}[given]

    bot = connect_bot({given: value, missing: blank}, log_file, Clock())

    assert isinstance(bot, MockBot)
    assert f"{missing} is missing" in caplog.text
    assert given not in caplog.text
    assert "Telegram: mock mode" in caplog.text


def test_mode4_the_values_are_in_no_log_and_not_shown_by_the_bot(log_file, caplog):
    both = {"TELEGRAM_BOT_TOKEN": TOKEN, "TELEGRAM_CHAT_ID": CHAT_ID}
    with caplog.at_level(logging.DEBUG):
        shown = repr(connect_bot(both, log_file, Clock()))
        for name in both:
            shown += repr(connect_bot({name: both[name]}, log_file, Clock()))

    for secret in (TOKEN, CHAT_ID):
        assert secret not in caplog.text + shown


@pytest.mark.parametrize("filled_in", [True, False])
def test_mode5_a_real_server_says_its_mode_in_the_console(tmp_path, filled_in):
    """Python hides log messages below WARNING unless somebody has set up logging, and
    uvicorn does that only for its own. So this has to be seen in a real console."""
    project = tmp_path / "project"
    shutil.copytree(ROOT / "app", project / "app", ignore=shutil.ignore_patterns("__pycache__"))
    shutil.copytree(DATA, project / "data")
    shutil.copy(ROOT / "config.json", project)
    if filled_in:
        text = f"TELEGRAM_BOT_TOKEN={TOKEN}\nTELEGRAM_CHAT_ID={CHAT_ID}\n"
        (project / ".env").write_text(text, encoding="utf-8")
    env = {name: value for name, value in os.environ.items() if not name.startswith("LLM_")}
    console = tmp_path / "console.txt"

    with console.open("wb") as output:
        server = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "app.api:app", "--port", "0", "--log-level", "debug"],
            cwd=project, env=env, stdout=output, stderr=output,
        )  # fmt: skip
        try:
            until(lambda: b"startup complete" in console.read_bytes(), seconds=60)
        finally:
            server.kill()
            server.wait()

    printed = console.read_text(encoding="utf-8")
    assert ("Telegram: real mode" in printed) == filled_in
    assert ("Telegram: mock mode" in printed) == (not filled_in)
    assert TOKEN not in printed and CHAT_ID not in printed


def test_mode6_the_server_uses_the_settings_of_the_env_file(project):
    (project / ".env").write_text(f"TELEGRAM_BOT_TOKEN={TOKEN}\n", encoding="utf-8")
    with TestClient(fastapi_app) as client:  # one is missing, so this is mock mode
        client.post("/replay/start", json={"speed": 1000000})
        until(lambda: client.get("/alerts").json()["replay"]["status"] == "FINISHED")
    assert len(log_lines(project / "logs" / "bot_alerts.jsonl")) == 7

    with (project / ".env").open("a", encoding="utf-8") as file:
        file.write(f"TELEGRAM_CHAT_ID={CHAT_ID}\n")
    assert isinstance(get_settings().bot, TelegramBot)


# --- card: the message itself ---------------------------------------------


def shown(text):
    """What a reader sees. It fails where Telegram would refuse the message: a character
    that has to be escaped, or a tag that is not closed.
    https://core.telegram.org/bots/api#html-style"""
    plain = re.sub(r"<(b|i|code)>([^<>]*)</\1>", r"\2", text)
    assert not re.search(r"[<>]|&(?!(lt|gt|amp|quot);)", plain), plain
    return html.unescape(plain)


def test_card1_a_large_buy(raised):
    message = build_message(raised[FIRST_ALERT])

    # Line 133 of ticks.csv: 1,500 shares at 1055, so 1,500 * 1,055 = 1,582,500 TWD.
    # ICT is one hour behind TST: 09:15:10 - 1:00:00 = 08:15:10.
    assert message == {
        "text": "<b>2330 BUY · Large print</b>\n"
        "1,500 shares · last 1,055 TWD\n"
        "Notional: 1,582,500 TWD\n"
        "2026-12-23 09:15:10 TST\n"
        "08:15:10 ICT\n"
        "<code>2330-20261223T091510-LARGE-BUY-133</code>\n"
        "<i>Simulated data · Not trading advice</i>",
        "parse_mode": "HTML",
    }
    assert shown(message["text"]).endswith("\nSimulated data · Not trading advice")


def test_card2_a_split_sell(raised):
    # Lines 1078 to 1081: 2500 + 2000 + 2500 + 2000 = 9,000 shares. The last one was at 187.50.
    # 4,500 * 188 + 4,500 * 187.5 = 846,000 + 843,750 = 1,689,750 TWD.
    text = shown(build_message(raised["2317-20261223T110518-SPLIT-SELL-1081"])["text"])

    assert text.splitlines() == [
        "2317 SELL · Split order",
        "9,000 shares · last 187.5 TWD",
        "Notional: 1,689,750 TWD",
        "2026-12-23 11:05:18 TST",
        "10:05:18 ICT",
        "2317-20261223T110518-SPLIT-SELL-1081",
        "Simulated data · Not trading advice",
    ]


def test_card3_a_large_print_of_unknown_side_says_so(run_engine, make_row):
    # Between bid and ask nobody can tell who was in a hurry (decision S1).
    [alert] = run_engine([(2, make_row(bid1="1050.00", price="1052.00", ask1="1055.00"))])

    assert shown(build_message(alert)["text"]).startswith("2330 UNKNOWN · Large print\n")


def test_card4_nothing_that_happens_later_is_in_it(raised, run_engine):
    final = run_engine(read_rows(DATA / "ticks.csv"))
    assert final[0]["simulation"]["net_return_pct"] == -1.5081  # it really knows the end

    for alert in final:
        assert build_message(alert) == build_message(raised[alert["alert_id"]])
    # The words of a result, and the prices at which this trade is bought and sold.
    text = shown(build_message(final[0])["text"]).lower()
    for word in ("gross", "net", "exit", "entry", "return", "%", "1,060", "1,050"):
        assert word not in text


@pytest.mark.parametrize("symbol", ["<b>", "A&B", "&lt;", "a<b>c</i>", "_*[]()~`>#+-=|{}.!\\", "台積電"])
def test_card5_strange_characters_do_not_break_the_message(raised, symbol):
    alert = raised[FIRST_ALERT] | {"symbol": symbol, "alert_id": f"{symbol}-133"}

    text = shown(build_message(alert)["text"])

    assert text.startswith(f"{symbol} BUY · Large print\n")
    assert f"\n{symbol}-133\n" in text


def test_card6_the_notional_is_the_one_of_the_alert(raised):
    # Three prints at two prices: 3,000 * 185.5 + 3,000 * 185.5 + 3,000 * 186 = 1,671,000 TWD.
    # Multiplying all shares with the last price would give 9,000 * 186 = 1,674,000 TWD.
    alert = raised["2317-20261223T094507-SPLIT-BUY-391"]
    assert "9,000 shares · last 186 TWD\nNotional: 1,671,000 TWD\n" in build_message(alert)["text"]

    # Only the number of module 1 counts, whatever the other two are.
    alert = alert | {"signal": alert["signal"] | {"notional_twd": 1234567.5}}
    assert "\nNotional: 1,234,567.5 TWD\n" in build_message(alert)["text"]


# --- mock: logs/bot_alerts.jsonl ------------------------------------------


def test_mock1_one_line_for_each_alert(server, log_file, raised):
    assert not log_file.parent.exists()  # the folder is made when it is needed
    server.start(speed=600)
    server.finish()

    assert log_lines(log_file) == [
        {"alert_id": alert_id, **build_message(raised[alert_id])} for alert_id in SEVEN_ALERTS
    ]
    assert log_file.read_bytes().count(b"\n") == 7
    assert deliveries(server) == dict.fromkeys(SEVEN_ALERTS, ("MOCK", None))


def test_mock2_the_line_is_written_at_once(server, log_file):
    server.start()
    server.play_until("09:15:09")
    assert not log_file.exists()

    server.play_until("09:15:10")
    assert [line["alert_id"] for line in log_lines(log_file)] == [FIRST_ALERT]


def test_mock3_the_text_is_the_one_telegram_would_get(running, telegram, bot, log_file, tmp_path):
    with running() as server:
        server.start()
        server.finish()
    with running(bot=bot, db_file=tmp_path / "other.db") as server:
        server.start()
        server.finish()
        until(lambda: all_sent(server))

    logged = log_lines(log_file)
    assert len(logged) == 7
    for line, request in zip(logged, telegram.requests, strict=True):
        del line["alert_id"]
        assert line | {"chat_id": CHAT_ID} == request["body"]


def test_mock4_a_second_replay_adds_its_own_lines(server, log_file):
    # As in Telegram, where the old messages stay in the chat (decision C17).
    for _ in range(2):
        server.start(speed=600)
        server.finish()

    assert [line["alert_id"] for line in log_lines(log_file)] == SEVEN_ALERTS * 2


def test_mock5_every_line_is_valid_whatever_the_symbol_is(server, data_dir, log_file):
    # The file is read as it is, so somebody may have written a strange symbol into it.
    symbol = "<&>\u2028台"
    rows = HEADER + ROW.replace("2330", symbol)
    (data_dir / "ticks.csv").write_text(rows, encoding="utf-8")
    server.start()
    server.finish()

    [line] = log_file.read_text(encoding="utf-8").splitlines()  # splits at \u2028 as well
    assert shown(json.loads(line)["text"]).startswith(f"{symbol} BUY")


def test_mock6_a_file_that_cannot_be_written_stops_nothing(server, log_file, caplog):
    log_file.mkdir(parents=True)  # a folder with this name is in the way
    server.start()
    server.finish()

    assert deliveries(server) == dict.fromkeys(SEVEN_ALERTS, ("FAILED", "LOG_NOT_WRITTEN"))
    assert set(server.report_statuses()) == {"DONE"}
    assert f"{FIRST_ALERT}: message failed (LOG_NOT_WRITTEN)" in caplog.text


# --- send: one message ----------------------------------------------------


def test_send1_an_accepted_message(bot, telegram):
    assert send(bot) == ("SENT", None)

    assert telegram.requests == [
        {
            "path": f"/bot{TOKEN}/sendMessage",
            "body": {"chat_id": CHAT_ID, "text": "hello", "parse_mode": "HTML"},
        }
    ]


@pytest.mark.parametrize(
    ("reply", "error"),
    [
        pytest.param(refusal(401, "Unauthorized"), "WRONG_TOKEN", id="unknown token"),
        pytest.param(refusal(404, "Not Found"), "WRONG_TOKEN", id="no token at all"),
        pytest.param(refusal(400, "Bad Request: chat not found"), "CHAT_REFUSED", id="no chat"),
        pytest.param(
            refusal(400, "Bad Request: group chat was upgraded", migrate_to_chat_id=-100),
            "CHAT_REFUSED",
            id="the chat has a new id",
        ),
        pytest.param(
            refusal(403, "Forbidden: bot was blocked by the user"), "CHAT_REFUSED", id="blocked"
        ),
        pytest.param(refusal(400, "Bad Request: message is too long"), "REJECTED", id="other 400"),
        pytest.param((302, b""), "REJECTED", id="a redirect"),
        pytest.param(refusal(429, "Too Many Requests"), "RATE_LIMITED", id="429 without a time"),
        # It may have arrived, so sending it again could show the alert twice.
        pytest.param(refusal(500, "Internal Server Error"), "UNCLEAR", id="500"),
        pytest.param((502, b"<html>Bad Gateway</html>"), "UNCLEAR", id="502 as a web page"),
        pytest.param((200, b"<html>Welcome</html>"), "UNCLEAR", id="200 as a web page"),
        pytest.param((200, b"[]"), "UNCLEAR", id="200 with another JSON"),
        pytest.param(DROP, "UNCLEAR", id="hangs up"),
        pytest.param(HANG, "UNCLEAR", id="no answer in time"),
    ],
)
def test_send2_an_error_that_is_not_tried_again(telegram, reply, error):
    timeout_sec = 0.3 if reply is HANG else 10
    clock = BotClock()
    telegram.replies = [reply]

    result = send(TelegramBot(TOKEN, CHAT_ID, clock, telegram.url, timeout_sec))

    assert result == ("FAILED", error)
    assert len(telegram.requests) == 1
    assert clock.pauses == []


def test_send3_after_429_it_waits_exactly_as_long_as_telegram_asks(telegram):
    clock = BotClock()
    telegram.replies = [wait(7), wait(3600)]

    result = send(TelegramBot(TOKEN, CHAT_ID, clock, telegram.url))

    assert result == ("SENT", None)
    assert clock.pauses == [7, 3600]
    assert len(telegram.requests) == 3
    assert telegram.requests[0] == telegram.requests[2]


def test_send4_after_three_attempts_it_gives_up(telegram):
    clock = BotClock()
    telegram.replies = [wait(5)] * 3 + [200]
    bot = TelegramBot(TOKEN, CHAT_ID, clock, telegram.url)

    assert send(bot) == ("FAILED", "RATE_LIMITED")
    assert len(telegram.requests) == 3
    assert clock.pauses == [5, 5]

    # Telegram has asked for another 5 s. That holds for the next message as well.
    assert send(bot) == ("SENT", None)
    assert clock.pauses == [5, 5, 5]


def test_send5_a_wait_that_was_cancelled_still_counts(telegram):
    """A new replay cancels the old messages, but Telegram does not know that."""

    class Impatient(BotClock):
        async def sleep(self, seconds):
            if seconds > 0 and not self.pauses:
                self.pauses.append(seconds)
                raise asyncio.CancelledError
            await super().sleep(seconds)

    clock = Impatient()
    telegram.replies = [wait(60)]
    bot = TelegramBot(TOKEN, CHAT_ID, clock, telegram.url)

    with pytest.raises(asyncio.CancelledError):
        send(bot)
    assert send(bot) == ("SENT", None)
    assert clock.pauses == [60, 60]


@pytest.mark.parametrize("seconds", [0, -5, "7", 2.5, True, None])
def test_send6_a_waiting_time_that_makes_no_sense_is_not_guessed(bot, telegram, seconds):
    telegram.replies = [refusal(429, "Too Many Requests", retry_after=seconds)]

    assert send(bot) == ("FAILED", "RATE_LIMITED")
    assert len(telegram.requests) == 1


@pytest.fixture
def broken_line(monkeypatch):
    """The first connections fail, before anything could be sent."""

    def _broken_line(error, times):
        real = httpx.AsyncHTTPTransport.handle_async_request
        failed = []

        async def connect(self, request):
            if len(failed) < times:
                failed.append(request)
                raise error("no way to the server")
            return await real(self, request)

        monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", connect)
        return failed

    return _broken_line


@pytest.mark.parametrize("error", ["ConnectError", "ConnectTimeout"])
def test_send7_without_a_connection_nothing_was_sent_so_it_is_tried_again(
    telegram, broken_line, error
):
    clock = BotClock()
    failed = broken_line(getattr(httpx, error), times=2)

    result = send(TelegramBot(TOKEN, CHAT_ID, clock, telegram.url))

    assert result == ("SENT", None)
    assert (len(failed), len(telegram.requests)) == (2, 1)
    assert len(clock.pauses) == 2


def test_send8_without_any_connection_it_gives_up_after_three_attempts(bot, telegram, broken_line):
    failed = broken_line(httpx.ConnectError, times=1000)

    assert send(bot) == ("FAILED", "UNREACHABLE")
    assert (len(failed), len(telegram.requests)) == (3, 0)
    # Some networks swallow every attempt without a word. Connecting needs its own limit,
    # shorter than the one for the whole attempt, or this would count as UNCLEAR.
    assert failed[0].extensions["timeout"]["connect"] < TIMEOUT_SEC


@pytest.mark.parametrize("token", ["1:a/../b", "1:a b", "1:a?b=c#d", "1:khóa", "1:two\nlines"])
def test_send9_a_strange_token_cannot_change_the_address(telegram, token):
    telegram.replies = [refusal(404, "Not Found")]

    assert send(TelegramBot(token, CHAT_ID, BotClock(), telegram.url)) == ("FAILED", "WRONG_TOKEN")
    [request] = telegram.requests
    assert re.fullmatch(r"/bot1:[^/?# ]+/sendMessage", request["path"])


# --- status: how far a message is -----------------------------------------


def test_status1_exactly_one_message_for_each_alert_as_soon_as_it_is_raised(running, telegram, bot):
    with running(bot=bot) as server:
        server.start()
        server.play_until("09:15:09")
        assert telegram.requests == []

        server.play_until("09:15:10")
        until(lambda: all_sent(server))
        assert telegram.alert_ids() == [FIRST_ALERT]
        assert server.alerts()[0]["simulation"]["status"] == "PENDING_ENTRY"  # not bought yet

        server.finish()  # each alert still changes: bought, sold, report written
        until(lambda: all_sent(server))
        assert telegram.alert_ids() == SEVEN_ALERTS


def test_status2_waiting_until_telegram_has_answered(running, telegram, bot):
    telegram.replies = [SLOW]
    with running(bot=bot) as server:
        browser = Browser(server)
        server.start()
        server.play_until("09:15:11")
        until(lambda: telegram.requests)
        assert deliveries(server) == {FIRST_ALERT: ("PENDING", None)}

        telegram.released.set()
        until(lambda: all_sent(server))

        # A browser is told as well, without asking.
        alerts = [message["data"] for message in browser.read() if message["type"] == "alert"]
        assert [alert["delivery_status"] for alert in alerts] == ["PENDING", "SENT"]


def test_status3_a_late_answer_does_not_bring_back_an_old_row(running, telegram, bot):
    """The answer comes 16 minutes after the alert. By then it has been sold and has a report."""
    telegram.replies = [SLOW]
    with running(bot=bot) as server:
        browser = Browser(server)
        server.start()
        server.play_until("09:31:00")
        telegram.released.set()
        until(lambda: all_sent(server))

        last = [message["data"] for message in browser.read() if message["type"] == "alert"][-1]
        assert last == server.alerts()[0]
        assert last["simulation"]["status"] == "CLOSED"
        assert (last["report_status"], last["verification_status"]) == ("DONE", "FALLBACK")
        assert last["delivery_status"] == "SENT"


def test_status4_a_failure_says_why_and_the_next_message_is_sent_all_the_same(
    running, telegram, bot, caplog
):
    telegram.replies = [refusal(400, "Bad Request: chat not found")]
    with running(bot=bot) as server:
        server.start()
        server.play_until("09:46:00")
        until(lambda: len(telegram.requests) == 2)
        until(lambda: deliveries(server)[SECOND_ALERT] == ("SENT", None))

        assert deliveries(server)[FIRST_ALERT] == ("FAILED", "CHAT_REFUSED")
    assert f"{FIRST_ALERT}: message failed (CHAT_REFUSED)" in caplog.text
    assert "HTTP 400" in caplog.text


def test_status5_in_mock_mode_no_browser_ever_sees_it_waiting(server):
    browser = Browser(server)
    server.start()
    server.finish()

    alerts = [message["data"] for message in browser.read() if message["type"] == "alert"]
    assert {alert["delivery_status"] for alert in alerts} == {"MOCK"}


def test_status6_saving_a_status_never_turns_seq_back(db_file):
    # The browsers would take a new change for an old one (decision A11).
    with contextlib.closing(Store(db_file)) as store:
        store.save(10, {})
        store.save_delivery(5, FIRST_ALERT, Delivery("MOCK"))
        assert store.load_replay()[0] == 10
        store.save_delivery(11, FIRST_ALERT, Delivery("MOCK"))
        assert store.load_replay()[0] == 11


# --- back: Telegram is slow or broken -------------------------------------


def test_back1_a_slow_telegram_holds_up_neither_the_replay_nor_the_reports(running, telegram, bot):
    telegram.replies = [SLOW]
    llm = FakeLLM()
    with running(bot=bot, llm=llm.llm) as server:
        server.start(speed=60)
        server.wait(269.9)
        assert server.replay()["status"] == "RUNNING"
        server.finish()  # after exactly 270 s, and with all seven reports
        assert set(server.report_statuses()) == {"DONE"}
        assert deliveries(server) == dict.fromkeys(SEVEN_ALERTS, ("PENDING", None))
        assert len(telegram.requests) == 1

        telegram.released.set()  # the replay is over, but the messages still go out
        until(lambda: all_sent(server))
        assert telegram.alert_ids() == SEVEN_ALERTS


def test_back2_a_broken_telegram_changes_nothing_else(running, telegram, bot, tmp_path):
    telegram.replies = [refusal(401, "Unauthorized")] * 7

    def without_delivery(server):
        return [
            {name: value for name, value in alert.items() if not name.startswith("delivery")}
            for alert in server.alerts()
        ]

    with running(bot=bot) as server:
        server.start()
        server.finish()
        until(lambda: set(deliveries(server).values()) == {("FAILED", "WRONG_TOKEN")})
        broken = without_delivery(server), server.replay()
    with running(db_file=tmp_path / "other.db") as server:
        server.start()
        server.finish()
        assert (without_delivery(server), server.replay()) == broken
    assert len(telegram.requests) == 7  # one each, never again


def test_back3_an_unexpected_error_costs_only_one_message(running, telegram, bot, caplog):
    class BrokenOnce:
        broken = True

        async def send(self, message):
            if self.broken:
                self.broken = False
                raise RuntimeError(f"cannot open /bot{TOKEN}/sendMessage")
            return await bot.send(message)

    with running(bot=BrokenOnce()) as server:
        server.start()
        server.finish()
        until(lambda: len(telegram.requests) == 6)
        until(lambda: ("PENDING", None) not in deliveries(server).values())
        # It may have happened after the message had left.
        expected = dict.fromkeys(SEVEN_ALERTS, ("SENT", None)) | {FIRST_ALERT: ("FAILED", "UNCLEAR")}
        assert deliveries(server) == expected
    assert "RuntimeError" in caplog.text
    assert TOKEN not in caplog.text


def test_back4_a_status_that_cannot_be_saved_stops_nothing(running, telegram, bot, monkeypatch):
    def disk_full(*args):
        raise sqlite3.OperationalError("database or disk is full")

    monkeypatch.setattr(Store, "save_delivery", disk_full)
    with running(bot=bot) as server:
        server.start()
        server.finish()
        until(lambda: all_sent(server))
    monkeypatch.undo()

    # The database still says "waiting". Nobody knows better, and nothing is sent twice.
    with running(bot=bot) as server:
        assert deliveries(server) == dict.fromkeys(SEVEN_ALERTS, ("FAILED", "SERVER_STOPPED"))
    assert len(telegram.requests) == 7


# --- again: a new replay --------------------------------------------------


def test_again1_a_new_replay_cancels_the_old_messages_and_sends_its_own(running, telegram, bot):
    telegram.replies = [SLOW]
    with running(bot=bot) as server:
        server.start()
        server.finish()
        until(lambda: telegram.requests)  # one is on its way, six are waiting

        server.start()
        assert server.alerts() == []
        server.play_until("09:15:11")
        until(lambda: all_sent(server))
        server.finish()
        until(lambda: all_sent(server))

    assert telegram.alert_ids() == [FIRST_ALERT, *SEVEN_ALERTS]


def test_again1_an_old_message_that_waits_for_429_is_never_sent(running, telegram):
    class LongPause(BotClock):
        """The first pause lasts until the test ends it."""

        def __init__(self):
            super().__init__()
            self.over = asyncio.Event()

        async def sleep(self, seconds):
            await super().sleep(seconds)
            if seconds > 0:
                await self.over.wait()

    clock = LongPause()
    telegram.replies = [wait(60)]
    with running(bot=TelegramBot(TOKEN, CHAT_ID, clock, telegram.url)) as server:
        server.start()
        server.finish()
        until(lambda: clock.pauses == [60])

        server.start()
        server.client.portal.call(clock.over.set)
        server.finish()
        until(lambda: all_sent(server))
        server.client.portal.call(asyncio.sleep, 0.05)

    assert telegram.alert_ids() == [FIRST_ALERT, *SEVEN_ALERTS]


@pytest.mark.parametrize("ending", ["answer", "error"])
def test_again2_a_late_result_is_not_given_to_the_new_replay(running, ending):
    """The worst case: the old message ignores the request to stop, and its result comes
    while the new replay has an alert with exactly the same alert_id."""

    class Stubborn:
        def __init__(self):
            self.calls = []
            self.old_may_end = asyncio.Event()

        async def send(self, message):
            self.calls.append("new" if self.calls else "old")
            if self.calls != ["old"]:
                await asyncio.sleep(3600)
            while not self.old_may_end.is_set():
                with contextlib.suppress(asyncio.CancelledError):
                    await self.old_may_end.wait()
            self.calls.append("old ended")
            if ending == "error":
                raise RuntimeError
            return Delivery("SENT")

    bot = Stubborn()
    with running(bot=bot) as server:
        server.start()
        server.finish()
        until(lambda: bot.calls == ["old"])

        server.start()
        server.play_until("09:15:11")
        until(lambda: bot.calls == ["old", "new"])
        before = server.get()
        server.client.portal.call(bot.old_may_end.set)
        until(lambda: "old ended" in bot.calls)
        server.client.portal.call(asyncio.sleep, 0.05)

        assert server.get() == before
        assert deliveries(server) == {FIRST_ALERT: ("PENDING", None)}


def test_again3_switching_from_telegram_to_mock_mode_leaves_nothing_behind(running, telegram, bot):
    telegram.replies = [refusal(401, "Unauthorized")] * 7
    with running(bot=bot) as server:
        server.start()
        server.finish()
        until(lambda: len(telegram.requests) == 7)
    with running() as server:
        server.start()
        server.finish()
        assert deliveries(server) == dict.fromkeys(SEVEN_ALERTS, ("MOCK", None))


# --- stop: the server stops -----------------------------------------------


def test_stop1_what_was_sent_stays_sent_and_is_not_sent_again(running, telegram, bot):
    telegram.replies = [200, refusal(403, "Forbidden: bot was blocked by the user")]
    with running(bot=bot) as server:
        server.start()
        server.finish()
        until(lambda: ("PENDING", None) not in deliveries(server).values())
        before = server.get()
        assert deliveries(server)[SECOND_ALERT] == ("FAILED", "CHAT_REFUSED")

    with running(bot=bot) as server:
        assert server.get() == before
    assert len(telegram.requests) == 7


@pytest.mark.parametrize("ending", ["ctrl+c", "power cut"])
def test_stop2_no_message_waits_for_ever_or_is_sent_late(
    running, telegram, bot, db_file, tmp_path, ending
):
    telegram.replies = [200, SLOW]
    copy = tmp_path / "after_the_power_cut.db"
    with running(bot=bot) as server:
        server.start()
        server.play_until("10:21:00")
        until(lambda: len(telegram.requests) == 2)
        # One was sent, one is on its way, one has not even been tried.
        assert [status for status, _ in deliveries(server).values()] == ["SENT", "PENDING", "PENDING"]
        shutil.copy(db_file, copy)  # exactly what is on the disk at this moment
        seq = server.get()["seq"]
        stopping_at = time.monotonic()
    assert time.monotonic() - stopping_at < 5  # it does not wait for Telegram

    with running(bot=bot, db_file=db_file if ending == "ctrl+c" else copy) as server:
        assert deliveries(server) == {
            FIRST_ALERT: ("SENT", None),
            SECOND_ALERT: ("FAILED", "SERVER_STOPPED"),
            SEVEN_ALERTS[2]: ("FAILED", "SERVER_STOPPED"),
        }
        if ending == "ctrl+c":
            assert server.get()["seq"] > seq  # the list is another one now
        server.settle()
        assert len(telegram.requests) == 2

        server.start()
        server.finish()
        until(lambda: all_sent(server))
        assert telegram.alert_ids()[2:] == SEVEN_ALERTS


def test_stop2_a_status_of_the_replay_before_does_not_come_back(running, telegram, bot):
    telegram.replies = [200] * 7 + [SLOW]
    with running(bot=bot) as server:
        server.start()
        server.finish()
        until(lambda: all_sent(server))
        server.start()  # the same seven alert_ids, but these messages do not get through
        server.finish()
        until(lambda: len(telegram.requests) == 8)
        before = server.get()

    with running(bot=bot) as server:
        assert deliveries(server) == dict.fromkeys(SEVEN_ALERTS, ("FAILED", "SERVER_STOPPED"))
        assert server.get()["seq"] > before["seq"]


# The tables of step 10, before there was a bot.
OLD_SCHEMA = """
CREATE TABLE replay (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER NOT NULL, state TEXT NOT NULL);
CREATE TABLE alerts (position INTEGER PRIMARY KEY, alert_id TEXT NOT NULL UNIQUE, payload TEXT NOT NULL);
CREATE TABLE reports (alert_id TEXT PRIMARY KEY, report TEXT NOT NULL);
"""


def test_stop3_a_database_from_before_the_bot_can_still_be_opened(
    running, telegram, bot, db_file, run_engine
):
    alerts = run_engine(read_rows(DATA / "ticks.csv"))
    state = {"status": "FINISHED", "speed": 600.0, "clean_ticks": 2308}
    db_file.parent.mkdir()
    with contextlib.closing(sqlite3.connect(db_file)) as db, db:
        db.executescript(OLD_SCHEMA)
        db.execute("INSERT INTO replay VALUES (1, 500, ?)", (json.dumps(state),))
        rows = [(alert["alert_id"], json.dumps(alert)) for alert in alerts]
        db.executemany("INSERT INTO alerts (alert_id, payload) VALUES (?, ?)", rows)

    with running(bot=bot) as server:
        server.settle()
        assert server.replay()["clean_ticks"] == 2308
        # Nobody was ever told about these alerts, and it is too late now.
        assert deliveries(server) == dict.fromkeys(SEVEN_ALERTS, ("FAILED", "NEVER_SENT"))
        assert telegram.requests == []

        server.start()
        server.finish()
        until(lambda: all_sent(server))
    assert telegram.alert_ids() == SEVEN_ALERTS


# --- secret: the token ----------------------------------------------------


@pytest.mark.parametrize(
    "reply",
    [
        200,
        wait(1),
        refusal(400, "Bad Request: chat not found"),
        refusal(401, "Unauthorized"),
        refusal(500, "Internal Server Error"),
        (302, b""),
        (502, TOKEN.encode()),
        DROP,
        HANG,
    ],
    ids=["ok", "429", "400", "401", "500", "302", "502", "hangs up", "no answer"],
)
def test_secret1_the_token_is_nowhere(running, telegram, db_file, tmp_path, caplog, capfd, reply):
    """All libraries log everything here, and the server repeats the token in its answers."""
    telegram.replies = [reply] * 21
    bot = TelegramBot(TOKEN, CHAT_ID, BotClock(), telegram.url, 0.1 if reply is HANG else 10)
    with caplog.at_level(logging.DEBUG), running(bot=bot) as server:
        browser = Browser(server)
        server.start()
        server.finish()
        until(lambda: ("PENDING", None) not in deliveries(server).values())
        answers = [server.client.get(f"/alerts/{alert_id}/report").text for alert_id in SEVEN_ALERTS]
        answers += [server.client.get(path).text for path in ("/alerts", "/openapi.json")]
        answers += browser.texts()
        stored = db_file.read_bytes()

    assert telegram.requests[0]["path"] == f"/bot{TOKEN}/sendMessage"  # it was really used
    if reply not in (DROP, HANG):
        assert "HTTP Request: POST" in caplog.text  # the log was really on
    everything = caplog.text + "".join(capfd.readouterr()) + "".join(answers)
    assert TOKEN not in everything and "test-token" not in everything
    assert TOKEN.encode() not in stored
    for path in tmp_path.rglob("*"):
        assert path.is_dir() or TOKEN.encode() not in path.read_bytes(), path


def test_secret2_a_token_without_a_chat_id_is_not_logged_either(running, log_file, caplog):
    bot = connect_bot({"TELEGRAM_BOT_TOKEN": TOKEN}, log_file, Clock())
    with caplog.at_level(logging.DEBUG), running(bot=bot) as server:
        server.start()
        server.finish()

    assert len(log_lines(log_file)) == 7
    assert TOKEN not in log_file.read_text(encoding="utf-8") + caplog.text


# --- safe: the tests themselves -------------------------------------------


def test_safe1_no_test_can_reach_the_real_telegram(stopped_messages):
    """This bot has the real address. The fixture in conftest.py stops it at the last moment."""
    assert send(TelegramBot(TOKEN, CHAT_ID, BotClock())) == ("FAILED", "UNREACHABLE")

    assert stopped_messages == [f"https://api.telegram.org/bot{TOKEN}/sendMessage"] * 3
    stopped_messages.clear()  # otherwise the fixture reports this test


def test_safe2_the_settings_of_this_computer_are_not_seen():
    assert "TELEGRAM_BOT_TOKEN" not in os.environ
    assert "TELEGRAM_CHAT_ID" not in os.environ


def test_safe3_the_http_library_is_pinned():
    # It used to be there only because the LLM libraries need it. How it logs and which of its
    # errors mean "nothing was sent" matters here.
    lines = (ROOT / "requirements.txt").read_text(encoding="utf-8").splitlines()
    assert any(line.startswith("httpx==") for line in lines)
