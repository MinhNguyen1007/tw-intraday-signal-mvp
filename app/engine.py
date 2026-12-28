"""Deterministic signal engine. Pure Python, no LLM."""

import csv
import logging
from collections import Counter, defaultdict, deque
from collections.abc import Iterator
from dataclasses import asdict
from datetime import datetime, time, timedelta, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path

from app.models import Alert, Config, Tick, Trade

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

# Status of a simulated trade.
NOT_SIMULATED = "NOT_SIMULATED"  # not a buy alert
PENDING_ENTRY = "PENDING_ENTRY"  # waiting for the next tick to buy
NO_ENTRY = "NO_ENTRY"  # the session ended before that tick came
OPEN = "OPEN"  # bought, not sold yet
CLOSED = "CLOSED"

# Why a trade was sold.
HOLD_ELAPSED = "HOLD_ELAPSED"
SESSION_END = "SESSION_END"


class DirtyTick(Exception):
    """The row cannot be used. The message is the reason shown in the log."""


def read_rows(path: Path) -> Iterator[tuple[int, dict]]:
    """Yield (line number, raw row) one at a time, in file order."""
    with open(path, encoding="utf-8", newline="") as file:
        reader = csv.DictReader(file)
        for row in reader:
            yield reader.line_num, row


def row_time(row: dict) -> datetime | None:
    """When a raw row happened, even if the rest of it is dirty. None if that is unreadable."""
    try:
        return _parse_timestamp(_text(row, "timestamp_tst"))
    except DirtyTick:
        return None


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
        # float: timedelta does not take a Decimal. It rounds to a millionth of a second.
        self.split_window = timedelta(seconds=float(config.split_window_sec))
        self.cooldown = timedelta(seconds=float(config.alert_cooldown_sec))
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
        oldest_allowed = tick.timestamp - self.split_window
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

        if last_sent is not None and alert.timestamp - last_sent < self.cooldown:
            # last_sent stays unchanged, so a blocked alert never extends the wait.
            self.suppressed_count += 1
            return False

        self._last_sent[key] = alert.timestamp
        return True


class TradeSimulator:
    """Follows one simulated long trade per buy alert.

    It sees one clean tick at a time, in time order, so it cannot use a future price.
    """

    def __init__(self, config: Config):
        self.hold = timedelta(minutes=float(config.hold_minutes))
        self._active = []  # trades still waiting to buy or to sell, oldest first
        self._last_tick = {}  # symbol -> its latest tick before the close

    def add(self, alert: Alert) -> Trade:
        if alert.side != BUY_AGGRESSIVE:
            return Trade(alert, NOT_SIMULATED)
        trade = Trade(alert, PENDING_ENTRY)
        self._active.append(trade)
        return trade

    def process(self, tick: Tick) -> list[Trade]:
        """Return the trades that this tick bought or sold."""
        # A tick at exactly 13:30:00 is clean, but every exit must be before the close.
        if tick.timestamp.time() >= SESSION_CLOSE:
            return []

        self._last_tick[tick.symbol] = tick
        changed = [
            trade
            for trade in self._active
            if trade.alert.symbol == tick.symbol and self._update(trade, tick)
        ]
        self._active = [trade for trade in self._active if trade.status != CLOSED]
        return changed

    def close_session(self) -> list[Trade]:
        """No more ticks today: finish every remaining trade and return them."""
        remaining, self._active = self._active, []
        for trade in remaining:
            if trade.status == OPEN:
                self._sell(trade, self._last_tick[trade.alert.symbol], SESSION_END)
            else:
                trade.status = NO_ENTRY
        return remaining

    def _update(self, trade: Trade, tick: Tick) -> bool:
        """Buy or sell if it is time to. Return True if the trade changed."""
        old_status = trade.status
        # Strictly later: a tick in the same second as the alert is too early.
        if trade.status == PENDING_ENTRY and tick.timestamp > trade.alert.timestamp:
            trade.entry = tick
            trade.status = OPEN
        # The holding time starts at the entry, not at the alert.
        if trade.status == OPEN and tick.timestamp >= trade.entry.timestamp + self.hold:
            self._sell(trade, tick, HOLD_ELAPSED)
        return trade.status != old_status

    def _sell(self, trade: Trade, tick: Tick, reason: str) -> None:
        trade.exit = tick
        trade.exit_reason = reason
        trade.status = CLOSED


def trade_returns(ask: Decimal, bid: Decimal, config: Config) -> tuple[Decimal, Decimal]:
    """Gross and net return, in percent, of buying at `ask` and selling at `bid`."""
    commission = config.commission_rate * config.commission_discount
    slippage = Decimal(config.slippage_bps) / 10000

    # Slippage moves the price first. Commission and tax apply to that worse price.
    paid = ask * (1 + slippage) * (1 + commission)
    received = bid * (1 - slippage) * (1 - commission - config.sell_tax_rate)

    return (bid / ask - 1) * 100, (received / paid - 1) * 100


def build_payload(trade: Trade, config: Config) -> dict:
    """Describe one alert using JSON types only. Unknown values are None, never left out."""
    alert, entry, exit_ = trade.alert, trade.entry, trade.exit
    gross = net = None
    if exit_:
        gross, net = trade_returns(entry.ask1, exit_.bid1, config)

    return {
        "alert_id": alert.alert_id,
        "symbol": alert.symbol,
        "side": alert.side,
        "rule_type": alert.rule_type,
        "timestamp_tst": alert.timestamp.isoformat(),
        "signal": {
            "last_price": json_number(alert.prints[-1].price),
            "volume_shares": json_number(sum(tick.volume_shares for tick in alert.prints)),
            "notional_twd": json_number(alert.notional_twd),
            "print_count": len(alert.prints),
        },
        "simulation": {
            "status": trade.status,
            "entry_time_tst": entry.timestamp.isoformat() if entry else None,
            "entry_price": json_number(entry.ask1) if entry else None,
            "exit_time_tst": exit_.timestamp.isoformat() if exit_ else None,
            "exit_price": json_number(exit_.bid1) if exit_ else None,
            "exit_reason": trade.exit_reason,
            # The only rounding in the engine, done last.
            "gross_return_pct": json_number(round(gross, 4)) if exit_ else None,
            "net_return_pct": json_number(round(net, 4)) if exit_ else None,
        },
        "params": {name: json_number(value) for name, value in asdict(config).items()},
    }


class Engine:
    """The whole of Module 1: raw CSV rows in, alert payloads out."""

    def __init__(self, config: Config):
        self.config = config
        self.cleaner = TickCleaner(config)
        self.detector = SignalDetector(config)
        self.simulator = TradeSimulator(config)

    def process(self, row: dict, line: int) -> list[dict]:
        """Return the full payload of every alert that is new or has just changed."""
        tick = self.cleaner.process(row, line)
        return self.process_tick(tick) if tick else []

    def process_tick(self, tick: Tick) -> list[dict]:
        """The same for a tick that the cleaner has already let through."""
        trades = self.simulator.process(tick)
        trades += [self.simulator.add(alert) for alert in self.detector.process(tick)]
        return [build_payload(trade, self.config) for trade in trades]

    def close_session(self) -> list[dict]:
        """Call once after the last row. Return the payloads this changes."""
        return [build_payload(trade, self.config) for trade in self.simulator.close_session()]


def json_number(value: Decimal | int) -> int | float:
    """JSON has no Decimal. 1500 stays 1500 and 185.5 stays 185.5."""
    return int(value) if value == int(value) else float(value)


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
