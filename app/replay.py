"""Plays the ticks of one day at a chosen speed and keeps the result up to date.

Two tasks run next to each other: the player goes through the ticks, and the writer writes
one report after the other. The player only puts finished alerts into a queue and never
waits for the writer, so a slow LLM cannot hold it up.
"""

import asyncio
import csv
import json
import logging
import sqlite3
import time
import traceback
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import asdict, dataclass, replace
from datetime import date, datetime
from pathlib import Path

from app.engine import (
    OPEN,
    PENDING_ENTRY,
    SESSION_CLOSE,
    SESSION_OPEN,
    TST,
    Engine,
    read_rows,
    row_time,
)
from app.feed import Feed
from app.models import Config
from app.report import LLM, Unavailable, filter_news, write_report
from app.store import Store

logger = logging.getLogger(__name__)

# Status of the replay.
IDLE = "IDLE"  # never started
RUNNING = "RUNNING"
FINISHED = "FINISHED"
FAILED = "FAILED"  # the field `error` says why
INTERRUPTED = "INTERRUPTED"  # the server was stopped in the middle

# Status of the report of one alert. FAILED exists here too: an unexpected error, see the log.
WAITING_TRADE = "WAITING_TRADE"  # the simulated trade has no result yet
WAITING_REPORT = "WAITING_REPORT"  # everything is known, the report is in the queue
GENERATING = "GENERATING"  # being written right now
DONE = "DONE"
NO_REPORT = "NO_REPORT"  # the replay stopped before the trade had a result

# Types of the messages for the browsers. Each one replaces something as a whole.
RESET = "reset"  # a new replay: its state, and the list of alerts is empty again
REPLAY = "replay"  # the state of the replay
ALERT = "alert"  # one row of the list, new or changed

# The progress is sent at most this often, in real time. The day has over 2,000 ticks.
PROGRESS_INTERVAL_SEC = 0.5

TICK_COLUMNS = ("timestamp_tst", "symbol", "price", "volume_shares", "bid1", "ask1", "prev_close")
NEWS_FIELDS = ("id", "timestamp_tst", "symbol", "language", "headline", "body")


class AlreadyRunning(Exception):
    """Only one replay can run at a time."""


class BadDataFile(Exception):
    """A file in data/ cannot be used. The message is shown to the user."""


def load_ticks(path: Path) -> list[tuple[int, dict]]:
    """All rows of the day. A dirty row is fine here: the engine counts and skips it."""
    with _reading(path):
        rows = list(read_rows(path))
    if not rows:
        raise BadDataFile(f"{path.name} has no rows")
    missing = [column for column in TICK_COLUMNS if column not in rows[0][1]]
    if missing:
        raise BadDataFile(f"{path.name} is missing the column {', '.join(missing)}")
    return rows


def load_news(path: Path) -> list[dict]:
    """All news of the day, checked now so that no report fails on it later."""
    with _reading(path):
        news = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(news, list) or not all(isinstance(item, dict) for item in news):
        raise BadDataFile(f"{path.name} is not a list of news")
    for number, item in enumerate(news, start=1):
        for field in NEWS_FIELDS:
            text = item.get(field)
            if not isinstance(text, str) or (field == "timestamp_tst" and not _is_time(text)):
                raise BadDataFile(f"{path.name}: item {number} has no valid {field}")
    return news


@contextmanager
def _reading(path: Path) -> Iterator[None]:
    # Only the file name goes into the message, not the folders of this computer.
    try:
        yield
    except FileNotFoundError:
        raise BadDataFile(f"{path.name} was not found") from None
    except (OSError, ValueError, csv.Error) as error:  # ValueError: bad encoding or bad JSON
        raise BadDataFile(f"{path.name} cannot be read ({type(error).__name__})") from error


def _is_time(text: str) -> bool:
    try:
        datetime.fromisoformat(text)
    except ValueError:
        return False
    return True


def session_day(rows: list[tuple[int, dict]]) -> date:
    """The trading day of the file: the date of the first row inside the session."""
    for _, row in rows:
        moment = row_time(row)
        if moment and SESSION_OPEN <= moment.time() <= SESSION_CLOSE:
            return moment.date()
    raise BadDataFile("ticks.csv has no row inside the session")


class Clock:
    """Real time. The tests use a clock that they move themselves."""

    def now(self) -> float:
        return time.monotonic()

    async def sleep(self, seconds: float) -> None:
        await asyncio.sleep(seconds)


@dataclass(frozen=True)
class ReplayState:
    status: str = IDLE
    speed: float | None = None
    session_time_tst: str | None = None
    clean_ticks: int = 0
    dirty_ticks: int = 0
    flagged_ticks: int = 0
    suppressed_alerts: int = 0
    error: str | None = None


def has_result(alert: dict) -> bool:
    """True once nothing about the alert can change any more, so a report can be written."""
    return alert["simulation"]["status"] not in (PENDING_ENTRY, OPEN)


class Replay:
    """The one replay of this server.

    Everything runs in the event loop of the server. A change of the state never contains
    an `await`, so no request can see it half done.
    """

    def __init__(
        self,
        store: Store,
        config: Config,
        data_dir: Path,
        clock: Clock,
        llm: LLM | Unavailable | None = None,
    ):
        self.feed = Feed()
        self._store = store
        self._config = config
        self._data_dir = data_dir
        self._clock = clock
        self._llm = llm
        self._player = None  # the two tasks
        self._writer = None
        # Alerts that need a report. Every replay has its own queue, which also tells the
        # writer whether it still works for the current replay.
        self._queue = None
        self._report_status = {}  # alert_id -> GENERATING or FAILED, the rest is derived
        self._progress_sent_at = clock.now()
        self._progress_waits = False  # there are ticks that no message has told about

        seq, state = store.load_replay() or (0, {})
        self._seq = seq
        self._state = ReplayState(**state)
        if self._state.status == RUNNING:
            # The server was killed during this replay. It can be started again.
            self._update(status=INTERRUPTED)

    def snapshot(self) -> dict:
        reports = self._store.reports()
        alerts = [
            self._row(alert, reports.get(alert["alert_id"])) for alert in self._store.alerts()
        ]
        return {"seq": self._seq, "replay": self.state(), "alerts": alerts}

    def report(self, alert_id: str) -> dict | None:
        """The report of an alert, its status and the cited news. None: no such alert."""
        alert = self._store.alert(alert_id)
        if alert is None:
            return None
        report = self._store.reports().get(alert_id)
        return {
            "alert_id": alert_id,
            "status": self._status_of_report(alert, report),
            "report": report,
            "news": self._cited_news(alert, report) if report else [],
        }

    def _cited_news(self, alert: dict, report: dict) -> list[dict]:
        """What a reader needs to look up a citation. News that is not cited stays out."""
        cited = {source for claim in report["claims"] for source in claim["citations"]}
        try:
            news = load_news(self._data_dir / "news.json")
        except BadDataFile as error:
            logger.error("%s: no titles for the cited news: %s", alert["alert_id"], error)
            return []
        # The file may have been edited since the report was written, so filter it again.
        allowed = filter_news({"alert": alert, "news": news})["allowed_news"]
        return [
            {name: item[name] for name in ("id", "timestamp_tst", "headline")}
            for item in allowed
            if item["id"] in cited
        ]

    def state(self) -> dict:
        return asdict(self._state)

    def start(self, speed: float) -> None:
        """Forget the previous result and replay the day in the background."""
        if self._state.status == RUNNING:
            raise AlreadyRunning
        self._update(clear=True, **asdict(ReplayState(status=RUNNING, speed=speed)))
        if self._writer:
            self._writer.cancel()
        self._queue = None
        self._report_status.clear()
        # Kept in an attribute: asyncio may drop a task that nobody holds on to.
        self._player = asyncio.create_task(self._run())

    def write_missing_reports(self) -> None:
        """Called when the server starts: it may have been stopped with reports in the queue."""
        written = self._store.reports()
        missing = [
            alert
            for alert in self._store.alerts()
            if has_result(alert) and alert["alert_id"] not in written
        ]
        if not missing:
            return
        try:
            news = load_news(self._data_dir / "news.json")
        except BadDataFile as error:
            # Without the news a report would claim that there was none.
            logger.error("%d reports cannot be written: %s", len(missing), error)
            self._report_status = {alert["alert_id"]: FAILED for alert in missing}
            return
        self._open_queue(news)
        for alert in missing:
            self._queue.put_nowait(alert)

    async def stop(self) -> None:
        """Called when the server shuts down. Unwritten reports are left for the next start."""
        self._queue = None  # so the writer ends even if an LLM library ignores the cancel
        tasks = [task for task in (self._player, self._writer) if task]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.wait(tasks)
        if self._state.status == RUNNING:
            self._update(status=INTERRUPTED)
        else:
            self._store.save(self._seq, self.state())

    async def _run(self) -> None:
        try:
            await self._play()
        except BadDataFile as error:
            self._fail(str(error))
        except Exception as error:
            # The log gets the details, the user only the kind of error.
            logger.exception("the replay stopped because of an unexpected error")
            self._fail(f"Unexpected error: {type(error).__name__}. See the server log.")

    def _fail(self, reason: str) -> None:
        logger.warning("replay failed: %s", reason)
        try:
            self._update(status=FAILED, error=reason)
        except sqlite3.Error:
            # Remember it at least until the server stops, or no replay could be started.
            logger.exception("the failure could not be saved")
            self._state = replace(self._state, status=FAILED, error=reason)
            self._publish_state(REPLAY)
        for alert in self._store.alerts():
            if not has_result(alert):  # and it will never have one
                self._publish(ALERT, self._row(alert))

    async def _play(self) -> None:
        rows = load_ticks(self._data_dir / "ticks.csv")
        self._open_queue(load_news(self._data_dir / "news.json"))
        engine = Engine(self._config)

        day = session_day(rows)
        opening = datetime.combine(day, SESSION_OPEN, TST)
        closing = datetime.combine(day, SESSION_CLOSE, TST)
        started_at = self._clock.now()

        async def wait_until(moment: datetime) -> None:
            # Counted from the start, not from the previous tick: small delays do not add up.
            due = started_at + (moment - opening).total_seconds() / self._state.speed
            if self._progress_waits:
                send_at = self._progress_sent_at + PROGRESS_INTERVAL_SEC
                if send_at <= max(due, self._clock.now()):
                    await self._clock.sleep(max(send_at - self._clock.now(), 0))
                    self._publish_state(REPLAY)
            # Sleep even when late. Without any pause no request would be answered.
            await self._clock.sleep(max(due - self._clock.now(), 0))

        now = opening
        self._update(session_time_tst=now.isoformat())
        for line, row in rows:
            # Dirty rows may have no time, or one outside the session.
            now = max(now, min(row_time(row) or now, closing))
            await wait_until(now)
            self._update(engine.process(row, line), **_progress(engine, now))

        # Only at the close is it certain that no other tick will come.
        await wait_until(closing)
        self._update(engine.close_session(), status=FINISHED, **_progress(engine, closing))
        engine.cleaner.log_summary()

    def _open_queue(self, news: list[dict]) -> None:
        self._queue = asyncio.Queue()
        self._writer = asyncio.create_task(self._write_reports(self._queue, news))

    async def _write_reports(self, queue: asyncio.Queue, news: list[dict]) -> None:
        """One after the other: a small GPU and a free quota both allow little at a time."""
        while True:
            alert = await queue.get()
            alert_id = alert["alert_id"]
            self._report_status[alert_id] = GENERATING
            self._publish(ALERT, self._row(alert))
            try:
                report = await write_report(alert, news, self._llm)
                if queue is self._queue:
                    self._store.save_report(self._seq + 1, report)
            except Exception as error:
                report = None
                _log_failed_report(alert_id, error)
            if queue is not self._queue:
                # Too late. A new replay may already have an alert with the same alert_id, but
                # this report is not about that one.
                return
            if report is None:
                self._report_status[alert_id] = FAILED
            self._publish(ALERT, self._row(alert, report))

    def _row(self, alert: dict, report: dict | None = None) -> dict:
        """One row of the list: the alert of Module 1 and how far its report is."""
        return alert | {
            "report_status": self._status_of_report(alert, report),
            "verification_status": report["verification_status"] if report else None,
        }

    def _status_of_report(self, alert: dict, report: dict | None) -> str:
        if report:
            return DONE
        if not has_result(alert):
            return WAITING_TRADE if self._state.status == RUNNING else NO_REPORT
        return self._report_status.get(alert["alert_id"], WAITING_REPORT)

    def _update(self, alerts: Sequence[dict] = (), clear: bool = False, **changes) -> None:
        """The only way to change the state and the alerts."""
        state = replace(self._state, **changes)
        # The progress alone is not worth a disk write for every tick.
        if alerts or "status" in changes:
            self._store.save(self._seq + len(alerts) + 1, asdict(state), alerts, clear)
        self._state = state

        for alert in alerts:
            self._publish(ALERT, self._row(alert))
            if has_result(alert):
                self._queue.put_nowait(alert)
        if "status" in changes:
            self._publish_state(RESET if clear else REPLAY)
        else:
            self._seq += 1
            self._progress_waits = True

    def _publish(self, type_: str, data: dict) -> None:
        """Tell all browsers. Every message has its own seq, higher than all before."""
        self._seq += 1
        self.feed.publish(self._seq, type_, data)

    def _publish_state(self, type_: str) -> None:
        self._publish(type_, self.state())
        self._progress_sent_at = self._clock.now()
        self._progress_waits = False


def _log_failed_report(alert_id: str, error: Exception) -> None:
    # The kind of error and the place in the code. Its text could contain the API key.
    place = "".join(traceback.format_tb(error.__traceback__))
    logger.error("%s: no report, unexpected %s\n%s", alert_id, type(error).__name__, place)


def _progress(engine: Engine, now: datetime) -> dict:
    return {
        "session_time_tst": now.isoformat(),
        "clean_ticks": engine.cleaner.clean_count,
        "dirty_ticks": engine.cleaner.dirty_count,
        "flagged_ticks": engine.cleaner.flagged_count,
        "suppressed_alerts": engine.detector.suppressed_count,
    }
