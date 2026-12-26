"""Tests for what happens next to the replay: the report queue and the WebSocket.

queue: who writes which report, when, and what if something goes wrong.
note:  the finished report, as GET /alerts/{alert_id}/report returns it.
ws:    the messages of /ws/alerts.
real:  the same with a real uvicorn server on 127.0.0.1. TestClient brings its own
       WebSocket, so it would not notice that the library uvicorn needs is missing.

No test needs the internet, a real LLM or the .env of the project. As in test_api.py the
replay lives by a FakeClock: the day at 60x takes 270 s on that clock, and no real time.
"""

import asyncio
import gc
import inspect
import json
import logging
import shutil
import socket
import sqlite3
import struct
import threading
import time

import httpx2
import pytest
import uvicorn
from fastapi.testclient import TestClient
from websockets.exceptions import ConnectionClosed
from websockets.sync.client import connect

import app.api
import app.replay
import app.report
from app.api import Settings, app as fastapi_app, get_settings
from app.bot import MockBot
from app.llm import InvalidSettings
from app.report import LLM, Unavailable
from app.store import Store

# The second line imports fixtures. pytest finds them by their names in this file.
from test_api import DATA, FIRST_ALERT, HEADER, ROW, SEVEN_ALERTS, FakeClock, Server, until
from test_api import config_file, data_dir, db_file, log_file, running, server  # noqa: F401

SECOND_ALERT = SEVEN_ALERTS[1]  # raised at 09:45:07, sold at 10:00:10
FIRST_SELL = SEVEN_ALERTS[2]  # raised at 10:20:00, never traded


def correct_answer(alert):
    """An answer that passes the gate, for any alert."""
    return {
        "claims": [
            {
                "citations": [alert["alert_id"]],
                "fields": ["signal.volume_shares"],
                "text": f"The signal covered {alert['signal.volume_shares']} shares.",
            }
        ]
    }


def wrong_answer(alert):
    answer = correct_answer(alert)
    answer["claims"][0]["text"] = "The signal covered 7 shares."
    return answer


class FakeLLM:
    """Answers every request at once, or with slow=True only after release().

    A slow one stands for an LLM that needs 60 seconds: whatever the test does before
    release() happens during those seconds.
    """

    def __init__(self, slow=False, answer=correct_answer):
        self.asked = []  # the alert_id of every request, in order
        self.cancelled = []
        self.most_at_once = 0
        self.answer = answer
        self.llm = LLM(provider="fake", write=self._write, timeout_sec=60)
        self._at_work = 0
        self._may_answer = asyncio.Semaphore(0 if slow else 1000)

    async def _write(self, prompt):
        alert = json.loads(prompt.split("\n<alert>\n")[1].split("\n</alert>")[0])
        self.asked.append(alert["alert_id"])
        self._at_work += 1
        self.most_at_once = max(self.most_at_once, self._at_work)
        try:
            await self._may_answer.acquire()
        except asyncio.CancelledError:
            self.cancelled.append(alert["alert_id"])
            raise
        finally:
            self._at_work -= 1
        return self.answer(alert)

    def release(self, server, answers=1000):
        for _ in range(answers):
            server.client.portal.call(self._may_answer.release)

    def pause(self, server):
        """Be slow again."""
        while not self._may_answer.locked():
            server.client.portal.call(self._may_answer.acquire)


def report(server, alert_id):
    response = server.client.get(f"/alerts/{alert_id}/report")
    assert response.status_code == 200, response.text
    return response.json()


def statuses(server):
    return dict(zip(server.alert_ids(), server.report_statuses(), strict=True))


# --- The queue ------------------------------------------------------------


def test_queue1_a_report_is_written_as_soon_as_the_result_is_final(running):
    llm = FakeLLM()
    with running(llm=llm.llm) as server:
        server.start()

        server.play_until("09:30:21")  # bought at 09:15:12, to be sold 15 minutes later
        assert statuses(server) == {FIRST_ALERT: "WAITING_TRADE"}
        assert llm.asked == []

        server.play_until("09:30:22")  # sold
        assert statuses(server) == {FIRST_ALERT: "DONE"}

        # A sell alert is never traded, so its result is final from the start.
        server.play_until("10:20:00")
        assert statuses(server)[FIRST_SELL] == "DONE"
        assert llm.asked == [FIRST_ALERT, SECOND_ALERT, FIRST_SELL]


def test_queue2_an_alert_that_could_not_be_bought_gets_a_report_too(server, data_dir):
    (data_dir / "ticks.csv").write_text(HEADER + ROW, encoding="utf-8")  # one row, 09:15:10
    server.start()

    # Until the close another tick could still come, and then it would be bought.
    server.play_until("13:29:59")
    assert statuses(server) == {FIRST_ALERT.replace("133", "2"): "WAITING_TRADE"}

    server.finish()
    [alert] = server.alerts()
    assert (alert["simulation"]["status"], alert["report_status"]) == ("NO_ENTRY", "DONE")


def test_queue3_a_slow_llm_does_not_hold_up_the_replay(running):
    llm = FakeLLM(slow=True)
    with running(llm=llm.llm) as server:
        server.start(speed=60)
        server.wait(269.9)
        assert server.replay()["status"] == "RUNNING"
        # 16,200 s / 60 = 270 s, as without any LLM. It has not answered once so far, and
        # GET /alerts still does.
        server.wait(270)
        assert server.replay()["status"] == "FINISHED"
        assert server.replay()["clean_ticks"] == 2308
        until(lambda: llm.asked)
        assert statuses(server) == dict.fromkeys(SEVEN_ALERTS, "WAITING_REPORT") | {
            FIRST_ALERT: "GENERATING"
        }

        llm.release(server)
        server.settle()
        assert set(server.report_statuses()) == {"DONE"}


def test_queue4_reports_are_written_one_at_a_time_and_in_order(running):
    llm = FakeLLM(slow=True)
    with running(llm=llm.llm) as server:
        server.start()
        server.wait(270)

        for number, alert_id in enumerate(SEVEN_ALERTS, start=1):
            until(lambda: len(llm.asked) == number)
            assert statuses(server)[alert_id] == "GENERATING"
            assert server.report_statuses().count("DONE") == number - 1
            llm.release(server, answers=1)
        server.settle()

    assert llm.asked == SEVEN_ALERTS
    assert llm.most_at_once == 1


def test_queue5_every_alert_gets_exactly_one_report(running):
    llm = FakeLLM()
    with running(llm=llm.llm) as server:
        server.start()
        for session_time in ("09:31:00", "10:30:00", "12:00:00"):  # looking changes nothing
            server.play_until(session_time)
            report(server, FIRST_ALERT)
        server.finish()
    with running(llm=llm.llm) as server:  # nor does a restart
        assert set(server.report_statuses()) == {"DONE"}

    assert llm.asked == SEVEN_ALERTS


def test_queue6_an_unexpected_error_costs_only_one_report(running, monkeypatch, caplog):
    write_report = app.replay.write_report
    key = "-".join(["AIza", "secret"])  # so that this line of code does not contain it

    async def broken_once(alert, news, llm):
        if alert["alert_id"] == SECOND_ALERT:
            raise RuntimeError(f"the key is {key}")
        return await write_report(alert, news, llm)

    monkeypatch.setattr(app.replay, "write_report", broken_once)
    with running() as server:
        server.start()
        server.finish()

        assert statuses(server) == dict.fromkeys(SEVEN_ALERTS, "DONE") | {SECOND_ALERT: "FAILED"}
        assert report(server, SECOND_ALERT) == {
            "alert_id": SECOND_ALERT,
            "status": "FAILED",
            "report": None,
            "news": [],
        }
    # The log says what and where, but not the text of the error.
    assert f"{SECOND_ALERT}: no report, unexpected RuntimeError" in caplog.text
    assert "broken_once" in caplog.text
    assert key not in caplog.text


def test_queue7_a_report_that_cannot_be_saved_costs_only_one_report(running, monkeypatch):
    save_report = Store.save_report

    def full_once(self, seq, report):
        if report["alert_id"] == SECOND_ALERT:
            raise sqlite3.OperationalError("database or disk is full")
        save_report(self, seq, report)

    monkeypatch.setattr(Store, "save_report", full_once)
    with running() as server:
        server.start()
        server.finish()
        assert statuses(server) == dict.fromkeys(SEVEN_ALERTS, "DONE") | {SECOND_ALERT: "FAILED"}

    # There is space again: the next start of the server makes up for it.
    monkeypatch.undo()
    with running() as server:
        server.settle()
        assert set(server.report_statuses()) == {"DONE"}


# --- The queue when a replay starts again ---------------------------------


def test_queue8_starting_again_cancels_the_old_reports(running):
    llm = FakeLLM(slow=True)
    with running(llm=llm.llm) as server:
        server.start()
        server.wait(270)
        until(lambda: llm.asked == [FIRST_ALERT])

        server.start()  # the old replay still has seven reports to write
        until(lambda: llm.cancelled == [FIRST_ALERT])
        assert server.alerts() == []

        llm.release(server)
        server.play_until("09:20:00")
        # The same alert_id as before, but this trade is still open.
        assert statuses(server) == {FIRST_ALERT: "WAITING_TRADE"}
        server.finish()
        assert set(server.report_statuses()) == {"DONE"}

    # Once for the first replay, then all seven for the second.
    assert llm.asked == [FIRST_ALERT, *SEVEN_ALERTS]


def test_queue8_nothing_of_a_finished_replay_is_shown_in_the_next_one(running):
    llm = FakeLLM(slow=True)
    with running(llm=llm.llm) as server:
        # The first replay ends with six reports and one failure.
        llm.release(server)
        with pytest.MonkeyPatch.context() as patch:
            save_report = Store.save_report

            def full_once(self, seq, report):
                if report["alert_id"] == SECOND_ALERT:
                    raise sqlite3.OperationalError("database or disk is full")
                save_report(self, seq, report)

            patch.setattr(Store, "save_report", full_once)
            server.start()
            server.finish()
        assert server.report_statuses().count("DONE") == 6

        llm.pause(server)
        server.start()
        server.move_to("09:20:00")
        assert statuses(server) == {FIRST_ALERT: "WAITING_TRADE"}
        assert report(server, FIRST_ALERT)["report"] is None
        server.move_to("10:01:00")
        until(lambda: len(llm.asked) == 8)
        assert statuses(server) == {FIRST_ALERT: "GENERATING", SECOND_ALERT: "WAITING_REPORT"}

        llm.release(server)
        server.finish()
        assert set(server.report_statuses()) == {"DONE"}
    assert llm.asked == SEVEN_ALERTS * 2


@pytest.mark.parametrize("ending", ["answer", "error"])
@pytest.mark.parametrize("session_time", ["09:20:00", "09:31:00"])
def test_queue9_a_late_answer_is_not_given_to_the_new_replay(
    running, monkeypatch, session_time, ending
):
    """The worst case: an LLM library that ignores the request to stop, and then answers
    while the new replay has an alert with exactly the same alert_id."""
    calls = []
    may_end = {"old": asyncio.Event(), "new": asyncio.Event()}

    async def stubborn(alert, news, llm):
        run = "new" if calls else "old"
        calls.append(run)
        while not may_end[run].is_set():
            try:
                await may_end[run].wait()
            except asyncio.CancelledError:
                pass
        calls.append(f"{run} ended")
        if run == "old" and ending == "error":
            raise RuntimeError
        return {"alert_id": alert["alert_id"], "verification_status": run, "claims": []}

    monkeypatch.setattr(app.replay, "write_report", stubborn)
    with running() as server:
        server.start()
        server.move_to("09:31:00")
        until(lambda: calls == ["old"])
        server.wait(270)

        server.start()
        server.move_to(session_time)
        before = server.get()
        server.client.portal.call(may_end["old"].set)
        until(lambda: "old ended" in calls)
        server.client.portal.call(asyncio.sleep, 0.05)

        after = server.get()
        if session_time == "09:20:00":
            assert after == before
            assert statuses(server) == {FIRST_ALERT: "WAITING_TRADE"}
        else:
            assert statuses(server) == {FIRST_ALERT: "GENERATING"}
        assert report(server, FIRST_ALERT)["report"] is None

        server.client.portal.call(may_end["new"].set)
        server.play_until("09:31:00")
        assert report(server, FIRST_ALERT)["report"]["verification_status"] == "new"


def test_queue9_a_late_answer_is_not_shown_after_a_failed_start(running, monkeypatch, data_dir):
    may_end = asyncio.Event()

    async def stubborn(alert, news, llm):
        while not may_end.is_set():
            try:
                await may_end.wait()
            except asyncio.CancelledError:
                pass
        return {"alert_id": alert["alert_id"], "verification_status": "old"}

    monkeypatch.setattr(app.replay, "write_report", stubborn)
    with running() as server:
        server.start()
        server.wait(270)
        until(lambda: "GENERATING" in server.report_statuses())
        (data_dir / "ticks.csv").unlink()
        server.start()
        server.wait(1)
        assert server.replay()["status"] == "FAILED"

        browser = Browser(server)
        server.client.portal.call(may_end.set)
        server.client.portal.call(asyncio.sleep, 0.05)
        assert browser.read() == []  # no alert that is in no list
        assert server.alerts() == []


# --- The queue when the server stops --------------------------------------


def test_queue10_reports_left_over_are_written_after_a_restart(running):
    slow, next_day = FakeLLM(slow=True), FakeLLM(slow=True)
    with running(llm=slow.llm) as server:
        server.start()
        server.wait(270)
        slow.release(server, answers=2)
        until(lambda: len(slow.asked) == 3)
        seq = server.get()["seq"]
        stopping_at = time.monotonic()
    # It does not wait for the LLM, which would never answer here.
    assert time.monotonic() - stopping_at < 5

    with running(llm=next_day.llm) as server:
        until(lambda: next_day.asked)  # nobody has pressed start
        assert server.get()["seq"] > seq  # GENERATING again, so there was a change
        next_day.release(server)
        server.settle()
        assert set(server.report_statuses()) == {"DONE"}
    assert next_day.asked == SEVEN_ALERTS[2:]  # two were finished, the third only begun


def test_queue11_a_power_cut_leaves_no_alert_waiting_either(running, db_file, tmp_path):
    copy = tmp_path / "after_the_power_cut.db"
    llm = FakeLLM(slow=True)
    with running(llm=llm.llm) as server:
        server.start()
        server.move_to("09:50:00")  # the first trade is over, the second is open
        until(lambda: llm.asked)
        shutil.copy(db_file, copy)  # exactly what is on the disk at this moment

    with running(db_file=copy) as server:
        server.settle()
        # The second trade will never end, because its replay is over.
        assert statuses(server) == {FIRST_ALERT: "DONE", SECOND_ALERT: "NO_REPORT"}
        assert report(server, SECOND_ALERT) == {
            "alert_id": SECOND_ALERT,
            "status": "NO_REPORT",
            "report": None,
            "news": [],
        }


def test_queue11_a_power_cut_after_the_last_report_loses_nothing(running, db_file, tmp_path):
    copy = tmp_path / "after_the_power_cut.db"
    with running() as server:
        server.start()
        server.finish()
        before = server.get()
        shutil.copy(db_file, copy)

    with running(db_file=copy) as server:
        assert server.get() == before


def test_queue12_without_the_news_no_report_is_made_up_after_a_restart(running, data_dir):
    llm = FakeLLM(slow=True)
    with running(llm=llm.llm) as server:
        server.start()
        server.wait(270)
    news = (data_dir / "news.json").read_bytes()
    (data_dir / "news.json").unlink()

    # A report would say that there was no news, which is not true.
    with running() as server:
        assert set(server.report_statuses()) == {"FAILED"}

    (data_dir / "news.json").write_bytes(news)
    with running() as server:
        server.settle()
        assert set(server.report_statuses()) == {"DONE"}


def test_queue13_a_stubborn_llm_cannot_make_the_server_write_on_while_stopping(
    running, monkeypatch
):
    """It ignores the request to stop. The other six reports must wait for the next start."""
    asked = []

    async def stubborn(alert, news, llm):
        asked.append(alert["alert_id"])
        try:
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            pass
        return {"alert_id": alert["alert_id"], "verification_status": "too late"}

    monkeypatch.setattr(app.replay, "write_report", stubborn)
    with running() as server:
        server.start()
        server.wait(270)
        until(lambda: asked)
        stopping_at = time.monotonic()
    assert time.monotonic() - stopping_at < 5
    assert asked == [FIRST_ALERT]


def test_queue14_a_failed_replay_leaves_no_alert_waiting(server, monkeypatch):
    server.start()
    server.play_until("09:50:00")
    browser = Browser(server)

    def disk_full(*args):
        raise sqlite3.OperationalError("database or disk is full")

    monkeypatch.setattr(Store, "save", disk_full)
    server.play_until("10:01:00")  # the second trade ends at 10:00:10
    monkeypatch.undo()

    assert server.replay()["status"] == "FAILED"
    assert statuses(server) == {FIRST_ALERT: "DONE", SECOND_ALERT: "NO_REPORT"}
    # A browser that is watching hears about both.
    failed, alert = browser.read()[-2:]
    assert (failed["type"], failed["data"]["status"]) == ("replay", "FAILED")
    assert (alert["data"]["alert_id"], alert["data"]["report_status"]) == (
        SECOND_ALERT,
        "NO_REPORT",
    )


# --- The queue while the LLM is overloaded --------------------------------


class Overloaded(Exception):
    """What a library raises when the service answers HTTP 503."""

    code = 503


def overloaded(alert):
    raise Overloaded


@pytest.fixture
def pause(monkeypatch):
    """Set the pause before asking again, in real seconds."""

    def _pause(seconds):
        policy = app.report.RETRY._replace(initial_interval=seconds, jitter=False)
        monkeypatch.setattr(app.report, "RETRY", policy)

    return _pause


def test_queue18_waiting_to_ask_again_does_not_hold_up_the_replay(running, pause):
    pause(60)
    llm = FakeLLM(answer=overloaded)
    with running(llm=llm.llm) as server:
        started = time.monotonic()
        server.start(speed=60)
        server.wait(269.9)
        assert server.replay()["status"] == "RUNNING"
        server.wait(270)  # 16,200 s / 60, as without any LLM
        assert server.replay()["status"] == "FINISHED"
        until(lambda: llm.asked)
        assert statuses(server) == dict.fromkeys(SEVEN_ALERTS, "WAITING_REPORT") | {
            FIRST_ALERT: "GENERATING"
        }
        assert time.monotonic() - started < 30  # the pause alone would take 60

    assert llm.asked == [FIRST_ALERT]


def test_queue19_starting_again_cancels_what_waits_to_ask_again(running, pause):
    pause(0.3)
    llm = FakeLLM(answer=overloaded)
    with running(llm=llm.llm) as server:
        server.start()
        server.wait(270)
        until(lambda: llm.asked)

        server.start()
        assert server.alerts() == []
        time.sleep(1)  # 0.3 s and 0.6 s would be over by now
        assert llm.asked == [FIRST_ALERT]

        llm.answer = correct_answer
        server.finish()
        assert {alert["verification_status"] for alert in server.alerts()} == {"VERIFIED"}

    assert llm.asked == [FIRST_ALERT, *SEVEN_ALERTS]


def test_queue20_the_server_stops_at_once_and_writes_the_report_after_a_restart(running, pause):
    pause(60)
    llm = FakeLLM(answer=overloaded)
    with running(llm=llm.llm) as server:
        server.start()
        server.wait(270)
        until(lambda: llm.asked)
        stopping_at = time.monotonic()
    assert time.monotonic() - stopping_at < 5
    assert llm.asked == [FIRST_ALERT]

    llm.answer = correct_answer
    with running(llm=llm.llm) as server:
        server.settle()
        assert set(server.report_statuses()) == {"DONE"}


# --- The provider ---------------------------------------------------------


def test_queue15_without_a_provider_all_seven_are_template_reports(server):
    server.start()
    server.finish()

    for alert_id in SEVEN_ALERTS:
        written = report(server, alert_id)["report"]
        assert written["verification_status"] == "FALLBACK"
        assert written["fallback_reason"] == "NO_PROVIDER"
        assert (written["provider"], written["attempts"]) == (None, 0)


@pytest.fixture
def project(tmp_path, data_dir, config_file, monkeypatch):
    """A copy of the project folder without a .env, so that the real one is never read."""
    monkeypatch.setattr(app.api, "ROOT", tmp_path)
    for name in ("LLM_PROVIDER", "LLM_TIMEOUT_SEC", "GOOGLE_API_KEY", "GEMINI_MODEL"):
        monkeypatch.delenv(name, raising=False)
    return tmp_path


def test_queue16_a_mistyped_provider_stops_the_server_at_the_start(project):
    (project / ".env").write_text("LLM_PROVIDER=gemni\n", encoding="utf-8")

    with pytest.raises(InvalidSettings, match="LLM_PROVIDER"), TestClient(fastapi_app):
        pass


@pytest.mark.parametrize(
    ("env", "llm"),
    [
        (None, None),
        ("LLM_PROVIDER=\n", None),
        ("LLM_PROVIDER=gemini\n", Unavailable("gemini", "NO_API_KEY")),
    ],
    ids=["no .env", "empty", "no key"],
)
def test_queue17_the_server_uses_the_provider_of_the_env_file(project, env, llm):
    if env is not None:
        (project / ".env").write_text(env, encoding="utf-8")

    assert get_settings().llm == llm
    with TestClient(fastapi_app) as client:
        assert client.get("/alerts").status_code == 200


# --- The finished report --------------------------------------------------


def test_note1_a_verified_report(running):
    with running(llm=FakeLLM().llm) as server:
        server.start()
        server.play_until("09:31:00")
        answer = report(server, FIRST_ALERT)

    # 1055 * 1500 is the large print of 09:15:10, so 1500 shares.
    text = "The signal covered 1500 shares."
    markdown = answer["report"].pop("markdown")
    assert answer == {
        "alert_id": FIRST_ALERT,
        "status": "DONE",
        "report": {
            "alert_id": FIRST_ALERT,
            "verification_status": "VERIFIED",
            "fallback_reason": None,
            "provider": "fake",
            "attempts": 1,
            "label": "Internal simulated research note, not trading advice.",
            "claims": [
                {
                    "text": text,
                    "fields": ["signal.volume_shares"],
                    "citations": [FIRST_ALERT],
                }
            ],
        },
        "news": [],  # the report cites none
    }
    assert f"- {text} [{FIRST_ALERT}]" in markdown


def test_note2_a_report_that_failed_the_gate_twice(running):
    llm = FakeLLM(answer=wrong_answer)
    with running(llm=llm.llm) as server:
        server.start()
        server.play_until("09:31:00")
        written = report(server, FIRST_ALERT)["report"]

    assert written["verification_status"] == "FALLBACK"
    assert written["fallback_reason"] == "VERIFICATION_FAILED"
    assert (written["provider"], written["attempts"]) == ("fake", 2)
    assert llm.asked == [FIRST_ALERT] * 2


def test_note3_the_sources_are_the_alert_and_the_news_published_by_then(server):
    server.start()
    server.finish()

    claims = report(server, FIRST_ALERT)["report"]["claims"]
    # N04 is about the same stock, but was published at 09:18, after the alert of 09:15:10.
    assert {source for claim in claims for source in claim["citations"]} == {
        FIRST_ALERT,
        "N01",
        "N02",
        "N03",
    }


def test_note4_the_list_and_the_report_give_the_same_status(running):
    llm = FakeLLM(slow=True)
    with running(llm=llm.llm) as server:
        server.start()
        server.move_to("11:41:00")
        llm.release(server, answers=1)
        until(lambda: len(llm.asked) == 2)

        # Sold and written; sold and being written; two sell alerts in the queue; bought
        # at 11:40:02 and still open.
        assert statuses(server) == {
            FIRST_ALERT: "DONE",
            SECOND_ALERT: "GENERATING",
            FIRST_SELL: "WAITING_REPORT",
            SEVEN_ALERTS[3]: "WAITING_REPORT",
            SEVEN_ALERTS[4]: "WAITING_TRADE",
        }
        for alert in server.alerts():
            answer = report(server, alert["alert_id"])
            assert answer["status"] == alert["report_status"]
            verdict = answer["report"] and answer["report"]["verification_status"]
            assert alert["verification_status"] == verdict
            assert (verdict is None) == (alert["report_status"] != "DONE")


def test_note5_a_report_is_the_same_after_a_restart(running):
    def all_reports(server):
        return [report(server, alert_id) for alert_id in SEVEN_ALERTS]

    with running() as server:
        server.start()
        server.finish()
        before = all_reports(server)
    with running() as server:
        assert all_reports(server) == before


# --- The news that a report cites -----------------------------------------

# From data/news.json. All three are about 2330 and were out when the alert was raised at
# 09:15:10. N04 was published at 09:18.
NEWS_OF_FIRST_ALERT = [
    {
        "id": "N01",
        "timestamp_tst": "2026-12-23T08:45:00+08:00",
        "headline": "[模擬新聞] 外資盤前評估先進製程產能利用率維持高檔",
    },
    {
        "id": "N02",
        "timestamp_tst": "2026-12-23T09:10:00+08:00",
        "headline": "[Mock] Institutional desk notes steady early bids in foundry bellwether",
    },
    {
        "id": "N03",
        "timestamp_tst": "2026-12-23T09:15:10+08:00",
        "headline": "[Mock] Sector commentary highlights AI server packaging demand",
    },
]


def change_news(data_dir, change):
    """Edit data/news.json while the server runs. `change` gets the news by id."""
    path = data_dir / "news.json"
    items = json.loads(path.read_text(encoding="utf-8"))
    change({item["id"]: item for item in items})
    path.write_text(json.dumps(items), encoding="utf-8")


def test_cited1_title_and_time_of_the_cited_news(server):
    server.start()
    server.finish()
    # The template report cites every piece of news that was out in time.
    assert report(server, FIRST_ALERT)["news"] == NEWS_OF_FIRST_ALERT


def test_cited2_news_that_the_report_does_not_cite_is_not_given(running):
    def cites_one(alert):
        answer = correct_answer(alert)
        claim = {"citations": ["N02"], "fields": [], "text": "A desk noted steady early bids."}
        answer["claims"].append(claim)
        return answer

    with running(llm=FakeLLM(answer=cites_one).llm) as server:
        server.start()
        server.play_until("09:31:00")
        answer = report(server, FIRST_ALERT)

    assert answer["report"]["verification_status"] == "VERIFIED"
    assert answer["news"] == [NEWS_OF_FIRST_ALERT[1]]


def test_cited3_a_report_stays_readable_without_the_news_file(server, data_dir, caplog):
    server.start()
    server.finish()
    (data_dir / "news.json").unlink()

    answer = report(server, FIRST_ALERT)
    assert answer["status"] == "DONE"
    assert answer["report"]["claims"]
    assert answer["news"] == []
    assert "news.json was not found" in caplog.text


def test_cited4_news_that_became_future_news_is_not_shown(server, data_dir):
    server.start()
    server.finish()

    def change(news):
        news["N01"]["timestamp_tst"] = "2026-12-23T09:15:11+08:00"  # a second after the alert
        news["N02"]["symbol"] = "2317"  # another stock

    change_news(data_dir, change)
    assert report(server, FIRST_ALERT)["news"] == NEWS_OF_FIRST_ALERT[2:]


# --- The WebSocket --------------------------------------------------------


class Browser:
    """One open /ws/alerts, with a connection that can be slow or break.

    It talks to the app the way uvicorn does (the ASGI protocol). The WebSocket of
    TestClient cannot be slow: it always takes every message at once.
    """

    def __init__(self, server, slow_handshake=False):
        self.opened = False
        self.closed_with = None
        self._portal = server.client.portal
        self._messages = []
        self._inbox = asyncio.Queue()
        self._line = asyncio.Event()  # set while messages can get through
        if not slow_handshake:
            self._line.set()
        self._broken = False
        scope = {
            "type": "websocket",
            "asgi": {"version": "3.0", "spec_version": "2.4"},
            "http_version": "1.1",
            "scheme": "ws",
            "path": "/ws/alerts",
            "raw_path": b"/ws/alerts",
            "query_string": b"",
            "root_path": "",
            "headers": [],
            "subprotocols": [],
            "client": ("127.0.0.1", 50000),
            "server": ("127.0.0.1", 8000),
            "state": dict(server.client.app_state),
        }
        self.says({"type": "websocket.connect"})
        self._portal.call(self._connect, scope)
        if not slow_handshake:
            until(lambda: self.opened)

    async def _connect(self, scope):
        connection = fastapi_app(scope, self._inbox.get, self._receive_from_server)
        self.handler = asyncio.create_task(connection)

    async def _receive_from_server(self, message):
        await self._line.wait()
        if self._broken:
            raise OSError  # like uvicorn's ClientDisconnected
        if message["type"] == "websocket.accept":
            self.opened = True
        elif message["type"] == "websocket.send":
            self._messages.append(message["text"])
        elif message["type"] == "websocket.close":
            self.closed_with = message["code"]
            self._inbox.put_nowait({"type": "websocket.disconnect", "code": message["code"]})

    def says(self, message):
        self._portal.call(self._inbox.put_nowait, message)

    def freeze(self):
        self._portal.call(self._line.clear)

    def thaw(self):
        self._portal.call(self._line.set)

    def leave(self):
        """Close the tab."""
        self.says({"type": "websocket.disconnect", "code": 1001})
        self.wait_until_gone()

    def wait_until_gone(self):
        """The server has nothing left that belongs to this browser."""
        until(self.handler.done)
        assert self.handler.exception() is None

    def break_down(self):
        """The computer is gone. The server first notices when it tries to send."""
        self._broken = True

    def texts(self):
        """Everything received so far, as it came."""
        self._portal.call(asyncio.sleep, 0.01)  # let the server send what it has
        return list(self._messages)

    def read(self):
        return [json.loads(text) for text in self.texts()]


def dashboard(loaded, messages):
    """What a browser shows: the list it has loaded, then every newer update."""
    replay = loaded["replay"]
    alerts = {alert["alert_id"]: alert for alert in loaded["alerts"]}
    for message in messages:
        if message["seq"] <= loaded["seq"]:
            continue
        if message["type"] == "alert":
            alerts[message["data"]["alert_id"]] = message["data"]
        else:
            assert message["type"] in ("reset", "replay")
            replay = message["data"]
            if message["type"] == "reset":
                alerts = {}
    return {"replay": replay, "alerts": list(alerts.values())}


def shown_by_api(server):
    answer = server.get()
    return {"replay": answer["replay"], "alerts": answer["alerts"]}


def test_ws1_every_change_of_an_alert_and_its_report_is_sent(running):
    with running(llm=FakeLLM().llm) as server:
        browser = Browser(server)
        server.start()
        server.play_until("09:31:00")
        messages = [message for message in browser.read() if message["type"] == "alert"]

    story = [
        (
            message["data"]["simulation"]["status"],
            message["data"]["report_status"],
            message["data"]["verification_status"],
        )
        for message in messages
    ]
    assert {message["data"]["alert_id"] for message in messages} == {FIRST_ALERT}
    assert story == [
        ("PENDING_ENTRY", "WAITING_TRADE", None),  # 09:15:10
        ("OPEN", "WAITING_TRADE", None),  # 09:15:12
        ("CLOSED", "WAITING_REPORT", None),  # 09:30:22
        ("CLOSED", "GENERATING", None),
        ("CLOSED", "DONE", "VERIFIED"),
    ]


def test_ws2_every_change_of_the_replay_is_sent(server, data_dir):
    browser = Browser(server)

    def news_about_the_replay():
        # The progress repeats a status, so look only at where it changes.
        found = []
        for message in browser.read():
            step = (message["type"], message["data"].get("status"))
            if message["type"] != "alert" and step != ("replay", "RUNNING"):
                found.append(step)
        return found

    server.start()
    server.finish()
    assert news_about_the_replay() == [("reset", "RUNNING"), ("replay", "FINISHED")]

    (data_dir / "ticks.csv").unlink()
    server.start()
    server.wait(1)
    assert news_about_the_replay()[2:] == [("reset", "RUNNING"), ("replay", "FAILED")]
    assert "ticks.csv" in browser.read()[-1]["data"]["error"]


def test_ws3_the_whole_day_in_the_words_of_the_api(server):
    """Every message carries a complete piece of GET /alerts, so nothing is put together
    from halves. A browser that was there from the start needs no list at all."""
    browser = Browser(server)
    empty = server.get()
    server.start()
    server.finish()

    messages = browser.read()
    assert dashboard(empty, messages) == shown_by_api(server)
    # 5 buy alerts change 5 times (see ws1). 2 sell alerts are never traded, so they
    # change 3 times. 5 * 5 + 2 * 3 = 31.
    assert sum(message["type"] == "alert" for message in messages) == 31


@pytest.mark.parametrize("speed", [60, 600])
def test_ws4_the_progress_is_sent_at_most_twice_a_second(server, speed):
    browser = Browser(server)
    server.start(speed)
    server.finish()

    progress = [message for message in browser.read() if message["type"] == "replay"]
    # 60x: 16,200 / 60 = 270 s, so at most 540, plus one for the end. 600x: 27 s, so at
    # most 54 + 1. The day has 2,318 ticks.
    seconds = 16200 / speed
    assert seconds < len(progress) <= 2 * seconds + 1
    # It really is progress: later messages are never behind earlier ones.
    for key in ("session_time_tst", "clean_ticks", "dirty_ticks"):
        values = [message["data"][key] for message in progress if message["data"][key]]
        assert values == sorted(values)


def test_ws5_the_last_tick_before_a_quiet_time_is_not_forgotten(server):
    browser = Browser(server)
    server.start(speed=1)

    # At 1x several seconds can pass without a tick. Half a second after each tick at the
    # latest, a browser knows what GET /alerts knows.
    for second in range(10, 60, 3):
        server.wait(second)
        latest_tick = server.replay()["session_time_tst"]
        server.wait(second + 0.5)
        if server.replay()["session_time_tst"] == latest_tick:
            assert browser.read()[-1]["data"] == server.replay()


def test_ws5_a_replay_that_cannot_keep_up_still_sends_its_progress(running):
    class BusyClock(FakeClock):
        """Every look at the clock takes 0.01 s, far more than a tick has at this speed."""

        def now(self):
            self.time += 0.01
            return self.time

    with running(BusyClock()) as server:
        browser = Browser(server)
        server.client.post("/replay/start", json={"speed": 1000000})
        until(lambda: server.replay()["status"] == "FINISHED")

        progress = [message for message in browser.read() if message["type"] == "replay"]
        # Over 2,318 ticks with at least one look each: more than 23 s, or 46 half seconds.
        assert 46 < len(progress) < 2318


def test_ws6_the_same_seq_means_the_same_answer(server):
    server.start()
    seen = {}
    for second in range(60):
        server.move_to(f"09:15:{second:02}")
        answer = server.get()
        assert seen.setdefault(answer["seq"], answer) == answer
    assert len(seen) > 10


def test_ws6_seq_only_grows(server):
    browser = Browser(server)
    for _ in range(2):  # also over a second replay
        server.start()
        server.finish()

    seqs = [message["seq"] for message in browser.read()]
    assert seqs == sorted(set(seqs))
    assert seqs[-1] == server.get()["seq"]


def test_ws7_a_browser_can_join_at_any_time_without_a_gap_or_a_double(running):
    """Open the WebSocket, then load the list, however late that is."""
    llm = FakeLLM(slow=True)
    with running(llm=llm.llm) as server:
        browser = Browser(server)
        empty = server.get()
        loaded = [empty]
        server.start()
        for minute in range(0, 270, 5):
            server.move_to(f"{9 + minute // 60:02}:{minute % 60:02}:10")
            loaded.append(server.get())
            if minute % 50 == 0:  # some reports are finished in between
                llm.release(server, answers=1)
                loaded.append(server.get())
        llm.release(server)
        server.finish()
        loaded.append(server.get())

        messages, now = browser.read(), shown_by_api(server)

    for answer in loaded:
        assert dashboard(answer, messages) == now
        # The list belongs exactly to its seq: it is what the messages up to it add up to.
        until_then = [message for message in messages if message["seq"] <= answer["seq"]]
        assert dashboard(empty, until_then)["alerts"] == answer["alerts"]


def test_ws8_nothing_is_missed_while_the_connection_is_being_made(server):
    browser = Browser(server, slow_handshake=True)
    # The server has agreed, but the browser does not know it yet.
    server.start()
    browser.thaw()

    until(lambda: browser.opened)
    assert browser.read()[0]["type"] == "reset"


def test_ws9_several_browsers_get_the_same(server):
    browsers = [Browser(server) for _ in range(3)]
    server.start()
    server.finish()

    first, second, third = (browser.texts() for browser in browsers)
    assert len(first) > 31
    assert first == second == third


def test_ws10_a_stuck_browser_delays_nobody_and_is_cut_off(server):
    stuck, healthy = Browser(server), Browser(server)
    stuck.freeze()
    empty = server.get()

    server.start(speed=60)
    server.finish()  # checks that the day has taken exactly 270 s
    assert dashboard(empty, healthy.read()) == shown_by_api(server)

    # It has missed too much. It does not get old news now, but the advice to connect
    # again (1013). Then it loads the list, as after any lost connection.
    stuck.thaw()
    stuck.wait_until_gone()
    assert stuck.closed_with == 1013
    assert len(stuck.read()) <= 1
    assert healthy.closed_with is None


def test_ws11_a_short_delay_is_no_reason_to_be_cut_off(server):
    browser = Browser(server)
    server.start(speed=60)
    server.play_until("09:14:00")
    browser.freeze()
    server.play_until("09:46:00")  # 32 minutes of the session, 32 s for the browser
    browser.thaw()
    server.finish()

    assert browser.closed_with is None
    assert dashboard(server.get() | {"seq": 0}, browser.read()) == shown_by_api(server)


@pytest.mark.parametrize("way", ["leave", "break_down"])
def test_ws12_a_browser_that_goes_away_disturbs_nobody(server, way, caplog):
    gone, healthy = Browser(server), Browser(server)
    empty = server.get()
    server.start()
    server.play_until("09:15:11")
    getattr(gone, way)()
    server.finish()

    assert dashboard(empty, healthy.read()) == shown_by_api(server)
    if way == "break_down":
        gone.leave()  # by now the server has been told
    gone.wait_until_gone()
    # Python complains about a task that was forgotten or failed when it is cleaned up.
    gc.collect()
    assert [r.getMessage() for r in caplog.records if r.levelno >= logging.ERROR] == []


def test_ws13_what_a_browser_says_is_ignored(server):
    browser = Browser(server)
    browser.says({"type": "websocket.receive", "text": '{"speed": 600}'})
    browser.says({"type": "websocket.receive", "bytes": b"\xff"})
    server.start()

    assert browser.read()[0]["type"] == "reset"
    assert server.replay()["speed"] == 60


def test_ws14_no_message_reveals_the_end_of_an_open_trade(server):
    browser = Browser(server)
    server.start()
    server.finish()

    open_trades = [
        message["data"]
        for message in browser.read()
        if message["type"] == "alert"
        and message["data"]["simulation"]["status"] in ("PENDING_ENTRY", "OPEN")
    ]
    assert len(open_trades) == 10  # 5 buy alerts, twice each
    for alert in open_trades:
        for name in ("exit_time_tst", "exit_price", "exit_reason"):
            assert alert["simulation"][name] is None
        assert alert["simulation"]["gross_return_pct"] is None
        assert alert["simulation"]["net_return_pct"] is None
        assert (alert["report_status"], alert["verification_status"]) == ("WAITING_TRADE", None)


def test_ws15_no_message_depends_on_the_rest_of_the_day(running, data_dir, tmp_path):
    """The same messages until 12:10, whether or not there is an afternoon."""

    def watch_until_1210(name):
        with running(db_file=tmp_path / name) as server:
            browser = Browser(server)
            server.start()
            for session_time in ("09:31:00", "10:01:00", "10:21:00", "11:06:00", "12:10:00"):
                server.play_until(session_time)
            # Without seq: a report takes real time, so it can fall before or after a tick.
            alerts, others = [], []
            for message in browser.read():
                place = alerts if message["type"] == "alert" else others
                place.append((message["type"], message["data"]))
            return alerts, others

    full_day = watch_until_1210("full.db")
    path = data_dir / "ticks.csv"
    lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
    path.write_text("".join(lines[:1635]), encoding="utf-8")

    # 3 finished buys * 5 + 2 sells * 3 changes, see ws3. The buy of 11:40 is sold at 11:55.
    assert len(full_day[0]) == 21
    assert len(full_day[1]) > 200
    assert watch_until_1210("morning.db") == full_day


def test_ws16_the_way_the_fastapi_manual_tests_it(server):
    with server.client.websocket_connect("/ws/alerts") as websocket:
        server.start(speed=600)
        message = websocket.receive_json()

    assert list(message) == ["seq", "type", "data"]
    assert message == {"seq": 1, "type": "reset", "data": message["data"]}
    assert message["data"]["speed"] == 600


# --- A real server --------------------------------------------------------


class RealClient:
    """Looks like a TestClient, but sends its requests over the network to uvicorn."""

    def __init__(self, port, loop):
        self.port = port
        self._loop = loop
        self._http = httpx2.Client(base_url=f"http://127.0.0.1:{port}")
        self.get, self.post = self._http.get, self._http.post
        self.portal = self

    def call(self, function, *args):
        async def run():
            result = function(*args)
            return await result if inspect.isawaitable(result) else result

        return asyncio.run_coroutine_threadsafe(run(), self._loop).result(timeout=30)

    def open_websocket(self):
        # Without a limit it takes every message at once, as a healthy browser does.
        url = f"ws://127.0.0.1:{self.port}/ws/alerts"
        return connect(url, proxy=None, max_queue=None)

    def close(self):
        self._http.close()


class RealServer(Server):
    def __init__(self, clock):
        self._uvicorn = uvicorn.Server(
            uvicorn.Config(fastapi_app, host="127.0.0.1", port=0, log_config=None)
        )
        self._thread = threading.Thread(target=lambda: asyncio.run(self._serve()), daemon=True)
        self._thread.start()
        until(lambda: self._uvicorn.started)
        port = self._uvicorn.servers[0].sockets[0].getsockname()[1]
        super().__init__(RealClient(port, self._loop), clock)

    async def _serve(self):
        self._loop = asyncio.get_running_loop()
        await self._uvicorn.serve()

    def stop(self):
        """The same as Ctrl+C."""
        self.client.close()
        self._uvicorn.should_exit = True
        self._thread.join(timeout=10)
        assert not self._thread.is_alive(), "the server does not stop"


@pytest.fixture
def real_server(data_dir, db_file, config_file, log_file):
    clock = FakeClock()
    settings = Settings(db_file, data_dir, config_file, clock, bot=MockBot(log_file))
    fastapi_app.dependency_overrides[get_settings] = lambda: settings
    server = RealServer(clock)
    yield server
    server.stop()
    del fastapi_app.dependency_overrides[get_settings]


def read_until_done(websocket):
    """All messages until the last of the seven reports is written."""
    messages = []
    while True:
        messages.append(json.loads(websocket.recv(timeout=10)))
        data = messages[-1]["data"]
        if data.get("alert_id") == SEVEN_ALERTS[-1] and data["report_status"] == "DONE":
            return messages


def test_real1_the_whole_day_over_a_real_connection(real_server):
    with real_server.client.open_websocket() as websocket:
        empty = real_server.get()
        real_server.start(speed=600)
        real_server.finish()
        messages = read_until_done(websocket)

    assert dashboard(empty, messages) == shown_by_api(real_server)
    assert set(real_server.report_statuses()) == {"DONE"}


def test_real2_a_browser_that_crashes_disturbs_nobody(real_server):
    crashing = real_server.client.open_websocket()
    with real_server.client.open_websocket() as healthy:
        empty = real_server.get()
        real_server.start()
        real_server.play_until("09:15:11")
        # Cut the connection without a word: no goodbye, just a reset. Linux and macOS want two
        # ints here, Windows two shorts. It reads the same 1 and 0 from the first of the ints.
        crashing.socket.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
        crashing.socket.close()
        real_server.finish()
        messages = read_until_done(healthy)

    assert dashboard(empty, messages) == shown_by_api(real_server)


def test_real3_an_open_browser_does_not_keep_the_server_from_stopping(real_server):
    with real_server.client.open_websocket() as websocket:
        real_server.start()
        real_server.play_until("09:20:00")

        real_server.stop()

        with pytest.raises(ConnectionClosed) as closed:
            while True:
                websocket.recv(timeout=10)
    assert closed.value.rcvd.code == 1012  # "service restart": the browser may come back


def test_real4_the_websocket_library_is_pinned():
    # uvicorn does not bring one. Without this line the server still starts and answers
    # GET /alerts, but every WebSocket gets a 404.
    lines = (DATA.parent / "requirements.txt").read_text(encoding="utf-8").splitlines()
    assert any(line.startswith("websockets==") for line in lines)
