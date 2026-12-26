"""SQLite storage: the latest replay with its alerts, their reports and their messages."""

import json
import sqlite3
from collections.abc import Iterable
from pathlib import Path

from app.bot import PENDING, Delivery

SCHEMA = """
CREATE TABLE IF NOT EXISTS replay (
    id INTEGER PRIMARY KEY CHECK (id = 1),  -- there is only one replay, the latest
    seq INTEGER NOT NULL,
    state TEXT NOT NULL                     -- JSON
);
CREATE TABLE IF NOT EXISTS alerts (
    position INTEGER PRIMARY KEY,           -- the order in which the alerts were raised
    alert_id TEXT NOT NULL UNIQUE,
    payload TEXT NOT NULL                   -- JSON, as written by the engine
);
CREATE TABLE IF NOT EXISTS reports (        -- only finished ones
    alert_id TEXT PRIMARY KEY,
    report TEXT NOT NULL                    -- JSON, as returned by write_report
);
CREATE TABLE IF NOT EXISTS deliveries (     -- the Telegram message of every alert
    alert_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    error TEXT                              -- only if it failed
);
"""


class Store:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(path)
        self._db.executescript(SCHEMA)

    def close(self) -> None:
        self._db.close()

    def load_replay(self) -> tuple[int, dict] | None:
        """The last saved (seq, state), or None if there was never a replay."""
        row = self._db.execute("SELECT seq, state FROM replay").fetchone()
        return (row[0], json.loads(row[1])) if row else None

    def save(self, seq: int, state: dict, alerts: Iterable[dict] = (), clear: bool = False) -> None:
        """Write everything or nothing. An alert that is already stored is updated.

        A new one is stored together with a message that waits. So after a power cut it is
        certain which messages may have been sent.

        With clear=True everything about the previous replay is removed first.
        """
        with self._db:
            if clear:
                self._db.execute("DELETE FROM alerts")
                self._db.execute("DELETE FROM reports")
                self._db.execute("DELETE FROM deliveries")
            self._db.executemany(
                "INSERT INTO alerts (alert_id, payload) VALUES (?, ?)"
                " ON CONFLICT (alert_id) DO UPDATE SET payload = excluded.payload",
                [(alert["alert_id"], json.dumps(alert)) for alert in alerts],
            )
            self._db.executemany(
                "INSERT OR IGNORE INTO deliveries (alert_id, status) VALUES (?, ?)",
                [(alert["alert_id"], PENDING) for alert in alerts],
            )
            self._db.execute(
                "INSERT OR REPLACE INTO replay (id, seq, state) VALUES (1, ?, ?)",
                (seq, json.dumps(state)),
            )

    def save_report(self, seq: int, report: dict) -> None:
        """An alert has one report, so a second one is an error. There must be a replay."""
        with self._db:
            self._db.execute(
                "INSERT INTO reports (alert_id, report) VALUES (?, ?)",
                (report["alert_id"], json.dumps(report)),
            )
            self._db.execute("UPDATE replay SET seq = ?", (seq,))

    def save_delivery(self, seq: int, alert_id: str, delivery: Delivery) -> None:
        """Replace the status of a message. There must be a replay."""
        with self._db:
            self._db.execute(
                "INSERT OR REPLACE INTO deliveries (alert_id, status, error) VALUES (?, ?, ?)",
                (alert_id, delivery.status, delivery.error),
            )
            self._db.execute("UPDATE replay SET seq = max(seq, ?)", (seq,))

    def alert(self, alert_id: str) -> dict | None:
        row = self._db.execute(
            "SELECT payload FROM alerts WHERE alert_id = ?", (alert_id,)
        ).fetchone()
        return json.loads(row[0]) if row else None

    def alerts(self) -> list[dict]:
        rows = self._db.execute("SELECT payload FROM alerts ORDER BY position")
        return [json.loads(payload) for (payload,) in rows]

    def reports(self) -> dict[str, dict]:
        """The finished reports by alert_id."""
        rows = self._db.execute("SELECT alert_id, report FROM reports")
        return {alert_id: json.loads(report) for alert_id, report in rows}

    def deliveries(self) -> dict[str, Delivery]:
        """The messages by alert_id."""
        rows = self._db.execute("SELECT alert_id, status, error FROM deliveries")
        return {alert_id: Delivery(status, error) for alert_id, status, error in rows}
