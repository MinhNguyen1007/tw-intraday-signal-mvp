"""Plays the ticks of one day at a chosen speed and keeps the result up to date.

Three tasks run next to each other: the player goes through the ticks, the writer writes one
report after the other, and the sender sends one Telegram message after the other. The player
only puts alerts into their queues and never waits for them, so neither a slow LLM nor a slow
Telegram can hold it up.
"""

import asyncio
import csv
import json
import logging
import sqlite3
import traceback
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import asdict, dataclass, replace
from datetime import datetime
from pathlib import Path

from app.bot import (
    NEVER_SENT,
    PENDING,
    SERVER_STOPPED,
    UNCLEAR,
    Delivery,
    MockBot,
    TelegramBot,
    build_message,
)
from app.clock import Clock
from app.engine import (
    OPEN,
    PENDING_ENTRY,
    SESSION_CLOSE,
    SESSION_OPEN,
    TST,
    Engine,
    TickCleaner,
    read_rows,
    row_time,
)
from app.feed import Feed
from app.market import NEWS_FIELDS, Market, without_minutes
from app.models import Config
from app.report import LLM, Unavailable, filter_news, write_report
from app.store import Store
from app.summary import summarize

logger = logging.getLogger(__name__)

# Status of the replay.
IDLE = "IDLE"  # never started
RUNNING = "RUNNING"
FINISHED = "FINISHED"
FAILED = "FAILED"  # the field `error` says why
INTERRUPTED = "INTERRUPTED"  # the server was stopped in the middle

# Status of the report of one alert. FAILED exists here too: an unexpected error, see the log.
# The status of its Telegram message is defined in app/bot.py.
WAITING_TRADE = "WAITING_TRADE"  # the simulated trade has no result yet
WAITING_REPORT = "WAITING_REPORT"  # everything is known, the report is in the queue
GENERATING = "GENERATING"  # being written right now
DONE = "DONE"
NO_REPORT = "NO_REPORT"  # the replay stopped before the trade had a result

# Types of the messages for the browsers. Each one replaces something as a whole.
RESET = "reset"  # a new replay: its state, and alerts and market are empty again
REPLAY = "replay"  # the state of the replay
ALERT = "alert"  # one row of the list, new or changed
MARKET = "market"  # follows every REPLAY: the candles and news that are new or changed

# Topics of the feed. A browser gets the messages called `market` in one of two forms, or none.
MARKET_ONLY = "market"
MARKET_WITH_MINUTES = "market with minutes"

# The progress is sent at most this often, in real time. The day has over 2,000 ticks.
PROGRESS_INTERVAL_SEC = 0.5

TICK_COLUMNS = ("timestamp_tst", "symbol", "price", "volume_shares", "bid1", "ask1", "prev_close")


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


def session_times(rows: list[tuple[int, dict]]) -> tuple[datetime, datetime]:
    """Opening and close on the day of the file: the date of the first row inside a session."""
    for _, row in rows:
        moment = row_time(row)
        if moment and SESSION_OPEN <= moment.time() <= SESSION_CLOSE:
            day = moment.date()
            return (
                datetime.combine(day, SESSION_OPEN, TST),
                datetime.combine(day, SESSION_CLOSE, TST),
            )
    raise BadDataFile("ticks.csv has no row inside the session")


def time_after(row: dict, now: datetime, closing: datetime) -> datetime:
    """The session time once this row is read. It never goes back. Dirty rows may have no time,
    or one outside the session."""
    return max(now, min(row_time(row) or now, closing))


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
        bot: TelegramBot | MockBot,
        llm: LLM | Unavailable | None = None,
    ):
        self.feed = Feed()
        self._store = store
        self._config = config
        self._data_dir = data_dir
        self._clock = clock
        self._bot = bot
        self._llm = llm
        self._player = None  # the three tasks
        self._writer = None
        self._sender = None
        # Alerts that need a report. Every replay has its own queue, which also tells the
        # writer whether it still works for the current replay.
        self._queue = None
        self._report_status = {}  # alert_id -> GENERATING or FAILED, the rest is derived
        # The messages for Telegram, with a queue for every replay for the same reason.
        self._outbox = None
        self._deliveries = store.deliveries()  # alert_id -> Delivery
        self._progress_sent_at = clock.now()
        self._progress_waits = False  # there are ticks that no message has told about
        self._market = Market()

        seq, state = store.load_replay() or (0, {})
        self._seq = seq
        self._state = ReplayState(**state)
        if self._state.status == RUNNING:
            # The server was killed during this replay. It can be started again.
            self._update(status=INTERRUPTED)
        self._give_up_old_messages()

    def snapshot(self, summary: bool = False) -> dict:
        reports = self._store.reports()
        alerts = [
            self._row(alert, reports.get(alert["alert_id"])) for alert in self._store.alerts()
        ]
        answer = {"seq": self._seq, "replay": self.state(), "alerts": alerts}
        return answer | ({"summary": self._summary()} if summary else {})

    def _summary(self) -> dict:
        """The alerts and reports so far, in a few numbers."""
        return summarize(self._store.alerts(), self._store.reports().values())

    def market(self, minute_candles: bool = False) -> dict:
        snapshot = self._market.snapshot(self._session_time())
        return {"seq": self._seq} | (snapshot if minute_candles else without_minutes(snapshot))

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

    def _session_time(self) -> datetime | None:
        text = self._state.session_time_tst
        return datetime.fromisoformat(text) if text else None

    def start(self, speed: float) -> None:
        """Forget the previous result and replay the day in the background."""
        if self._state.status == RUNNING:
            raise AlreadyRunning
        self._update(clear=True, **asdict(ReplayState(status=RUNNING, speed=speed)))
        for task in (self._writer, self._sender):
            if task:
                task.cancel()
        self._queue = None
        self._report_status.clear()
        self._deliveries.clear()
        self._outbox = asyncio.Queue()
        # Kept in attributes: asyncio may drop a task that nobody holds on to.
        self._sender = asyncio.create_task(self._send_messages(self._outbox))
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

    def restore_market(self) -> None:
        """Called when the server starts. The market is not in the database, because every bit
        of it follows from the rows that the last replay had read, and those are known."""
        now = self._session_time()
        if now is None:
            return
        try:
            self._market = self._market_until(now)
        except BadDataFile as error:
            logger.error("no chart of the last replay: %s", error)

    def _market_until(self, now: datetime) -> Market:
        """Read again what had been read. If the file is not the same any more, a chart would
        not fit to the alerts, so there is none."""
        state = self._state
        rows = load_ticks(self._data_dir / "ticks.csv")
        opening, closing = session_times(rows)
        market = Market((opening, closing), load_news(self._data_dir / "news.json"))

        cleaner = TickCleaner(self._config)
        reached = opening
        for line, row in rows[: state.clean_ticks + state.dirty_ticks + state.flagged_ticks]:
            reached = time_after(row, reached, closing)
            if tick := cleaner.process(row, line):
                market.add(tick)

        counts = (cleaner.clean_count, cleaner.dirty_count, cleaner.flagged_count)
        if counts != (state.clean_ticks, state.dirty_ticks, state.flagged_ticks) or now != (
            closing if state.status == FINISHED else reached
        ):
            raise BadDataFile("ticks.csv has changed since then")
        return market

    async def stop(self) -> None:
        """Called when the server shuts down. Unwritten reports are left for the next start."""
        # So the writer and the sender end even if a library ignores the cancel.
        self._queue = self._outbox = None
        tasks = [task for task in (self._player, self._writer, self._sender) if task]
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
        news = load_news(self._data_dir / "news.json")
        self._open_queue(news)
        engine = Engine(self._config)

        opening, closing = session_times(rows)
        self._market = Market((opening, closing), news)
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
            now = time_after(row, now, closing)
            await wait_until(now)
            tick = engine.cleaner.process(row, line)
            alerts = engine.process_tick(tick) if tick else ()
            self._update(alerts, **_progress(engine, now))
            # Last, so that the chart is never ahead of the clock, not even if saving fails.
            if tick:
                self._market.add(tick)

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
                _log_unexpected(alert_id, "no report", error)
            if queue is not self._queue:
                # Too late. A new replay may already have an alert with the same alert_id, but
                # this report is not about that one.
                return
            if report is None:
                self._report_status[alert_id] = FAILED
            self._publish(ALERT, self._row(alert, report))

    def _give_up_old_messages(self) -> None:
        """Called when the server starts. An alert is news only at the moment it is raised, and
        a message that was on its way may have arrived. So nothing is sent now."""
        for alert in self._store.alerts():
            alert_id = alert["alert_id"]
            if alert_id not in self._deliveries:  # the database is from before the bot
                self._finish_delivery(alert_id, Delivery(FAILED, NEVER_SENT))
            elif self._deliveries[alert_id].status == PENDING:
                self._finish_delivery(alert_id, Delivery(FAILED, SERVER_STOPPED))
            else:
                continue
            self._seq += 1

    def _announce(self, alert: dict) -> None:
        """A new alert. Writing a line takes no time, but Telegram gets its message later."""
        alert_id, message = alert["alert_id"], build_message(alert)
        if isinstance(self._bot, MockBot):
            self._finish_delivery(alert_id, self._bot.write(alert_id, message))
        else:
            self._deliveries[alert_id] = Delivery(PENDING)
            self._outbox.put_nowait((alert_id, message))

    async def _send_messages(self, outbox: asyncio.Queue) -> None:
        """One after the other, so they arrive in order and a pause holds for all of them."""
        while True:
            alert_id, message = await outbox.get()
            try:
                delivery = await self._bot.send(message)
            except Exception as error:
                _log_unexpected(alert_id, "no message", error)
                delivery = Delivery(FAILED, UNCLEAR)
            if outbox is not self._outbox:
                return  # too late, see _write_reports
            self._finish_delivery(alert_id, delivery)
            # The alert has changed since it was raised, so look at what it is now.
            report = self._store.reports().get(alert_id)
            self._publish(ALERT, self._row(self._store.alert(alert_id), report))

    def _finish_delivery(self, alert_id: str, delivery: Delivery) -> None:
        self._deliveries[alert_id] = delivery
        if delivery.error:
            logger.warning("%s: message failed (%s)", alert_id, delivery.error)
        try:
            self._store.save_delivery(self._seq + 1, alert_id, delivery)
        except sqlite3.Error:
            # Remember it at least until the server stops. It must not end the replay.
            logger.exception("%s: the status of the message could not be saved", alert_id)

    def _row(self, alert: dict, report: dict | None = None) -> dict:
        """One row of the list: the alert of Module 1, its report and its message."""
        delivery = self._deliveries[alert["alert_id"]]
        return alert | {
            "report_status": self._status_of_report(alert, report),
            "verification_status": report["verification_status"] if report else None,
            "delivery_status": delivery.status,
            "delivery_error": delivery.error,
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
            # The seq after the messages below: one per alert, REPLAY and MARKET, or only one.
            others = 2 if "status" in changes and not clear else 1
            self._store.save(self._seq + len(alerts) + others, asdict(state), alerts, clear)
        self._state = state
        if clear:
            self._market = Market()

        for alert in alerts:
            if alert["alert_id"] not in self._deliveries:
                self._announce(alert)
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
        # Only these two can change the summary. It comes with them, so the two always fit together.
        summary = self._summary() if type_ in (RESET, ALERT) else None
        self.feed.publish(self._seq, type_, data, summary=summary)

    def _publish_state(self, type_: str) -> None:
        self._publish(type_, self.state())
        if type_ == REPLAY:
            self._seq += 1
            changes = self._market.take_changes(self._session_time())
            # The same change with the same seq. Every browser gets one of the two.
            self.feed.publish(self._seq, MARKET, changes, topic=MARKET_WITH_MINUTES)
            self.feed.publish(self._seq, MARKET, without_minutes(changes), topic=MARKET_ONLY)
        self._progress_sent_at = self._clock.now()
        self._progress_waits = False


def _log_unexpected(alert_id: str, result: str, error: Exception) -> None:
    # The kind of error and the place in the code. Its text could contain a key or a token.
    place = "".join(traceback.format_tb(error.__traceback__))
    logger.error("%s: %s, unexpected %s\n%s", alert_id, result, type(error).__name__, place)


def _progress(engine: Engine, now: datetime) -> dict:
    return {
        "session_time_tst": now.isoformat(),
        "clean_ticks": engine.cleaner.clean_count,
        "dirty_ticks": engine.cleaner.dirty_count,
        "flagged_ticks": engine.cleaner.flagged_count,
        "suppressed_alerts": engine.detector.suppressed_count,
    }
