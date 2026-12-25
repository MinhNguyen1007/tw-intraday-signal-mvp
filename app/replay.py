"""Plays the ticks of one day at a chosen speed and keeps the result up to date."""

import asyncio
import csv
import json
import logging
import sqlite3
import time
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
from app.models import Config
from app.store import Store

logger = logging.getLogger(__name__)

# Status of the replay.
IDLE = "IDLE"  # never started
RUNNING = "RUNNING"
FINISHED = "FINISHED"
FAILED = "FAILED"  # the field `error` says why
INTERRUPTED = "INTERRUPTED"  # the server was stopped in the middle

# Status of the report of one alert.
WAITING_TRADE = "WAITING_TRADE"  # the simulated trade has no result yet
WAITING_REPORT = "WAITING_REPORT"  # everything is known, but nobody has written it yet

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


class Replay:
    """The one replay of this server.

    Everything runs in the event loop of the server. A change of the state never contains
    an `await`, so no request can see it half done.
    """

    def __init__(self, store: Store, config: Config, data_dir: Path, clock: Clock):
        self._store = store
        self._config = config
        self._data_dir = data_dir
        self._clock = clock
        self._task = None

        seq, state = store.load_replay() or (0, {})
        self._seq = seq
        self._state = ReplayState(**state)
        if self._state.status == RUNNING:
            # The server was killed during this replay. It can be started again.
            self._update(status=INTERRUPTED)

    def snapshot(self) -> dict:
        return {"seq": self._seq, "replay": self.state(), "alerts": self._store.alerts()}

    def report(self, alert_id: str) -> dict | None:
        """The report of an alert and its status. None if there is no such alert."""
        alert = self._store.alert(alert_id)
        if alert is None:
            return None
        waiting = alert["simulation"]["status"] in (PENDING_ENTRY, OPEN)
        status = WAITING_TRADE if waiting else WAITING_REPORT
        return {"alert_id": alert_id, "status": status, "report": None}

    def state(self) -> dict:
        return asdict(self._state)

    def start(self, speed: float) -> None:
        """Forget the previous result and replay the day in the background."""
        if self._state.status == RUNNING:
            raise AlreadyRunning
        self._update(clear=True, **asdict(ReplayState(status=RUNNING, speed=speed)))
        # Kept in an attribute: asyncio may drop a task that nobody holds on to.
        self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        """Called when the server shuts down."""
        if self._state.status == RUNNING:
            self._task.cancel()
            await asyncio.wait([self._task])
            self._update(status=INTERRUPTED)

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
            self._seq += 1

    async def _play(self) -> None:
        rows = load_ticks(self._data_dir / "ticks.csv")
        load_news(self._data_dir / "news.json")
        engine = Engine(self._config)

        day = session_day(rows)
        opening = datetime.combine(day, SESSION_OPEN, TST)
        closing = datetime.combine(day, SESSION_CLOSE, TST)
        started_at = self._clock.now()

        async def wait_until(moment: datetime) -> None:
            # Counted from the start, not from the previous tick: small delays do not add up.
            due = started_at + (moment - opening).total_seconds() / self._state.speed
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

    def _update(self, alerts: Sequence[dict] = (), clear: bool = False, **changes) -> None:
        """The only way to change the state."""
        state, seq = replace(self._state, **changes), self._seq + 1
        # The progress alone is not worth a disk write for every tick.
        if alerts or "status" in changes:
            self._store.save(seq, asdict(state), alerts, clear)
        self._state, self._seq = state, seq


def _progress(engine: Engine, now: datetime) -> dict:
    return {
        "session_time_tst": now.isoformat(),
        "clean_ticks": engine.cleaner.clean_count,
        "dirty_ticks": engine.cleaner.dirty_count,
        "flagged_ticks": engine.cleaner.flagged_count,
        "suppressed_alerts": engine.detector.suppressed_count,
    }
