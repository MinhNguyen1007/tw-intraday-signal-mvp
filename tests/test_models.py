"""Group E: reading config.json."""

import json
from dataclasses import fields
from decimal import Decimal
from pathlib import Path

import pytest

from app.models import Config, load_config

ROOT = Path(__file__).resolve().parent.parent

# Deliberately different from the real config.json, so a hardcoded value would fail.
SAMPLE = {
    "notional_threshold_twd": 2000000,
    "split_window_sec": 20,
    "split_min_prints": 4,
    "split_total_twd": 2500000,
    "alert_cooldown_sec": 60,
    "hold_minutes": 5,
    "commission_rate": 0.002,
    "commission_discount": 0.7,
    "sell_tax_rate": 0.004,
    "slippage_bps": 8,
    "price_limit_pct": 0.1,
}


def write_config(tmp_path, values):
    path = tmp_path / "config.json"
    path.write_text(json.dumps(values), encoding="utf-8")
    return path


def test_e1_reads_all_eleven_parameters_exactly(tmp_path):
    config = load_config(write_config(tmp_path, SAMPLE))

    # Decimal("0.1") != 0.1 (float), so this also proves rates are not read as float.
    assert config == Config(
        notional_threshold_twd=2000000,
        split_window_sec=20,
        split_min_prints=4,
        split_total_twd=2500000,
        alert_cooldown_sec=60,
        hold_minutes=5,
        commission_rate=Decimal("0.002"),
        commission_discount=Decimal("0.7"),
        sell_tax_rate=Decimal("0.004"),
        slippage_bps=8,
        price_limit_pct=Decimal("0.1"),
    )


def test_e1_real_config_file_is_complete():
    """Only checks that the file loads. Its values are free to change."""
    config = load_config(ROOT / "config.json")

    assert len(fields(config)) == 11


@pytest.mark.parametrize("name", list(SAMPLE))
def test_e3_missing_parameter_stops_and_names_it(tmp_path, name):
    values = {key: value for key, value in SAMPLE.items() if key != name}

    with pytest.raises(ValueError, match=name):
        load_config(write_config(tmp_path, values))
