"""What the market has done so far: candles, volumes, last prices and published news.

Pure Python, no LLM. It is fed one clean tick at a time, always after the session time has
reached that tick, so it holds nothing from the future. News is filtered by the same time.
"""

from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from decimal import Decimal

from app.engine import BUY_AGGRESSIVE, SELL_AGGRESSIVE, TST, UNKNOWN, json_number
from app.models import Tick

CANDLE_MINUTES = 5

NEWS_FIELDS = ("id", "timestamp_tst", "symbol", "language", "headline", "body")


@dataclass
class Volume:
    """Shares by side, as the engine has classified each tick."""

    by_side: Counter[str] = field(default_factory=Counter)

    def add(self, tick: Tick) -> None:
        self.by_side[tick.side] += tick.volume_shares

    def as_json(self) -> dict:
        return {
            "volume": json_number(self.by_side.total()),
            "buy_volume": json_number(self.by_side[BUY_AGGRESSIVE]),
            "sell_volume": json_number(self.by_side[SELL_AGGRESSIVE]),
            "unknown_volume": json_number(self.by_side[UNKNOWN]),
        }


class Candle:
    """All clean ticks of one symbol in one period."""

    def __init__(self, start: datetime, price: Decimal):
        self.start = start
        self.open = self.high = self.low = self.close = price
        self.volume = Volume()

    def add(self, tick: Tick) -> None:
        self.high = max(self.high, tick.price)
        self.low = min(self.low, tick.price)
        self.close = tick.price
        self.volume.add(tick)

    def as_json(self) -> dict:
        return {
            "time_tst": self.start.isoformat(),
            "open": json_number(self.open),
            "high": json_number(self.high),
            "low": json_number(self.low),
            "close": json_number(self.close),
        } | self.volume.as_json()


class Symbol:
    def __init__(self):
        self.last = None  # the latest tick
        self.volume = Volume()
        self.candles = []  # oldest first. A period without any trade has none.
        self.changed_from = 0  # the first candle that no message has told about

    def add(self, tick: Tick, start: datetime) -> None:
        if not self.candles or self.candles[-1].start != start:
            self.candles.append(Candle(start, tick.price))
        self.candles[-1].add(tick)
        self.volume.add(tick)
        self.last = tick

    def as_json(self, name: str, first_candle: int = 0) -> dict:
        return {
            "symbol": name,
            "prev_close": json_number(self.last.prev_close),
            "last_price": json_number(self.last.price),
            "change_pct": self._change_pct(),
            **self.volume.as_json(),
            "candles": [candle.as_json() for candle in self.candles[first_candle:]],
        }

    def _change_pct(self) -> int | float | None:
        """Against the close of yesterday. Rounded here, so that nobody else has to."""
        if self.last.prev_close == 0:
            return None
        return json_number(round((self.last.price / self.last.prev_close - 1) * 100, 2))


class Market:
    """Without a session it is empty, as before the first replay."""

    def __init__(self, session: tuple[datetime, datetime] | None = None, news: Iterable[dict] = ()):
        self._session = session  # (opening, closing)
        self._symbols = {}
        self._changed = set()  # names of the symbols with ticks that no message has told about
        self._news = _by_time(news)  # of the whole day! Only _published may look at it.
        self._news_told = 0

    def add(self, tick: Tick) -> None:
        """Ticks must come in time order."""
        symbol = self._symbols.setdefault(tick.symbol, Symbol())
        symbol.add(tick, self._candle_start(tick.timestamp))
        self._changed.add(tick.symbol)

    def snapshot(self, now: datetime | None) -> dict:
        """Everything that is known at this session time."""
        symbols = [self._symbols[name].as_json(name) for name in sorted(self._symbols)]
        return self._as_json(now, symbols, self._published(now))

    def take_changes(self, now: datetime | None) -> dict:
        """What has changed since the last call, in the form of a snapshot. Symbols, candles and
        news replace the ones with the same name, time and id: a browser that has loaded the
        snapshot in between knows some of them already."""
        symbols = []
        for name in sorted(self._changed):
            symbol = self._symbols[name]
            symbols.append(symbol.as_json(name, symbol.changed_from))
            symbol.changed_from = len(symbol.candles) - 1  # the last one can still grow
        self._changed.clear()

        published = self._published(now)
        news, self._news_told = published[self._news_told :], len(published)
        return self._as_json(now, symbols, news)

    def _as_json(self, now: datetime | None, symbols: list[dict], news: list[dict]) -> dict:
        opening, closing = self._session or (None, None)
        return {
            "session_time_tst": now.isoformat() if now else None,
            "session_open_tst": opening.isoformat() if opening else None,
            "session_close_tst": closing.isoformat() if closing else None,
            "candle_minutes": CANDLE_MINUTES,
            "symbols": symbols,
            "news": news,
        }

    def _published(self, now: datetime | None) -> list[dict]:
        return [item for time, item in self._news if now and time <= now]

    def _candle_start(self, moment: datetime) -> datetime:
        opening, closing = self._session
        length = timedelta(minutes=CANDLE_MINUTES)
        # A tick at exactly 13:30:00 belongs to the session, so it goes into the last candle.
        return min(opening + (moment - opening) // length * length, closing - length)


def _by_time(news: Iterable[dict]) -> list[tuple[datetime, dict]]:
    """The fields a reader needs, with the time in TST, oldest first."""
    items = []
    for item in news:
        time = datetime.fromisoformat(item["timestamp_tst"])
        # Without a timezone nobody can tell when it came out. The reports leave it out too.
        if time.tzinfo is not None:
            time = time.astimezone(TST)
            shown = {name: item[name] for name in NEWS_FIELDS}
            items.append((time, shown | {"timestamp_tst": time.isoformat()}))
    return sorted(items, key=lambda pair: pair[0])
