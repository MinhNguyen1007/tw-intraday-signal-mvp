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


# --- Decimals, and values that make no sense ------------------------------

DURATIONS = ["split_window_sec", "alert_cooldown_sec", "hold_minutes"]


@pytest.mark.parametrize("name", DURATIONS)
@pytest.mark.parametrize("value", [1.5, 15.0, 15, 0, 0.1])
def test_e4_a_duration_may_have_decimals(tmp_path, name, value):
    config = load_config(write_config(tmp_path, {**SAMPLE, name: value}))

    # Compared as text: Decimal("0.1") is exact, a float would be 0.1000000000000000055...
    assert getattr(config, name) == Decimal(str(value))


# "15" in quotes is text. true counts as 1 in Python. NaN is not even JSON, but Python reads it.
SENSELESS = ["15", "", True, None, [], {}, -1, -0.5, float("nan"), float("inf"), float("-inf")]


@pytest.mark.parametrize("value", SENSELESS, ids=repr)
@pytest.mark.parametrize("name", list(SAMPLE))
def test_e5_a_senseless_value_stops_and_names_the_parameter(tmp_path, name, value):
    with pytest.raises(ValueError, match=rf"config\.json: {name} must be a number") as error:
        load_config(write_config(tmp_path, {**SAMPLE, name: value}))

    # Only this one is wrong, so no other name may appear.
    assert [other for other in SAMPLE if other in str(error.value)] == [name]


@pytest.mark.parametrize("name", DURATIONS)
def test_e6_a_duration_too_long_for_a_date_stops_too(tmp_path, name):
    # Ten billion minutes are 19,000 years. Python has no date after the year 9999, so the
    # replay would break off at the first trade.
    with pytest.raises(ValueError, match=f"{name} must be a number"):
        load_config(write_config(tmp_path, {**SAMPLE, name: 10_000_000_000}))

    # A million is allowed. In seconds that is over 11 days, longer than any trading day.
    assert load_config(write_config(tmp_path, {**SAMPLE, name: 1_000_000}))


def test_e7_all_wrong_values_are_named_at_once(tmp_path):
    values = {**SAMPLE, "hold_minutes": "15", "commission_rate": None}

    with pytest.raises(ValueError) as error:
        load_config(write_config(tmp_path, values))

    assert "hold_minutes" in str(error.value) and "commission_rate" in str(error.value)
