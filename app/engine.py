"""Deterministic signal engine. Pure Python, no LLM."""

import csv
import logging
from collections import Counter, defaultdict, deque
from collections.abc import Iterator
from datetime import datetime, time, timedelta, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path

from app.models import Alert, Config, Tick

logger = logging.getLogger(__name__)

# Taiwan has no daylight saving time, so a fixed offset is enough.
TST = timezone(timedelta(hours=8))
SESSION_OPEN = time(9, 0)
SESSION_CLOSE = time(13, 30)

BUY_AGGRESSIVE = "BUY_AGGRESSIVE"
SELL_AGGRESSIVE = "SELL_AGGRESSIVE"
UNKNOWN = "UNKNOWN"

LARGE_PRINT = "LARGE_PRINT"
SPLIT_ORDER = "SPLIT_ORDER"


class DirtyTick(Exception):
    """The row cannot be used. The message is the reason shown in the log."""


def read_rows(path: Path) -> Iterator[tuple[int, dict]]:
    """Yield (line number, raw row) one at a time, in file order."""
    with open(path, encoding="utf-8", newline="") as file:
        reader = csv.DictReader(file)
        for row in reader:
            yield reader.line_num, row


def classify_side(price: Decimal, bid1: Decimal, ask1: Decimal) -> str:
    if price >= ask1:
        return BUY_AGGRESSIVE
    if price <= bid1:
        return SELL_AGGRESSIVE
    return UNKNOWN


def parse_tick(row: dict, line: int) -> Tick:
    """Turn a raw CSV row into a Tick, or raise DirtyTick with the first problem found."""
    timestamp = _parse_timestamp(_text(row, "timestamp_tst"))
    symbol = _text(row, "symbol")
    price = _number(row, "price")
    volume_shares = _number(row, "volume_shares")
    bid1 = _number(row, "bid1")
    ask1 = _number(row, "ask1")
    prev_close = _number(row, "prev_close")

    if bid1 <= 0:
        raise DirtyTick("bid_not_positive")
    if ask1 <= 0:
        raise DirtyTick("ask_not_positive")
    if volume_shares <= 0:
        raise DirtyTick("volume_not_positive")
    if not SESSION_OPEN <= timestamp.time() <= SESSION_CLOSE:
        raise DirtyTick("outside_session")

    return Tick(
        line=line,
        timestamp=timestamp,
        symbol=symbol,
        price=price,
        volume_shares=volume_shares,
        bid1=bid1,
        ask1=ask1,
        prev_close=prev_close,
        side=classify_side(price, bid1, ask1),
    )


def is_abnormal_price(tick: Tick, config: Config) -> bool:
    """True when the price moved more than the daily limit. Exactly at the limit is fine."""
    move = abs(tick.price - tick.prev_close)
    return move > tick.prev_close * config.price_limit_pct


class TickCleaner:
    """Sorts each row into exactly one group: clean, dirty or flagged."""

    def __init__(self, config: Config):
        self.config = config
        self.clean_count = 0
        self.flagged_count = 0
        self.dirty_reasons = Counter()

    @property
    def dirty_count(self) -> int:
        return self.dirty_reasons.total()

    def process(self, row: dict, line: int) -> Tick | None:
        """Return the tick if it is clean, otherwise count it and return None."""
        try:
            tick = parse_tick(row, line)
        except DirtyTick as error:
            self.dirty_reasons[str(error)] += 1
            return None

        if is_abnormal_price(tick, self.config):
            self.flagged_count += 1
            return None

        self.clean_count += 1
        return tick

    def log_summary(self) -> None:
        reasons = ", ".join(f"{name}={n}" for name, n in sorted(self.dirty_reasons.items()))
        # WARNING, because Python hides INFO unless logging has been configured.
        logger.warning(
            "kept %d clean ticks, skipped %d dirty ticks (%s), flagged %d abnormal prices",
            self.clean_count,
            self.dirty_count,
            reasons or "none",
            self.flagged_count,
        )


class SignalDetector:
    """Turns clean ticks into alerts. Expects one tick at a time, in time order."""

    def __init__(self, config: Config):
        self.config = config
        self.suppressed_count = 0
        self._windows = defaultdict(deque)  # (symbol, side) -> recent prints, oldest first
        self._last_sent = {}  # (symbol, side, rule_type) -> time of the last alert sent

    def process(self, tick: Tick) -> list[Alert]:
        """Return the alerts this tick raises: none, one, or one per rule."""
        candidates = [self._large_print(tick), self._split_order(tick)]
        return [alert for alert in candidates if alert and self._passes_cooldown(alert)]

    def _large_print(self, tick: Tick) -> Alert | None:
        # The side does not matter here: an UNKNOWN print can also be large.
        if tick.notional_twd >= self.config.notional_threshold_twd:
            return Alert(LARGE_PRINT, (tick,))
        return None

    def _split_order(self, tick: Tick) -> Alert | None:
        if tick.side == UNKNOWN:
            return None

        window = self._windows[tick.symbol, tick.side]
        window.append(tick)
        # A print exactly split_window_sec old still counts.
        oldest_allowed = tick.timestamp - timedelta(seconds=self.config.split_window_sec)
        while window[0].timestamp < oldest_allowed:
            window.popleft()

        # The window is kept after an alert: repeats are the cooldown's job.
        alert = Alert(SPLIT_ORDER, tuple(window))
        enough_prints = len(alert.prints) >= self.config.split_min_prints
        enough_money = alert.notional_twd >= self.config.split_total_twd
        return alert if enough_prints and enough_money else None

    def _passes_cooldown(self, alert: Alert) -> bool:
        key = (alert.symbol, alert.side, alert.rule_type)
        last_sent = self._last_sent.get(key)
        cooldown = timedelta(seconds=self.config.alert_cooldown_sec)

        if last_sent is not None and alert.timestamp - last_sent < cooldown:
            # last_sent stays unchanged, so a blocked alert never extends the wait.
            self.suppressed_count += 1
            return False

        self._last_sent[key] = alert.timestamp
        return True


def _text(row: dict, column: str) -> str:
    value = (row.get(column) or "").strip()
    if not value:
        raise DirtyTick("missing_or_invalid")
    return value


def _number(row: dict, column: str) -> Decimal:
    try:
        value = Decimal(_text(row, column))
    except InvalidOperation:
        raise DirtyTick("missing_or_invalid") from None
    # Decimal accepts "NaN" and "Infinity", which are not usable numbers.
    if not value.is_finite():
        raise DirtyTick("missing_or_invalid")
    return value


def _parse_timestamp(text: str) -> datetime:
    try:
        timestamp = datetime.fromisoformat(text)
    except ValueError:
        raise DirtyTick("missing_or_invalid") from None
    if timestamp.tzinfo is None:
        raise DirtyTick("no_timezone")
    return timestamp.astimezone(TST)
