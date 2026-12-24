"""Deterministic signal engine. Pure Python, no LLM."""

import csv
import logging
from collections import Counter
from collections.abc import Iterator
from datetime import datetime, time, timedelta, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path

from app.models import Config, Tick

logger = logging.getLogger(__name__)

# Taiwan has no daylight saving time, so a fixed offset is enough.
TST = timezone(timedelta(hours=8))
SESSION_OPEN = time(9, 0)
SESSION_CLOSE = time(13, 30)

BUY_AGGRESSIVE = "BUY_AGGRESSIVE"
SELL_AGGRESSIVE = "SELL_AGGRESSIVE"
UNKNOWN = "UNKNOWN"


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
