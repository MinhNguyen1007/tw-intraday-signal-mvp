"""The day in a few numbers: how many alerts, how the simulated trades ended, and the reports.

It looks only at what the replay has done so far, so it can be made at any moment of the day.
"""

from collections import Counter
from collections.abc import Iterable, Sequence
from decimal import Decimal
from functools import lru_cache

from app.engine import CLOSED, json_number, trade_returns
from app.models import Config
from app.report import NO_PROVIDER, VERIFIED


def summarize(alerts: Sequence[dict], reports: Iterable[dict]) -> dict:
    """alerts: as the engine describes them. reports: the finished ones.

    An average is None as long as no trade is sold. Every trade counts the same.
    """
    sides = Counter(alert["side"] for alert in alerts)
    trades = [_returns(alert) for alert in alerts if alert["simulation"]["status"] == CLOSED]
    # As the page shows them: what stands there as 0.0000% neither made nor lost money.
    shown = [round(net, 4) for _, net in trades]
    gross, net = (_average(column) for column in zip(*trades)) if trades else (None, None)
    reports = list(reports)
    verdicts = [report["verification_status"] for report in reports]
    reasons = [report.get("fallback_reason") for report in reports]
    return {
        "alerts": len(alerts),
        "buy_alerts": sides["BUY_AGGRESSIVE"],
        "sell_alerts": sides["SELL_AGGRESSIVE"],
        "unknown_alerts": sides["UNKNOWN"],
        "trades": len(trades),
        "gains": sum(result > 0 for result in shown),
        "losses": sum(result < 0 for result in shown),
        "even": sum(result == 0 for result in shown),
        "average_gross_pct": _rounded(gross),
        "average_net_pct": _rounded(net),
        "average_cost_pct": _rounded(net - gross) if trades else None,
        "reports": len(verdicts),
        "verified_reports": verdicts.count(VERIFIED),
        # Templates because no LLM is set up. A template for any other reason is a failure.
        "reports_without_llm": reasons.count(NO_PROVIDER),
    }


def _returns(alert: dict) -> tuple[Decimal, Decimal]:
    """Gross and net return again, because those in the alert are rounded. The costs stand in
    the alert too: config.json may have changed since the trade was sold."""
    trade = alert["simulation"]
    return _calculate(trade["entry_price"], trade["exit_price"], tuple(alert["params"].items()))


# Every message about an alert brings a new summary, and the trades before it are still the same.
@lru_cache(maxsize=1024)
def _calculate(ask: float, bid: float, params: tuple) -> tuple[Decimal, Decimal]:
    # str() first: Decimal(0.001425) would be 0.00142499999999999995...
    config = Config(**{name: Decimal(str(value)) for name, value in params})
    return trade_returns(Decimal(str(ask)), Decimal(str(bid)), config)


def _average(values: Sequence[Decimal]) -> Decimal:
    return sum(values) / len(values)


def _rounded(value: Decimal | None) -> int | float | None:
    return None if value is None else json_number(round(value, 4))
