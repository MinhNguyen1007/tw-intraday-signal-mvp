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
# The candles of one minute, too. Only who asks for them gets them, see without_minutes.
MINUTE_CANDLES = "minute_candles"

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


class Candles:
    """The candles of one length, oldest first. A period without any trade has none."""

    def __init__(self, minutes: int, session: tuple[datetime, datetime]):
        self._length = timedelta(minutes=minutes)
        self._session = session
        self._all = []
        self._changed_from = 0  # the first candle that no message has told about

    def add(self, tick: Tick) -> None:
        start = self._start_of(tick.timestamp)
        if not self._all or self._all[-1].start != start:
            self._all.append(Candle(start, tick.price))
        self._all[-1].add(tick)

    def _start_of(self, moment: datetime) -> datetime:
        opening, closing = self._session
        # A tick at exactly 13:30:00 belongs to the session, so it goes into the last candle.
        start = opening + (moment - opening) // self._length * self._length
        return min(start, closing - self._length)

    def as_json(self) -> list[dict]:
        return [candle.as_json() for candle in self._all]

    def take_changes(self) -> list[dict]:
        changed = [candle.as_json() for candle in self._all[self._changed_from :]]
        self._changed_from = len(self._all) - 1  # the last one can still grow
        return changed


class Symbol:
    def __init__(self, session: tuple[datetime, datetime]):
        self.last = None  # the latest tick
        self.volume = Volume()
        self.candles = Candles(CANDLE_MINUTES, session)
        self.minutes = Candles(1, session)

    def add(self, tick: Tick) -> None:
        self.candles.add(tick)
        self.minutes.add(tick)
        self.volume.add(tick)
        self.last = tick

    def as_json(self, name: str, candles: list[dict], minutes: list[dict]) -> dict:
        return {
            "symbol": name,
            "prev_close": json_number(self.last.prev_close),
            "last_price": json_number(self.last.price),
            "change_pct": self._change_pct(),
            **self.volume.as_json(),
            "candles": candles,
            MINUTE_CANDLES: minutes,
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
        if tick.symbol not in self._symbols:
            self._symbols[tick.symbol] = Symbol(self._session)
        self._symbols[tick.symbol].add(tick)
        self._changed.add(tick.symbol)

    def snapshot(self, now: datetime | None) -> dict:
        """Everything that is known at this session time."""
        symbols = [
            symbol.as_json(name, symbol.candles.as_json(), symbol.minutes.as_json())
            for name, symbol in sorted(self._symbols.items())
        ]
        return self._as_json(now, symbols, self._published(now))

    def take_changes(self, now: datetime | None) -> dict:
        """What has changed since the last call, in the form of a snapshot. Symbols, candles and
        news replace the ones with the same name, time and id: a browser that has loaded the
        snapshot in between knows some of them already."""
        symbols = []
        for name in sorted(self._changed):
            symbol = self._symbols[name]
            candles, minutes = symbol.candles.take_changes(), symbol.minutes.take_changes()
            symbols.append(symbol.as_json(name, candles, minutes))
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


def without_minutes(answer: dict) -> dict:
    """The same snapshot or change without the candles of one minute."""
    symbols = [
        {name: value for name, value in symbol.items() if name != MINUTE_CANDLES}
        for symbol in answer["symbols"]
    ]
    return answer | {"symbols": symbols}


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
