"""Shared fixtures.

The tests use their own fixed config on purpose: changing a threshold in the
real config.json must not break them.
"""

from decimal import Decimal

import pytest

from app.models import Config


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
