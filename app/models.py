"""Data structures shared by the whole app, and the config.json reader."""

import json
from dataclasses import dataclass, fields
from datetime import datetime
from decimal import Decimal
from pathlib import Path


@dataclass(frozen=True)
class Config:
    """Every threshold and cost rate. No defaults: a missing value must be an error."""

    notional_threshold_twd: Decimal
    split_window_sec: Decimal
    split_min_prints: int
    split_total_twd: Decimal
    alert_cooldown_sec: Decimal
    hold_minutes: Decimal
    commission_rate: Decimal
    commission_discount: Decimal
    sell_tax_rate: Decimal
    slippage_bps: Decimal
    price_limit_pct: Decimal


# These three are added to a time. The limit is longer than any trading day, in minutes and in
# seconds, and still short enough for a date.
DURATIONS = ("split_window_sec", "alert_cooldown_sec", "hold_minutes")
MAX_DURATION = 1_000_000


def load_config(path: Path) -> Config:
    """Read config.json. A missing or senseless value raises ValueError and names it, so the
    server does not start instead of breaking off in the middle of a replay."""
    path = Path(path)
    # parse_float=Decimal keeps 0.001425 exact instead of a rounded float.
    values = json.loads(path.read_text(encoding="utf-8"), parse_float=Decimal)
    names = [field.name for field in fields(Config)]

    missing = [name for name in names if name not in values]
    if missing:
        raise ValueError(f"{path} is missing: {', '.join(missing)}")

    problems = [problem for name in names if (problem := _problem(name, values[name]))]
    if problems:
        raise ValueError(f"{path.name}: {'; '.join(problems)}")

    return Config(**{name: values[name] for name in names})


def _problem(name: str, value: object) -> str | None:
    # type() and not isinstance(): for Python, true is an int too. NaN arrives as a float.
    is_number = type(value) in (int, Decimal)
    if name in DURATIONS:
        if not is_number or not 0 <= value <= MAX_DURATION:
            return f"{name} must be a number from 0 to {MAX_DURATION:,}"
    elif not is_number or value < 0:
        return f"{name} must be a number, 0 or more"
    return None


@dataclass(frozen=True)
class Tick:
    """One clean trade print."""

    line: int  # line number in ticks.csv, used later to build a unique alert_id
    timestamp: datetime  # always in TST (UTC+8)
    symbol: str
    price: Decimal
    volume_shares: Decimal
    bid1: Decimal
    ask1: Decimal
    prev_close: Decimal
    side: str

    @property
    def notional_twd(self) -> Decimal:
        # volume is already in shares (1 lot = 1000 shares), so no lot conversion.
        return self.price * self.volume_shares


@dataclass(frozen=True)
class Alert:
    """One signal. It happens at the moment of the last print that completed it."""

    rule_type: str
    prints: tuple[Tick, ...]  # the trades behind the signal, oldest first

    @property
    def symbol(self) -> str:
        return self.prints[-1].symbol

    @property
    def side(self) -> str:
        return self.prints[-1].side

    @property
    def timestamp(self) -> datetime:
        return self.prints[-1].timestamp

    @property
    def notional_twd(self) -> Decimal:
        return sum(tick.notional_twd for tick in self.prints)

    @property
    def alert_id(self) -> str:
        """For example 2330-20261223T091510-LARGE-BUY-133.

        The CSV line number at the end keeps it unique. Two alerts raised by the
        same line differ in the rule.
        """
        rule = self.rule_type.split("_")[0]
        side = self.side.split("_")[0]
        line = self.prints[-1].line
        return f"{self.symbol}-{self.timestamp:%Y%m%dT%H%M%S}-{rule}-{side}-{line}"


@dataclass
class Trade:
    """The simulated trade of one alert. Its fields are filled in as ticks arrive."""

    alert: Alert
    status: str
    entry: Tick | None = None  # bought at the ask of this tick
    exit: Tick | None = None  # sold at the bid of this tick
    exit_reason: str | None = None
