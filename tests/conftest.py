"""Shared fixtures.

The tests use their own fixed config on purpose: changing a threshold in the
real config.json must not break them.
"""

from decimal import Decimal

import httpx
import pytest

from app.engine import Engine
from app.models import Config


@pytest.fixture(autouse=True)
def stopped_messages(monkeypatch):
    """No test can send a real Telegram message, whatever this computer has in its settings.

    Every request of httpx passes this one method, also on its way to a proxy. A test that
    wanted to reach Telegram fails.
    """
    for name in ("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"):
        monkeypatch.delenv(name, raising=False)
    stopped = []
    real = httpx.AsyncHTTPTransport.handle_async_request

    async def anywhere_but_telegram(self, request):
        if request.url.host.endswith("telegram.org"):
            stopped.append(str(request.url))
            raise httpx.ConnectError("a test tried to send a real message")
        return await real(self, request)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", anywhere_but_telegram)
    yield stopped
    assert not stopped, "a test tried to send a real message"


@pytest.fixture
def config():
    return Config(
        notional_threshold_twd=1000000,
        split_window_sec=10,
        split_min_prints=3,
        split_total_twd=1500000,
        alert_cooldown_sec=30,
        hold_minutes=15,
        commission_rate=Decimal("0.001425"),
        commission_discount=Decimal("0.6"),
        sell_tax_rate=Decimal("0.003"),
        slippage_bps=5,
        price_limit_pct=Decimal("0.10"),
    )


@pytest.fixture
def make_row():
    """Build one raw CSV row (all strings). It is a clean tick unless overridden."""

    def _make_row(**overrides):
        row = {
            "timestamp_tst": "2026-12-23T09:15:10+08:00",
            "symbol": "2330",
            "price": "1055.00",
            "volume_shares": "1500",
            "bid1": "1050.00",
            "ask1": "1055.00",
            "prev_close": "1050.00",
        }
        row.update(overrides)
        return row

    return _make_row


@pytest.fixture
def run_engine(config):
    """Feed (line, row) pairs to a new engine, return the last payload of each alert.

    With close=False the day is only paused: the engine does not know if more
    ticks will follow.
    """

    def _run_engine(numbered_rows, close=True, config=config):
        engine = Engine(config)
        latest = {}
        for line, row in numbered_rows:
            for payload in engine.process(row, line):
                latest[payload["alert_id"]] = payload
        if close:
            for payload in engine.close_session():
                latest[payload["alert_id"]] = payload
        return list(latest.values())

    return _run_engine
